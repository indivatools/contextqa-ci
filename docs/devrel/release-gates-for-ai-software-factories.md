# Give your AI software factory a release gate you can audit

A coding agent opens a pull request that changes checkout. The unit tests pass. Before you send that revision to production, you still need to know whether a customer can complete a purchase against the build you plan to release.

A release gate ties a staging deployment to a specific test plan and records its verdict. It gives engineers and release owners a shared answer to three questions: **What changed? What did we exercise? Who decided to release it?**

## Start with one journey that matters

Write the acceptance criteria before the coding agent starts. A checkout check could require the order confirmation to show the expected total and the order API to return the matching identifier. Use a disposable cart and a staging payment method.

Limit the first gate to a small plan with a stable signal. Run longer regression plans separately until you know their runtime and failure patterns. A gate developers can reproduce is easier to trust and to debug.

## Put the decision after staging readiness

```mermaid
flowchart LR
    A[Acceptance criteria] --> B[Agent opens a PR]
    B --> C[CI deploys the revision to staging]
    C --> D[QA runs the named test plan]
    D -->|Completed, executed, passed| E[Release owner reviews evidence]
    D -->|Failed, empty or unresolved| F[Investigate in staging]
    E --> G[Production approval]
```

Use the deployment's readiness check as a prerequisite. Record the commit and deployment identifiers when CI starts testing. A healthy endpoint alone cannot prove the test plan targeted the intended build, especially when several branches share a staging URL. Serialize staging deployments or give each revision its own target.

Let the release gate succeed only after a terminal pass with executed tests. Treat a timeout separately from a functional regression so the responsible team sees whether the app or the test infrastructure needs attention. Keep the run ID in your release record in both cases.

## Use evidence in the release decision

The coding agent can suggest a fix and attach a run reference to the pull request. A release owner can look at the failing step and the staging version before approving a production change. Require human approval for production release, credential changes, and any exception that waives a failed test.

Assign the first response to the team that can act on it:

| Signal | First owner | Next action |
| --- | --- | --- |
| Assertion failed | Engineer responsible for the change | Inspect the run evidence and reproduce against the same staging version |
| Queue timeout or service error | CI or test platform maintainer | Verify runner access, capacity, and status endpoint |
| No tests executed | QA owner | Check test plan, tenant, environment, and selectors |
| Policy exception requested | Release owner | Record the reason, approval, and follow-up expiry |

## Measure outcomes after the gate is in use

A single pipeline run proves the wiring. Give the gate time before drawing conclusions about business impact. Capture a baseline for the same repository and release type, then compare with a pilot window. Track changes in release mix and traffic that could explain the difference.

| Measure | Definition | Record to use |
| --- | --- | --- |
| Gate adoption | Eligible staging deployments with a completed QA verdict divided by all eligible staging deployments | CI deployment and gate logs joined by deployment ID |
| First-run pass rate | First completed, nonempty passes divided by completed, nonempty first runs | Test plan run history, grouped by deployment ID |
| Time to evidence | Elapsed time from staging-ready to a linked verdict, summarized at the median and 90th percentile | Readiness timestamps and terminal run timestamps |
| False blocks | Blocks resolved without an application code change divided by all investigated blocks | CI gate logs and triaged tickets |
| Change failure rate | Production deployments followed by rollback, remediation, or incident divided by production deployments, using the same attribution window | Deployment records and incident or rollback records |
| Critical-journey escapes | Production defects in the covered journey during the pilot window | Incident, support, or defect tracker labels |

Start with gate adoption and time to evidence. Pair them with false blocks so a faster or stricter gate does not hide an increase in friction. Review change failure rate and escapes over a longer window and treat differences as observational.

## Try it

The [release-gate lab](README.md) lets you exercise a pass, a real rejection by the gate, an empty run, and a timeout using synthetic results. Once you can explain each exit code, take one real staging journey through the same workflow.

[Explore ContextQA’s AI software factory workflow](https://contextqa.com/ai-software-factory/?utm_source=github&utm_medium=developer_docs&utm_campaign=contextqa_devrel_2026q4&utm_content=release_gate_article)
