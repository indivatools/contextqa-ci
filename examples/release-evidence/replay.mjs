import assert from 'node:assert/strict';

// Synthetic hours from the start of a one-week window for a single service.
// CI retries reuse the same logical deployment ID. Preview events are excluded.
const WINDOW_HOURS = 168;
const delivery = {
  baseline: {
    deployments: [
      { id: 'b1', sha: 'baseline-1', env: 'production', at: 24, committed: 4, rework: false },
      { id: 'b2', sha: 'baseline-fix', env: 'production', at: 54, committed: 48, rework: true },
    ],
    incidents: [{ deploymentId: 'b1', failedAt: 25, restoredAt: 54 }],
    quality: [
      { sha: 'baseline-1', ready: 6, decision: 22, laborMinutes: 48, mode: 'manual', verdict: 'pass' },
      { sha: 'baseline-fix', ready: 49, decision: 52, laborMinutes: 20, mode: 'manual', verdict: 'pass' },
    ],
  },
  pilot: {
    deployments: [
      { id: 'p1', sha: 'pilot-1', env: 'production', at: 12, committed: 4, rework: false },
      { id: 'p1', sha: 'pilot-1', env: 'production', at: 12, committed: 4, rework: false },
      { id: 'p2', sha: 'pilot-fixed', env: 'production', at: 38, committed: 30, rework: false },
      { id: 'p3', sha: 'pilot-3', env: 'production', at: 70, committed: 60, rework: false },
      { id: 'preview', sha: 'pilot-broken', env: 'preview', at: 20, committed: 18, rework: false },
    ],
    incidents: [],
    quality: [
      { sha: 'pilot-1', ready: 6, decision: 8, laborMinutes: 12, mode: 'contextqa-fixture', verdict: 'pass' },
      { sha: 'pilot-broken', ready: 20, decision: 22, laborMinutes: 9, mode: 'contextqa-fixture', verdict: 'fail' },
      { sha: 'pilot-fixed', ready: 32, decision: 34, laborMinutes: 10, mode: 'contextqa-fixture', verdict: 'pass' },
      { sha: 'pilot-3', ready: 63, decision: 66, laborMinutes: 11, mode: 'contextqa-fixture', verdict: 'pass' },
    ],
  },
};

function median(values) {
  if (!values.length) return null;
  const sorted = values.toSorted((a, b) => a - b);
  return (sorted[Math.floor((sorted.length - 1) / 2)] + sorted[Math.floor(sorted.length / 2)]) / 2;
}

function summarize({ deployments, incidents, quality }) {
  const production = new Map();
  for (const event of deployments) {
    if (event.env !== 'production' || event.at < 0 || event.at >= WINDOW_HOURS) continue;
    if (production.has(event.id)) assert.deepEqual(production.get(event.id), event);
    production.set(event.id, event);
  }
  const shipped = [...production.values()];
  const linked = incidents.filter(event => production.has(event.deploymentId));
  const failed = new Set(linked.map(event => event.deploymentId));
  const count = shipped.length;
  return {
    deploymentsPerWeek: count,
    medianChangeLeadHours: median(shipped.map(event => event.at - event.committed)),
    changeFailureRate: count ? failed.size / count : null,
    medianFailedDeploymentRecoveryHours: median(
      linked.filter(event => event.restoredAt != null).map(event => event.restoredAt - event.failedAt)
    ),
    deploymentReworkRate: count ? shipped.filter(event => event.rework).length / count : null,
    medianQualityDecisionHours: median(quality.map(run => run.decision - run.ready)),
    observedQaLaborMinutes: quality.reduce((sum, run) => sum + run.laborMinutes, 0),
    shippedWithMatchingPass: shipped.filter(event => quality.some(run =>
      run.sha === event.sha && run.verdict === 'pass' && run.decision <= event.at
    )).length,
    preProductionFailures: quality.filter(run => run.verdict === 'fail').length,
  };
}

const baseline = summarize(delivery.baseline);
const pilot = summarize(delivery.pilot);

// Lock down the proof's essential invariants, including same-SHA matching.
assert.deepEqual(baseline, {
  deploymentsPerWeek: 2, medianChangeLeadHours: 13, changeFailureRate: 0.5,
  medianFailedDeploymentRecoveryHours: 29, deploymentReworkRate: 0.5,
  medianQualityDecisionHours: 9.5, observedQaLaborMinutes: 68,
  shippedWithMatchingPass: 2, preProductionFailures: 0,
});
assert.deepEqual(pilot, {
  deploymentsPerWeek: 3, medianChangeLeadHours: 8, changeFailureRate: 0,
  medianFailedDeploymentRecoveryHours: null, deploymentReworkRate: 0,
  medianQualityDecisionHours: 2, observedQaLaborMinutes: 42,
  shippedWithMatchingPass: 3, preProductionFailures: 1,
});
const wrongSha = structuredClone(delivery.pilot);
wrongSha.quality.find(run => run.sha === 'pilot-fixed').sha = 'different-build';
assert.equal(summarize(wrongSha).shippedWithMatchingPass, 2);

console.log(JSON.stringify({ evidence: 'synthetic', windowHours: WINDOW_HOURS, baseline, pilot }, null, 2));
