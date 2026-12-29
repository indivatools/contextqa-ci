import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createAgent, loadConfig } from '../../railway/src/server.mjs';
import { runRegression } from '../../railway/ci/run.mjs';

const scenario = process.argv[2] ?? 'pass';
const expected = new Map([
  ['pass', 'passed'],
  ['fail', 'failed'],
  ['empty', 'failed'],
  ['timeout', 'timed out'],
]);

if (scenario !== 'all' && !expected.has(scenario)) {
  console.error('Usage: node docs/devrel/release-gate.mjs [pass|fail|empty|timeout|all]');
  process.exitCode = 2;
} else {
  console.log('Simulation only. No ContextQA account, Railway project, or external network is used.');
  for (const name of scenario === 'all' ? expected.keys() : [scenario]) {
    const { status, runId } = await simulate(name);
    assert.equal(runId, '101');
    assert.equal(status, expected.get(name));
    console.log(`${name}: ${status} (synthetic run ${runId})`);
    if (scenario !== 'all' && status !== 'passed') process.exitCode = 1;
  }
}

async function simulate(name) {
  // These are public fixture values. No environment variables or real credentials are read.
  const agentToken = 'synthetic-release-lab-agent-token';
  const config = loadConfig({
    QA_AGENT_TOKEN: agentToken,
    CONTEXTQA_API_TOKEN: 'token_synthetic_fixture_only',
    CONTEXTQA_PLAN_ID: '10',
    CONTEXTQA_API_URL: 'https://fixture.invalid',
  });
  const pending = { status: 'STATUS_RUNNING' };
  const terminal = {
    pass: { status: 'STATUS_COMPLETED', result: 'SUCCESS', totalCount: 3, passedCount: 3 },
    fail: { status: 'STATUS_COMPLETED', result: 'FAILURE', totalCount: 3, passedCount: 2 },
    empty: { status: 'STATUS_COMPLETED', result: 'SUCCESS', totalCount: 0, passedCount: 0 },
  };
  let polls = 0;
  const server = createAgent(config, async url => {
    assert.equal(url.origin, 'https://fixture.invalid');
    if (url.pathname === '/test_plans/10/execution') return Response.json({ id: 101 });
    assert.equal(url.pathname, '/test_plan_results/101/results');
    polls += 1;
    return Response.json(name === 'timeout' || polls === 1 ? pending : terminal[name]);
  });
  try {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    return await runRegression({
      baseUrl: `http://127.0.0.1:${server.address().port}`,
      token: agentToken,
      timeout: 1,
      pollMs: 25,
      allowHttp: true,
    });
  } finally {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
}
