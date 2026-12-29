# ContextQA QA Agent for Railway

**Short description**

Run ContextQA regression tests after a staging deploy and send the verdict and run ID back to GitHub Actions.

**Suggested category**

Automation

## Overview

Deploy a ContextQA QA agent to Railway and add a step to your GitHub Actions staging workflow. Once staging is ready, the agent starts your saved ContextQA regression plan. The workflow waits for the result and fails the job if the regression fails, times out, or cannot be verified.

- Use the regression plan, browsers, and staging environment already configured in ContextQA.
- See the run ID in the GitHub Actions job summary, with a link to results when configured.
- Keep the ContextQA API token in Railway using a separate secret for CI.

**You’ll need** a ContextQA account with a CI-enabled test plan, a staging environment the ContextQA runner can reach, and access to edit your deployment workflow.

**After deployment** copy the generated agent token into GitHub Actions, add the Railway URL as an Actions variable, and add the regression step after your staging readiness check. Use the repository README for the exact variables and Action snippet.

## Launch placement

Add the published Deploy on Railway button to the ContextQA GitHub integration page and the source README. Use the same listing title in both places so users can find the template by searching for ContextQA, QA, regression testing, or GitHub Actions in Railway.
