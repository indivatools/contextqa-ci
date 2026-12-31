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

## GitLab DORA and merge request evidence

For a repository already on GitLab, copy [the advisory job](gitlab-advisory.yml) into a local include. Use a GitLab version that supports `artifacts:access: maintainer`, and pin the ContextQA CLI image to the digest verified by your team before rolling it out.

- Keep the job on a protected, trusted ref with a reachable disposable preview. Configure `CONTEXTQA_PLAN_ID` and a masked, protected `CONTEXTQA_TOKEN` in GitLab.
- Wire the existing preview job as `preview` in `needs`, or change that name in the example. Have it verify the preview's deployed revision against `CI_COMMIT_SHA` and expose the corresponding `CONTEXTQA_ENVIRONMENT` ID through a dotenv artifact. Use a unique environment per concurrent preview, or serialize the deploy and test lifecycle. Merge-result or squash builds need an independently verified mapping to the production artifact.
- Start with advisory output. Find JUnit in pipeline test results and inspect the summary and recorded candidate SHA in the job artifacts. An infrastructure error or missing JSON stays inconclusive and needs triage. Restrict artifact access and account for visibility of JUnit test names before enabling the job in a public project.
- Keep your production deploy job separate and declare `deployment_tier: production` on its environment. Set up GitLab incident data for stability metrics. Neither the preview nor the QA job should emit a production deployment record. Check a known deployment and incident against the GitLab dashboard, then record deployment rework separately if it is missing from your view.

[GitLab DORA setup](https://docs.gitlab.com/user/analytics/dora_metrics/) · [GitLab job artifact access](https://docs.gitlab.com/ci/yaml/#artifactsaccess)

## Backstage service catalog

Copy the relevant links from [the Backstage descriptor](catalog-info.yaml) into your service's existing `metadata.links`. Give service owners a path from the catalog to the setup guide, their authorized CI evidence, and their delivery dashboard. Keep private or short-lived per-run URLs out of shared descriptors. Use [OpenDORA](https://github.com/DevoteamNL/opendora) with DevLake if the platform team already uses that plugin to render delivery metrics. The descriptor shows how to link the documentation from a catalog entity.

[Backstage catalog links](https://backstage.io/docs/features/software-catalog/descriptor-format/#links-optional)
