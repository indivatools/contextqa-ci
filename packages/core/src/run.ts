import { openAsBlob } from 'node:fs';
import { mkdir, stat, writeFile } from 'node:fs/promises';
import { basename, isAbsolute, join, relative } from 'node:path';
import { isApiToken } from './auth.js';
import {
  AUTO_FIX_OFF,
  AUTO_FIX_RUNNING,
  DEFAULT_AUTO_FIX,
  FINAL_AUTO_FIX_PHASES,
  type AutoFix,
} from './auto-fix.js';
import { ContextQAClient, defaultSleep, resultPageOf, screenshotUrlOf, type ClientDeps, type SleepFn } from './client.js';
import { AuthError, ConfigError, HttpError, InfraError, RunTimeoutError } from './errors.js';
import {
  RUN_STATUS_COMPLETED,
  type AutoFixResults,
  type AutoFixTestCase,
  type BuildSource,
  type FailedStep,
  type Reporter,
  type RunOptions,
  type RunResults,
  type RunSummary,
  type TestCaseOutcome,
} from './types.js';

const MS_PER_SECOND = 1_000;
const BYTES_PER_MB = 1024 * 1024;
const PASSING_RESULT = 'SUCCESS';
const PLAN_ID_PATTERN = /^\d+$/;
/** The server links a run as `<portal>/td/runs/<id>`. */
const RUN_PAGE_PATH = /^(.*)\/td\/runs\/\d+\/?$/;
const NOT_PASSING = new Set(['FAILURE', 'ABORTED']);
/** Failure details cost two calls per failed test; past this many, the report link has the rest. */
const MAX_FAILURE_DETAILS = 50;
/** Step results that keep failing (not refused) stop being asked for, so an outage can't stall the report. */
const MAX_STEP_READ_FAILURES = 3;
const HTTP_BAD_REQUEST = 400;

export interface RunDeps extends ClientDeps {
  now?: () => number;
  sleep?: SleepFn;
}

/**
 * Upload builds (if any), trigger the plan, wait for a verdict and collect
 * per-test results. Throws a `ContextQAError` when no verdict could be reached;
 * a completed-but-failed run is returned with `passed: false`, not thrown.
 */
export async function runTestPlan(options: RunOptions, reporter: Reporter, deps: RunDeps = {}): Promise<RunSummary> {
  validate(options);
  const sleep = deps.sleep ?? defaultSleep;
  const now = deps.now ?? Date.now;
  const client = new ContextQAClient(options.apiUrl, options.token, { ...deps, sleep });

  const apkBuildUrl = await resolveBuild(client, reporter, 'Android', options.androidBuild);
  const ipaBuildUrl = await resolveBuild(client, reporter, 'iOS', options.iosBuild);

  reporter.info(`Triggering test plan ${options.planId}`);
  const trigger = await client.trigger(options.planId, {
    environment: options.environment,
    apk_build_url: apkBuildUrl,
    ipa_build_url: ipaBuildUrl,
  });
  reporter.info(`Started run ${trigger.id}${trigger.url ? ` — ${trigger.url}` : ''}`);

  if (!options.wait) {
    return { runId: trigger.id, reportUrl: trigger.url, passed: true };
  }

  const deadline = now() + options.timeoutSeconds * MS_PER_SECOND;
  const ended = await waitForCompletion(client, reporter, trigger.id, trigger.url, options, sleep, now, deadline);
  const autoFixMode = options.autoFix ?? DEFAULT_AUTO_FIX;
  const isWaitingForAutoFix = autoFixMode !== 'off' && ended.result !== PASSING_RESULT;
  const results = isWaitingForAutoFix
    ? await waitForAutoFix(client, reporter, trigger.id, ended, options, sleep, now, deadline)
    : ended;
  const reportUrl = results.reportFileUrl ?? trigger.url;
  const testCases = await collectTestCases(client, reporter, trigger.id, options.token);
  if (testCases) {
    linkResults(testCases, reportUrl);
    await addFailureDetails(client, reporter, testCases, options.screenshotDir);
    const isGatingAfterAutoFix = autoFixMode === 'gate' && isAutoFixDone(results.autoFix);
    addAutoFix(testCases, results.autoFix, reportUrl, isGatingAfterAutoFix);
  }
  return {
    runId: trigger.id,
    reportUrl: reportUrl ?? undefined,
    results,
    testCases,
    passed: isPassed(results, autoFixMode),
  };
}

/**
 * The job's verdict: the run's own result, or with `gate` the result after auto-fix once auto-fix is done. A run
 * auto-fix was still working on when the timeout ran out, or one it is off for, keeps its own result.
 */
function isPassed(results: RunResults, autoFixMode: AutoFix): boolean {
  const autoFix = results.autoFix;
  if (autoFixMode === 'gate' && isAutoFixDone(autoFix)) return autoFix?.result === PASSING_RESULT;
  return results.result === PASSING_RESULT;
}

/** Auto-fix has nothing left to change: not off, not still running, and not cut short by the timeout. */
function isAutoFixDone(autoFix: AutoFixResults | undefined): boolean {
  return autoFix !== undefined && autoFix.status !== AUTO_FIX_RUNNING && autoFix.status !== AUTO_FIX_OFF
    && autoFix.timedOut !== true;
}

function validate(options: RunOptions): void {
  if (!options.token) {
    throw new ConfigError('ContextQA token is missing — pass it from a CI secret (CONTEXTQA_TOKEN)');
  }
  if (!PLAN_ID_PATTERN.test(options.planId)) {
    throw new ConfigError(`plan id must be a number, got "${options.planId}"`);
  }
  let parsed: URL;
  try {
    parsed = new URL(options.apiUrl);
  } catch (error) {
    throw new ConfigError(`API URL is not a valid URL: "${options.apiUrl}"`, { cause: error });
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new ConfigError(`API URL must be http(s), got "${options.apiUrl}"`);
  }
  if (!(options.pollIntervalSeconds > 0) || !(options.timeoutSeconds > 0)) {
    throw new ConfigError('poll interval and timeout must be positive numbers of seconds');
  }
}

/** Returns the value for `apk_build_url` / `ipa_build_url`, uploading a local file first. */
async function resolveBuild(
  client: ContextQAClient,
  reporter: Reporter,
  label: string,
  source: BuildSource | undefined,
): Promise<string | undefined> {
  if (!source) return undefined;
  if (source.kind === 'url') return source.url;

  const size = await fileSize(source.path, label);
  const fileName = basename(source.path);
  reporter.info(`Uploading ${label} build ${fileName} (${(size / BYTES_PER_MB).toFixed(1)} MB)`);
  const pair = await client.buildUploadUrl(fileName);
  await client.uploadBuild(pair.putUrl, await openAsBlob(source.path));
  reporter.info(`Uploaded ${fileName}`);
  return pair.key;
}

async function fileSize(path: string, label: string): Promise<number> {
  try {
    const info = await stat(path);
    if (!info.isFile()) throw new ConfigError(`${label} build ${path} is not a file`);
    return info.size;
  } catch (error) {
    if (error instanceof ConfigError) throw error;
    throw new ConfigError(`no ${label} build at ${path}`, { cause: error });
  }
}

async function waitForCompletion(
  client: ContextQAClient,
  reporter: Reporter,
  runId: number,
  triggerUrl: string | undefined,
  options: RunOptions,
  sleep: SleepFn,
  now: () => number,
  deadline: number,
): Promise<RunResults> {
  let lastProgress = '';
  for (;;) {
    if (now() >= deadline) {
      throw new RunTimeoutError(runId, options.timeoutSeconds, triggerUrl);
    }
    await sleep(options.pollIntervalSeconds * MS_PER_SECOND);

    let results: RunResults;
    try {
      results = await client.results(runId);
    } catch (error) {
      // A credential problem will not fix itself; a blip must not kill a long run.
      if (error instanceof InfraError) {
        reporter.warn(`Polling run ${runId} failed, retrying: ${error.message}`);
        continue;
      }
      throw error;
    }

    const progress = formatProgress(results);
    if (progress !== lastProgress) {
      reporter.info(progress);
      lastProgress = progress;
    }
    if (results.status === RUN_STATUS_COMPLETED) return results;
  }
}

/**
 * After a failed run, reads it with `include=autoFix` until auto-fix has nothing left to change (its status is not
 * RUNNING) or the timeout runs out; then the run is reported as auto-fix left it. A server that predates
 * `include=autoFix` answers without the block (or, with no such include, a 400): the run is reported as it ended.
 */
async function waitForAutoFix(
  client: ContextQAClient,
  reporter: Reporter,
  runId: number,
  ended: RunResults,
  options: RunOptions,
  sleep: SleepFn,
  now: () => number,
  deadline: number,
): Promise<RunResults> {
  let lastProgress = '';
  for (;;) {
    let results: RunResults;
    try {
      results = await client.results(runId, true);
    } catch (error) {
      if (error instanceof HttpError && error.status === HTTP_BAD_REQUEST) return ended;
      if (!(error instanceof InfraError)) throw error;
      reporter.warn(`Reading auto-fix for run ${runId} failed, retrying: ${error.message}`);
      if (now() >= deadline) return ended;
      await sleep(options.pollIntervalSeconds * MS_PER_SECOND);
      continue;
    }
    const autoFix = results.autoFix;
    if (!autoFix || autoFix.status === AUTO_FIX_OFF) return results;
    const progress = formatAutoFixProgress(autoFix);
    if (progress !== lastProgress) {
      reporter.info(progress);
      lastProgress = progress;
    }
    if (autoFix.status !== AUTO_FIX_RUNNING) return results;
    if (now() >= deadline) {
      reporter.warn(`Auto-fix was still running when the ${options.timeoutSeconds}s timeout ran out; reporting where it stood`);
      return { ...results, autoFix: { ...autoFix, timedOut: true } };
    }
    await sleep(options.pollIntervalSeconds * MS_PER_SECOND);
  }
}

function formatAutoFixProgress(autoFix: AutoFixResults): string {
  const failed = autoFix.failedTestCases.length;
  const pending = autoFix.failedTestCases.filter((t) => !FINAL_AUTO_FIX_PHASES.has(t.phase)).length;
  const state = autoFix.status === AUTO_FIX_RUNNING ? `${pending} of ${failed} failed test cases still in progress` : 'done';
  return `Auto-fix: ${state} | fixed ${autoFix.fixedCount} | after auto-fix ${autoFix.passedCount}/${autoFix.totalCount} passed`;
}

/**
 * Records on each failed test case what auto-fix did, with a link to the re-run that passed. When the job gates on
 * the result after auto-fix, a test case whose re-run passed counts as passed: its result becomes SUCCESS, and
 * `autoFix` says it failed in the run.
 */
function addAutoFix(
  testCases: TestCaseOutcome[],
  autoFix: AutoFixResults | undefined,
  reportUrl: string | null | undefined,
  isGate: boolean,
): void {
  if (!autoFix) return;
  const byResultId = new Map(autoFix.failedTestCases.map((entry) => [entry.testCaseResultId, entry]));
  const portal = portalOf(reportUrl);
  for (const testCase of testCases) {
    const entry = byResultId.get(testCase.id);
    if (!entry) continue;
    const passedOnRerun = entry.phase === 'DONE' && entry.result === PASSING_RESULT;
    const hasRerun = entry.latestTestCaseResultId !== undefined && entry.latestTestCaseResultId !== entry.testCaseResultId;
    const rerunResultUrl = hasRerun && portal ? rerunUrl(portal, entry) : undefined;
    testCase.autoFix = { phase: entry.phase, passedOnRerun, rerunResultUrl, notFixableReason: entry.notFixableReason };
    if (isGate && passedOnRerun) testCase.result = PASSING_RESULT;
  }
}

/** The re-run's result page, as ContextQA's UI opens a result. */
function rerunUrl(portal: string, entry: AutoFixTestCase): string {
  const query = new URLSearchParams({ runResultId: String(entry.latestTestCaseResultId) });
  if (entry.testCaseId !== undefined) query.set('testCaseId', String(entry.testCaseId));
  return `${portal}/run-result-view?${query}`;
}

function formatProgress(results: RunResults): string {
  const done =
    results.passedCount + results.failedCount + results.abortedCount + results.stoppedCount + results.notExecutedCount;
  return `${results.status} | ${done}/${results.totalCount} done | passed ${results.passedCount} | failed ${results.failedCount}`;
}

/** Per-test detail is best-effort: the run verdict never depends on it. */
async function collectTestCases(
  client: ContextQAClient,
  reporter: Reporter,
  runId: number,
  token: string,
): Promise<TestCaseOutcome[] | undefined> {
  if (!isApiToken(token)) {
    reporter.info('Per-test results need a ContextQA API token; the CI token only reports counts.');
    return undefined;
  }
  try {
    return await client.testCaseResults(runId);
  } catch (error) {
    if (error instanceof AuthError) {
      reporter.warn('Per-test results skipped: the token lacks the TEST_CASE_RESULTS_READ permission.');
      return undefined;
    }
    if (error instanceof ConfigError || error instanceof InfraError) {
      reporter.warn(`Per-test results unavailable: ${error.message}`);
      return undefined;
    }
    throw error;
  }
}

/**
 * Links each test case to its result page in the same ContextQA as the run's page, the way ContextQA's
 * own UI opens it (`<portal>/run-result-view?testCaseId=…&runResultId=…`, or `/run-history-view` for
 * results from the older execution screen). A row that did not say which test case it is gets the
 * `/td/test_case_results/<id>` link, which ContextQA redirects. A run link of any other shape leaves the
 * test cases unlinked rather than guessing.
 */
function linkResults(testCases: TestCaseOutcome[], reportUrl: string | null | undefined): void {
  const portal = portalOf(reportUrl);
  if (!portal) return;
  for (const testCase of testCases) {
    testCase.resultUrl = resultUrl(portal, testCase);
  }
}

/** The ContextQA a run link (`<portal>/td/runs/<id>`) points into; undefined for a link of any other shape. */
function portalOf(reportUrl: string | null | undefined): string | undefined {
  if (!reportUrl) return undefined;
  let url: URL;
  try {
    url = new URL(reportUrl);
  } catch {
    return undefined;
  }
  const portalPath = RUN_PAGE_PATH.exec(url.pathname)?.[1];
  if (portalPath === undefined || (url.protocol !== 'https:' && url.protocol !== 'http:')) return undefined;
  return `${url.origin}${portalPath}`;
}

function resultUrl(portal: string, testCase: TestCaseOutcome): string {
  const page = resultPageOf(testCase);
  if (!page) return `${portal}/td/test_case_results/${testCase.id}`;
  const query = new URLSearchParams({ testCaseId: String(page.testCaseId), runResultId: String(testCase.id) });
  if (page.isManualExecution !== undefined) query.set('isManualExecution', String(page.isManualExecution));
  if (page.oldScreen) query.set('oldScreen', 'true');
  return `${portal}/${page.oldScreen ? 'run-history-view' : 'run-result-view'}?${query}`;
}

/**
 * The failed step, its error and its screenshot for each failed test. The current engine records the
 * failed step on the result row itself; `GET /test_step_results` (needs `TEST_STEP_RESULTS_READ`) is
 * only read when that is missing (older runs) or for a screenshot the row does not link. Best-effort
 * like the per-test results: nothing here can change the verdict.
 */
async function addFailureDetails(
  client: ContextQAClient,
  reporter: Reporter,
  testCases: TestCaseOutcome[],
  screenshotDir: string | undefined,
): Promise<void> {
  const failing = testCases.filter((t) => NOT_PASSING.has(t.result)).slice(0, MAX_FAILURE_DETAILS);
  let canReadSteps = true;
  let readFailures = 0;
  for (const testCase of failing) {
    const needsStepRow = !testCase.failedStep || (screenshotDir !== undefined && !screenshotUrlOf(testCase));
    let stepRow: FailedStep | undefined;
    if (needsStepRow && canReadSteps) {
      try {
        stepRow = await client.failedStep(testCase.id);
        readFailures = 0;
      } catch (error) {
        if (error instanceof AuthError) {
          // Refused once is refused for the run. The permission is optional: when the row already
          // carries the failed step, only its screenshot is lost, which is not worth a warning.
          canReadSteps = false;
          const message = 'the token lacks the TEST_STEP_RESULTS_READ permission.';
          if (testCase.failedStep) reporter.info(`Failed-step screenshots skipped: ${message}`);
          else reporter.warn(`Step results skipped: ${message}`);
        } else {
          readFailures += 1;
          if (readFailures === 1) reporter.warn(`Step results unavailable: ${errorText(error)}`);
          if (readFailures >= MAX_STEP_READ_FAILURES) canReadSteps = false;
        }
      }
    }
    testCase.failedStep ??= stepRow;
    if (screenshotDir) {
      testCase.screenshotPath = await saveScreenshot(client, reporter, screenshotDir, testCase, stepRow);
      if (testCase.screenshotPath && testCase.failedStep) testCase.failedStep.hasScreenshot = true;
    }
  }
}

async function saveScreenshot(
  client: ContextQAClient,
  reporter: Reporter,
  dir: string,
  testCase: TestCaseOutcome,
  stepRow: FailedStep | undefined,
): Promise<string | undefined> {
  const signedUrl = screenshotUrlOf(testCase) ?? screenshotUrlOf(stepRow);
  const stepResultId = stepRow?.hasScreenshot ? stepRow.stepResultId : undefined;
  if (!signedUrl && stepResultId === undefined) return undefined;
  try {
    const image = signedUrl ? await client.downloadImage(signedUrl) : await client.stepScreenshot(stepResultId!);
    if (!image) return undefined;
    const path = join(dir, `${testCase.id}${imageExtension(image)}`);
    await mkdir(dir, { recursive: true });
    await writeFile(path, image);
    return attachmentPath(path);
  } catch (error) {
    reporter.warn(`Screenshot for test case result ${testCase.id} not saved: ${errorText(error)}`);
    return undefined;
  }
}

/**
 * The path JUnit attachments use. GitLab and Jenkins resolve `[[ATTACHMENT|…]]` against the project
 * workspace, so a file inside the working directory is written relative to it.
 */
function attachmentPath(path: string): string {
  if (!isAbsolute(path)) return path;
  const fromCwd = relative(process.cwd(), path);
  return fromCwd && !fromCwd.startsWith('..') && !isAbsolute(fromCwd) ? fromCwd : path;
}

function imageExtension(image: Uint8Array): string {
  const isPng = image[0] === 0x89 && image[1] === 0x50 && image[2] === 0x4e && image[3] === 0x47;
  if (isPng) return '.png';
  const isJpeg = image[0] === 0xff && image[1] === 0xd8;
  return isJpeg ? '.jpg' : '.img';
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
