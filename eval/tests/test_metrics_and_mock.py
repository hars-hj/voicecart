import pytest
import asyncio
from src.state import ShoppingState
from src.adapters.mock import MockAdapter
from src.adapters.base import StreamEvent
from src.engine import ConversationEngine

@pytest.mark.asyncio
async def test_mock_engine_turn():
    mock = MockAdapter()
    engine = ConversationEngine(base_system_prompt="You are a grocery voice assistant.", adapter=mock)
    state = ShoppingState()
    history = []

    # Scripted turn: tool call followed by text reply
    turn1_events = [
        StreamEvent(type="tool_call", tool_call_id="c1", tool_name="add_to_cart", tool_args={"product_id": "P017", "quantity": 3}),
        StreamEvent(type="done"),
    ]
    turn2_events = [
        StreamEvent(type="text_delta", text="I added three kilos of sugar to your cart."),
        StreamEvent(type="usage", input_tokens=120, output_tokens=15),
        StreamEvent(type="done"),
    ]

    mock.set_scripted_responses([turn1_events, turn2_events])

    record = await engine.run_turn(
        user_message="Add 3kg sugar",
        state=state,
        conversation_history=history,
        turn_expect={"cart_equals": {"P017": 3}},
    )

    assert record.evaluation.hard_passed is True
    assert state.cart["P017"] == 3.0
    assert record.metrics.model_calls_count == 2
    assert record.metrics.tool_calls_count == 1
    assert record.metrics.time_to_first_text_token_ms > 0
    assert record.metrics.total_turn_ms >= record.metrics.time_to_first_text_token_ms

@pytest.mark.asyncio
async def test_parallel_tool_calls():
    mock = MockAdapter()
    engine = ConversationEngine(base_system_prompt="Test", adapter=mock)
    state = ShoppingState()
    history = []

    # Parallel tool calls in a single model turn
    parallel_events = [
        StreamEvent(type="tool_call", tool_call_id="c1", tool_name="add_to_cart", tool_args={"product_id": "P025", "quantity": 2}),
        StreamEvent(type="tool_call", tool_call_id="c2", tool_name="add_to_cart", tool_args={"product_id": "P014", "quantity": 1}),
        StreamEvent(type="done"),
    ]
    followup_events = [
        StreamEvent(type="text_delta", text="Added milk and onions."),
        StreamEvent(type="done"),
    ]

    mock.set_scripted_responses([parallel_events, followup_events])

    record = await engine.run_turn(
        user_message="Add milk and onions",
        state=state,
        conversation_history=history,
        turn_expect={"cart_equals": {"P025": 2, "P014": 1}},
    )

    assert record.evaluation.hard_passed is True
    assert state.cart["P025"] == 2.0
    assert state.cart["P014"] == 1.0
    assert record.metrics.tool_calls_count == 2

@pytest.mark.asyncio
async def test_rate_limiter():
    from src.adapters.base import RateLimiter
    import time

    # Rate limiter configured for 2 requests per 0.2 seconds with min_interval 0.05s
    limiter = RateLimiter(max_requests=2, window_seconds=0.2, min_interval_sec=0.05)

    t0 = time.perf_counter()
    w1 = await limiter.acquire()
    assert w1 == 0.0

    w2 = await limiter.acquire()
    # Should have waited at least min_interval_sec (0.05s)
    assert w2 >= 0.04

    # Third request exceeds max_requests (2) in 0.2s window, must wait for window to clear
    w3 = await limiter.acquire()
    assert w3 >= 0.09
    total_elapsed = time.perf_counter() - t0
    assert total_elapsed >= 0.18

def test_dynamic_model_resolution_and_env_override(monkeypatch):
    import os
    from src.adapters import get_adapter

    # 1. Arbitrary model ID passed directly without yaml entry
    adapter_adhoc = get_adapter("gemini-2.5-flash")
    assert adapter_adhoc.model_id == "gemini-2.5-flash"
    assert adapter_adhoc.name == "Gemini (gemini-2.5-flash)"

    # 2. Configurable via GEMINI_MODEL env var
    monkeypatch.setenv("GEMINI_MODEL", "gemini-custom-flash-id")
    adapter_env = get_adapter("gemini")
    assert adapter_env.model_id == "gemini-custom-flash-id"

    # 3. Specific named profile remains intact
    adapter_specific = get_adapter("gemini_37_low")
    assert adapter_specific.model_id == "gemini-3.7-flash"

def test_scalemax_adapter_routing_and_conversion(monkeypatch):
    import os
    from src.adapters import get_adapter
    from src.adapters.scalemax import ScaleMaxAdapter
    from src.adapters.gemini import GeminiAdapter
    from src.adapters.sarvam import SarvamAdapter

    # 1. When SCALEMAX_APIKEY is set, Gemini routes through ScaleMax
    monkeypatch.setenv("SCALEMAX_APIKEY", "sm-mock-key-abc123xyz")
    monkeypatch.setenv("GEMINI_MODEL", "gemini-2.5-flash")

    sm_gemini = get_adapter("gemini")
    assert isinstance(sm_gemini, ScaleMaxAdapter)
    assert sm_gemini.api_key == "sm-mock-key-abc123xyz"
    assert sm_gemini.model_id == "gemini-2.5-flash"

    # Dynamic gemini model ID also uses ScaleMax when SCALEMAX_APIKEY is set
    sm_adhoc = get_adapter("gemini-3.6-flash")
    assert isinstance(sm_adhoc, ScaleMaxAdapter)
    assert sm_adhoc.model_id == "gemini-3.6-flash"

    # Sarvam adapter remains completely untouched
    sarvam = get_adapter("sarvam_105b_conv")
    assert isinstance(sarvam, SarvamAdapter)
    assert not isinstance(sarvam, ScaleMaxAdapter)

    # 2. Test OpenAI-compatible message conversion
    history = [
        {"role": "user", "content": "Add 2 packets of milk"},
        {
            "role": "assistant",
            "content": None,
            "tool_calls": [
                {"id": "c1", "function": {"name": "add_to_cart", "args": {"product_id": "P025", "quantity": 2}}}
            ]
        },
        {"role": "tool", "tool_call_id": "c1", "name": "add_to_cart", "content": {"status": "success"}}
    ]
    conv_msgs = sm_gemini._convert_messages(system_prompt="You are a helper.", messages=history)
    assert conv_msgs[0] == {"role": "system", "content": "You are a helper."}
    assert conv_msgs[1] == {"role": "user", "content": "Add 2 packets of milk"}
    assert conv_msgs[2]["role"] == "assistant"
    assert conv_msgs[2]["tool_calls"][0]["function"]["name"] == "add_to_cart"
    assert "P025" in conv_msgs[2]["tool_calls"][0]["function"]["arguments"]
    assert conv_msgs[3]["role"] == "tool"
    assert conv_msgs[3]["tool_call_id"] == "c1"

    # 3. Test tool conversion
    tools = [
        {
            "name": "search_products",
            "description": "Search products",
            "parameters": {"type": "object", "properties": {"query": {"type": "string"}}}
        }
    ]
    conv_tools = sm_gemini._convert_tools(tools)
    assert len(conv_tools) == 1
    assert conv_tools[0]["type"] == "function"
    assert conv_tools[0]["function"]["name"] == "search_products"

def test_gemini_rate_limits_removed_by_default(monkeypatch):
    import os
    from src.adapters import get_adapter
    from src.adapters.gemini import GeminiAdapter
    from src.adapters.scalemax import ScaleMaxAdapter

    # Clear env vars
    monkeypatch.delenv("GEMINI_RATE_LIMIT_RPM", raising=False)
    monkeypatch.delenv("SCALEMAX_RATE_LIMIT_RPM", raising=False)
    monkeypatch.delenv("SCALEMAX_APIKEY", raising=False)

    # 1. Native Gemini adapter unthrottled by default
    g_adapter = get_adapter("gemini")
    assert g_adapter.rate_limiter is None

    # 2. Dynamic Gemini model unthrottled by default
    dyn_adapter = get_adapter("gemini-3.8-flash")
    assert dyn_adapter.rate_limiter is None

    # 3. ScaleMax Gemini unthrottled by default
    monkeypatch.setenv("SCALEMAX_APIKEY", "mock-key")
    sm_adapter = get_adapter("gemini-3.8-flash")
    assert isinstance(sm_adapter, ScaleMaxAdapter)
    assert sm_adapter.rate_limiter is None

    # 4. If user explicitly specifies RPM in env, it is respected
    monkeypatch.setenv("GEMINI_RATE_LIMIT_RPM", "15")
    throttled = get_adapter("gemini-3.8-flash")
    assert throttled.rate_limiter is not None
    assert throttled.rate_limiter.max_requests == 15

@pytest.mark.asyncio
async def test_transient_error_exponential_backoff(monkeypatch):
    from src.adapters.base import BaseLLMAdapter, StreamEvent
    from typing import AsyncIterator, Dict, Any, List

    call_count = 0

    class MockFailingAdapter(BaseLLMAdapter):
        async def generate_stream(
            self, system_prompt: str, messages: List[Dict[str, Any]], tools: List[Dict[str, Any]]
        ) -> AsyncIterator[StreamEvent]:
            nonlocal call_count
            call_count += 1
            if call_count < 3:
                raise RuntimeError("HTTP 429 Too Many Requests (retry-after: 0.1s)")
            yield StreamEvent(type="text_delta", text="Success after backoff!")
            yield StreamEvent(type="done")

    adapter = MockFailingAdapter(name="MockFailing", model_id="mock-v1")
    adapter.base_backoff_sec = 0.05
    adapter.max_retries = 4

    events = []
    async for ev in adapter.generate_with_retry("system", [], []):
        events.append(ev)

    assert call_count == 3
    assert any(e.type == "text_delta" and e.text == "Success after backoff!" for e in events)




