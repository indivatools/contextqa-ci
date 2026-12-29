import { readFile } from 'node:fs/promises';

const [path, flag, ...extra] = process.argv.slice(2);
if (!path || extra.length || (flag && flag !== '--send')) {
  console.error('Usage: node linearb.mjs <contextqa-release-evidence.json> [--send]');
  process.exit(2);
}

const event = JSON.parse(await readFile(path, 'utf8'));
const started = Date.parse(event.check_started_at);
const observed = Date.parse(event.evidence_observed_at);
if (
  event.schema_version !== 1 || event.event_type !== 'quality_verification' ||
  !/^[a-zA-Z0-9_.-]+\/[a-zA-Z0-9_.-]+$/.test(event.repository ?? '') ||
  !/^[0-9a-f]{40}$/.test(event.candidate_sha ?? '') ||
  !['pass', 'fail', 'inconclusive'].includes(event.decision) ||
  !Number.isFinite(started) || !Number.isFinite(observed) || started > observed ||
  typeof event.service !== 'string' || !event.service.trim() ||
  !/^\d+$/.test(event.ci_run_id ?? '') || !/^\d+$/.test(event.ci_run_attempt ?? '')
) {
  throw new Error('Invalid release evidence record');
}

const payload = {
  source: 'ContextQA',
  metric_name: 'contextqa_advisory_check_elapsed_seconds',
  timestamp: new Date(observed).toISOString(),
  value: (observed - started) / 1_000,
  entity: {
    repo_url: `https://github.com/${event.repository}`,
    commit_sha: event.candidate_sha,
  },
  tags: {
    service: event.service,
    decision: event.decision,
    ci_run: `${event.ci_run_id}.${event.ci_run_attempt}`,
  },
};

if (!flag) {
  console.log(JSON.stringify(payload, null, 2));
} else {
  const token = process.env.LINEARB_API_TOKEN;
  if (!token) throw new Error('LINEARB_API_TOKEN is required to send');
  const result = await fetch('https://public-api.linearb.io/api/v1/report/metric', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-api-key': token },
    body: JSON.stringify(payload),
    redirect: 'error',
    signal: AbortSignal.timeout(15_000),
  });
  if (!result.ok) throw new Error(`LinearB returned HTTP ${result.status}`);
  console.log('LinearB accepted the ContextQA advisory metric.');
}
