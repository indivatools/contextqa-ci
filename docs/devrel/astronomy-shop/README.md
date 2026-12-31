# Catch an AI agent slowdown while the shop stays healthy

Run the OpenTelemetry Astronomy Shop, introduce a built-in agent latency fault, and verify recovery. The local lab uses the upstream recorded model response, real application services, and real HTTP calls. It needs Docker Compose v2 and Python 3.9 or later. It runs without a model key or a ContextQA account.

## Run the lab

From your `contextqa-ci` checkout, clone the demo beside it. Use a disposable Docker host with the resources in the [upstream Docker guide](https://opentelemetry.io/docs/demo/docker-deployment/). Stop any other Astronomy Shop first because upstream uses fixed container names.

```bash
cd ..
git clone --depth 1 --branch 3.2.0 https://github.com/open-telemetry/opentelemetry-demo.git
cd opentelemetry-demo

export DEMO_VERSION=3.2.0
compose=(docker compose --env-file .env --env-file .env.override
  -f compose.yaml -f compose.full.yaml -f compose.observability.yaml -f compose.agent.yaml
  -f ../contextqa-ci/docs/devrel/astronomy-shop/compose.loopback.yaml)
"${compose[@]}" pull
"${compose[@]}" up -d --no-build --wait

python3 ../contextqa-ci/docs/devrel/astronomy-shop/run_lab.py \
  --shop http://127.0.0.1:18081 --agent http://127.0.0.1:18091
```

Run this on a local or private network. The Compose override maps the shop and agent to loopback ports 18081 and 18091. The runner accepts loopback origins and ignores HTTP proxy settings. Keep the demo's flag controls and dashboards private. Before using a remote verifier, expose only the application and agent test routes through an approved staging connection.

The runner prints JSON for the healthy, degraded and recovered stages. It calls the storefront, the currency API and the agent with the same scripted question each time. It checks that the currency API, tool response and agent answer agree and that USD, EUR and GBP are present. The five-second agent budget is independent of the app HTTP status. The script sets the demo's `aiSlowResponse` flag to `10sec` during the failure and restores `off` in a cleanup step. If flag propagation lags, earlier observations stay visible before the confirmed verdict.

| Stage | Storefront and currency API | Agent verdict |
| --- | --- | --- |
| Healthy | HTTP 200 | Pass within five seconds |
| Degraded | HTTP 200 | Fail above five seconds |
| Recovered | HTTP 200 | Pass within five seconds |

A clean checkout reproduced the three confirmed stages at 471 ms, 20.690 seconds, and 1.479 seconds. The first recovery attempt still took 11.139 seconds while the flag change propagated. Those timings are examples from one run.

To diagnose the failed turn, open Jaeger at `http://127.0.0.1:18081/jaeger/ui/` and search for the emitted degraded trace ID. Inspect the two model spans and the currency tool span. The upstream flag adds a delay on each model call, so a ten-second setting can yield a turn of about twenty seconds. The user question is **What currencies are supported by the Astronomy Shop?**. The upstream cassette covers a limited set of prompts, so keep this one exact.

When done, run `"${compose[@]}" down` from the demo checkout to stop the lab. [Demo release](https://github.com/open-telemetry/opentelemetry-demo/releases/tag/3.2.0) · [Agent replay configuration](https://opentelemetry.io/docs/demo/services/agent/) · [Feature flag details](https://opentelemetry.io/docs/demo/feature-flags/)

## Add ContextQA and ContextAI

We also ran the same scenario using the existing products. The Factory authoring workflow created one saved ContextQA API case for `GET /api/currency`. ContextQA confirmed HTTP success at all three stages. On the same deployment, the ContextAI single-turn case passed at 664 ms, failed at 20.2 seconds, and passed at 153 ms after recovery. These are individual observations from the product run. The local script produces its own timings.

1. **ContextQA application control.** Use the Factory authoring workflow and MCP to save an API case on the approved staging currency endpoint. Require HTTP 200 and retain the evidence from the same case before, during, and after the fault.
2. **ContextAI agent evaluation.** Add a Custom HTTP staging connection to `POST /prompt` with a five-second static test case and the deterministic Response Latency metric. Use the exact question in connection preflight and in the case. The request supplies `message` and an empty `history`. For the tested release and question, the final answer was at `response.messages[3].content`. Confirm that path against the response before configuring your connector.
3. **Single decision.** Treat a healthy application and a failing agent as independent findings. Record the tested build, the app and agent verdicts, the trace, and who restored the flag. Close the incident only after a fresh agent result passes against the affected rule.

Use your own authorized ContextQA and ContextAI workspaces for this part. The local runner is the account-free reproduction. [ContextQA Factory skills](https://github.com/indivatools/contextqa-skills) · [ContextAI agent testing](https://contextqa.com/ship-agents/) · [ContextQA Learning Hub](https://learning.contextqa.com/)
