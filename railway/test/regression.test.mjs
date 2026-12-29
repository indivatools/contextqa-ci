import assert from 'node:assert/strict';
import { once } from 'node:events';
import test from 'node:test';
import { createAgent, loadConfig } from '../src/server.mjs';
import { runRegression } from '../ci/run.mjs';

const token = 'exampleAgentTokenForTestsOnly_123456789';
const env = {
  QA_AGENT_TOKEN: token,
  CONTEXTQA_API_TOKEN: 'token_test_only',
  CONTEXTQA_PLAN_ID: '42',
  CONTEXTQA_ENVIRONMENT: '7',
  CONTEXTQA_API_URL: 'https://contextqa.example',
};

async function startAgent(t, responses) {
  const calls = [];
  const service = createAgent(loadConfig(env), async (url, init) => {
    calls.push({ url: url.href, method: init.method ?? 'GET', headers: init.headers });
    const next = responses.shift();
    assert.ok(next, 'Unexpected upstream request');
    return next;
  });
  service.listen(0, '127.0.0.1');
  await once(service, 'listening');
  t.after(() => new Promise(resolve => service.close(resolve)));
  const baseUrl = `http://127.0.0.1:${service.address().port}`;
  const run = (options = {}) => runRegression({
    baseUrl, token, timeout: 2, pollMs: 5, allowHttp: true, ...options,
  });
  return { baseUrl, run, calls };
}

const start = () => Response.json({ id: 123, url: 'https://portal.example/runs/123' });

test('passes only after the completion flag and returns run evidence', async t => {
  const { run, calls } = await startAgent(t, [
    start(),
    Response.json({ status: 'STATUS_IN_PROGRESS', result: 'SUCCESS' }),
    Response.json({ status: 'STATUS_COMPLETED', result: 'SUCCESS', passedCount: 1, totalCount: 1 }),
  ]);
  assert.deepEqual(await run(), {
    runId: '123', evidenceUrl: 'https://portal.example/runs/123', status: 'passed',
    providerResult: 'SUCCESS', failedCount: undefined,
  });
  assert.equal(calls.length, 3);
  assert.equal(calls[0].url, 'https://contextqa.example/test_plans/42/execution?environment=7');
  assert.equal(calls[0].headers.authorization, 'Bearer token_test_only');
  assert.equal(calls[1].url, 'https://contextqa.example/test_plan_results/123/results');
});

test('reports failed regression with evidence after a transient poll failure', async t => {
  const { run, calls } = await startAgent(t, [
    start(), new Response(null, { status: 429 }), Response.json({ status: 'STATUS_COMPLETED', result: 'FAILURE' }),
  ]);
  assert.equal((await run()).status, 'failed');
  assert.equal(calls.filter(call => call.url.includes('/execution')).length, 1);
  assert.equal(calls.length, 3);
});

test('never retries starting a plan after an ambiguous upstream failure', async t => {
  const { run, calls } = await startAgent(t, [new Response(null, { status: 503 })]);
  assert.equal((await run()).status, 'error');
  assert.equal(calls.length, 1);
});

test('rejects unknown final results and unauthorized triggers', async t => {
  const { run, calls, baseUrl } = await startAgent(t, [
    start(), Response.json({ status: 'STATUS_COMPLETED', result: 'UNKNOWN' }),
  ]);
  assert.equal((await fetch(`${baseUrl}/health`)).status, 200);
  assert.equal((await fetch(`${baseUrl}/v1/runs`, { method: 'POST' })).status, 401);
  assert.equal(calls.length, 0);
  assert.equal((await run()).status, 'error');
});

test('reports timeout for a pending run', async t => {
  const { run } = await startAgent(t, [start(), Response.json({ status: 'STATUS_IN_PROGRESS', result: 'QUEUED' })]);
  const result = await run({ timeout: 1, pollMs: 1000 });
  assert.equal(result.status, 'timed out');
  assert.equal(result.runId, '123');
});

test('rejects success with no executed tests', async t => {
  const { run } = await startAgent(t, [
    start(), Response.json({ status: 'STATUS_COMPLETED', result: 'SUCCESS', passedCount: 0, totalCount: 0 }),
  ]);
  assert.equal((await run()).status, 'failed');
});

test('rejects a result that identifies a different test plan', async t => {
  const { run } = await startAgent(t, [
    start(),
    Response.json({
      testPlanId: 99, status: 'STATUS_COMPLETED', result: 'SUCCESS', passedCount: 1, totalCount: 1,
    }),
  ]);
  assert.equal((await run()).status, 'error');
});
