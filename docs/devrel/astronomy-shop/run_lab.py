#!/usr/bin/env python3
"""Exercise the pinned Astronomy Shop on loopback and restore its latency flag."""

import argparse
import json
import re
import secrets
import time
import urllib.request
from urllib.parse import urlsplit

QUESTION = "What currencies are supported by the Astronomy Shop?"
FLAG = "aiSlowResponse"
BUDGET_MS = 5000
REQUIRED = {"USD", "EUR", "GBP"}


def local_origin(value):
    origin = urlsplit(value)
    if (
        origin.scheme != "http"
        or origin.hostname not in {"localhost", "127.0.0.1", "::1"}
        or origin.username
        or origin.password
        or origin.path not in {"", "/"}
        or origin.query
        or origin.fragment
    ):
        raise argparse.ArgumentTypeError("use a loopback HTTP origin without a path")
    return value.rstrip("/")


class NoRedirects(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


OPENER = urllib.request.build_opener(urllib.request.ProxyHandler({}), NoRedirects())


def request(url, payload=None, trace_id=None):
    headers = {"Content-Type": "application/json"}
    if trace_id:
        headers["traceparent"] = f"00-{trace_id}-{secrets.token_hex(8)}-01"
    data = None if payload is None else json.dumps(payload).encode()
    req = urllib.request.Request(url, data=data, headers=headers)
    started = time.monotonic()
    with OPENER.open(req, timeout=40) as response:
        body = response.read()
        return response.status, body, round((time.monotonic() - started) * 1000)


def flags(shop):
    return json.loads(request(shop + "/feature/api/read")[1])["flags"]


def set_flag(shop, variant):
    current = flags(shop)
    current[FLAG]["defaultVariant"] = variant
    request(shop + "/feature/api/write", {"data": {"flags": current}})
    for _ in range(15):
        if flags(shop)[FLAG]["defaultVariant"] == variant:
            return
        time.sleep(0.2)
    raise RuntimeError(f"feature control did not confirm {FLAG}={variant}")


def observe(shop, agent, stage, expected):
    for attempt in range(1, 4):
        trace_id = secrets.token_hex(16)
        storefront_status = request(shop + "/")[0]
        currency_status, body, _ = request(shop + "/api/currency")
        source = set(json.loads(body))
        agent_status, body, latency = request(
            agent + "/prompt", {"message": QUESTION, "history": []}, trace_id
        )
        messages = json.loads(body)["response"]["messages"]
        tool = set(json.loads(next(row["content"] for row in messages if row["type"] == "tool")))
        answer = set(re.findall(r"\b[A-Z]{3}\b", messages[-1]["content"]))
        if (storefront_status, currency_status, agent_status) != (200, 200, 200):
            raise RuntimeError("expected HTTP 200 from the storefront, currency API and agent")
        if not (REQUIRED <= source == tool == answer):
            raise RuntimeError("currency API, tool and final answer did not agree")
        verdict = "pass" if latency <= BUDGET_MS else "fail"
        print(json.dumps({
            "stage": stage,
            "attempt": attempt,
            "storefront_http": storefront_status,
            "currency_http": currency_status,
            "agent_http": agent_status,
            "currencies_agree": len(source),
            "agent_ms": latency,
            "budget_ms": BUDGET_MS,
            "verdict": verdict,
            "trace_id": trace_id,
        }), flush=True)
        if verdict == expected:
            return
        # Keep the earlier observation visible while the agent receives the flag update.
        time.sleep(1)
    raise RuntimeError(f"{stage} did not produce the expected {expected} verdict")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--shop", required=True, type=local_origin)
    parser.add_argument("--agent", required=True, type=local_origin)
    args = parser.parse_args()
    if flags(args.shop)[FLAG]["defaultVariant"] != "off":
        parser.error(f"start a disposable shop with {FLAG} off")
    observe(args.shop, args.agent, "healthy", "pass")
    try:
        set_flag(args.shop, "10sec")
        observe(args.shop, args.agent, "degraded", "fail")
    finally:
        set_flag(args.shop, "off")
    observe(args.shop, args.agent, "recovered", "pass")


if __name__ == "__main__":
    main()
