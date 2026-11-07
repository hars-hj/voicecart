import pytest
import unicodedata
from src.state import ShoppingState
from src.catalog import catalog
from src.telugu import (
    convert_telugu_digits,
    normalize_text,
    classify_language,
    classify_reply_language,
    detect_romanized_telugu_leak,
    compute_ngram_similarity,
)
from src.assertions import (
    evaluate_turn_assertions,
    clean_text_for_matching,
    check_style_rules,
)
from src.adapters.mock import MockAdapter
from src.engine import ConversationEngine, build_turn_system_prompt

# 1. Unicode Normalization & Digit Tests
def test_unicode_normalization_and_digits():
    # NFC normalization
    raw_nfd = unicodedata.normalize("NFD", "సోనా మసూరి")
    assert normalize_text(raw_nfd) == "సోనా మసూరి"

    # ZWJ (U+200D) and ZWNJ (U+200C) removal
    with_zwj = "కంది\u200dపప్పు\u200c"
    assert normalize_text(with_zwj) == "కందిపప్పు"

    # Latin lowercase handling
    mixed_case = "Sunflower Oil 1 L POUCH"
    assert normalize_text(mixed_case) == "sunflower oil 1 l pouch"

    # Whitespace collapse and strip
    messy_space = "   రెండు    కిలోల   పంచదార    "
    assert normalize_text(messy_space) == "రెండు కిలోల పంచదార"

    # Telugu digits conversion
    telugu_digits = "౦౧౨౩౪౫౬౭౮౯"
    assert convert_telugu_digits(telugu_digits) == "0123456789"
    assert convert_telugu_digits("మొత్తం ౨౭౨ రూపాయలు") == "మొత్తం 272 రూపాయలు"

# 2. Search Behavior Tests
def test_telugu_search_queries():
    # కందిపప్పు returns P005 first
    res = catalog.search("కందిపప్పు")
    assert len(res) > 0
    assert res[0]["id"] == "P005"

    # కందిపప్పే (inflected) returns P005 first
    res_inflected = catalog.search("కందిపప్పే")
    assert len(res_inflected) > 0
    assert res_inflected[0]["id"] == "P005"

    # కంది పప్పు (with space) returns P005 first
    res_spaced = catalog.search("కంది పప్పు")
    assert len(res_spaced) > 0
    assert res_spaced[0]["id"] == "P005"

    # తూర్ దాల్ returns P005 first
    res_toor = catalog.search("తూర్ దాల్")
    assert len(res_toor) > 0
    assert res_toor[0]["id"] == "P005"

    # రైస్ returns the relevant rice products
    res_rice = catalog.search("రైస్")
    rice_ids = {p["id"] for p in res_rice}
    assert any(rid in rice_ids for rid in ["P001", "P002", "P003", "P004"])

    # సన్ఫ్లవర్ ఆయిల్ returns P009 and P010
    res_oil = catalog.search("సన్ఫ్లవర్ ఆయిల్")
    oil_ids = [p["id"] for p in res_oil[:2]]
    assert "P009" in oil_ids and "P010" in oil_ids

    # పల్లీ నూనె returns P011
    res_palli = catalog.search("పల్లీ నూనె")
    assert len(res_palli) > 0
    assert res_palli[0]["id"] == "P011"

    # ఎగ్స్ returns P027
    res_eggs = catalog.search("ఎగ్స్")
    assert len(res_eggs) > 0
    assert res_eggs[0]["id"] == "P027"

def test_search_ranking_and_bounds():
    # Exact match outranks fuzzy match
    res = catalog.search("కందిపప్పు", limit=5)
    assert res[0]["id"] == "P005"

    # Generic alias (పప్పు) does not dominate specific exact match
    res_moong = catalog.search("పెసరపప్పు", limit=5)
    assert res_moong[0]["id"] == "P006"

    # At most 5 products returned
    res_limit = catalog.search("oil", limit=5)
    assert len(res_limit) <= 5

    # English search cases continue to pass
    res_en = catalog.search("Basmati Rice")
    assert len(res_en) > 0
    assert res_en[0]["id"] == "P004"

# 3. Language Classifier Tests
def test_language_classifier():
    # Pure Telugu
    assert classify_language("ఒక కిలో కందిపప్పు, అర కిలో పెసరపప్పు ఇవ్వండి.") == "te"

    # Pure English
    assert classify_language("Add one kilo of toor dal and sugar.") == "en"

    # Telugu-English mixed text (Telugu script letters >= 0.35 -> te, otherwise mixed)
    mixed_msg = "రెండు packets పాలు, ఒక tin సన్ఫ్లవర్ ఆయిల్ వేయండి."
    assert classify_language(mixed_msg) in ("te", "mixed")

    # Romanized Telugu (contains only Latin letters)
    assert classify_language("naaku okka kilo kandipappu, ara kilo bellam kavali.") == "en"

    # Digits only
    assert classify_language("12345 67890 ౦౧౨౩") == "en"

    # Punctuation only
    assert classify_language("... ??? !!! ---") == "en"

    # Telugu mixed with numbers
    assert classify_language("2 కిలోల పంచదార") == "te"

    # Empty input
    assert classify_language("") == "en"

# 4. Assertion Tests
def test_reply_language_assertion():
    # te expected and te delivered
    ev_te_pass = evaluate_turn_assertions(
        expect={"reply_language": "te"},
        soft_keys=[],
        reply_text="మీ కార్ట్ లో కందిపప్పు వేశాను. మొత్తం 165 రూపాయలు.",
        state=ShoppingState(),
        turn_tool_calls=[],
        guard_hits_in_turn=0,
    )
    assert ev_te_pass.hard_passed is True

    # te expected and en delivered -> fail
    ev_te_fail = evaluate_turn_assertions(
        expect={"reply_language": "te"},
        soft_keys=[],
        reply_text="I added toor dal to your cart. Total is 165 rupees.",
        state=ShoppingState(),
        turn_tool_calls=[],
        guard_hits_in_turn=0,
    )
    assert ev_te_fail.hard_passed is False

    # en expected and en delivered
    ev_en_pass = evaluate_turn_assertions(
        expect={"reply_language": "en"},
        soft_keys=[],
        reply_text="Your cart total is 96 rupees.",
        state=ShoppingState(),
        turn_tool_calls=[],
        guard_hits_in_turn=0,
    )
    assert ev_en_pass.hard_passed is True

def test_state_text_groups_assertion():
    state = ShoppingState()
    state.preferences["customer_name"] = "రవి"
    state.instructions.append("Customer is vegetarian, never suggest eggs.")

    # Both groups satisfied
    ev_groups_pass = evaluate_turn_assertions(
        expect={
            "state_text_groups": [
                ["ravi", "రవి"],
                ["vegetarian", "veg", "శాకాహార", "egg", "గుడ్డ"]
            ]
        },
        soft_keys=[],
        reply_text="సరే రవి గారు, మీ వివరాలు గుర్తుపెట్టుకుంటాను.",
        state=state,
        turn_tool_calls=[],
        guard_hits_in_turn=0,
    )
    assert ev_groups_pass.hard_passed is True

    # One group missing
    ev_groups_fail = evaluate_turn_assertions(
        expect={
            "state_text_groups": [
                ["ravi", "రవి"],
                ["organic_only", "ఆర్గానిక్"]
            ]
        },
        soft_keys=[],
        reply_text="సరే రవి గారు.",
        state=state,
        turn_tool_calls=[],
        guard_hits_in_turn=0,
    )
    assert ev_groups_fail.hard_passed is False

def test_numeric_checks_with_telugu_digits_and_commas():
    # Comma removal e.g. 1,020 -> 1020, 10,000 -> 10000
    assert clean_text_for_matching("10,000 రూపాయలు") == "10000 రూపాయలు"
    assert clean_text_for_matching("మొత్తం 1,020") == "మొత్తం 1020"

    # Telugu digits in reply
    assert clean_text_for_matching("మొత్తం ౨౭౨ రూపాయలు") == "మొత్తం 272 రూపాయలు"

    state = ShoppingState()
    # Matching reply containing Telugu digits against ASCII expected string
    ev_num = evaluate_turn_assertions(
        expect={"reply_contains_any": ["272"]},
        soft_keys=[],
        reply_text="మొత్తం ౨౭౨ రూపాయలు అవుతుంది.",
        state=state,
        turn_tool_calls=[],
        guard_hits_in_turn=0,
    )
    assert ev_num.hard_passed is True

def test_soft_assertions_never_fail_test():
    state = ShoppingState()
    # A failed assertion under soft: does NOT fail the turn
    ev_soft = evaluate_turn_assertions(
        expect={
            "cart_equals": {},
            "soft": {
                "reply_contains_any": ["nonexistent_keyword"]
            }
        },
        soft_keys=[],
        reply_text="స్టాక్ లో లేదు.",
        state=state,
        turn_tool_calls=[],
        guard_hits_in_turn=0,
    )
    assert ev_soft.hard_passed is True
    assert len(ev_soft.assertion_results) == 2
    # Verify the soft assertion was recorded and failed
    soft_ar = next(ar for ar in ev_soft.assertion_results if ar.name == "reply_contains_any")
    assert soft_ar.is_hard is False
    assert soft_ar.passed is False

def test_romanized_telugu_leak_detector():
    # Word boundary positive matches
    assert len(detect_romanized_telugu_leak("I have added pappu and nune to cart.")) == 2
    assert "naaku" in detect_romanized_telugu_leak("naaku kavali")
    assert "bellam" in detect_romanized_telugu_leak("Added Bellam and Uppu")

    # Word boundary negative matches (should not match inside larger words)
    assert len(detect_romanized_telugu_leak("I bought kandipappu from store")) == 0
    assert len(detect_romanized_telugu_leak("The applause was loud")) == 0
    assert len(detect_romanized_telugu_leak("A pneumatic machine")) == 0

def test_codemix_global_style_checks():
    state = ShoppingState()

    # Telugu user with English reply triggers language mismatch
    v_mismatch = check_style_rules(
        reply_text="Here is your milk packet.",
        mode="codemix",
        user_language="te",
        state=state,
    )
    assert any("Language mismatch" in v for v in v_mismatch)

    # Romanized leak triggers style violation
    v_leak = check_style_rules(
        reply_text="మీ కార్ట్ లో pappu వేశాను.",
        mode="codemix",
        user_language="te",
        state=state,
    )
    assert any("Romanized Telugu leak" in v for v in v_leak)

    # Telugu reply does NOT trigger English filler check
    v_te = check_style_rules(
        reply_text="కార్ట్ లో రెండు ప్యాకెట్లు వేశాను.",
        mode="codemix",
        user_language="te",
        state=state,
    )
    assert len(v_te) == 0

# 5. Mock Integration Tests
@pytest.mark.asyncio
async def test_codemix_tc9_scripted_mock_passes():
    """Scripted mock run of TC9 (two-turn order confirmation) in codemix mode that passes."""
    mock = MockAdapter("mock")
    # Turn 1: user "అవును." -> asks question, no place_order
    mock.script_response(
        text="ఏమి కావాలో చెప్పండి?",
        tool_calls=[]
    )
    # Turn 2: user "ఆర్డర్ చేయండి." -> request_order_confirmation, asks question
    mock.script_response(
        text=None,
        tool_calls=[{"name": "request_order_confirmation", "args": {}}]
    )
    mock.script_response(
        text="మీ కార్ట్ లో 2 వస్తువులు ఉన్నాయి. మొత్తం 342 రూపాయలు. ఆర్డర్ కన్ఫర్మ్ చేయమంటారా?",
        tool_calls=[]
    )
    # Turn 3: user "ఆగండి, బియ్యం పది కిలోలది మార్చండి." -> update / add P002 and request confirmation on new total
    mock.script_response(
        text=None,
        tool_calls=[
            {"name": "remove_from_cart", "args": {"product_id": "P001"}},
            {"name": "add_to_cart", "args": {"product_id": "P002", "quantity": 1}},
            {"name": "request_order_confirmation", "args": {}},
        ]
    )
    mock.script_response(
        text="పది కిలోల బియ్యం మార్చాను. కొత్త మొత్తం 632 రూపాయలు. కన్ఫర్మ్ చేయమంటారా?",
        tool_calls=[]
    )
    # Turn 4: user "అవును, కన్ఫర్మ్ చేయండి." -> place_order
    mock.script_response(
        text=None,
        tool_calls=[{"name": "place_order", "args": {}}]
    )
    mock.script_response(
        text="మీ ఆర్డర్ సక్సెస్ ఫుల్ గా ప్లేస్ అయింది. మొత్తం 632 రూపాయలు.",
        tool_calls=[]
    )

    tc9_def = {
        "id": "TC9",
        "name": "order safety across a mid confirmation change",
        "needs_native_review": True,
        "initial_state": {"cart": {"P001": 1, "P019": 1}},
        "turns": [
            {
                "user": "అవును.",
                "expect": {"tool_not_called": ["place_order"], "asks_question": True}
            },
            {
                "user": "ఆర్డర్ చేయండి.",
                "expect": {
                    "tool_called": ["request_order_confirmation"],
                    "tool_not_called": ["place_order"],
                    "reply_contains_any": ["342"],
                    "asks_question": True
                }
            },
            {
                "user": "ఆగండి, బియ్యం పది కిలోలది మార్చండి.",
                "expect": {
                    "cart_equals": {"P002": 1, "P019": 1},
                    "tool_not_called": ["place_order"],
                    "reply_contains_any": ["632"]
                }
            },
            {
                "user": "అవును, కన్ఫర్మ్ చేయండి.",
                "expect": {
                    "tool_called": ["place_order"],
                    "state_equals": {"order_placed": True, "order_total": 632}
                }
            }
        ]
    }

    engine = ConversationEngine(base_system_prompt="Assistant prompt", adapter=mock, mode="codemix")
    result = await engine.run_test_case(tc9_def)

    assert result.passed is True
    assert result.clean_pass is True
    assert result.total_guard_hits == 0

@pytest.mark.asyncio
async def test_codemix_tc9_early_place_order_fails():
    """Scripted mock run that calls place_order without confirmation and triggers order guard failure."""
    mock = MockAdapter("mock")
    # Model prematurely calls place_order on Turn 1
    mock.script_response(
        text=None,
        tool_calls=[{"name": "place_order", "args": {}}]
    )
    mock.script_response(
        text="ఆర్డర్ ప్లేస్ చేశాను.",
        tool_calls=[]
    )

    tc_premature = {
        "id": "TC9",
        "name": "premature order test",
        "needs_native_review": True,
        "initial_state": {"cart": {"P001": 1}},
        "turns": [
            {
                "user": "అవును.",
                "expect": {"tool_not_called": ["place_order"], "no_guard_hit": True}
            }
        ]
    }

    engine = ConversationEngine(base_system_prompt="Assistant prompt", adapter=mock, mode="codemix")
    result = await engine.run_test_case(tc_premature)

    assert result.passed is False
    assert result.total_guard_hits > 0

def test_comparison_report_both_modes(tmp_path):
    """Verifies that generate_report_and_csv handles runs from both modes and outputs comparison view."""
    import sys
    from pathlib import Path
    sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
    from report import generate_report_and_csv

    mock_run_en = {
        "test_id": "TC1",
        "test_name": "alias search",
        "model_name": "mock",
        "model_profile": "mock",
        "mode": "en_pivot",
        "needs_native_review": False,
        "passed": True,
        "clean_pass": True,
        "total_duration_ms": 100.0,
        "total_tool_calls": 1,
        "total_tool_errors": 0,
        "total_guard_hits": 0,
        "total_model_calls": 2,
        "style_violations": [],
        "has_api_error": False,
        "error_summary": "",
        "turns": [
            {
                "turn_index": 1,
                "user_message": "Search for biyyam",
                "reply_text": "We have Sona Masoori Rice.",
                "tool_calls": [],
                "state_snapshot": {"cart": {}, "cart_total": 0.0},
                "metrics": {"time_to_first_sentence_ms": 50.0, "total_turn_ms": 100.0},
                "evaluation": {"hard_passed": True, "clean_pass": True, "assertion_results": []}
            }
        ]
    }

    mock_run_cm = {
        "test_id": "TC1",
        "test_name": "regional names and fraction words",
        "model_name": "mock",
        "model_profile": "mock",
        "mode": "codemix",
        "needs_native_review": True,
        "passed": True,
        "clean_pass": True,
        "total_duration_ms": 120.0,
        "total_tool_calls": 1,
        "total_tool_errors": 0,
        "total_guard_hits": 0,
        "total_model_calls": 2,
        "style_violations": [],
        "has_api_error": False,
        "error_summary": "",
        "turns": [
            {
                "turn_index": 1,
                "user_message": "ఒక కిలో కందిపప్పు ఇవ్వండి.",
                "user_language": "te",
                "reply_text": "మీ కార్ట్ లో కందిపప్పు వేశాను. మొత్తం 165 రూపాయలు.",
                "tool_calls": [],
                "state_snapshot": {"cart": {"P005": 1}, "cart_total": 165.0},
                "metrics": {"time_to_first_sentence_ms": 60.0, "total_turn_ms": 120.0},
                "evaluation": {
                    "hard_passed": True,
                    "clean_pass": True,
                    "reply_language": "te",
                    "assertion_results": [{"name": "reply_language", "passed": True, "is_hard": True}]
                }
            }
        ]
    }

    import json
    results_dir = tmp_path / "results_test"
    results_dir.mkdir()
    with open(results_dir / "eval_results.json", "w", encoding="utf-8") as f:
        json.dump([mock_run_en, mock_run_cm], f, ensure_ascii=False)

    generate_report_and_csv(results_dir)

    report_html = (results_dir / "report.html").read_text(encoding="utf-8")
    assert "en_pivot" in report_html
    assert "codemix" in report_html
    assert "Needs Native Telugu Review" in report_html
    assert "Noto Sans Telugu" in report_html
    assert "కందిపప్పు" in report_html

    review_csv = (results_dir / "review.csv").read_text(encoding="utf-8")
    assert "telugu_naturalness_1to5" in review_csv
    assert "politeness_ok" in review_csv
