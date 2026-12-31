# ContextQA for Jenkins

A [shared library](https://www.jenkins.io/doc/book/pipeline/shared-libraries/) step, `contextqaRunPlan`, that
runs a ContextQA test plan, publishes its JUnit results, and fails the build unless the run passed.

```groovy
@Library('contextqa@v1') _

pipeline {
  agent any
  stages {
    stage('ContextQA') {
      steps {
        contextqaRunPlan planId: '827',
                         credentialsId: 'contextqa-token',
                         androidBuild: 'app/build/outputs/apk/release/app-release.apk',  // optional
                         view: 'detailed'  // optional: compact, standard (default), detailed or full
      }
    }
  }
}
```

## Setup

1. **Add the library once:** *Manage Jenkins › System › Global Trusted Pipeline Libraries*, name
   `contextqa`, default version `v1`, retrieval *Modern SCM › Git*, repository
   `https://github.com/indivatools/contextqa-ci.git`, **Library Path** `providers/jenkins/`.
2. **Add the token** as a *Secret text* credential (ID `contextqa-token` above). Use an API token with
   **Test plans: Run** (which also covers build uploads) and **Test cases: Read** (the result, per-test results and failure details).
3. **The agent needs Node or Docker.** The step runs `npx contextqa@1`, or the
   `ghcr.io/indivatools/contextqa-cli:1` image when there is no Node. Force one with `runner: 'npx'` or
   `runner: 'docker'`.

All options are listed in [`vars/contextqaRunPlan.txt`](vars/contextqaRunPlan.txt).

## Results

| CLI exit | Build |
|---|---|
| 0 | passes |
| 1 | fails: the plan did not pass (JUnit still published) |
| 2 | fails: configuration or token problem |
| 3 | fails: server, network or timeout |

With `failOn: 'never'` failed tests don't fail the build, but publishing them still marks it *UNSTABLE*. With the Docker runner and an agent that is itself a container,
the workspace path must exist on the Docker host, since the step mounts `$PWD` at the same path.

`view` sets how much the end of the console output shows: the verdict and the report link (`'compact'`),
each failing test case with its error, device and a link to its result in ContextQA (`'standard'`, the
default), each failure in full with a breakdown by suite (`'detailed'`), or every test case (`'full'`).
The published test results are the same in every view.
[Summary and log views](../../docs/report-views.md) has a sample of each.

`autoFix` sets what happens after a failed run while ContextQA's auto-fix repairs the failed test cases: `report` (the default) waits for it and shows what it fixed in the console output and the test results, `gate` also passes or fails the job on the result after auto-fix, and `off` reports the run as it ended. See [After auto-fix](https://github.com/indivatools/contextqa-ci#after-auto-fix).

## Without the library

Use this in a Pipeline job when the shared library is not registered:

```groovy
stage('ContextQA') {
  steps {
    sh 'rm -f contextqa-junit.xml'
    withCredentials([string(credentialsId: 'contextqa-token', variable: 'CONTEXTQA_TOKEN')]) {
      sh 'npx --yes contextqa@1 run-plan --plan-id 827 --junit contextqa-junit.xml'
    }
  }
  post {
    always {
      script {
        if (fileExists('contextqa-junit.xml')) { junit 'contextqa-junit.xml' }
      }
    }
  }
}
```

The `rm` line matters: Jenkins keeps the workspace between builds, so without it a run that stops early (a
refused token, for example) publishes the passed results of an earlier build. The `post` block publishes the
results when the plan fails too.

## Freestyle job, without Jenkins admin rights

You need *Configure* on the job, and Node on the agent. Check the agent first with a temporary *Execute shell*
step, `node -v && npx -v && npx --yes contextqa@1 --version`, and remove it afterwards.

1. **Bind the token:** *Configure › Environment* (*Build Environment* in some versions), *Use secret text(s) or
   file(s)*, *Add › Secret text*, variable `CONTEXTQA_TOKEN`. Select the credential yourself: Jenkins may
   preselect another one. Use a separate credential ID for each ContextQA organization.
2. **Add an *Execute shell* step** with these two lines only. Pipeline code such as `withCredentials` fails
   here with `Syntax error: word unexpected`.

   ```sh
   rm -f contextqa-junit.xml
   npx --yes contextqa@1 run-plan --plan-id 827 --junit contextqa-junit.xml
   ```

3. **Publish the results:** *Post-build Actions › Publish JUnit test result report*, file
   `contextqa-junit.xml`.

**If you can't create a credential** (the *Add* dialog opens empty), ask a Jenkins admin to create a *Secret
text* credential with ID `contextqa-token`. Until then, if your team allows it, remove the secret text binding
and add a *Password Parameter* named `CONTEXTQA_TOKEN` under *General › This project is parameterized*. Jenkins
does not mask a password parameter in the console, so nothing in the job may print it. Delete the parameter
once the credential exists.

Never write the token in the shell step itself: Jenkins prints each line it runs. If a token does reach a log,
revoke it in ContextQA under *Settings › API tokens*. Creating a new token does not revoke the old one.

## Troubleshooting

| Message | Cause |
|---|---|
| `Could not find credentials entry with ID ''` | The secret text binding has no credential selected. Select one, or remove the binding if you use a password parameter. |
| `This ID is already in use` | Another credential has that ID. Give each ContextQA organization its own. |
| `No test report files were found` | Usually the run stopped before writing results. Fix the first error above it. |
| `refused the token (HTTP 401)` with a valid token | The token belongs to a ContextQA on another address. Set `apiUrl` (`--api-url` without the library). |
| `returned HTTP 500` when the run starts | Check the token and the API address, then retry. |

The [main README](../../README.md#troubleshooting) lists the other messages.
