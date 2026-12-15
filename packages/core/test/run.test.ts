import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { authHeaders } from '../src/auth.js';
import { AuthError, ConfigError, InfraError, RunTimeoutError } from '../src/errors.js';
import { runTestPlan } from '../src/run.js';
import type { RunOptions } from '../src/types.js';
import { FakeServer, fakeTime, json, recordingReporter, results, text } from './fake-server.js';

const API_TOKEN = 'token_acme.secret123';
const CI_TOKEN = 'b64-ci-token==';
const PUT_URL = 'https://uploads.example.com/acme/builds/x-app.apk?X-Amz-Signature=SECRET';

function options(overrides: Partial<RunOptions> = {}): RunOptions {
  return {
    apiUrl: 'https://api.example.com/',
    token: API_TOKEN,
    planId: '827',
    wait: true,
    pollIntervalSeconds: 15,
    timeoutSeconds: 3600,
    ...overrides,
  };
}

function testCaseRow(id: number, result: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id,
    testCaseId: id + 1000,
    result,
    duration: 1500,
    shortMessage: result === 'FAILURE' ? 'Element not found: #submit' : null,
    testCaseDetails: { name: `Case ${id}` },
    testSuite: { name: 'Checkout' },
    ...extra,
  };
}

describe('authHeaders', () => {
  it('sends an API token as a Bearer credential', () => {
    expect(authHeaders(API_TOKEN)).toEqual({ Authorization: `Bearer ${API_TOKEN}` });
  });

  it('sends a legacy CI token in the token header', () => {
    expect(authHeaders(CI_TOKEN)).toEqual({ token: CI_TOKEN });
  });
});

describe('runTestPlan', () => {
  it('triggers, polls to completion and collects per-test results', async () => {
    const server = new FakeServer()
      .on('GET', '/test_plans/827/execution', () => json({ id: 77, url: 'https://app.example.com/td/runs/77' }))
      .on(
        'GET',
        '/test_plan_results/77/results',
        () => json(results({ status: 'STATUS_IN_PROGRESS', result: 'IN_PROGRESS', passedCount: 1 })),
        () => json(results()),
      )
      .on('GET', '/test_case_results', () =>
        json({ content: [testCaseRow(1, 'SUCCESS'), testCaseRow(2, 'SUCCESS'), testCaseRow(3, 'SUCCESS', { isPrerequisite: true })], last: true }),
      );
    const time = fakeTime();
    const reporter = recordingReporter();

    const summary = await runTestPlan(options({ environment: '2' }), reporter, { fetch: server.fetch, ...time });

    expect(summary.passed).toBe(true);
    expect(summary.runId).toBe(77);
    expect(summary.reportUrl).toBe('https://app.example.com/td/runs/77');
    expect(summary.testCases?.map((t) => t.name)).toEqual(['Case 1', 'Case 2']);

    const trigger = server.calls('/test_plans/827/execution')[0]!;
    expect(trigger.url.origin).toBe('https://api.example.com');
    expect(trigger.url.searchParams.get('environment')).toBe('2');
    expect(trigger.url.searchParams.has('apk_build_url')).toBe(false);
    expect(trigger.headers.get('authorization')).toBe(`Bearer ${API_TOKEN}`);

    const listing = server.calls('/test_case_results')[0]!;
    expect(listing.url.searchParams.get('query')).toBe('testPlanResultId:77,iteration:null');
    expect(time.slept).toEqual([15_000, 15_000]);
  });

  it('returns a failed verdict without throwing', async () => {
    const server = new FakeServer()
      .on('GET', '/test_plans/827/execution', () => json({ id: 77 }))
      .on('GET', '/test_plan_results/77/results', () => json(results({ result: 'FAILURE', passedCount: 1, failedCount: 1 })))
      .on('GET', '/test_case_results', () => json({ content: [testCaseRow(1, 'SUCCESS'), testCaseRow(2, 'FAILURE')], last: true }));

    const summary = await runTestPlan(options(), recordingReporter(), { fetch: server.fetch, ...fakeTime() });

    expect(summary.passed).toBe(false);
    expect(summary.testCases?.[1]?.message).toBe('Element not found: #submit');
  });

  it('does not treat a stopped run with zero failures as a pass', async () => {
    const server = new FakeServer()
      .on('GET', '/test_plans/827/execution', () => json({ id: 77 }))
      .on('GET', '/test_plan_results/77/results', () => json(results({ result: 'STOPPED', passedCount: 0, stoppedCount: 2 })))
      .on('GET', '/test_case_results', () => json({ content: [], last: true }));

    const summary = await runTestPlan(options(), recordingReporter(), { fetch: server.fetch, ...fakeTime() });

    expect(summary.passed).toBe(false);
  });

  it.each([
    ['https://acme.contextqa.com/td/runs/77', 'https://acme.contextqa.com/run-result-view?testCaseId=1002&runResultId=2'],
    ['https://contextqa.example.com/ui/td/runs/77', 'https://contextqa.example.com/ui/run-result-view?testCaseId=1002&runResultId=2'],
  ])('links each test case to its result in the portal that %s points to', async (reportFileUrl, resultUrl) => {
    const server = new FakeServer()
      .on('GET', '/test_plans/827/execution', () => json({ id: 77 }))
      .on('GET', '/test_plan_results/77/results', () => json(results({ reportFileUrl })))
      .on('GET', '/test_case_results', () => json({ content: [testCaseRow(2, 'SUCCESS')], last: true }));

    const summary = await runTestPlan(options(), recordingReporter(), { fetch: server.fetch, ...fakeTime() });

    expect(summary.testCases?.[0]?.resultUrl).toBe(resultUrl);
  });

  it('falls back to the trigger link to find the portal', async () => {
    const server = new FakeServer()
      .on('GET', '/test_plans/827/execution', () => json({ id: 77, url: 'https://acme.contextqa.com/td/runs/77' }))
      .on('GET', '/test_plan_results/77/results', () => json(results({ reportFileUrl: null })))
      .on('GET', '/test_case_results', () => json({ content: [testCaseRow(2, 'SUCCESS')], last: true }));

    const summary = await runTestPlan(options(), recordingReporter(), { fetch: server.fetch, ...fakeTime() });

    expect(summary.testCases?.[0]?.resultUrl).toBe('https://acme.contextqa.com/run-result-view?testCaseId=1002&runResultId=2');
  });

  it.each([
    [{ isManualExecution: false }, 'https://app.example.com/run-result-view?testCaseId=1002&runResultId=2&isManualExecution=false'],
    [{ isManualExecution: true, oldScreen: true }, 'https://app.example.com/run-history-view?testCaseId=1002&runResultId=2&isManualExecution=true&oldScreen=true'],
    [{ testCaseId: null }, 'https://app.example.com/td/test_case_results/2'],
  ])('opens the result the way ContextQA does for a row with %j', async (extra, resultUrl) => {
    const server = new FakeServer()
      .on('GET', '/test_plans/827/execution', () => json({ id: 77, url: 'https://acme.contextqa.com/td/runs/77' }))
      .on('GET', '/test_plan_results/77/results', () => json(results()))
      .on('GET', '/test_case_results', () => json({ content: [testCaseRow(2, 'SUCCESS', extra)], last: true }));

    const summary = await runTestPlan(options(), recordingReporter(), { fetch: server.fetch, ...fakeTime() });

    expect(summary.testCases?.[0]?.resultUrl).toBe(resultUrl);
    expect(Object.keys(summary.testCases?.[0] ?? {})).not.toContain('testCaseId');
  });

  it.each([['https://reports.example.com/r/77'], ['javascript:x/td/runs/77'], [null]])('leaves test cases unlinked when the run link is %s', async (reportFileUrl) => {
    const server = new FakeServer()
      .on('GET', '/test_plans/827/execution', () => json({ id: 77 }))
      .on('GET', '/test_plan_results/77/results', () => json(results({ reportFileUrl })))
      .on('GET', '/test_case_results', () => json({ content: [testCaseRow(2, 'SUCCESS')], last: true }));

    const summary = await runTestPlan(options(), recordingReporter(), { fetch: server.fetch, ...fakeTime() });

    expect(summary.testCases?.[0]?.name).toBe('Case 2');
    expect(summary.testCases?.[0]?.resultUrl).toBeUndefined();
  });

  it('reads where each test case ran, worded as the ContextQA run page words it', async () => {
    const device = {
      title: 'Android smoke',
      browser: 'chromium',
      udid: 'R58N12345XY',
      capabilities: '[{"name":"app_url","value":"lt://APP10160521"}]',
      appUrl: 'https://storage.example.com/app.apk',
    };
    const server = new FakeServer()
      .on('GET', '/test_plans/827/execution', () => json({ id: 77 }))
      .on('GET', '/test_plan_results/77/results', () => json(results({ totalCount: 6 })))
      .on('GET', '/test_case_results', () =>
        json({
          content: [
            testCaseRow(1, 'SUCCESS', { platform: 'desktop', browser: 'webkit' }),
            testCaseRow(2, 'SUCCESS', { platform: 'android', browser: 'pixel_5' }),
            testCaseRow(3, 'SUCCESS', { platform: 'ios', browser: 'iPhone 15' }),
            testCaseRow(4, 'SUCCESS', { platform: 'desktop', browser: null, testDeviceResult: { testDevice: device } }),
            testCaseRow(5, 'SUCCESS', { browser: 'GOOGLECHROME' }),
            testCaseRow(6, 'SUCCESS'),
          ],
          last: true,
        }),
      );

    const summary = await runTestPlan(options(), recordingReporter(), { fetch: server.fetch, ...fakeTime() });

    expect(summary.testCases?.map((t) => [t.platform, t.device])).toEqual([
      ['Web', 'Safari'],
      ['Android', 'Pixel 5'],
      ['iOS', 'iPhone 15'],
      ['Web', 'Chromium'],
      ['Web', 'Chrome'],
      [undefined, undefined],
    ]);
    const json_ = JSON.stringify(summary);
    for (const secret of ['R58N12345XY', 'lt://APP10160521', 'storage.example.com', 'Android smoke']) expect(json_).not.toContain(secret);
  });

  it.each([
    [{ platform: 'desktop', browser: 'gecko' }, 'Web', 'Firefox'],
    [{ platform: 'desktop', browser: 'MicrosoftEdge' }, 'Web', 'Edge'],
    [{ platform: 'desktop', browser: 'opera_gx' }, 'Web', 'Opera gx'],
    [{ platform: 'android', browser: '  pixel_7  ' }, 'Android', 'Pixel 7'],
    [{ platform: 'ios', browser: 'iphone_15_pro' }, 'iOS', 'iPhone 15 pro'],
    [{ browser: 'galaxy_s7_edge' }, 'Android', 'Galaxy s7 edge'],
    [{ browser: 'iPad Air' }, 'iOS', 'iPad Air'],
    [{ platform: 'constructor', browser: 'chrome' }, 'Constructor', 'Chrome'],
    [{ platform: '__proto__', browser: 'chrome' }, '__proto__', 'Chrome'],
  ])('labels a test case that ran on %j as %s - %s', async (fields, platform, device) => {
    const server = new FakeServer()
      .on('GET', '/test_plans/827/execution', () => json({ id: 77 }))
      .on('GET', '/test_plan_results/77/results', () => json(results()))
      .on('GET', '/test_case_results', () => json({ content: [testCaseRow(1, 'SUCCESS', fields)], last: true }));

    const summary = await runTestPlan(options(), recordingReporter(), { fetch: server.fetch, ...fakeTime() });

    expect([summary.testCases?.[0]?.platform, summary.testCases?.[0]?.device]).toEqual([platform, device]);
  });

  it('pages through test case results', async () => {
    const server = new FakeServer()
      .on('GET', '/test_plans/827/execution', () => json({ id: 77 }))
      .on('GET', '/test_plan_results/77/results', () => json(results()))
      .on(
        'GET',
        '/test_case_results',
        () => json({ content: [testCaseRow(1, 'SUCCESS')], last: false }),
        () => json({ content: [testCaseRow(2, 'SUCCESS')], last: true }),
      );

    const summary = await runTestPlan(options(), recordingReporter(), { fetch: server.fetch, ...fakeTime() });

    expect(summary.testCases).toHaveLength(2);
    expect(server.calls('/test_case_results').map((r) => r.url.searchParams.get('page'))).toEqual(['0', '1']);
  });

  it('skips per-test results for a legacy CI token and sends it in the token header', async () => {
    const server = new FakeServer()
      .on('GET', '/test_plans/827/execution', () => json({ id: 77 }))
      .on('GET', '/test_plan_results/77/results', () => json(results()));
    const reporter = recordingReporter();

    const summary = await runTestPlan(options({ token: CI_TOKEN }), reporter, { fetch: server.fetch, ...fakeTime() });

    expect(summary.passed).toBe(true);
    expect(summary.testCases).toBeUndefined();
    expect(server.calls('/test_case_results')).toHaveLength(0);
    expect(server.requests[0]!.headers.get('token')).toBe(CI_TOKEN);
    expect(server.requests[0]!.headers.has('authorization')).toBe(false);
  });

  it('keeps the verdict when the token lacks TEST_CASE_RESULTS_READ', async () => {
    const server = new FakeServer()
      .on('GET', '/test_plans/827/execution', () => json({ id: 77 }))
      .on('GET', '/test_plan_results/77/results', () => json(results()))
      .on('GET', '/test_case_results', () => text('Token does not have required permission', 403));
    const reporter = recordingReporter();

    const summary = await runTestPlan(options(), reporter, { fetch: server.fetch, ...fakeTime() });

    expect(summary.passed).toBe(true);
    expect(summary.testCases).toBeUndefined();
    expect(reporter.lines.some((l) => l.includes('TEST_CASE_RESULTS_READ'))).toBe(true);
  });

  it('rides out poll failures until the run completes', async () => {
    const server = new FakeServer()
      .on('GET', '/test_plans/827/execution', () => json({ id: 77 }))
      .on(
        'GET',
        '/test_plan_results/77/results',
        () => text('bad gateway', 502),
        () => text('bad gateway', 502),
        () => text('bad gateway', 502),
        () => json(results()),
      )
      .on('GET', '/test_case_results', () => json({ content: [], last: true }));
    const reporter = recordingReporter();

    const summary = await runTestPlan(options(), reporter, { fetch: server.fetch, ...fakeTime() });

    expect(summary.passed).toBe(true);
    expect(reporter.lines.some((l) => l.startsWith('WARN Polling run 77 failed'))).toBe(true);
  });

  it('fails fast when the token is refused while polling', async () => {
    const server = new FakeServer()
      .on('GET', '/test_plans/827/execution', () => json({ id: 77 }))
      .on('GET', '/test_plan_results/77/results', () => text('Token is not found', 401));

    await expect(runTestPlan(options(), recordingReporter(), { fetch: server.fetch, ...fakeTime() })).rejects.toBeInstanceOf(
      AuthError,
    );
    expect(server.calls('/test_plan_results/77/results')).toHaveLength(1);
  });

  it('times out with the run link when the plan never completes', async () => {
    const server = new FakeServer()
      .on('GET', '/test_plans/827/execution', () => json({ id: 77, url: 'https://app.example.com/td/runs/77' }))
      .on('GET', '/test_plan_results/77/results', () => json(results({ status: 'STATUS_IN_PROGRESS', result: 'IN_PROGRESS' })));

    const error = await runTestPlan(options({ timeoutSeconds: 60 }), recordingReporter(), {
      fetch: server.fetch,
      ...fakeTime(),
    }).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(RunTimeoutError);
    expect((error as RunTimeoutError).reportUrl).toBe('https://app.example.com/td/runs/77');
  });

  it('does not retry the trigger on a server error, since that could start a second run', async () => {
    const server = new FakeServer().on('GET', '/test_plans/827/execution', () => text('boom', 500));

    await expect(runTestPlan(options(), recordingReporter(), { fetch: server.fetch, ...fakeTime() })).rejects.toBeInstanceOf(
      InfraError,
    );
    expect(server.calls('/test_plans/827/execution')).toHaveLength(1);
  });

  it('reports an unknown plan as a configuration error', async () => {
    const server = new FakeServer().on('GET', '/test_plans/827/execution', () => text('', 404));

    await expect(runTestPlan(options(), recordingReporter(), { fetch: server.fetch, ...fakeTime() })).rejects.toBeInstanceOf(
      ConfigError,
    );
  });

  it('returns right after triggering when not waiting', async () => {
    const server = new FakeServer().on('GET', '/test_plans/827/execution', () => json({ id: 77, url: 'u' }));

    const summary = await runTestPlan(options({ wait: false }), recordingReporter(), { fetch: server.fetch, ...fakeTime() });

    expect(summary).toEqual({ runId: 77, reportUrl: 'u', passed: true });
    expect(server.requests).toHaveLength(1);
  });

  it('uploads a local build and triggers with the object key, never logging the presigned URL', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'cqa-'));
    const apk = join(dir, 'app release.apk');
    await writeFile(apk, 'APK-BYTES');
    const server = new FakeServer()
      .on('GET', '/test_plans/build_upload_url', () => json({ key: 'acme/builds/x-app.apk', putUrl: PUT_URL }))
      .on('PUT', 'upload', () => new Response(null, { status: 200 }))
      .on('GET', '/test_plans/827/execution', () => json({ id: 77 }))
      .on('GET', '/test_plan_results/77/results', () => json(results()))
      .on('GET', '/test_case_results', () => json({ content: [], last: true }));
    const reporter = recordingReporter();

    await runTestPlan(
      options({ androidBuild: { kind: 'file', path: apk }, iosBuild: { kind: 'url', url: 'https://cdn.example.com/a.ipa?x=1&y=2' } }),
      reporter,
      { fetch: server.fetch, ...fakeTime() },
    );

    expect(server.calls('/test_plans/build_upload_url')[0]!.url.searchParams.get('file_name')).toBe('app release.apk');
    const put = server.requests.find((r) => r.method === 'PUT')!;
    expect(new TextDecoder().decode(put.body)).toBe('APK-BYTES');
    expect(put.headers.has('authorization')).toBe(false);
    const trigger = server.calls('/test_plans/827/execution')[0]!;
    expect(trigger.url.searchParams.get('apk_build_url')).toBe('acme/builds/x-app.apk');
    expect(trigger.url.searchParams.get('ipa_build_url')).toBe('https://cdn.example.com/a.ipa?x=1&y=2');
    expect(reporter.lines.join('\n')).not.toContain('SECRET');
  });

  it('keeps the presigned URL out of upload errors', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'cqa-'));
    const apk = join(dir, 'app.apk');
    await writeFile(apk, 'x');
    const server = new FakeServer()
      .on('GET', '/test_plans/build_upload_url', () => json({ key: 'k', putUrl: PUT_URL }))
      .on('PUT', 'upload', () => text('AccessDenied', 403));

    const error = await runTestPlan(options({ androidBuild: { kind: 'file', path: apk } }), recordingReporter(), {
      fetch: server.fetch,
      ...fakeTime(),
    }).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(InfraError);
    expect(String((error as Error).message)).not.toContain('SECRET');
  });

  it('rejects a missing build file before calling the server', async () => {
    const server = new FakeServer();

    await expect(
      runTestPlan(options({ androidBuild: { kind: 'file', path: '/nope/app.apk' } }), recordingReporter(), {
        fetch: server.fetch,
        ...fakeTime(),
      }),
    ).rejects.toThrow('no Android build at /nope/app.apk');
    expect(server.requests).toHaveLength(0);
  });

  it.each([
    [{ token: '' }, 'ContextQA token is missing'],
    [{ planId: '82 7' }, 'plan id must be a number'],
    [{ apiUrl: 'server.contextqa.com' }, 'API URL is not a valid URL'],
    [{ pollIntervalSeconds: 0 }, 'positive'],
  ])('validates options %o', async (override, message) => {
    await expect(runTestPlan(options(override), recordingReporter(), { fetch: new FakeServer().fetch })).rejects.toThrow(
      message,
    );
  });
});

describe('runTestPlan reports for CI (CON-6433)', () => {
  function server(caseRows: Record<string, unknown>[], extraResults: Record<string, unknown> = {}): FakeServer {
    return new FakeServer()
      .on('GET', '/test_plans/827/execution', () => json({ id: 77 }))
      .on('GET', '/test_plan_results/77/results', () => json(results(extraResults)))
      .on('GET', '/test_case_results', () => json({ content: caseRows, last: true }));
  }

  it("works out the run's wall-clock from its start and end", async () => {
    const fake = server([], { startTime: '2026-01-10T10:00:00.000+00:00', endTime: '2026-01-10T10:22:30.000+00:00', duration: 3_600_000 });

    const summary = await runTestPlan(options(), recordingReporter(), { fetch: fake.fetch, ...fakeTime() });

    expect(summary.results?.wallClockMs).toBe(1_350_000);
    expect(summary.results?.duration).toBe(3_600_000);
  });

  it('reads start and end sent as epoch millis too', async () => {
    const fake = server([], { startTime: 1_768_039_200_000, endTime: 1_768_040_550_000 });

    const summary = await runTestPlan(options(), recordingReporter(), { fetch: fake.fetch, ...fakeTime() });

    expect(summary.results?.wallClockMs).toBe(1_350_000);
  });

  it('leaves the wall-clock undefined without a start or an end', async () => {
    const fake = server([], { startTime: '2026-01-10T10:00:00Z', endTime: null });

    const summary = await runTestPlan(options(), recordingReporter(), { fetch: fake.fetch, ...fakeTime() });

    expect(summary.results?.wallClockMs).toBeUndefined();
  });

  it('reads start and end sent as epoch seconds', async () => {
    const fake = server([], { startTime: 1_768_039_200, endTime: 1_768_040_550 });

    const summary = await runTestPlan(options(), recordingReporter(), { fetch: fake.fetch, ...fakeTime() });

    expect(summary.results?.wallClockMs).toBe(1_350_000);
  });

  it('ignores a timestamp no date can hold instead of failing the run', async () => {
    const fake = server([], { startTime: 1_768_039_200_000_000_000, endTime: 1_768_040_550_000_000_000 });

    const summary = await runTestPlan(options(), recordingReporter(), { fetch: fake.fetch, ...fakeTime() });

    expect(summary.passed).toBe(true);
    expect(summary.results?.startTime).toBeUndefined();
    expect(summary.results?.wallClockMs).toBeUndefined();
  });

  it("names each test after the test case's current name, falling back to the saved one", async () => {
    const fake = server([
      testCaseRow(1, 'SUCCESS', { testCaseDetails: { name: 'Placeholder name' }, testCase: { name: 'TC-12 Checkout with saved card' } }),
      testCaseRow(2, 'SUCCESS', { testCaseDetails: { name: 'Saved name' }, testCase: null }),
      testCaseRow(3, 'SUCCESS', { testCaseDetails: null, testCase: null }),
    ]);

    const summary = await runTestPlan(options(), recordingReporter(), { fetch: fake.fetch, ...fakeTime() });

    expect(summary.testCases?.map((t) => t.name)).toEqual(['TC-12 Checkout with saved card', 'Saved name', 'Test case 1003']);
  });

  it('adds the failed step and saves its screenshot without sending the token to storage', async () => {
    const dir = join(await mkdtemp(join(tmpdir(), 'cqa-shots-')), 'contextqa-screenshots');
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);
    const fake = server([testCaseRow(1, 'SUCCESS'), testCaseRow(2, 'FAILURE')], { result: 'FAILURE' })
      .on('GET', '/test_step_results', () =>
        json({
          content: [
            { id: 500, result: 'SUCCESS', stepDetails: { action: 'Open login' } },
            { id: 501, result: 'FAILURE', message: 'Timed out after 30s', webDriverException: 'NoSuchElementException', screenshotName: '501.png', stepDetails: { action: 'Click on Submit' } },
            { id: 502, result: 'FAILURE', message: 'later', stepDetails: { action: 'Later step' } },
          ],
        }),
      )
      .on('GET', '/test_step_results/501', () => json({ id: 501, screenShotURL: 'https://storage.example.com/shots/501.png?X-Amz-Signature=SECRET' }))
      .on('GET', '/shots/501.png', () => new Response(png, { status: 200 }));
    const reporter = recordingReporter();

    const summary = await runTestPlan(options({ screenshotDir: dir }), reporter, { fetch: fake.fetch, ...fakeTime() });

    expect(summary.passed).toBe(false);
    const failed = summary.testCases?.find((t) => t.id === 2);
    expect(failed?.failedStep).toEqual({
      stepResultId: 501,
      step: 'Click on Submit',
      message: 'Timed out after 30s',
      exception: 'NoSuchElementException',
      hasScreenshot: true,
    });
    expect(failed?.screenshotPath).toBe(join(dir, '2.png'));
    expect(new Uint8Array(await readFile(join(dir, '2.png')))).toEqual(png);
    expect(summary.testCases?.find((t) => t.id === 1)?.failedStep).toBeUndefined();

    const listing = fake.calls('/test_step_results')[0]!;
    expect(listing.url.searchParams.get('query')).toBe('testCaseResultId:2');
    const download = fake.calls('/shots/501.png')[0]!;
    expect(download.headers.get('authorization')).toBeNull();
    expect(reporter.lines.join('\n')).not.toContain('SECRET');
  });

  it('keeps the short message when the token may not read step results', async () => {
    const fake = server([testCaseRow(2, 'FAILURE'), testCaseRow(3, 'FAILURE')], { result: 'FAILURE' }).on(
      'GET',
      '/test_step_results',
      () => text('Forbidden', 403),
    );
    const reporter = recordingReporter();

    const summary = await runTestPlan(options({ screenshotDir: '/tmp/never' }), reporter, { fetch: fake.fetch, ...fakeTime() });

    expect(summary.passed).toBe(false);
    expect(summary.testCases?.every((t) => t.failedStep === undefined && t.screenshotPath === undefined)).toBe(true);
    expect(summary.testCases?.[0]?.message).toBe('Element not found: #submit');
    expect(fake.calls('/test_step_results')).toHaveLength(1);
    expect(reporter.lines).toContain('WARN Step results skipped: the token lacks the TEST_STEP_RESULTS_READ permission.');
  });

  it('adds the failed step but downloads nothing when no screenshot folder is given', async () => {
    const fake = server([testCaseRow(2, 'FAILURE')], { result: 'FAILURE' }).on('GET', '/test_step_results', () =>
      json({ content: [{ id: 501, result: 'FAILURE', message: 'Timed out', screenshotName: '501.png', stepDetails: { action: 'Click' } }] }),
    );

    const summary = await runTestPlan(options(), recordingReporter(), { fetch: fake.fetch, ...fakeTime() });

    expect(summary.testCases?.[0]?.failedStep?.step).toBe('Click');
    expect(summary.testCases?.[0]?.screenshotPath).toBeUndefined();
    expect(fake.calls('/test_step_results/501')).toHaveLength(0);
  });

  it('still reports the step when its screenshot cannot be fetched', async () => {
    const dir = join(await mkdtemp(join(tmpdir(), 'cqa-shots-')), 'contextqa-screenshots');
    const fake = server([testCaseRow(2, 'FAILURE')], { result: 'FAILURE' })
      .on('GET', '/test_step_results', () =>
        json({ content: [{ id: 501, result: 'FAILURE', message: 'Timed out', screenshotName: '501.png', stepDetails: { action: 'Click' } }] }),
      )
      .on('GET', '/test_step_results/501', () => json({ id: 501, screenShotURL: 'https://storage.example.com/shots/501.png?sig=SECRET' }))
      .on('GET', '/shots/501.png', () => text('expired', 403));
    const reporter = recordingReporter();

    const summary = await runTestPlan(options({ screenshotDir: dir }), reporter, { fetch: fake.fetch, ...fakeTime() });

    expect(summary.testCases?.[0]?.failedStep?.step).toBe('Click');
    expect(summary.testCases?.[0]?.screenshotPath).toBeUndefined();
    expect(reporter.lines.some((l) => l.startsWith('WARN Screenshot for test case result 2 not saved'))).toBe(true);
    expect(reporter.lines.join('\n')).not.toContain('SECRET');
  });

  /** A failed result row as the current execution engine writes it (shape from a real run, values made up). */
  function engineFailedRow(id: number, extra: Record<string, unknown> = {}): Record<string, unknown> {
    return testCaseRow(id, 'FAILURE', {
      shortMessage: null,
      message: '',
      executedResult: {
        failed_test_steps: [
          {
            humanReadableText: 'Click on Pay',
            reason: 'The Pay button is not on the screen',
            actual_result: 'The Pay button is not on the screen',
            expected_result: 'The order is paid',
            failed_step_index: '3',
            type: 'ELEMENT_NOT_FOUND',
            stepScreenshotUrl: null,
          },
        ],
        cqa_failureContext: { error: { outputMessage: 'context message' }, failure_classification: { category: 'element_not_found' } },
      },
      ...extra,
    });
  }

  it("reads the failed step from the result row itself, with no extra call and no extra permission", async () => {
    const fake = server([engineFailedRow(2)], { result: 'FAILURE' });

    const summary = await runTestPlan(options(), recordingReporter(), { fetch: fake.fetch, ...fakeTime() });

    expect(summary.testCases?.[0]?.failedStep).toEqual({
      stepIndex: 3,
      step: 'Click on Pay',
      message: 'The Pay button is not on the screen',
      expected: 'The order is paid',
      type: 'ELEMENT_NOT_FOUND',
      hasScreenshot: false,
    });
    expect(fake.calls('/test_step_results')).toHaveLength(0);
  });

  it('reads executedResult sent as a JSON string, and falls back to the failure context message', async () => {
    const executedResult = JSON.stringify({ failed_test_steps: [], cqa_failureContext: { error: { outputMessage: 'context message' } } });
    const fake = server([testCaseRow(2, 'FAILURE', { shortMessage: null, executedResult })], { result: 'FAILURE' });

    const summary = await runTestPlan(options(), recordingReporter(), { fetch: fake.fetch, ...fakeTime() });

    expect(summary.testCases?.[0]?.failedStep?.message).toBe('context message');
  });

  it("downloads the screenshot the result row links, keeping the signed URL out of the summary", async () => {
    const dir = join(await mkdtemp(join(tmpdir(), 'cqa-shots-')), 'contextqa-screenshots');
    const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 1]);
    const row = engineFailedRow(2);
    (row['executedResult'] as { failed_test_steps: Record<string, unknown>[] }).failed_test_steps[0]!['stepScreenshotUrl'] =
      'https://storage.example.com/shots/2.jpg?X-Amz-Signature=SECRET';
    const fake = server([row], { result: 'FAILURE' }).on('GET', '/shots/2.jpg', () => new Response(jpeg, { status: 200 }));
    const reporter = recordingReporter();

    const summary = await runTestPlan(options({ screenshotDir: dir }), reporter, { fetch: fake.fetch, ...fakeTime() });

    expect(summary.testCases?.[0]?.screenshotPath).toBe(join(dir, '2.jpg'));
    expect(new Uint8Array(await readFile(join(dir, '2.jpg')))).toEqual(jpeg);
    expect(fake.calls('/test_step_results')).toHaveLength(0);
    expect(fake.calls('/shots/2.jpg')[0]!.headers.get('authorization')).toBeNull();
    expect(JSON.stringify(summary)).not.toContain('SECRET');
    expect(reporter.lines.join('\n')).not.toContain('SECRET');
  });

  it("takes the screenshot from the step row's ready URL when the result row links none", async () => {
    const dir = join(await mkdtemp(join(tmpdir(), 'cqa-shots-')), 'contextqa-screenshots');
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 2]);
    const fake = server([engineFailedRow(2)], { result: 'FAILURE' })
      .on('GET', '/test_step_results', () =>
        json({
          content: [
            {
              id: 801,
              result: 'FAILURE',
              stepDetails: {},
              message: null,
              screenshotName: 'https://storage.example.com/shots/801.png?sig=SECRET',
              screenshots: { before: 'https://storage.example.com/shots/801-before.png?sig=SECRET' },
            },
          ],
        }),
      )
      .on('GET', '/shots/801.png', () => new Response(png, { status: 200 }));

    const summary = await runTestPlan(options({ screenshotDir: dir }), recordingReporter(), { fetch: fake.fetch, ...fakeTime() });

    expect(summary.testCases?.[0]?.failedStep?.step).toBe('Click on Pay');
    expect(summary.testCases?.[0]?.failedStep?.hasScreenshot).toBe(true);
    expect(summary.testCases?.[0]?.screenshotPath).toBe(join(dir, '2.png'));
    expect(fake.calls('/test_step_results/801')).toHaveLength(0);
    expect(JSON.stringify(summary)).not.toContain('SECRET');
  });

  it("reads an older run's error from the step's log when its message is empty", async () => {
    const fake = server([testCaseRow(2, 'FAILURE', { shortMessage: null })], { result: 'FAILURE' }).on('GET', '/test_step_results', () =>
      json({
        content: [
          {
            id: 801,
            result: 'FAILURE',
            stepDetails: {},
            logsList: {
              logs: [
                { uiType: 'AI_AGENT_ACTION', status: 'passed', text: 'Opened the app' },
                { uiType: 'STOP', status: 'failed', text: 'None', value: 'The screen shows another app' },
                { uiType: 'DONE', status: 'passed', text: 'None' },
              ],
            },
          },
        ],
      }),
    );

    const summary = await runTestPlan(options(), recordingReporter(), { fetch: fake.fetch, ...fakeTime() });

    expect(summary.testCases?.[0]?.failedStep?.message).toBe('The screen shows another app');
  });

  it('keeps asking for step results after one failed read, and warns once', async () => {
    const fake = server([testCaseRow(2, 'FAILURE'), testCaseRow(3, 'FAILURE')], { result: 'FAILURE' }).on(
      'GET',
      '/test_step_results',
      () => text('down', 503),
      () => text('down', 503),
      () => text('down', 503),
      () => json({ content: [{ id: 601, result: 'FAILURE', message: 'Timed out', stepDetails: { action: 'Click' } }] }),
    );
    const reporter = recordingReporter();

    const summary = await runTestPlan(options(), reporter, { fetch: fake.fetch, ...fakeTime() });

    expect(summary.testCases?.find((t) => t.id === 2)?.failedStep).toBeUndefined();
    expect(summary.testCases?.find((t) => t.id === 3)?.failedStep?.step).toBe('Click');
    expect(reporter.lines.filter((l) => l.startsWith('WARN Step results unavailable'))).toHaveLength(1);
  });

  it('stops asking for step results after repeated failures', async () => {
    const rows = [2, 3, 4, 5, 6].map((id) => testCaseRow(id, 'FAILURE'));
    const fake = server(rows, { result: 'FAILURE' }).on('GET', '/test_step_results', () => text('down', 503));
    const reporter = recordingReporter();

    const summary = await runTestPlan(options(), reporter, { fetch: fake.fetch, ...fakeTime() });

    expect(summary.passed).toBe(false);
    // Three test cases, three attempts each; the last two are never asked about.
    expect(fake.calls('/test_step_results')).toHaveLength(9);
    expect(reporter.lines.filter((l) => l.startsWith('WARN'))).toHaveLength(1);
  });

  it('only notes, without warning, that screenshots need the optional permission when the row has the failed step', async () => {
    const fake = server([engineFailedRow(2)], { result: 'FAILURE' }).on('GET', '/test_step_results', () => text('Forbidden', 403));
    const reporter = recordingReporter();

    const summary = await runTestPlan(options({ screenshotDir: '/tmp/never' }), reporter, { fetch: fake.fetch, ...fakeTime() });

    expect(summary.testCases?.[0]?.failedStep?.step).toBe('Click on Pay');
    expect(reporter.lines).toContain('Failed-step screenshots skipped: the token lacks the TEST_STEP_RESULTS_READ permission.');
    expect(reporter.lines.some((l) => l.startsWith('WARN'))).toBe(false);
  });

  it('refuses a screenshot larger than 10 MB', async () => {
    const dir = join(await mkdtemp(join(tmpdir(), 'cqa-shots-')), 'contextqa-screenshots');
    const signed = 'https://storage.example.com/shots/big.png?sig=SECRET';
    const fake = server([engineFailedRow(2, { executedResult: { failed_test_steps: [{ humanReadableText: 'Click', reason: 'x', stepScreenshotUrl: signed }] } })], {
      result: 'FAILURE',
    }).on('GET', '/shots/big.png', () => new Response(new Uint8Array([0x89]), { status: 200, headers: { 'Content-Length': String(11 * 1024 * 1024) } }));
    const reporter = recordingReporter();

    const summary = await runTestPlan(options({ screenshotDir: dir }), reporter, { fetch: fake.fetch, ...fakeTime() });

    expect(summary.testCases?.[0]?.screenshotPath).toBeUndefined();
    expect(reporter.lines).toContain('WARN Screenshot for test case result 2 not saved: screenshot download: larger than 10 MB');
  });

  it('never quotes the signed URL when the download fails at the network level', async () => {
    const dir = join(await mkdtemp(join(tmpdir(), 'cqa-shots-')), 'contextqa-screenshots');
    const signed = 'https://storage.example.com/shots/net.png?sig=SECRET';
    const fake = server([engineFailedRow(2, { executedResult: { failed_test_steps: [{ humanReadableText: 'Click', reason: 'x', stepScreenshotUrl: signed }] } })], {
      result: 'FAILURE',
    }).on('GET', '/shots/net.png', () => {
      throw new TypeError(`Failed to fetch ${signed}`);
    });
    const reporter = recordingReporter();

    const summary = await runTestPlan(options({ screenshotDir: dir }), reporter, { fetch: fake.fetch, ...fakeTime() });

    expect(summary.testCases?.[0]?.screenshotPath).toBeUndefined();
    expect(reporter.lines).toContain('WARN Screenshot for test case result 2 not saved: screenshot download: network error');
    expect(reporter.lines.join('\n')).not.toContain('SECRET');
  });

  it('writes the attachment path relative to the working directory when the report is inside it', async () => {
    const root = await mkdtemp(join(process.cwd(), '.cqa-shots-'));
    try {
      const dir = join(root, 'contextqa-screenshots');
      const signed = 'https://storage.example.com/shots/rel.png?sig=SECRET';
      const fake = server([engineFailedRow(2, { executedResult: { failed_test_steps: [{ humanReadableText: 'Click', reason: 'x', stepScreenshotUrl: signed }] } })], {
        result: 'FAILURE',
      }).on('GET', '/shots/rel.png', () => new Response(new Uint8Array([0xff, 0xd8, 1]), { status: 200 }));

      const summary = await runTestPlan(options({ screenshotDir: dir }), recordingReporter(), { fetch: fake.fetch, ...fakeTime() });

      const saved = summary.testCases?.[0]?.screenshotPath;
      expect(saved).toBe(join(root.slice(process.cwd().length + 1), 'contextqa-screenshots', '2.jpg'));
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('makes no step-result calls for a passing run', async () => {
    const fake = server([testCaseRow(1, 'SUCCESS')]);

    await runTestPlan(options({ screenshotDir: '/tmp/never' }), recordingReporter(), { fetch: fake.fetch, ...fakeTime() });

    expect(fake.calls('/test_step_results')).toHaveLength(0);
  });
});

describe('runTestPlan after auto-fix (CON-7376)', () => {
  const failedRun = results({ result: 'FAILURE', totalCount: 3, passedCount: 0, failedCount: 3 });
  const failedCases = { content: [testCaseRow(1, 'FAILURE'), testCaseRow(2, 'FAILURE'), testCaseRow(3, 'FAILURE')], last: true };

  /** Run 74847 on QA, by shape: case 1 had no fix proposed, auto-fix fixed 2 (re-run 12) and, once done, 3 (re-run 13). */
  function autoFix(status: string, overrides: Record<string, unknown> = {}): Record<string, unknown> {
    const done = status !== 'RUNNING';
    return {
      status,
      result: 'FAILURE',
      totalCount: 3,
      passedCount: done ? 2 : 1,
      failedCount: done ? 1 : 2,
      fixedCount: done ? 2 : 1,
      failedTestCases: [
        { testCaseResultId: 1, testCaseId: 1001, latestTestCaseResultId: 1, result: 'FAILURE', phase: 'NOT_FIXABLE', notFixableReason: 'NO_FIX_PROPOSED' },
        { testCaseResultId: 2, testCaseId: 1002, latestTestCaseResultId: 12, result: 'SUCCESS', phase: 'DONE' },
        done
          ? { testCaseResultId: 3, testCaseId: 1003, latestTestCaseResultId: 13, result: 'SUCCESS', phase: 'DONE' }
          : { testCaseResultId: 3, testCaseId: 1003, latestTestCaseResultId: 3, result: 'FAILURE', phase: 'SANDBOX_RUNNING' },
      ],
      ...overrides,
    };
  }

  function server(...afterTheRun: (() => Response)[]): FakeServer {
    return new FakeServer()
      .on('GET', '/test_plans/827/execution', () => json({ id: 77, url: 'https://app.example.com/td/runs/77' }))
      .on('GET', '/test_plan_results/77/results', () => json(failedRun), ...afterTheRun)
      .on('GET', '/test_case_results', () => json(failedCases))
      .on('GET', '/test_step_results', () => json({ content: [] }));
  }

  function autoFixCalls(fake: FakeServer): number {
    return fake.calls('/test_plan_results/77/results').filter((call) => call.url.searchParams.get('include') === 'autoFix').length;
  }

  it('report (the default): waits until auto-fix is done, shows what it fixed, and keeps the run\'s own verdict', async () => {
    const fake = server(() => json({ ...failedRun, autoFix: autoFix('RUNNING') }), () => json({ ...failedRun, autoFix: autoFix('DONE') }));
    const time = fakeTime();
    const reporter = recordingReporter();

    const summary = await runTestPlan(options(), reporter, { fetch: fake.fetch, ...time });

    expect(autoFixCalls(fake)).toBe(2);
    expect(summary.passed).toBe(false);
    expect(summary.results?.result).toBe('FAILURE');
    expect(summary.results?.autoFix).toMatchObject({ status: 'DONE', passedCount: 2, failedCount: 1, fixedCount: 2 });
    expect(summary.testCases?.map((t) => [t.id, t.result, t.autoFix?.phase, t.autoFix?.passedOnRerun])).toEqual([
      [1, 'FAILURE', 'NOT_FIXABLE', false],
      [2, 'FAILURE', 'DONE', true],
      [3, 'FAILURE', 'DONE', true],
    ]);
    expect(summary.testCases?.[0]?.autoFix?.notFixableReason).toBe('NO_FIX_PROPOSED');
    expect(summary.testCases?.[1]?.autoFix?.rerunResultUrl).toBe('https://app.example.com/run-result-view?runResultId=12&testCaseId=1002');
    expect(summary.testCases?.[0]?.autoFix?.rerunResultUrl).toBeUndefined();
    expect(reporter.lines).toContain('Auto-fix: 1 of 3 failed test cases still in progress | fixed 1 | after auto-fix 1/3 passed');
    expect(reporter.lines).toContain('Auto-fix: done | fixed 2 | after auto-fix 2/3 passed');
  });

  it('gate: passes or fails on the result after auto-fix, and a test case whose re-run passed counts as passed', async () => {
    const allFixed = autoFix('DONE', {
      result: 'SUCCESS',
      passedCount: 3,
      failedCount: 0,
      fixedCount: 3,
      failedTestCases: [1, 2, 3].map((id) => ({ testCaseResultId: id, testCaseId: 1000 + id, latestTestCaseResultId: 10 + id, result: 'SUCCESS', phase: 'DONE' })),
    });

    const fixed = await runTestPlan(options({ autoFix: 'gate' }), recordingReporter(), {
      fetch: server(() => json({ ...failedRun, autoFix: allFixed })).fetch,
      ...fakeTime(),
    });
    const notAllFixed = await runTestPlan(options({ autoFix: 'gate' }), recordingReporter(), {
      fetch: server(() => json({ ...failedRun, autoFix: autoFix('DONE') })).fetch,
      ...fakeTime(),
    });

    expect(fixed.passed).toBe(true);
    expect(fixed.testCases?.map((t) => t.result)).toEqual(['SUCCESS', 'SUCCESS', 'SUCCESS']);
    expect(fixed.testCases?.every((t) => t.autoFix?.passedOnRerun)).toBe(true);
    expect(notAllFixed.passed).toBe(false);
    expect(notAllFixed.testCases?.map((t) => t.result)).toEqual(['FAILURE', 'SUCCESS', 'SUCCESS']);
  });

  it('gate: keeps the run\'s own verdict when auto-fix was still running at the timeout', async () => {
    const fake = server(() => json({ ...failedRun, autoFix: autoFix('RUNNING', { result: 'SUCCESS' }) }));
    const reporter = recordingReporter();

    const summary = await runTestPlan(options({ autoFix: 'gate', timeoutSeconds: 60 }), reporter, { fetch: fake.fetch, ...fakeTime() });

    expect(summary.passed).toBe(false);
    expect(summary.results?.autoFix?.timedOut).toBe(true);
    expect(reporter.lines).toContain('WARN Auto-fix was still running when the 60s timeout ran out; reporting where it stood');
  });

  it('off: never asks for auto-fix', async () => {
    const fake = server(() => json({ ...failedRun, autoFix: autoFix('DONE') }));

    const summary = await runTestPlan(options({ autoFix: 'off' }), recordingReporter(), { fetch: fake.fetch, ...fakeTime() });

    expect(autoFixCalls(fake)).toBe(0);
    expect(summary.results?.autoFix).toBeUndefined();
    expect(summary.testCases?.every((t) => t.autoFix === undefined)).toBe(true);
  });

  it('a passing run never waits for auto-fix', async () => {
    const fake = new FakeServer()
      .on('GET', '/test_plans/827/execution', () => json({ id: 77 }))
      .on('GET', '/test_plan_results/77/results', () => json(results()))
      .on('GET', '/test_case_results', () => json({ content: [testCaseRow(1, 'SUCCESS')], last: true }));

    const summary = await runTestPlan(options({ autoFix: 'gate' }), recordingReporter(), { fetch: fake.fetch, ...fakeTime() });

    expect(summary.passed).toBe(true);
    expect(autoFixCalls(fake)).toBe(0);
  });

  it.each([
    ['answers without the block (a server before CON-7376)', () => json(failedRun)],
    ['refuses the include with a 400', () => text('{"error":"Unknown include [autoFix]"}', 400)],
    ['says auto-fix is off for the run', () => json({ ...failedRun, autoFix: autoFix('OFF') })],
  ])('reports the run as it ended when the server %s', async (_, answer) => {
    const fake = server(answer);

    const summary = await runTestPlan(options({ autoFix: 'gate' }), recordingReporter(), { fetch: fake.fetch, ...fakeTime() });

    expect(autoFixCalls(fake)).toBe(1);
    expect(summary.passed).toBe(false);
    expect(summary.testCases?.map((t) => t.result)).toEqual(['FAILURE', 'FAILURE', 'FAILURE']);
  });
});
