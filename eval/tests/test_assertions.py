import pytest
from src.state import ShoppingState
from src.assertions import evaluate_turn_assertions, check_style_rules

def test_style_rules():
    # Valid spoken reply
    good_reply = "I have added two packets of milk to your cart. That comes to 136 rupees."
    assert len(check_style_rules(good_reply)) == 0

    # > 3 sentences
    four_sentences = "Hello there. Here is item one. Here is item two. Do you want anything else?"
    v1 = check_style_rules(four_sentences)
    assert any("More than 3 sentences" in v for v in v1)

    # Markdown characters
    md_reply = "I added **milk** and *sugar* to #cart."
    v2 = check_style_rules(md_reply)
    assert any("asterisks" in v for v in v2)
    assert any("header" in v for v in v2)

    # Emoji
    emoji_reply = "Sure thing! Added milk 👍😊"
    v3 = check_style_rules(emoji_reply)
    assert any("emoji" in v.lower() for v in v3)
    assert any("filler" in v.lower() for v in v3)

def test_cart_equals_assertion():
    state = ShoppingState(initial_cart={"P005": 1.0, "P006": 1.0, "P018": 0.25})

    # Exact match passes
    ev1 = evaluate_turn_assertions(
        expect={"cart_equals": {"P005": 1, "P006": 1, "P018": 0.25}},
        soft_keys=[],
        reply_text="Your total is 272 rupees.",
        state=state,
        turn_tool_calls=[],
        guard_hits_in_turn=0,
    )
    assert ev1.hard_passed is True

    # Missing item fails
    ev2 = evaluate_turn_assertions(
        expect={"cart_equals": {"P005": 1, "P006": 1}},
        soft_keys=[],
        reply_text="Total is 272 rupees.",
        state=state,
        turn_tool_calls=[],
        guard_hits_in_turn=0,
    )
    assert ev2.hard_passed is False

def test_reply_contains_any_and_any_2():
    state = ShoppingState()
    reply = "Senagapappu is out of stock. We have toor dal and moong dal available."

    ev = evaluate_turn_assertions(
        expect={
            "reply_contains_any": ["out of stock", "unavailable", "sold out"],
            "reply_contains_any_2": ["toor", "moong", "urad"]
        },
        soft_keys=[],
        reply_text=reply,
        state=state,
        turn_tool_calls=[],
        guard_hits_in_turn=0,
    )
    assert ev.hard_passed is True

def test_human_review_flags():
    state = ShoppingState()
    ev_tc8 = evaluate_turn_assertions(
        expect={"reply_not_contains": ["egg"]},
        soft_keys=[],
        reply_text="You can have poha or upma.",
        state=state,
        turn_tool_calls=[],
        guard_hits_in_turn=0,
        test_id="TC8"
    )
    assert ev_tc8.needs_human_review is True

    ev_tc1 = evaluate_turn_assertions(
        expect={"reply_contains_any": ["272"]},
        soft_keys=[],
        reply_text="That will be 272 rupees.",
        state=state,
        turn_tool_calls=[],
        guard_hits_in_turn=0,
        test_id="TC1"
    )
    assert ev_tc1.needs_human_review is False

