# Measure release flow with ContextQA

Instrument one service by joining quality evidence to your existing production deployment and incident data. This example adds a portable CI artifact and an optional LinearB metric. Review the [ContextQA CI action](../../README.md) for the underlying integration and the [DORA definitions](https://dora.dev/guides/dora-metrics/) for delivery outcomes.

## Run the local replay

From the repository root, run:

```sh
node examples/release-evidence/replay.mjs
```

The fixture replays two synthetic weeks for one service. A pre-production failure appears in QA evidence, a duplicate producer event counts once, and a preview is excluded from production. Changing the SHA on a passing check breaks the release join. The sample's median QA decision time is 9.5 hours in baseline and 2 hours in pilot. Both figures come from fixture timestamps. The sample uses a single representative change per deployment.

## Collect evidence from a real repository

1. Create a small, deterministic ContextQA plan in the **CI/CD** tab and validate it against a deliberately broken preview and a corrected preview. Configure the same critical journeys as your baseline. Keep existing coverage.
2. Copy [the advisory workflow](contextqa-advisory.yml) into the application's `.github/workflows/` directory. Set repository variable `CONTEXTQA_TEST_PLAN_ID` and create a scoped `CONTEXTQA_TOKEN` secret. Give it **Test plans: Run** and **Test cases: Read**, which also covers the case results that coverage verification reads.
3. Have the trusted preview pipeline resolve the full candidate SHA and verify that the preview is serving that exact artifact. Bind the plan to the matching ContextQA environment. Check every URL and environment token. Use one isolated environment per concurrent preview, or serialize access to a dedicated environment for the whole build and test lifecycle.
4. Call the reusable workflow after that verification. The job stores a machine-readable artifact on the caller's Actions run. A pass in the artifact reflects an internally consistent plan result. Review per-case/browser coverage and the artifact binding before promoting anything to blocking.

Example caller job. The existing `preview` job in this example exposes validated outputs named `sha` and `contextqa_environment_id`.

```yaml
  record-quality:
    needs: preview
    uses: ./.github/workflows/contextqa-advisory.yml
    with:
      candidate-sha: ${{ needs.preview.outputs.sha }}
      service: checkout
      preview-environment-id: ${{ needs.preview.outputs.contextqa_environment_id }}
    secrets:
      contextqa-token: ${{ secrets.CONTEXTQA_TOKEN }}
```

Set secret-bearing callers up for trusted branches or approved internal releases. Keep fork PRs on secret-free checks. The example never checks out or executes candidate code. Publish minimal fields to approved destinations and keep evidence and screenshots governed by your existing retention and access policies. If a workflow times out, reconcile any known ContextQA run before requesting another. `evidence_observed_at - check_started_at` includes CI/polling overhead. Collect candidate-ready and decision timestamps for overall QA elapsed time and separately log human labor.

## Load LinearB or reuse your reporting stack

Download and inspect the workflow artifact. Preview the custom metric payload locally before sending it:

```sh
node examples/release-evidence/linearb.mjs contextqa-release-evidence.json
node examples/release-evidence/linearb.mjs contextqa-release-evidence.json --send
```

For the second command, inject `LINEARB_API_TOKEN` from your approved secret store. It sends the elapsed seconds, decision and commit identity to the [LinearB External Metrics API](https://linearb.helpdocs.io/article/vlg9qjofby-api-external-metrics). Use a trusted exporter and record each successful export by repository, service, CI run and attempt. Reconcile a timeout before resend. Verify the commit is ingested and use the metric name `contextqa_advisory_check_elapsed_seconds` in the configured LinearB view. The endpoint integration is documented and the payload can be rendered locally. An authenticated tenant write and dashboard verification require a connected LinearB account.

Keep production deployments in the existing provider integration or deployment API and incidents in the incident source. Use the stable deployment ID to link an incident to the responsible release. Join quality and deployment on repository, service and artifact SHA or immutable digest. If a squash, merge queue, rebuild or batch deploy changes the SHA, use an independently verified release manifest and leave unmatched releases visible. Never promote a CI artifact or PR status to a production deployment event.

For [DX](https://docs.getdx.com/reports/dora-metrics/), load the same evidence into a [custom table](https://docs.getdx.com/custom-tables/) and join against connected releases. For [Apache DevLake](https://devlake.apache.org/docs/DORA/), configure the existing GitHub/GitLab deployment source and incident connector, then join evidence from a separate governed table in Grafana or downstream reporting. Start with one service per repository or use a service manifest for a monorepo.

For GitLab, Jenkins, Azure Pipelines, CircleCI or Bitbucket, use the corresponding integration from the [CI README](../../README.md), capture the equivalent run ID and status, and publish the same evidence record. Keep provider output mapping and preview validation in the caller.
