import asyncio
from typing import Dict, Any, List, Optional, AsyncIterator, Callable

from src.adapters.base import BaseLLMAdapter, StreamEvent

class MockAdapter(BaseLLMAdapter):
    """
    Scriptable mock adapter that yields pre-programmed tool calls and text responses
    for unit tests and deterministic evaluation without live API keys.
    """
    def __init__(self, name: str = "mock", model_id: str = "mock-v1", params: Optional[Dict[str, Any]] = None):
        super().__init__(name, model_id, params)
        # Queue of response steps: each step is a list of StreamEvent
        self.scripted_turns: List[List[StreamEvent]] = []
        self.turn_index = 0
        self.custom_handler: Optional[Callable[[str, List[Dict[str, Any]], List[Dict[str, Any]]], List[StreamEvent]]] = None
        self.simulate_latency_sec = 0.005 # 5ms between chunks to measure TTFT/TTFS

    def set_scripted_responses(self, turns: List[List[StreamEvent]]):
        self.scripted_turns = list(turns)
        self.turn_index = 0

    def add_turn_events(self, events: List[StreamEvent]):
        self.scripted_turns.append(events)

    def script_response(self, text: Optional[str] = None, tool_calls: Optional[List[Dict[str, Any]]] = None):
        events = []
        if tool_calls:
            for idx, tc in enumerate(tool_calls):
                events.append(StreamEvent(
                    type="tool_call",
                    tool_call_id=tc.get("id") or f"mock_tc_{idx}",
                    tool_name=tc["name"],
                    tool_args=tc.get("args", {}),
                ))
        if text:
            events.append(StreamEvent(type="text_delta", text=text))
        events.append(StreamEvent(type="usage", input_tokens=40, output_tokens=15))
        events.append(StreamEvent(type="done"))
        self.add_turn_events(events)

    def set_handler(self, handler: Callable[[str, List[Dict[str, Any]], List[Dict[str, Any]]], List[StreamEvent]]):
        self.custom_handler = handler

    async def generate_stream(
        self,
        system_prompt: str,
        messages: List[Dict[str, Any]],
        tools: List[Dict[str, Any]],
    ) -> AsyncIterator[StreamEvent]:
        events_to_emit: List[StreamEvent] = []

        if self.custom_handler:
            events_to_emit = self.custom_handler(system_prompt, messages, tools)
        elif self.turn_index < len(self.scripted_turns):
            events_to_emit = self.scripted_turns[self.turn_index]
            self.turn_index += 1
        else:
            # Default fallback mock response
            events_to_emit = [
                StreamEvent(type="text_delta", text="I have updated your cart."),
                StreamEvent(type="usage", input_tokens=50, output_tokens=10),
                StreamEvent(type="done"),
            ]

        for ev in events_to_emit:
            if self.simulate_latency_sec > 0 and ev.type == "text_delta":
                await asyncio.sleep(self.simulate_latency_sec)
            yield ev

        # Ensure done is yielded if not in events
        if not any(e.type == "done" for e in events_to_emit):
            yield StreamEvent(type="done")

