"""
tests/scenarios/test_runner_logic.py
Unit tests verifying the SSE parser, ShoppingState converter, and D18/D19 evaluation logic in run.py.
"""

import sys
import os
import unittest

ROOT_DIR = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
if ROOT_DIR not in sys.path:
    sys.path.insert(0, ROOT_DIR)

from tests.scenarios.run import stream_sse_events, dict_to_shopping_state, check_tool_syntax_leak


class MockResponse:
    def __init__(self, chunks):
        self.chunks = chunks

    def iter_content(self, chunk_size=None, decode_unicode=True):
        for c in self.chunks:
            yield c


class TestScenarioRunnerLogic(unittest.TestCase):
    def test_check_tool_syntax_leak(self):
        self.assertTrue(check_tool_syntax_leak("default_api:search_products()"))
        self.assertTrue(check_tool_syntax_leak("<tool_call>add_to_cart</tool_call>"))
        self.assertTrue(check_tool_syntax_leak('{"name": "add_to_cart", "arguments": {}}'))
        self.assertTrue(check_tool_syntax_leak('"tool_calls": [{"name": "view_cart"}]'))
        self.assertFalse(check_tool_syntax_leak("I added 5 kg rice to your cart. Anything else?"))

    def test_dict_to_shopping_state(self):
        data = {
            "cart": {"P001": 2, "P005": 1},
            "budget": 750.0,
            "preferences": {"diet": "vegetarian"},
            "instructions": ["short replies"],
            "last_shown": [{"rank": 1, "product_id": "P001"}],
            "pending_order": {"cart_total": 750, "cart_hash": "abc"},
            "order_placed": True,
            "order_total": 750,
            "turn_index": 3
        }
        state = dict_to_shopping_state(data)
        self.assertEqual(state.cart, {"P001": 2, "P005": 1})
        self.assertEqual(state.budget, 750.0)
        self.assertEqual(state.preferences["diet"], "vegetarian")
        self.assertEqual(state.instructions, ["short replies"])
        self.assertEqual(len(state.last_shown), 1)
        self.assertEqual(state.pending_order["cart_total"], 750)
        self.assertTrue(state.order_placed)
        self.assertEqual(state.order_total, 750)
        self.assertEqual(state.current_turn_index, 3)

        # Also support modern server state using last_search instead of last_shown
        state_from_search = dict_to_shopping_state({
            "cart": {},
            "last_search": [{"rank": 1, "product_id": "P002"}]
        })
        self.assertEqual(state_from_search.last_shown, [{"rank": 1, "product_id": "P002"}])

    def test_stream_sse_events(self):
        chunks = [
            ": ping\n\n",
            "event: transcript\ndata: {\"text\": \"Hello\"}\n\n",
            "event: state\ndata: {\"state\": {\"cart\": {\"P001\": 1}}}\n\n",
            "event: sentence\ndata: {\"index\": 0, \"text\": \"Hello!\"}\n\n",
            "event: done\ndata: {\"turn_id\": \"t-1\", \"assistant_text\": \"Hello!\"}\n\n"
        ]
        resp = MockResponse(chunks)
        events = list(stream_sse_events(resp))
        self.assertEqual(len(events), 4)
        self.assertEqual(events[0][0], "transcript")
        self.assertEqual(events[0][1]["text"], "Hello")
        self.assertEqual(events[1][0], "state")
        self.assertEqual(events[1][1]["state"]["cart"]["P001"], 1)
        self.assertEqual(events[2][0], "sentence")
        self.assertEqual(events[3][0], "done")


if __name__ == "__main__":
    unittest.main()
