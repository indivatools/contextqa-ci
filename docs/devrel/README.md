# Lab: Turn a staging test result into a release gate

Run a small release-gate simulation, then use the same checks to wire your own staging pipeline. The lab exercises the Railway service and CI polling code from this repository with synthetic ContextQA responses. It runs on loopback and requires Node.js 24. There is no installation step and no need for an API key.

## Run the lab

From the root of the repository:

```sh
node docs/devrel/release-gate.mjs all
```

Expected output:

```text
Simulation only. No ContextQA account, Railway project, or external network is used.
pass: passed (synthetic run 101)
fail: failed (synthetic run 101)
empty: failed (synthetic run 101)
timeout: timed out (synthetic run 101)
```

In `all` mode the program exits successfully only if every scenario produces its expected result. To see the exit code a CI gate would receive, run one scenario at a time.

```sh
node docs/devrel/release-gate.mjs pass
echo "$?" # 0

node docs/devrel/release-gate.mjs fail
echo "$?" # 1

node docs/devrel/release-gate.mjs empty
echo "$?" # 1

node docs/devrel/release-gate.mjs timeout
echo "$?" # 1
```

| Scenario | What the simulated provider returns | What the release gate does |
| --- | --- | --- |
| Pass | The run completes and all three tests pass | Allows the workflow to continue |
| Fail | The run completes with one failing test | Blocks promotion |
| Empty | The run reports success and zero tests performed | Blocks promotion because there is no coverage evidence |
| Timeout | The provider stays pending | Blocks promotion and hands investigation to a person |

All four paths share the same client. The approved release path also needs your team's usual review and deployment controls. A passing test run is specific to the plan, environment, and version it exercised.

## Take the lab into your own pipeline

[![Deploy on Railway](https://railway.com/button.svg)](https://railway.com/new/template/KT8HCA?utm_medium=integration&utm_source=button&utm_campaign=contextqa_qa_agent&utm_content=github_readme)

Use the button to deploy the QA agent, then enter the ContextQA API token and staging plan ID.

1. **Pick one staging journey.** Choose an action with a clear business consequence, such as submitting a valid checkout. Give it explicit pass criteria and prepare test accounts and disposable data. Create a ContextQA test plan, confirm its staging target, and run it manually once.
2. **Bind the check to a deploy.** In GitHub Actions, place the test job after a staging deployment readiness check. Record the commit SHA and deployment ID beside the QA run ID so a reviewer can tell exactly what was tested. Keep deployments serialized when they reuse one staging URL.
3. **Connect a scoped credential.** For direct CI, use the ContextQA action in the [repository's GitHub Actions setup](../../README.md#github-actions). For a Railway-hosted relay, use the [Railway integration instructions](../../railway/README.md). Enter credentials through your secret manager, with access limited to the repository and plan.
4. **Prove both outcomes before requiring the check.** Use a known pass and a controlled failure on staging. Make a third run against a disposable revision that cannot return a result and verify the workflow stops. For each run, confirm the verdict, target plan, deployment version, and evidence visibility.
5. **Make promotion depend on the gate.** Keep the staging readiness job, regression job, and production approval as distinct steps so engineers can identify the cause of a blocked release. Document who can override a gate and where their approval is logged.

## Evidence to write to the release record

- Commit SHA, deployment ID, staging target, test plan ID, and run ID.
- The terminal verdict and counts for passed, failed, and executed tests.
- A restricted link to results and a short statement of the release decision.
- The approving owner and justification if a human exception is used.

For a public repository, assume job logs and summaries are public. Put staging URLs, test data, and customer evidence in access-controlled systems and give external readers only the diagnostic detail they need.

[Set up the ContextQA GitHub Actions integration](https://contextqa.com/integrations/github/?utm_source=github&utm_medium=developer_docs&utm_campaign=contextqa_devrel_2026q4&utm_content=release_gate_lab) · [Read the technical article](release-gates-for-ai-software-factories.md)
