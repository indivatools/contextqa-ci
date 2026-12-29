import { appendFile } from 'node:fs/promises';
import { setTimeout as sleep } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';

export async function runRegression({ baseUrl, token, timeout, pollMs = 5000, request = fetch, allowHttp = false }) {
  const origin = new URL(baseUrl);
  if ((origin.protocol !== 'https:' && !allowHttp) || origin.username || origin.password) {
    throw new Error('Use the HTTPS Railway agent URL without embedded credentials');
  }
  if (!token || !Number.isInteger(timeout) || timeout < 1 || timeout > 3600) {
    throw new Error('Set the Railway agent token and a timeout from 1 to 3600 seconds');
  }
  const deadline = performance.now() + timeout * 1000;
  let runId;
  let evidenceUrl;
  async function call(path, method) {
    const signal = AbortSignal.timeout(Math.min(20_000, Math.max(1, Math.ceil(deadline - performance.now()))));
    try {
      const response = await request(new URL(path, origin), {
        method,
        headers: { authorization: `Bearer ${token}` },
        signal,
        redirect: 'error',
      });
      if (!response.ok) {
        await response.body?.cancel();
        const error = new Error(`Railway agent returned HTTP ${response.status}`);
        error.retryable = [408, 429, 503, 504].includes(response.status);
        throw error;
      }
      return await response.json();
    } catch (error) {
      if (error.name === 'TimeoutError' || (error instanceof TypeError && error.message === 'fetch failed')) {
        const transportError = new Error('Could not reach the Railway agent');
        transportError.retryable = true;
        throw transportError;
      }
      throw error;
    }
  }

  try {
    // Starting a run can have succeeded even if the response was lost. Never retry this POST.
    ({ runId, evidenceUrl } = await call('/v1/runs', 'POST'));
    if (typeof runId !== 'string' || !/^[A-Za-z0-9_-]{1,100}$/.test(runId)) {
      runId = undefined;
      throw new Error('Railway agent did not return a valid run ID');
    }
    while (performance.now() < deadline) {
      try {
        const result = await call(`/v1/runs/${runId}`, 'GET');
        if (result.evidenceUrl) {
          const url = new URL(result.evidenceUrl);
          if (url.protocol === 'https:' && !url.username && !url.password) evidenceUrl = url.href;
        }
        if (result.status === 'passed' || result.status === 'failed') {
          const { status, providerResult, failedCount } = result;
          return { runId, evidenceUrl, status, providerResult, failedCount };
        }
        if (result.status !== 'pending') throw new Error('Railway agent returned an unknown status');
      } catch (error) {
        if (!error.retryable) throw error;
      }
      await sleep(Math.min(pollMs, Math.max(0, deadline - performance.now())));
    }
    return { runId, evidenceUrl, status: 'timed out' };
  } catch (error) {
    return { runId, evidenceUrl, status: 'error', message: error.message };
  }
}

async function main() {
  const env = process.env;
  const result = await runRegression({
    baseUrl: env.INPUT_AGENT_URL ?? env.QA_AGENT_URL,
    token: env.INPUT_AGENT_TOKEN ?? env.QA_AGENT_TOKEN,
    timeout: Number(env.INPUT_TIMEOUT_SECONDS ?? env.QA_TIMEOUT_SECONDS ?? 900),
  });
  const lines = [
    '### ContextQA staging regression',
    '',
    `Result: **${result.status}**`,
    ...(result.runId ? [`Run ID: \`${result.runId}\``] : []),
    ...(result.evidenceUrl ? [`[Open ContextQA results](<${result.evidenceUrl}>)`] : []),
    ...(result.message ? [result.message] : []),
  ];
  if (env.GITHUB_OUTPUT) {
    await appendFile(env.GITHUB_OUTPUT, `result=${result.status}\nrun_id=${result.runId ?? ''}\n`);
  }
  if (env.GITHUB_STEP_SUMMARY) await appendFile(env.GITHUB_STEP_SUMMARY, lines.join('\n') + '\n');
  console.log(`ContextQA staging regression: ${result.status}`);
  if (result.runId) console.log(`ContextQA run ID: ${result.runId}`);
  if (result.message) console.error(result.message);
  if (result.status !== 'passed') process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(() => {
    console.error('Invalid CI configuration or failed to write the CI result.');
    process.exitCode = 1;
  });
}
