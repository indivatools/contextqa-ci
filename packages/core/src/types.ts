import type { AutoFix } from './auto-fix.js';

/** Lifecycle stage of a run (`StatusConstant` on the server). */
export const RUN_STATUS_COMPLETED = 'STATUS_COMPLETED';

/** Overall verdict of a run or a test case (`ResultConstant` on the server). */
export type ResultValue =
  | 'SUCCESS'
  | 'FAILURE'
  | 'ABORTED'
  | 'NOT_EXECUTED'
  | 'QUEUED'
  | 'STOPPED'
  | 'SKIPPED'
  | 'IN_PROGRESS';

/** `GET /test_plans/build_upload_url` */
export interface UploadPair {
  key: string;
  putUrl: string;
}

/** `GET /test_plans/{id}/execution` */
export interface TriggerResponse {
  id: number;
  url?: string;
}

/** `GET /test_plan_results/{id}/results` (`TestPlanCIResultsApi`) */
export interface RunResults {
  status: string;
  result: string;
  /** Sum of the test case durations (ms); larger than the wall-clock when cases run in parallel. */
  duration?: number | null;
  /** Run start and end as the server reports them (ISO-8601). */
  startTime?: string | null;
  endTime?: string | null;
  /** Wall-clock run time (ms): `endTime - startTime`. Undefined when either is missing. */
  wallClockMs?: number;
  totalCount: number;
  passedCount: number;
  failedCount: number;
  abortedCount: number;
  stoppedCount: number;
  notExecutedCount: number;
  reportFileUrl?: string | null;
  /** The run after auto-fix: only from a server that answers `include=autoFix`, and only when asked. */
  autoFix?: AutoFixResults;
}

/**
 * `autoFix` on `GET /test_plan_results/{id}/results?include=autoFix`: the run counted by each test case's
 * latest result, as ContextQA's "after auto-fix" view counts it. The run's own counts never change.
 */
export interface AutoFixResults {
  /** `OFF`, `RUNNING` or `DONE` (see `AUTO_FIX_RUNNING`, `AUTO_FIX_OFF`). */
  status: string;
  /** The result after auto-fix, by the rule the run's own result follows. */
  result: string;
  totalCount: number;
  passedCount: number;
  failedCount: number;
  abortedCount: number;
  stoppedCount: number;
  notExecutedCount: number;
  /** Auto-fix re-runs with no result yet. */
  queuedCount: number;
  /** Test cases auto-fix fixed: a re-run of the fixed test case passed. */
  fixedCount: number;
  /** One entry per test case that failed in the run. */
  failedTestCases: AutoFixTestCase[];
  /** Auto-fix was still working when the timeout ran out: this is where it stood. */
  timedOut?: boolean;
}

/** One test case that failed in the run, and where it stands after auto-fix. */
export interface AutoFixTestCase {
  /** The failed result in the run: a `TestCaseOutcome.id`. */
  testCaseResultId: number;
  testCaseId?: number;
  /** Its latest result: the last auto-fix re-run, or the failure itself. */
  latestTestCaseResultId?: number;
  /** That latest result's outcome; undefined while the re-run executes. */
  result?: string;
  /** `DONE`, `NOT_FIXABLE`, `ATTEMPTS_EXHAUSTED`, or a phase still in progress. */
  phase: string;
  /** Why auto-fix did not fix it, when known, e.g. `NO_FIX_PROPOSED`. */
  notFixableReason?: string;
}

/** What auto-fix did for one failed test case, as the reports show it. */
export interface AutoFixOutcome {
  phase: string;
  /** Auto-fix fixed the test case and its re-run passed. */
  passedOnRerun: boolean;
  /** The re-run's result in ContextQA, when there is one. */
  rerunResultUrl?: string;
  notFixableReason?: string;
}

/** One row of the run report, reduced to what a CI test tab can show. */
export interface TestCaseOutcome {
  id: number;
  name: string;
  suite: string;
  result: string;
  durationMs: number;
  message: string;
  traceViewerUrl?: string;
  /** This test case's result page in ContextQA, when the run's own link shows where ContextQA is. */
  resultUrl?: string;
  /** Where it ran, as ContextQA's run page words it: `Web`, `Android` or `iOS`… */
  platform?: string;
  /** …and the browser (`Chrome`, `Safari`) or, on mobile, the device (`Pixel 9`). */
  device?: string;
  /** The step that failed, when the token may read step results. */
  failedStep?: FailedStep;
  /** The failed step's screenshot, saved next to the JUnit report. */
  screenshotPath?: string;
  /**
   * What auto-fix did, for a test case that failed in the run. With `auto-fix: gate`, a test case whose re-run
   * passed has `result` SUCCESS: it counts as passed, and this says it failed in the run itself.
   */
  autoFix?: AutoFixOutcome;
}

/**
 * The first failed step of a test case result: from the result row's `executedResult.failed_test_steps`
 * (current execution engine), else from `GET /test_step_results` (older runs).
 */
export interface FailedStep {
  /** The step result row, when the step came from `GET /test_step_results`. */
  stepResultId?: number;
  /** 1-based position of the step in the test case, when known. */
  stepIndex?: number;
  /** What the step does, as written in the test case. */
  step: string;
  message: string;
  expected?: string;
  /** Failure type, e.g. `ELEMENT_NOT_FOUND`. */
  type?: string;
  exception?: string;
  hasScreenshot: boolean;
}

/** Where a mobile build comes from. */
export type BuildSource =
  | { kind: 'file'; path: string }
  | { kind: 'url'; url: string };

export interface RunOptions {
  /** API base, e.g. `https://server.contextqa.com`. */
  apiUrl: string;
  token: string;
  planId: string;
  /** Overrides the plan's environment for this run only. */
  environment?: string;
  androidBuild?: BuildSource;
  iosBuild?: BuildSource;
  /** Trigger and return without waiting for a verdict. */
  wait: boolean;
  pollIntervalSeconds: number;
  timeoutSeconds: number;
  /** Save each failed step's screenshot into this directory (usually next to the JUnit report). */
  screenshotDir?: string;
  /** What to do about auto-fix after a failed run (`AutoFix`); `report` when unset. */
  autoFix?: AutoFix;
}

export interface RunSummary {
  runId: number;
  reportUrl?: string;
  /** Undefined when the caller did not wait. */
  results?: RunResults;
  /** Undefined when per-test details were not available for this credential. */
  testCases?: TestCaseOutcome[];
  passed: boolean;
}

/** Progress sink, implemented by each wrapper (console, GitHub log, ...). */
export interface Reporter {
  info(message: string): void;
  warn(message: string): void;
}
