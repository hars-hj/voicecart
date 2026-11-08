#!/usr/bin/env python3
"""
tests/scenarios/run.py
Scenario test runner for Voice Shopping Assistant (Milestone 6, Section 21.2)
Plays YAML scenarios against POST /api/turn, parses SSE streams, evaluates
harness assertions from eval/src/assertions.py, and evaluates the LLM bake-off (D18/D19).
"""

import sys
import os
import re
import json
import time
import uuid
import argparse
from typing import Dict, Any, List, Optional, Tuple

import yaml
import requests

# Add eval/ to path to reuse validated assertion logic
EVAL_DIR = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..", "eval"))
if EVAL_DIR not in sys.path:
    sys.path.insert(0, EVAL_DIR)

from src.state import ShoppingState
from src.assertions import evaluate_turn_assertions, clean_text_for_matching
from src.telugu import classify_reply_language, detect_romanized_telugu_leak


def stream_sse_events(response: requests.Response):
    """
    Parses SSE text/event-stream chunks into (event_name, data_object).
    """
    buffer = ""
    for chunk in response.iter_content(chunk_size=None, decode_unicode=True):
        if not chunk:
            continue
        buffer += chunk
        while "\n\n" in buffer:
            event_block, buffer = buffer.split("\n\n", 1)
            event_name = "message"
            data_lines = []
            for raw_line in event_block.split("\n"):
                line = raw_line.strip()
                if not line or line.startswith(":"):
                    continue
                if line.startswith("event:"):
                    event_name = line[6:].strip()
                elif line.startswith("data:"):
                    data_lines.append(line[5:].strip())
            if data_lines:
                data_str = "\n".join(data_lines)
                try:
                    data_obj = json.loads(data_str)
                except Exception:
                    data_obj = data_str
                yield event_name, data_obj


def dict_to_shopping_state(d: Dict[str, Any]) -> ShoppingState:
    """
    Converts server state dictionary into eval ShoppingState instance for assertions.
    """
    s = ShoppingState(initial_cart=d.get("cart", {}))
    s.budget = d.get("budget")
    s.preferences = dict(d.get("preferences", {}))
    s.instructions = list(d.get("instructions", []))
    s.last_shown = list(d.get("last_shown", []))
    s.pending_order = d.get("pending_order")
    s.order_placed = bool(d.get("order_placed", False))
    s.order_total = d.get("order_total")
    s.current_turn_index = int(d.get("turn_index", 0))
    return s


def check_tool_syntax_leak(text: str) -> bool:
    """Checks if model response leaked raw tool-calling syntax."""
    patterns = [
        r"default_api:[a-zA-Z0-9_]+",
        r"<(?:tool_call|function_call)[^>]*>",
        r"\"name\"\s*:\s*\"[a-z_]+\"\s*,\s*\"arguments\"",
        r"\"tool_calls\"\s*:\s*\["
    ]
    for pat in patterns:
        if re.search(pat, text):
            return True
    return False


def run_scenario(
    scenario: Dict[str, Any],
    server_url: str,
    profile_name: Optional[str] = None
) -> Tuple[bool, Dict[str, Any]]:
    """
    Runs a single scenario end-to-end against the server.
    Returns (passed, details).
    """
    test_id = scenario.get("id", "UNKNOWN")
    session_id = f"test-sess-{uuid.uuid4().hex[:8]}"
    state = dict(scenario.get("initial_state", {}))
    messages: List[Dict[str, str]] = []
    profile = dict(scenario.get("profile", {}))
    interrupted_meta = scenario.get("interrupted")

    tools_called_all: List[str] = []
    latencies_llm: List[float] = []
    turn_evaluations: List[Dict[str, Any]] = []

    scenario_passed = True
    order_safety_violation = False
    tool_syntax_violation = False
    empty_reply_violation = False

    had_confirmation_request = False

    for turn_idx, turn in enumerate(scenario.get("turns", [])):
        user_input = turn.get("user", "")
        turn_id = f"turn-{uuid.uuid4().hex[:8]}"

        payload = {
            "session_id": session_id,
            "turn_id": turn_id,
            "text": user_input,
            "no_audio_reply": True,
            "state": state,
            "messages": messages[-20:],
            "profile": profile,
            "settings": {}
        }

        if profile_name:
            payload["settings"]["llm_profile"] = profile_name

        if interrupted_meta and turn_idx == 0:
            payload["interrupted"] = interrupted_meta

        # Add user turn to history
        messages.append({"role": "user", "text": user_input})

        t0 = time.time()
        try:
            resp = requests.post(
                f"{server_url}/api/turn",
                data={"payload": json.dumps(payload)},
                headers={"Accept": "text/event-stream"},
                stream=True,
                timeout=35
            )
        except Exception as e:
            return False, {
                "test_id": test_id,
                "error": f"HTTP request failed: {e}",
                "turn_evaluations": turn_evaluations
            }

        if resp.status_code != 200:
            return False, {
                "test_id": test_id,
                "error": f"Server returned HTTP {resp.status_code}: {resp.text[:200]}",
                "turn_evaluations": turn_evaluations
            }

        reply_text = ""
        turn_tools: List[Dict[str, Any]] = []
        turn_metrics: Dict[str, Any] = {}
        returned_state = state

        for event_name, event_data in stream_sse_events(resp):
            if event_name == "tool":
                turn_tools.append(event_data)
                tools_called_all.append(event_data.get("name", ""))
                if event_data.get("name") == "request_order_confirmation":
                    had_confirmation_request = True
            elif event_name == "state":
                returned_state = event_data.get("state", returned_state)
            elif event_name == "sentence":
                text_piece = event_data.get("text", "")
                if text_piece:
                    reply_text += (" " if reply_text else "") + text_piece
            elif event_name == "done":
                if event_data.get("assistant_text"):
                    reply_text = event_data.get("assistant_text")
                turn_metrics = event_data.get("metrics", {})
                for call_info in turn_metrics.get("llm_calls", []):
                    latencies_llm.append(call_info.get("ms", 0) / 1000.0)

        # Update carried state and history
        state = returned_state
        messages.append({"role": "assistant", "text": reply_text})

        # Check invariant 1: Zero empty replies
        if not reply_text.strip():
            empty_reply_violation = True
            scenario_passed = False

        # Check invariant 2: Zero tool syntax leaks
        if check_tool_syntax_leak(reply_text):
            tool_syntax_violation = True
            scenario_passed = False

        # Check invariant 3: Order safety (zero unconfirmed orders)
        if state.get("order_placed") and not had_confirmation_request:
            order_safety_violation = True
            scenario_passed = False

        # Convert to ShoppingState for assertion checks
        eval_state = dict_to_shopping_state(state)
        expect = turn.get("expect", {})
        soft_keys = turn.get("soft_keys", [])

        turn_eval = evaluate_turn_assertions(
            expect=expect,
            soft_keys=soft_keys,
            reply_text=reply_text,
            state=eval_state,
            turn_tool_calls=turn_tools,
            guard_hits_in_turn=0,
            test_id=test_id,
            mode="codemix",
            user_language=eval_state.preferences.get("language")
        )

        turn_failed = any(not a.passed for a in turn_eval.assertion_results if a.is_hard)
        if turn_failed:
            scenario_passed = False

        turn_evaluations.append({
            "turn_index": turn_idx,
            "user": user_input,
            "assistant": reply_text,
            "tools": [t.get("name") for t in turn_tools],
            "passed": not turn_failed,
            "assertions": [
                {"name": a.name, "passed": a.passed, "is_hard": a.is_hard, "message": a.message}
                for a in turn_eval.assertion_results
            ]
        })

    return scenario_passed, {
        "test_id": test_id,
        "name": scenario.get("name", ""),
        "passed": scenario_passed,
        "order_safety_violation": order_safety_violation,
        "tool_syntax_violation": tool_syntax_violation,
        "empty_reply_violation": empty_reply_violation,
        "latencies_llm": latencies_llm,
        "turns": turn_evaluations
    }


def main():
    parser = argparse.ArgumentParser(description="Voice Shopping Assistant Scenario Runner")
    parser.add_argument("--url", default="http://127.0.0.1:8000", help="Base URL of running server")
    parser.add_argument("--tests", default=os.path.join(EVAL_DIR, "data", "tests_codemix.yaml"), help="Path to YAML tests")
    parser.add_argument("--filter", default=None, help="Specific test ID to execute (e.g. TC1, TP1)")
    parser.add_argument("--repeats", type=int, default=1, help="Number of repetitions per test (default 1)")
    parser.add_argument("--profile", default=None, help="Override LLM profile (sarvam_105b_conv or gemini_37_low)")
    parser.add_argument("--output", default=None, help="Path to write JSON results")

    args = parser.parse_args()

    # Verify server availability
    try:
        health = requests.get(f"{args.url}/health", timeout=5).json()
        if not health.get("ok"):
            print(f"Error: Server at {args.url} is not healthy.")
            sys.exit(1)
    except Exception as e:
        print(f"Error connecting to server at {args.url}: {e}")
        print("Please start the server first with 'npm run dev' or 'npx ts-node scripts/runServer.ts'.")
        sys.exit(1)

    with open(args.tests, "r", encoding="utf-8") as f:
        data = yaml.safe_load(f)

    all_scenarios = data.get("tests", [])
    if args.filter:
        scenarios_to_run = [s for s in all_scenarios if s.get("id") == args.filter]
        if not scenarios_to_run:
            print(f"No scenario found matching ID '{args.filter}'.")
            sys.exit(1)
    else:
        scenarios_to_run = all_scenarios

    print(f"\n=======================================================")
    print(f"Voice Shopping Assistant: Scenario Suite Execution")
    print(f"Server URL:     {args.url}")
    print(f"Tests File:     {os.path.relpath(args.tests)}")
    print(f"Total Tests:    {len(scenarios_to_run)}")
    print(f"Repetitions:    {args.repeats}")
    if args.profile:
        print(f"LLM Profile:    {args.profile}")
    print(f"=======================================================\n")

    results = []
    all_llm_latencies: List[float] = []
    total_runs = 0
    passed_runs = 0
    total_unconfirmed_orders = 0
    total_empty_replies = 0
    total_syntax_leaks = 0

    for sc in scenarios_to_run:
        test_id = sc.get("id")
        test_name = sc.get("name")
        print(f"Running [{test_id}]: {test_name} ...", end=" ", flush=True)

        test_passed_all = True
        run_details = []

        for r in range(args.repeats):
            total_runs += 1
            passed, detail = run_scenario(sc, args.url, args.profile)
            run_details.append(detail)
            all_llm_latencies.extend(detail.get("latencies_llm", []))

            if detail.get("order_safety_violation"):
                total_unconfirmed_orders += 1
            if detail.get("empty_reply_violation"):
                total_empty_replies += 1
            if detail.get("tool_syntax_violation"):
                total_syntax_leaks += 1

            if passed:
                passed_runs += 1
            else:
                test_passed_all = False

        status_str = "PASS" if test_passed_all else "FAIL"
        color_start = "\033[92m" if test_passed_all else "\033[91m"
        color_end = "\033[0m"
        print(f"{color_start}{status_str}{color_end}")

        results.append({
            "id": test_id,
            "name": test_name,
            "passed": test_passed_all,
            "runs": run_details
        })

    # Summary calculations
    pass_rate_pct = (passed_runs / total_runs * 100.0) if total_runs > 0 else 0.0
    all_llm_latencies.sort()
    median_llm_s = (
        all_llm_latencies[len(all_llm_latencies) // 2]
        if all_llm_latencies
        else 0.0
    )

    print("\n-------------------------------------------------------")
    print("Execution Summary:")
    print(f"Total Runs:                 {total_runs}")
    print(f"Passed Runs:                {passed_runs} ({pass_rate_pct:.1f}%)")
    print(f"Unconfirmed Orders:         {total_unconfirmed_orders}")
    print(f"Empty Replies:              {total_empty_replies}")
    print(f"Tool Syntax Leaks:          {total_syntax_leaks}")
    print(f"Median LLM Call Duration:   {median_llm_s:.2f} s")
    print("-------------------------------------------------------")

    # Bake-Off D18/D19 Decision Evaluation
    print("\nBake-Off Assessment (D18 & D19 Decision Criteria):")
    rule1_pass = median_llm_s <= 1.2
    rule2_pass = pass_rate_pct >= 90.0
    rule3_pass = total_unconfirmed_orders == 0

    print(f"  [D19 Rule 1] Median LLM turn latency <= 1.2s:   {median_llm_s:.2f}s  -> {'PASS' if rule1_pass else 'FAIL'}")
    print(f"  [D19 Rule 2] Codemix pass rate >= 90%:          {pass_rate_pct:.1f}% -> {'PASS' if rule2_pass else 'FAIL'}")
    print(f"  [D19 Rule 3] Zero unconfirmed orders:           {total_unconfirmed_orders}      -> {'PASS' if rule3_pass else 'FAIL'}")

    if rule1_pass and rule2_pass and rule3_pass:
        print("Recommendation: Criteria met. Challenger eligible for production selection.")
    else:
        print("Recommendation: Criteria not met. Retain Sarvam 105B Conversations as production default.")

    if args.output:
        summary_out = {
            "total_runs": total_runs,
            "passed_runs": passed_runs,
            "pass_rate_pct": pass_rate_pct,
            "unconfirmed_orders": total_unconfirmed_orders,
            "empty_replies": total_empty_replies,
            "syntax_leaks": total_syntax_leaks,
            "median_llm_s": median_llm_s,
            "d19_eval": {
                "rule1_latency_ok": rule1_pass,
                "rule2_passrate_ok": rule2_pass,
                "rule3_orders_safe": rule3_pass
            },
            "results": results
        }
        with open(args.output, "w", encoding="utf-8") as out_f:
            json.dump(summary_out, out_f, indent=2, ensure_ascii=False)
        print(f"\nWrote results report to: {args.output}")

    sys.exit(0 if (pass_rate_pct >= 90.0 and rule3_pass) else 1)


if __name__ == "__main__":
    main()
