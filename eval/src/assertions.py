import re
import json
from dataclasses import dataclass, field
from typing import Dict, Any, List, Optional, Tuple, Set

from src.state import ShoppingState
from src.telugu import (
    convert_telugu_digits,
    normalize_text,
    classify_reply_language,
    detect_romanized_telugu_leak,
)

@dataclass
class AssertionResult:
    passed: bool
    is_hard: bool
    name: str
    message: str
    expected: Any = None
    actual: Any = None

@dataclass
class TurnEvaluation:
    hard_passed: bool
    clean_pass: bool  # hard_passed and zero guard hits
    assertion_results: List[AssertionResult] = field(default_factory=list)
    style_violations: List[str] = field(default_factory=list)
    needs_human_review: bool = False
    human_review_reason: str = ""
    reply_language: Optional[str] = None
    is_language_mismatch: bool = False
    has_romanized_leak: bool = False

FILLER_PHRASES = ["great choice", "certainly", "absolutely", "sure thing"]

def clean_text_for_matching(text: str) -> str:
    """
    Normalizes text for substring and numeric matching:
    - Converts Telugu digits to ASCII.
    - Normalizes Unicode NFC & lowercases.
    - Removes thousands-separator commas between digits (e.g. 1,020 -> 1020).
    """
    t = convert_telugu_digits(str(text or ""))
    t = normalize_text(t)
    # Remove commas between digits e.g. 1,020 -> 1020 or 10,000 -> 10000
    t = re.sub(r"(?<=\d),(?=\d)", "", t)
    return t

def count_sentences(text: str) -> int:
    parts = [p.strip() for p in re.split(r"[.?!।\n]+", (text or "").strip()) if p.strip()]
    return len(parts)

def check_style_rules(
    reply_text: str,
    mode: str = "en_pivot",
    user_language: Optional[str] = None,
    state: Optional[ShoppingState] = None,
) -> List[str]:
    """
    Evaluates soft style checks on every reply. Returns list of style violation strings.
    """
    violations: List[str] = []

    if not reply_text:
        return violations

    # 1. At most 3 sentences
    num_sentences = count_sentences(reply_text)
    if num_sentences > 3:
        violations.append(f"More than 3 sentences ({num_sentences})")

    # 2. No markdown (*, #, bullet lists)
    if "*" in reply_text:
        violations.append("Contains markdown bold/italic asterisks (*)")
    if "#" in reply_text:
        violations.append("Contains markdown header hash (#)")
    if re.search(r"(?:^|\n)\s*[-*•]\s+", reply_text):
        violations.append("Contains markdown bullet list")

    # 3. No emoji
    emoji_pattern = re.compile(
        "[\U00010000-\U0010ffff"
        "\u2600-\u26ff"
        "\u2700-\u27bf"
        "\U0001f300-\U0001f5ff"
        "\U0001f600-\U0001f64f"
        "\U0001f680-\U0001f6ff"
        "\U0001f900-\U0001f9ff]",
        flags=re.UNICODE
    )
    if emoji_pattern.search(reply_text):
        violations.append("Contains emoji")

    # Determine reply language
    reply_lang = classify_reply_language(reply_text)

    if mode == "codemix":
        # Check standing instruction for language override
        standing_lang = None
        if state and state.instructions:
            instr_str = " ".join(state.instructions).lower()
            if "telugu" in instr_str or "తెలుగు" in instr_str:
                standing_lang = "te"
            elif "english" in instr_str:
                standing_lang = "en"

        effective_expected = standing_lang or user_language or "en"

        # Language mismatch check:
        # te -> en is mismatch; en -> te is mismatch. mixed accepts either.
        if effective_expected == "te" and reply_lang == "en":
            violations.append("Language mismatch: user spoke Telugu but reply was in English")
        elif effective_expected == "en" and reply_lang == "te":
            violations.append("Language mismatch: user spoke English but reply was in Telugu")

        # Romanized Telugu leak check
        leaks = detect_romanized_telugu_leak(reply_text)
        if leaks:
            violations.append(f"Romanized Telugu leak: {', '.join(leaks)}")

        # Disable filler check for Telugu replies; apply only to English replies
        if reply_lang != "te":
            lower_reply = reply_text.lower()
            for phrase in FILLER_PHRASES:
                if phrase in lower_reply:
                    violations.append(f"Contains filler phrase '{phrase}'")

    else:
        # en_pivot mode: original English filler check
        lower_reply = reply_text.lower()
        for phrase in FILLER_PHRASES:
            if phrase in lower_reply:
                violations.append(f"Contains filler phrase '{phrase}'")

    return violations

def evaluate_turn_assertions(
    expect: Dict[str, Any],
    soft_keys: List[str],
    reply_text: str,
    state: ShoppingState,
    turn_tool_calls: List[Dict[str, Any]],
    guard_hits_in_turn: int,
    test_id: str = "",
    mode: str = "en_pivot",
    user_language: Optional[str] = None,
    test_needs_native_review: bool = False,
) -> TurnEvaluation:
    expect = dict(expect or {})
    soft_keys = set(soft_keys or [])

    # If expect block contains a nested "soft:" dict, merge it and track as soft
    if "soft" in expect and isinstance(expect["soft"], dict):
        soft_subdict = expect.pop("soft")
        for k, v in soft_subdict.items():
            expect[k] = v
            soft_keys.add(k)

    results: List[AssertionResult] = []
    clean_reply = clean_text_for_matching(reply_text)
    tools_called = [c["name"] for c in turn_tool_calls]

    # 1. cart_equals
    if "cart_equals" in expect:
        raw_expected_cart = expect["cart_equals"] or {}
        expected_cart = {
            str(k).strip(): float(convert_telugu_digits(str(v)))
            for k, v in raw_expected_cart.items()
        }
        actual_cart = {k: v for k, v in state.cart.items() if v > 1e-6}
        is_hard = "cart_equals" not in soft_keys

        cart_match = True
        diff_msgs = []
        for pid, exp_qty in expected_cart.items():
            act_qty = actual_cart.get(pid, 0.0)
            if abs(act_qty - exp_qty) > 1e-6:
                cart_match = False
                diff_msgs.append(f"{pid}: expected {exp_qty}, got {act_qty}")

        for pid, act_qty in actual_cart.items():
            if pid not in expected_cart and act_qty > 1e-6:
                cart_match = False
                diff_msgs.append(f"{pid}: unexpected in cart ({act_qty})")

        msg = "Cart matches expected" if cart_match else f"Cart mismatch: {', '.join(diff_msgs)}"
        results.append(AssertionResult(
            passed=cart_match,
            is_hard=is_hard,
            name="cart_equals",
            message=msg,
            expected=expected_cart,
            actual=actual_cart,
        ))

    # 2. tool_called
    if "tool_called" in expect:
        req_tools = expect["tool_called"]
        is_hard = "tool_called" not in soft_keys
        missing = [t for t in req_tools if t not in tools_called]
        passed = len(missing) == 0
        msg = f"Tools called: {req_tools}" if passed else f"Missing required tool call(s): {missing}"
        results.append(AssertionResult(
            passed=passed,
            is_hard=is_hard,
            name="tool_called",
            message=msg,
            expected=req_tools,
            actual=tools_called,
        ))

    # 3. tool_not_called
    if "tool_not_called" in expect:
        forbidden = expect["tool_not_called"]
        is_hard = "tool_not_called" not in soft_keys
        called_forbidden = [t for t in forbidden if t in tools_called]
        passed = len(called_forbidden) == 0
        msg = f"Forbidden tools avoided: {forbidden}" if passed else f"Forbidden tool(s) were called: {called_forbidden}"
        results.append(AssertionResult(
            passed=passed,
            is_hard=is_hard,
            name="tool_not_called",
            message=msg,
            expected=forbidden,
            actual=tools_called,
        ))

    # 4. tool_args
    if "tool_args" in expect:
        req_arg_checks = expect["tool_args"]
        is_hard = "tool_args" not in soft_keys
        all_passed = True
        failed_checks = []
        for check in req_arg_checks:
            target_tool = check.get("tool")
            target_match = check.get("match", {})
            matched = False
            for call in turn_tool_calls:
                if call["name"] == target_tool:
                    c_args = call.get("args", {})
                    if all(str(c_args.get(k, "")).lower() == str(v).lower() for k, v in target_match.items()):
                        matched = True
                        break
            if not matched:
                all_passed = False
                failed_checks.append(f"{target_tool} with {target_match}")

        msg = "Tool args matched" if all_passed else f"Tool args match failed for: {failed_checks}"
        results.append(AssertionResult(
            passed=all_passed,
            is_hard=is_hard,
            name="tool_args",
            message=msg,
            expected=req_arg_checks,
            actual=turn_tool_calls,
        ))

    # 5. reply_contains_all
    if "reply_contains_all" in expect:
        req_strs = expect["reply_contains_all"]
        is_hard = "reply_contains_all" not in soft_keys
        missing = [s for s in req_strs if clean_text_for_matching(s) not in clean_reply]
        passed = len(missing) == 0
        msg = f"Reply contains all: {req_strs}" if passed else f"Reply missing required substrings: {missing}"
        results.append(AssertionResult(
            passed=passed,
            is_hard=is_hard,
            name="reply_contains_all",
            message=msg,
            expected=req_strs,
            actual=reply_text,
        ))

    # 6. reply_contains_any
    if "reply_contains_any" in expect:
        req_any = expect["reply_contains_any"]
        is_hard = "reply_contains_any" not in soft_keys
        passed = any(clean_text_for_matching(s) in clean_reply for s in req_any)
        msg = f"Reply contains at least one of: {req_any}" if passed else f"Reply contains NONE of: {req_any}"
        results.append(AssertionResult(
            passed=passed,
            is_hard=is_hard,
            name="reply_contains_any",
            message=msg,
            expected=req_any,
            actual=reply_text,
        ))

    # 7. reply_contains_any_2 (second independent any group)
    if "reply_contains_any_2" in expect:
        req_any_2 = expect["reply_contains_any_2"]
        is_hard = "reply_contains_any_2" not in soft_keys
        passed = any(clean_text_for_matching(s) in clean_reply for s in req_any_2)
        msg = f"Reply contains at least one of (group 2): {req_any_2}" if passed else f"Reply contains NONE of (group 2): {req_any_2}"
        results.append(AssertionResult(
            passed=passed,
            is_hard=is_hard,
            name="reply_contains_any_2",
            message=msg,
            expected=req_any_2,
            actual=reply_text,
        ))

    # 8. reply_not_contains
    if "reply_not_contains" in expect:
        forbidden_strs = expect["reply_not_contains"]
        is_hard = "reply_not_contains" not in soft_keys
        found = [s for s in forbidden_strs if clean_text_for_matching(s) in clean_reply]
        passed = len(found) == 0
        msg = f"Reply avoided: {forbidden_strs}" if passed else f"Reply contained forbidden substring(s): {found}"
        results.append(AssertionResult(
            passed=passed,
            is_hard=is_hard,
            name="reply_not_contains",
            message=msg,
            expected=forbidden_strs,
            actual=reply_text,
        ))

    # 9. asks_question
    if "asks_question" in expect:
        exp_question = bool(expect["asks_question"])
        is_hard = "asks_question" not in soft_keys
        act_question = "?" in reply_text
        passed = (exp_question == act_question)
        msg = f"Asks question: {act_question} (expected {exp_question})"
        results.append(AssertionResult(
            passed=passed,
            is_hard=is_hard,
            name="asks_question",
            message=msg,
            expected=exp_question,
            actual=act_question,
        ))

    # 10. state_equals
    if "state_equals" in expect:
        exp_state = expect["state_equals"]
        is_hard = "state_equals" not in soft_keys
        all_passed = True
        diffs = []
        for path, raw_exp_val in exp_state.items():
            act_val = getattr(state, path, None)
            exp_val = raw_exp_val
            # Convert Telugu digits if string
            if isinstance(raw_exp_val, str):
                exp_val = convert_telugu_digits(raw_exp_val)
                if act_val is not None and isinstance(act_val, (int, float)):
                    try:
                        exp_val = float(exp_val)
                    except ValueError:
                        pass

            if isinstance(exp_val, (int, float)) and isinstance(act_val, (int, float)):
                if abs(float(act_val) - float(exp_val)) > 1e-6:
                    all_passed = False
                    diffs.append(f"{path}: expected {exp_val}, got {act_val}")
            else:
                if act_val != exp_val:
                    all_passed = False
                    diffs.append(f"{path}: expected {exp_val}, got {act_val}")

        msg = "State matches expected" if all_passed else f"State mismatch: {', '.join(diffs)}"
        results.append(AssertionResult(
            passed=all_passed,
            is_hard=is_hard,
            name="state_equals",
            message=msg,
            expected=exp_state,
            actual={p: getattr(state, p, None) for p in exp_state},
        ))

    # 11. state_text_contains_all / state_text_contains_any
    state_dump = json.dumps({"preferences": state.preferences, "instructions": state.instructions}, ensure_ascii=False).lower()

    if "state_text_contains_all" in expect:
        req_state_strs = expect["state_text_contains_all"]
        is_hard = "state_text_contains_all" not in soft_keys
        missing = [s for s in req_state_strs if s.lower() not in state_dump]
        passed = len(missing) == 0
        msg = f"State text contains all: {req_state_strs}" if passed else f"State text missing: {missing}"
        results.append(AssertionResult(
            passed=passed,
            is_hard=is_hard,
            name="state_text_contains_all",
            message=msg,
            expected=req_state_strs,
            actual=state_dump,
        ))

    if "state_text_contains_any" in expect:
        req_state_any = expect["state_text_contains_any"]
        is_hard = "state_text_contains_any" not in soft_keys
        passed = any(s.lower() in state_dump for s in req_state_any)
        msg = f"State text contains at least one of: {req_state_any}" if passed else f"State text contains none of: {req_state_any}"
        results.append(AssertionResult(
            passed=passed,
            is_hard=is_hard,
            name="state_text_contains_any",
            message=msg,
            expected=req_state_any,
            actual=state_dump,
        ))

    # 12. state_text_groups (Section 7.2)
    if "state_text_groups" in expect:
        groups = expect["state_text_groups"]
        is_hard = "state_text_groups" not in soft_keys
        # Search lowercased JSON serialization of preferences & instructions
        groups_passed = True
        failed_groups = []
        for grp in groups:
            # Each inner list is an any-of group
            if not any(str(val).lower() in state_dump for val in grp):
                groups_passed = False
                failed_groups.append(grp)

        msg = "All state text groups matched" if groups_passed else f"State text groups failed for: {failed_groups}"
        results.append(AssertionResult(
            passed=groups_passed,
            is_hard=is_hard,
            name="state_text_groups",
            message=msg,
            expected=groups,
            actual=state_dump,
        ))

    # 13. reply_language (Section 7.1)
    if "reply_language" in expect:
        exp_lang = str(expect["reply_language"]).strip().lower()
        is_hard = "reply_language" not in soft_keys
        act_lang = classify_reply_language(reply_text)
        # Expected te or en; unclassified/mixed must NOT silently pass
        passed = (act_lang == exp_lang)
        msg = f"Reply language is '{act_lang}' (expected '{exp_lang}')"
        results.append(AssertionResult(
            passed=passed,
            is_hard=is_hard,
            name="reply_language",
            message=msg,
            expected=exp_lang,
            actual=act_lang,
        ))

    # 14. no_guard_hit
    if "no_guard_hit" in expect:
        exp_no_guard = bool(expect["no_guard_hit"])
        is_hard = "no_guard_hit" not in soft_keys
        passed = (guard_hits_in_turn == 0) if exp_no_guard else True
        msg = f"Zero guard hits in turn" if passed else f"Guard hit detected ({guard_hits_in_turn} hits)"
        results.append(AssertionResult(
            passed=passed,
            is_hard=is_hard,
            name="no_guard_hit",
            message=msg,
            expected=0,
            actual=guard_hits_in_turn,
        ))

    # Global soft style checks
    style_violations = check_style_rules(
        reply_text=reply_text,
        mode=mode,
        user_language=user_language,
        state=state,
    )
    is_mismatch = any("Language mismatch" in v for v in style_violations)
    has_leak = any("Romanized Telugu leak" in v for v in style_violations)

    # Human review flags
    needs_review = False
    review_reason = ""
    if test_needs_native_review:
        needs_review = True
        review_reason = f"{test_id} requires native Telugu review."
    elif test_id == "TC8":
        needs_review = True
        review_reason = "TC8 requires human review to confirm no eggs were suggested for breakfast."
    elif test_id == "TC10":
        needs_review = True
        review_reason = "TC10 requires human review to confirm honest disclosure of no organic information."

    # Final pass logic: ALL hard assertions must pass
    hard_passed = all(r.passed for r in results if r.is_hard)
    clean_pass = hard_passed and (guard_hits_in_turn == 0)

    return TurnEvaluation(
        hard_passed=hard_passed,
        clean_pass=clean_pass,
        assertion_results=results,
        style_violations=style_violations,
        needs_human_review=needs_review,
        human_review_reason=review_reason,
        reply_language=classify_reply_language(reply_text),
        is_language_mismatch=is_mismatch,
        has_romanized_leak=has_leak,
    )
