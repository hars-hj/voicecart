import re
import time
import json
import logging
from dataclasses import dataclass, field
from typing import Dict, Any, List, Optional, Tuple

from src.state import ShoppingState
from src.tools import TOOL_DEFINITIONS, execute_tool
from src.adapters.base import BaseLLMAdapter, StreamEvent
from src.assertions import evaluate_turn_assertions, TurnEvaluation
from src.telugu import classify_language

logger = logging.getLogger("eval_engine")

@dataclass
class TurnMetrics:
    time_to_first_text_token_ms: float = 0.0
    time_to_first_sentence_ms: float = 0.0
    total_turn_ms: float = 0.0
    model_calls_count: int = 0
    input_tokens: int = 0
    output_tokens: int = 0
    tool_calls_count: int = 0
    tool_errors_count: int = 0
    guard_hits_count: int = 0
    loop_overflow: bool = False
    api_errors_count: int = 0

@dataclass
class TurnRecord:
    turn_index: int
    user_message: str
    reply_text: str
    tool_calls: List[Dict[str, Any]]
    state_snapshot: Dict[str, Any]
    metrics: TurnMetrics
    evaluation: TurnEvaluation
    user_language: Optional[str] = None

@dataclass
class TestRunResult:
    test_id: str
    test_name: str
    model_name: str
    passed: bool
    clean_pass: bool
    turns: List[TurnRecord]
    total_duration_ms: float
    total_tool_calls: int
    total_tool_errors: int
    total_guard_hits: int
    total_model_calls: int
    style_violations: List[str]
    has_api_error: bool
    error_summary: str = ""
    needs_human_review: bool = False
    human_review_reason: str = ""
    mode: str = "en_pivot"
    needs_native_review: bool = False

def build_turn_system_prompt(
    base_system_prompt: str,
    state: ShoppingState,
    mode: str = "en_pivot",
    user_language: Optional[str] = None
) -> str:
    """Appends CURRENT_STATE: <compact JSON> to the base system prompt on every turn."""
    compact_state = state.to_current_state_json(mode=mode, user_language=user_language)
    return f"{base_system_prompt.strip()}\n\nCURRENT_STATE: {compact_state}"

class ConversationEngine:
    def __init__(
        self,
        base_system_prompt: str,
        adapter: BaseLLMAdapter,
        max_loop_iterations: int = 6,
        mode: str = "en_pivot"
    ):
        self.base_system_prompt = base_system_prompt
        self.adapter = adapter
        self.max_loop_iterations = max_loop_iterations
        self.mode = mode

    async def run_turn(
        self,
        user_message: str,
        state: ShoppingState,
        conversation_history: List[Dict[str, Any]],
        turn_expect: Optional[Dict[str, Any]] = None,
        soft_keys: Optional[List[str]] = None,
        test_id: str = "",
        test_needs_native_review: bool = False,
    ) -> TurnRecord:
        state.current_turn_index += 1
        t_turn_start = time.perf_counter()

        metrics = TurnMetrics()
        turn_tool_calls: List[Dict[str, Any]] = []
        guard_hits_before = state.guard_hits

        # Classify user language if in codemix mode
        user_language = classify_language(user_message) if self.mode == "codemix" else None

        # Append new user message to history
        conversation_history.append({"role": "user", "content": user_message})

        final_reply_text = ""
        first_token_time: Optional[float] = None
        first_sentence_time: Optional[float] = None
        accumulated_text = ""

        iteration = 0
        while iteration < self.max_loop_iterations:
            iteration += 1
            metrics.model_calls_count += 1

            turn_prompt = build_turn_system_prompt(
                self.base_system_prompt,
                state,
                mode=self.mode,
                user_language=user_language
            )

            call_text = ""
            call_tool_calls: List[Dict[str, Any]] = []

            try:
                async for event in self.adapter.generate_with_retry(
                    system_prompt=turn_prompt,
                    messages=conversation_history,
                    tools=TOOL_DEFINITIONS,
                ):
                    if event.type == "text_delta" and event.text:
                        call_text += event.text

                        # Track TTFT / TTFS
                        now = time.perf_counter()
                        if first_token_time is None:
                            first_token_time = now
                        accumulated_text += event.text
                        if first_sentence_time is None and re.search(r"[.?!।\n]", accumulated_text):
                            first_sentence_time = now

                    elif event.type == "tool_call":
                        call_tool_calls.append({
                            "id": event.tool_call_id or f"tc_{len(call_tool_calls)}",
                            "name": event.tool_name,
                            "args": event.tool_args or {},
                            "thought_signature": getattr(event, "thought_signature", None),
                        })

                    elif event.type == "usage":
                        if event.input_tokens:
                            metrics.input_tokens += event.input_tokens
                        if event.output_tokens:
                            metrics.output_tokens += event.output_tokens

                    elif event.type == "error":
                        metrics.api_errors_count += 1
                        logger.error(f"API error event in turn {state.current_turn_index}: {event.error_message}")

            except Exception as e:
                metrics.api_errors_count += 1
                logger.error(f"Generation failure: {e}", exc_info=True)
                call_text = f"Error during generation: {e}"

            # Check if model produced tool calls
            if call_tool_calls:
                # Add assistant message with tool calls to history
                conversation_history.append({
                    "role": "assistant",
                    "content": call_text or None,
                    "tool_calls": [
                        {
                            "id": tc["id"],
                            "function": {"name": tc["name"], "args": tc["args"]},
                            "thought_signature": tc.get("thought_signature"),
                        }
                        for tc in call_tool_calls
                    ]
                })

                # Execute all parallel tool calls and return together
                for tc in call_tool_calls:
                    t_tool_0 = time.perf_counter()
                    t_name = tc["name"]
                    t_args = tc["args"]
                    t_res = execute_tool(state, t_name, t_args)
                    t_tool_dur = round((time.perf_counter() - t_tool_0) * 1000, 2)

                    metrics.tool_calls_count += 1
                    if t_res.get("status") == "error":
                        metrics.tool_errors_count += 1

                    recorded_tc = {
                        "id": tc["id"],
                        "name": t_name,
                        "args": t_args,
                        "result": t_res,
                        "duration_ms": t_tool_dur,
                    }
                    turn_tool_calls.append(recorded_tc)

                    # Append tool result to conversation history
                    conversation_history.append({
                        "role": "tool",
                        "name": t_name,
                        "tool_call_id": tc["id"],
                        "content": t_res,
                    })

                # Reset final text tracking since tools intervened
                first_token_time = None
                first_sentence_time = None
                accumulated_text = ""
                continue

            else:
                # Final response reached (no tool calls)
                final_reply_text = call_text
                conversation_history.append({
                    "role": "assistant",
                    "content": final_reply_text
                })
                break

        if iteration >= self.max_loop_iterations and not final_reply_text:
            metrics.loop_overflow = True
            state.loop_overflow = True
            final_reply_text = "I encountered a loop limit while processing your request."
            conversation_history.append({
                "role": "assistant",
                "content": final_reply_text
            })

        t_turn_end = time.perf_counter()
        metrics.total_turn_ms = round((t_turn_end - t_turn_start) * 1000, 2)
        if first_token_time is not None:
            metrics.time_to_first_text_token_ms = round((first_token_time - t_turn_start) * 1000, 2)
        else:
            metrics.time_to_first_text_token_ms = metrics.total_turn_ms

        if first_sentence_time is not None:
            metrics.time_to_first_sentence_ms = round((first_sentence_time - t_turn_start) * 1000, 2)
        else:
            metrics.time_to_first_sentence_ms = metrics.total_turn_ms

        guard_hits_in_turn = state.guard_hits - guard_hits_before
        metrics.guard_hits_count = guard_hits_in_turn

        # Evaluate assertions
        evaluation = evaluate_turn_assertions(
            expect=turn_expect or {},
            soft_keys=soft_keys or [],
            reply_text=final_reply_text,
            state=state,
            turn_tool_calls=turn_tool_calls,
            guard_hits_in_turn=guard_hits_in_turn,
            test_id=test_id,
            mode=self.mode,
            user_language=user_language,
            test_needs_native_review=test_needs_native_review,
        )

        return TurnRecord(
            turn_index=state.current_turn_index,
            user_message=user_message,
            reply_text=final_reply_text,
            tool_calls=turn_tool_calls,
            state_snapshot=state.to_snapshot(),
            metrics=metrics,
            evaluation=evaluation,
            user_language=user_language,
        )

    async def run_test_case(self, test_def: Dict[str, Any]) -> TestRunResult:
        """Runs all turns of a test case definition and returns the aggregated TestRunResult."""
        test_id = test_def["id"]
        test_name = test_def.get("name", test_id)
        needs_native_review = bool(test_def.get("needs_native_review", False))
        initial_cart = (test_def.get("initial_state") or {}).get("cart")

        state = ShoppingState(initial_cart=initial_cart)
        conversation_history: List[Dict[str, Any]] = []
        turn_records: List[TurnRecord] = []

        all_style_violations: List[str] = []
        t0 = time.perf_counter()

        for turn_data in test_def.get("turns", []):
            user_msg = turn_data["user"]
            expect = turn_data.get("expect", {})
            soft_keys = turn_data.get("soft", [])
            if isinstance(soft_keys, dict):
                soft_keys = list(soft_keys.keys())

            record = await self.run_turn(
                user_message=user_msg,
                state=state,
                conversation_history=conversation_history,
                turn_expect=expect,
                soft_keys=soft_keys,
                test_id=test_id,
                test_needs_native_review=needs_native_review,
            )
            turn_records.append(record)
            all_style_violations.extend(record.evaluation.style_violations)

        total_duration = round((time.perf_counter() - t0) * 1000, 2)
        all_passed = all(tr.evaluation.hard_passed for tr in turn_records)
        clean_pass = all_passed and all(tr.evaluation.clean_pass for tr in turn_records)
        has_api_err = any(tr.metrics.api_errors_count > 0 for tr in turn_records)

        failed_reasons = []
        for tr in turn_records:
            if not tr.evaluation.hard_passed:
                fails = [r.message for r in tr.evaluation.assertion_results if r.is_hard and not r.passed]
                failed_reasons.append(f"Turn {tr.turn_index}: {'; '.join(fails)}")

        needs_review = any(tr.evaluation.needs_human_review for tr in turn_records) or needs_native_review
        review_reasons = "; ".join(set(tr.evaluation.human_review_reason for tr in turn_records if tr.evaluation.needs_human_review))

        return TestRunResult(
            test_id=test_id,
            test_name=test_name,
            model_name=self.adapter.name,
            passed=all_passed,
            clean_pass=clean_pass,
            turns=turn_records,
            total_duration_ms=total_duration,
            total_tool_calls=sum(tr.metrics.tool_calls_count for tr in turn_records),
            total_tool_errors=sum(tr.metrics.tool_errors_count for tr in turn_records),
            total_guard_hits=sum(tr.metrics.guard_hits_count for tr in turn_records),
            total_model_calls=sum(tr.metrics.model_calls_count for tr in turn_records),
            style_violations=all_style_violations,
            has_api_error=has_api_err,
            error_summary=" | ".join(failed_reasons),
            needs_human_review=needs_review,
            human_review_reason=review_reasons,
            mode=self.mode,
            needs_native_review=needs_native_review,
        )
