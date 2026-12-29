# ContextQA QA Agent for Railway

Run your ContextQA regression plan after staging is ready. GitHub Actions waits for the verdict and records the ContextQA run ID and, when configured, a link to the evidence. Failed regressions, timeouts, and integration errors fail the CI step.

```text
Staging healthy → GitHub Actions → Railway QA agent → ContextQA test plan
                       ← CI verdict and ContextQA run ID ←
```

The adapter is in pilot validation. Use the [local release-gate lab](../docs/devrel/README.md) to
exercise the CI behavior with synthetic data. The listing and examples will be updated when the
live pilot is verified.

## Deploy and configure

1. Open the Railway template once the listing is published. For the first maintainer deployment, connect this repository to a Railway service using the included Dockerfile and generate a public HTTPS domain. Railway uses `/health` to check whether the service can receive requests.
2. In ContextQA, open a validated regression test plan targeting staging and open its CI/CD tab. Create a scoped API token with **Test plans: Run** and **Test cases: Read**. The ContextQA runner must be able to reach the staging application. Keep test account credentials in ContextQA.
3. Set the Railway service variables below. Set the same agent token as a GitHub Actions secret and save the Railway HTTPS domain as an Actions variable.

| Railway variable | Value |
| --- | --- |
| `QA_AGENT_TOKEN` | A random URL-safe secret of at least 32 characters. Marketplace installations can generate this automatically. |
| `CONTEXTQA_API_TOKEN` | The ContextQA API token for the plan's CI/CD integration. |
| `CONTEXTQA_PLAN_ID` | The numeric ID of your saved staging plan. |
| `CONTEXTQA_ENVIRONMENT` | Optional ContextQA environment ID for a run override. |
| `CONTEXTQA_API_URL` | Optional HTTPS API origin. Defaults to `https://server.contextqa.com`. |

Use a single agent per staging plan and give its token only to workflows trusted to start that plan and read runs. Only the Railway service needs the ContextQA API token. The agent uses the same start and status endpoints as the ContextQA CI integration and fails the gate for empty runs.

## Add the GitHub Actions gate

Add this step after your staging deployment and readiness check in the existing workflow. Replace the example ref with the full release commit SHA. For a separate regression job, use `needs` to depend on the staging deployment job and make any production promotion job depend on the regression job.

```yaml
- name: ContextQA staging regression
  uses: indivatools/contextqa-ci/railway@YOUR_RELEASE_COMMIT_SHA
  with:
    agent_url: ${{ vars.CONTEXTQA_RAILWAY_URL }}
    agent_token: ${{ secrets.CONTEXTQA_RAILWAY_TOKEN }}
    timeout_seconds: '900'
```

Run the workflow in a trusted deployment context with access to the secret. A successful deploy step must mean the target version is ready to test. When several deployments share a staging URL, serialize the deploy-through-regression workflow so a later build cannot replace the one being tested.

For another CI provider, run `node ci/run.mjs` from the source package after staging readiness, with `QA_AGENT_URL`, `QA_AGENT_TOKEN`, and optionally `QA_TIMEOUT_SECONDS`. The client prints the verdict and run ID and exits with code 1 on any outcome other than pass.

Polling retries transient status errors within the configured timeout. Each CI invocation starts one run. If the start request loses its response, check ContextQA before re-running CI because the run may already exist. A CI timeout fails the gate while the ContextQA run may continue.

## Maintainer release checklist

1. Push this source to the authorized ContextQA repository or build and publish the image to an authorized registry. For a GitHub Action, publish the action source in the repository and use the tested commit SHA in the install snippet.
2. Deploy a pilot service and configure it with a dedicated staging plan. Test one known pass and one known failure from a workflow. Confirm the test plan targets staging, the CI conclusion matches the ContextQA result, and the evidence link opens the right run.
3. In Railway, create a template from the pilot project or build one in the template editor. Enable public HTTP networking and use `/health`. Set `QA_AGENT_TOKEN` to `${{secret(48, "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789")}}`. Expose the ContextQA token and plan ID as user inputs with blank defaults. Remove pilot credentials, plan IDs, and customer-specific URLs from the template.
4. Test the template in a fresh Railway project with newly entered credentials. Publish the listing using [marketplace.md](marketplace.md), check that it appears in marketplace search, and add the official Deploy on Railway button to this README and the ContextQA integration page with the URL Railway issues.

[ContextQA GitHub integration](https://contextqa.com/integrations/github/) · [Create a Railway template](https://docs.railway.com/templates/create) · [Publish and share](https://docs.railway.com/templates/publish-and-share)

## Local verification

Run `npm test` with Node.js 24. The tests exercise the Railway service and CI client against simulated ContextQA responses. To run the service locally, copy `.env.example` to `.env`, supply your values, then run `node --env-file=.env src/server.mjs`.
