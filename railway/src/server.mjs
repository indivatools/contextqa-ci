import { createServer } from 'node:http';
import { createHash, timingSafeEqual } from 'node:crypto';
import { pathToFileURL } from 'node:url';

const digest = value => createHash('sha256').update(value).digest();
function httpsUrl(value) {
  const url = new URL(value);
  if (url.protocol !== 'https:' || url.username || url.password) {
    throw new Error('An HTTPS URL without embedded credentials is required');
  }
  return url;
}

function reportUrl(value) {
  if (typeof value !== 'string') return undefined;
  try {
    return httpsUrl(value).href;
  } catch {
    return undefined;
  }
}

export function loadConfig(env) {
  const {
    QA_AGENT_TOKEN: agentToken,
    CONTEXTQA_API_TOKEN: apiToken,
    CONTEXTQA_PLAN_ID: planId,
    CONTEXTQA_ENVIRONMENT: environment,
    CONTEXTQA_API_URL: apiUrl = 'https://server.contextqa.com',
  } = env;
  if (!/^[A-Za-z0-9_-]{32,}$/.test(agentToken ?? '') ||
      !/^token_[^\s]+$/.test(apiToken ?? '') || !/^[1-9][0-9]*$/.test(planId ?? '')) {
    throw new Error('Set QA_AGENT_TOKEN, a scoped CONTEXTQA_API_TOKEN, and CONTEXTQA_PLAN_ID');
  }
  const origin = httpsUrl(apiUrl);
  if (origin.pathname !== '/' || origin.search || origin.hash) {
    throw new Error('CONTEXTQA_API_URL must be an HTTPS origin');
  }
  return { agentToken, apiToken, planId, environment, origin };
}

export function createAgent(config, fetchUpstream = fetch) {
  const { agentToken, apiToken, planId, environment, origin } = config;
  const expected = digest(`Bearer ${agentToken}`);
  async function upstream(url) {
    if (url.origin !== origin.origin) throw new Error('ContextQA origin mismatch');
    const response = await fetchUpstream(url, {
      headers: { authorization: `Bearer ${apiToken}`, accept: 'application/json' },
      redirect: 'error',
      signal: AbortSignal.timeout(15_000),
    });
    if (!response.ok) {
      await response.body?.cancel();
      const error = new Error(`ContextQA returned HTTP ${response.status}`);
      error.retryable = [408, 429, 500, 502, 503, 504].includes(response.status);
      throw error;
    }
    return response.json();
  }

  return createServer(async (req, res) => {
    function send(status, value) {
      res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
      res.end(JSON.stringify(value));
    }
    const path = req.url?.split('?')[0];
    if (path === '/health' && req.method === 'GET') return send(200, { status: 'ok' });
    const runRoute = /^\/v1\/runs\/([1-9][0-9]{0,15})$/.exec(path);
    const startsRun = path === '/v1/runs' && req.method === 'POST';
    if (!startsRun && !(runRoute && req.method === 'GET')) return send(404, { error: 'Not found' });
    if (!timingSafeEqual(digest(req.headers.authorization ?? ''), expected)) {
      return send(401, { error: 'Invalid agent token' });
    }

    try {
      if (startsRun) {
        const url = new URL(`/test_plans/${planId}/execution`, origin);
        if (environment) url.searchParams.set('environment', environment);
        const payload = await upstream(url);
        if (!Number.isSafeInteger(payload?.id) || payload.id < 1) {
          return send(502, { error: 'ContextQA did not return a valid run ID' });
        }
        return send(202, { runId: String(payload.id), evidenceUrl: reportUrl(payload.url) });
      }

      const [, runId] = runRoute;
      const resultUrl = new URL(origin);
      resultUrl.pathname = `/test_plan_results/${runId}/results`;
      const payload = await upstream(resultUrl);
      if (payload?.testPlanId != null && String(payload.testPlanId) !== planId) {
        return send(502, { error: 'ContextQA returned a result for a different test plan' });
      }
      const evidenceUrl = reportUrl(payload?.reportFileUrl);
      if (typeof payload?.status !== 'string' || !payload.status) {
        return send(502, { error: 'ContextQA did not return a run status' });
      }
      if (payload.status !== 'STATUS_COMPLETED') {
        return send(200, { runId, status: 'pending', evidenceUrl });
      }
      const failedCount = Number.isSafeInteger(payload.failedCount) ? payload.failedCount : undefined;
      const verdict = { runId, evidenceUrl, providerResult: payload.result, failedCount };
      if (payload.result === 'SUCCESS' && Number.isSafeInteger(payload.passedCount) &&
          payload.passedCount > 0 && payload.passedCount === payload.totalCount) {
        return send(200, { ...verdict, status: 'passed' });
      }
      if (payload.result === 'SUCCESS' || ['FAILURE', 'ABORTED', 'STOPPED'].includes(payload.result)) {
        return send(200, { ...verdict, status: 'failed' });
      }
      return send(502, { error: 'ContextQA returned an unrecognized result' });
    } catch (error) {
      const retryable = error.retryable || error.name === 'TimeoutError' ||
        (error instanceof TypeError && error.message === 'fetch failed');
      const message = /^ContextQA returned HTTP \d+$/.test(error.message)
        ? error.message : 'ContextQA request failed';
      return send(retryable ? 503 : 502, { error: message });
    }
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    createAgent(loadConfig(process.env)).listen(Number(process.env.PORT ?? 8080), '0.0.0.0');
  } catch {
    console.error('Invalid agent configuration. Check QA_AGENT_TOKEN, CONTEXTQA_API_TOKEN, and CONTEXTQA_PLAN_ID.');
    process.exitCode = 1;
  }
}
