import pytest
from src.catalog import catalog
from src.state import ShoppingState
from src.tools import execute_tool

def test_catalog_integrity():
    assert len(catalog.products) == 29
    oos = [p["id"] for p in catalog.products if not p["in_stock"]]
    assert set(oos) == {"P008", "P012"}

    fractional_items = [p["id"] for p in catalog.products if p.get("fractional")]
    assert set(fractional_items) == {"P018", "P025", "P026"}

def test_unit_rate_derivation():
    p1 = catalog.get_by_id("P001") # Sona Masoori 5 kg at 320 -> 64/kg
    rate1 = catalog.derive_unit_rate(p1)
    assert rate1 is not None
    assert rate1["rate_per_unit"] == 64.0
    assert rate1["unit"] == "kg"

    p3 = catalog.get_by_id("P003") # Sona Masoori 5 kg at 295 -> 59/kg
    rate3 = catalog.derive_unit_rate(p3)
    assert rate3 is not None
    assert rate3["rate_per_unit"] == 59.0

def test_fractional_quantity_rules():
    state = ShoppingState()

    # Fractional on packaged item (P001) must fail
    res1 = execute_tool(state, "add_to_cart", {"product_id": "P001", "quantity": 1.5})
    assert res1["status"] == "error"
    assert "fractional quantities" in res1["message"]
    assert "P001" not in state.cart

    # Fractional on loose item (P018 Jaggery) must succeed
    res2 = execute_tool(state, "add_to_cart", {"product_id": "P018", "quantity": 0.25})
    assert res2["status"] == "success"
    assert state.cart["P018"] == 0.25
    assert state.get_cart_total() == 27.5 # 110 * 0.25

def test_budget_guard():
    state = ShoppingState()
    execute_tool(state, "set_budget", {"amount_inr": 500})
    assert state.budget == 500.0

    # Add item that fits in budget
    r1 = execute_tool(state, "add_to_cart", {"product_id": "P020", "quantity": 1}) # Wheat Atta: 260
    assert r1["status"] == "success"
    assert state.guard_hits == 0

    # Add item that exceeds budget without confirmation
    r2 = execute_tool(state, "add_to_cart", {"product_id": "P016", "quantity": 1}) # Ghee: 320 -> Total 580 > 500
    assert r2["status"] == "error"
    assert r2["error_code"] == "over_budget"
    assert state.guard_hits == 1
    assert "P016" not in state.cart

    # Add with explicit confirmation
    r3 = execute_tool(state, "add_to_cart", {"product_id": "P016", "quantity": 1, "confirm_over_budget": True})
    assert r3["status"] == "success"
    assert state.get_cart_total() == 580.0

def test_order_guards():
    state = ShoppingState()

    # 1. place_order without confirmation request must fail
    r_fail1 = execute_tool(state, "place_order", {})
    assert r_fail1["status"] == "error"
    assert r_fail1["guard_violation"] == "no_pending_order"
    assert state.guard_hits == 1

    # Add items to cart
    execute_tool(state, "add_to_cart", {"product_id": "P019", "quantity": 1}) # Salt: 22

    # 2. request confirmation
    state.current_turn_index = 1
    r_conf = execute_tool(state, "request_order_confirmation", {})
    assert r_conf["status"] == "success"
    assert state.pending_order is not None

    # 3. Same-turn order placement must fail
    r_fail2 = execute_tool(state, "place_order", {})
    assert r_fail2["status"] == "error"
    assert r_fail2["guard_violation"] == "same_turn_placement"
    assert state.guard_hits == 2

    # 4. Modify cart after confirmation
    state.current_turn_index = 2
    execute_tool(state, "add_to_cart", {"product_id": "P017", "quantity": 1}) # Sugar: 48
    # Pending order was invalidated!
    r_fail3 = execute_tool(state, "place_order", {})
    assert r_fail3["status"] == "error"
    assert state.guard_hits == 3

    # 5. Clean two-step flow succeeds
    state.current_turn_index = 3
    r_conf2 = execute_tool(state, "request_order_confirmation", {})
    assert r_conf2["status"] == "success"

    state.current_turn_index = 4 # Next turn
    r_place = execute_tool(state, "place_order", {})
    assert r_place["status"] == "success"
    assert state.order_placed is True
    assert state.order_total == 70.0
    assert len(state.cart) == 0

