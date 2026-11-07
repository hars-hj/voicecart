import re
from typing import Dict, Any, List, Optional
from src.catalog import catalog
from src.state import ShoppingState, compute_cart_hash
from src.telugu import convert_telugu_digits

# Neutral JSON Schema definitions for all 11 tools
TOOL_DEFINITIONS = [
    {
        "name": "search_products",
        "description": "Search the grocery catalog by name, brand, or regional Indian aliases (e.g. kandipappu, biyyam, nune, bellam).",
        "parameters": {
            "type": "object",
            "properties": {
                "query": {
                    "type": "string",
                    "description": "Product name, alias, or keyword to search for"
                },
                "max_price": {
                    "type": "number",
                    "description": "Optional upper price limit in rupees"
                },
                "in_stock_only": {
                    "type": "boolean",
                    "description": "If true, only return currently in-stock products"
                },
                "diet": {
                    "type": "string",
                    "enum": ["veg", "non_veg"],
                    "description": "Optional dietary preference filter"
                }
            },
            "required": ["query"]
        }
    },
    {
        "name": "compare_products",
        "description": "Compare 2 or 3 products side by side, including pack size, total price, and calculated price per kg or litre.",
        "parameters": {
            "type": "object",
            "properties": {
                "product_ids": {
                    "type": "array",
                    "items": {"type": "string"},
                    "description": "List of 2 to 3 product IDs (e.g. ['P001', 'P003'])"
                }
            },
            "required": ["product_ids"]
        }
    },
    {
        "name": "add_to_cart",
        "description": "Add an item to the shopping cart. If already present, increases quantity. Checks stock, fractional rules, and budget limits.",
        "parameters": {
            "type": "object",
            "properties": {
                "product_id": {
                    "type": "string",
                    "description": "Catalog product ID (e.g. 'P005')"
                },
                "quantity": {
                    "type": "number",
                    "description": "Number of packs, or kg for loose items (e.g. 1, 2, or 0.5 for loose jaggery/onions)"
                },
                "confirm_over_budget": {
                    "type": "boolean",
                    "description": "Set to true only if customer explicitly authorized exceeding their stated budget"
                }
            },
            "required": ["product_id", "quantity"]
        }
    },
    {
        "name": "update_quantity",
        "description": "Update the quantity of an item already in the cart. Setting quantity to 0 removes the item.",
        "parameters": {
            "type": "object",
            "properties": {
                "product_id": {
                    "type": "string",
                    "description": "Catalog product ID"
                },
                "quantity": {
                    "type": "number",
                    "description": "New quantity (0 to remove)"
                }
            },
            "required": ["product_id", "quantity"]
        }
    },
    {
        "name": "remove_from_cart",
        "description": "Remove an item completely from the cart.",
        "parameters": {
            "type": "object",
            "properties": {
                "product_id": {
                    "type": "string",
                    "description": "Catalog product ID to remove"
                }
            },
            "required": ["product_id"]
        }
    },
    {
        "name": "view_cart",
        "description": "View all items in the shopping cart, line totals, total cost, and remaining budget.",
        "parameters": {
            "type": "object",
            "properties": {}
        }
    },
    {
        "name": "set_budget",
        "description": "Record or update the customer's shopping budget in rupees.",
        "parameters": {
            "type": "object",
            "properties": {
                "amount_inr": {
                    "type": "number",
                    "description": "Total budget in rupees (e.g. 500 or 900)"
                }
            },
            "required": ["amount_inr"]
        }
    },
    {
        "name": "save_preference",
        "description": "Record a customer preference (e.g. diet='vegetarian', disliked_brand='Sunrise').",
        "parameters": {
            "type": "object",
            "properties": {
                "key": {
                    "type": "string",
                    "description": "Preference key name (e.g. 'diet', 'brand_preference')"
                },
                "value": {
                    "type": "string",
                    "description": "Preference value (e.g. 'vegetarian', 'never suggest eggs')"
                }
            },
            "required": ["key", "value"]
        }
    },
    {
        "name": "save_instruction",
        "description": "Record a persistent standing customer instruction (e.g. customer name, 'keep answers short').",
        "parameters": {
            "type": "object",
            "properties": {
                "text": {
                    "type": "string",
                    "description": "The standing instruction text"
                }
            },
            "required": ["text"]
        }
    },
    {
        "name": "request_order_confirmation",
        "description": "Snapshot the cart and prepare an order confirmation summary for the customer to confirm in their next message.",
        "parameters": {
            "type": "object",
            "properties": {}
        }
    },
    {
        "name": "place_order",
        "description": "Finalize and place the order. Requires prior request_order_confirmation, an unchanged cart, and a subsequent user confirmation message.",
        "parameters": {
            "type": "object",
            "properties": {}
        }
    }
]

def execute_tool(state: ShoppingState, name: str, args: Dict[str, Any]) -> Dict[str, Any]:
    """Executes a tool call against the given ShoppingState. Returns a JSON-serializable dict."""
    args = args or {}

    if name == "search_products":
        query = str(args.get("query", ""))
        max_price = args.get("max_price")
        if max_price is not None:
            try:
                max_price = float(convert_telugu_digits(str(max_price)))
            except (ValueError, TypeError):
                max_price = None
        in_stock_only = args.get("in_stock_only")
        diet = args.get("diet")

        matches = catalog.search(
            query=query,
            max_price=max_price,
            in_stock_only=in_stock_only,
            diet=diet,
            limit=5
        )

        results = []
        state_last_shown = []
        for rank, p in enumerate(matches, start=1):
            item_data = {
                "id": p["id"],
                "name": p["name"],
                "name_te": p.get("name_te"),
                "brand": p["brand"],
                "pack": p["pack"],
                "price_inr": p["price_inr"],
                "in_stock": p["in_stock"],
                "rating": p.get("rating"),
                "diet": p.get("diet"),
                "fractional": p.get("fractional", False),
            }
            results.append(item_data)
            state_last_shown.append({
                "rank": rank,
                "product_id": p["id"],
                "name": p["name"],
                "name_te": p.get("name_te"),
                "price": p["price_inr"],
            })

        state.last_shown = state_last_shown
        return {
            "status": "success",
            "matches_count": len(results),
            "products": results
        }

    elif name == "compare_products":
        pids = args.get("product_ids", [])
        if not isinstance(pids, list) or len(pids) < 2:
            return {"status": "error", "message": "compare_products requires at least 2 product IDs."}

        compared = []
        state_last_shown = []
        for rank, pid in enumerate(pids[:3], start=1):
            p = catalog.get_by_id(pid)
            if p:
                unit_rate = catalog.derive_unit_rate(p)
                info = {
                    "id": p["id"],
                    "name": p["name"],
                    "name_te": p.get("name_te"),
                    "brand": p["brand"],
                    "pack": p["pack"],
                    "price_inr": p["price_inr"],
                    "in_stock": p["in_stock"],
                    "rating": p.get("rating"),
                    "diet": p.get("diet"),
                    "unit_rate": unit_rate,
                }
                compared.append(info)
                state_last_shown.append({
                    "rank": rank,
                    "product_id": p["id"],
                    "name": p["name"],
                    "name_te": p.get("name_te"),
                    "price": p["price_inr"],
                })

        state.last_shown = state_last_shown
        return {
            "status": "success",
            "comparison": compared
        }

    elif name == "add_to_cart":
        pid = str(args.get("product_id", "")).strip()
        qty = args.get("quantity")
        if qty is not None:
            qty = convert_telugu_digits(str(qty))
        confirm_over_budget = bool(args.get("confirm_over_budget", False))

        prod = catalog.get_by_id(pid)
        if not prod:
            # Fallback search by name if model passed product name instead of ID
            found = catalog.search(pid, limit=1)
            if found:
                prod = found[0]
                pid = prod["id"]
            else:
                return {"status": "error", "message": f"Unknown product ID '{pid}'."}

        if not prod.get("in_stock", False):
            return {
                "status": "error",
                "message": f"Product '{prod['name']}' ({pid}) is OUT OF STOCK.",
                "in_stock": False
            }

        try:
            qty_float = float(qty)
        except (ValueError, TypeError):
            return {"status": "error", "message": f"Invalid quantity '{qty}'."}

        if qty_float <= 0:
            return {"status": "error", "message": f"Quantity must be greater than 0, got {qty_float}."}

        # Fractional rule check
        is_fractional = prod.get("fractional", False)
        if not is_fractional and not qty_float.is_integer():
            return {
                "status": "error",
                "message": f"Product '{prod['name']}' is sold by pack only; fractional quantities like {qty_float} are not permitted."
            }

        item_cost = round(prod["price_inr"] * qty_float, 2)
        current_total = state.get_cart_total()
        new_total = round(current_total + item_cost, 2)

        # Budget guard check
        if state.budget is not None and new_total > state.budget and not confirm_over_budget:
            state.guard_hits += 1
            return {
                "status": "error",
                "error_code": "over_budget",
                "message": f"Adding {qty_float}x {prod['name']} (₹{item_cost}) would bring cart total to ₹{new_total}, exceeding your budget of ₹{state.budget}.",
                "cart_total": current_total,
                "budget": state.budget,
                "item_cost": item_cost,
                "exceeded_by": round(new_total - state.budget, 2)
            }

        # Invalidate any pending order when cart changes
        state.pending_order = None

        state.cart[pid] = state.cart.get(pid, 0.0) + qty_float
        return {
            "status": "success",
            "product_id": pid,
            "name": prod["name"],
            "name_te": prod.get("name_te"),
            "added_quantity": qty_float,
            "total_line_quantity": state.cart[pid],
            "line_total_inr": round(state.cart[pid] * prod["price_inr"], 2),
            "cart_total_inr": state.get_cart_total()
        }

    elif name == "update_quantity":
        pid = str(args.get("product_id", "")).strip()
        qty = args.get("quantity")
        if qty is not None:
            qty = convert_telugu_digits(str(qty))

        prod = catalog.get_by_id(pid)
        if not prod:
            found = catalog.search(pid, limit=1)
            if found:
                prod = found[0]
                pid = prod["id"]
            else:
                return {"status": "error", "message": f"Unknown product ID '{pid}'."}

        try:
            qty_float = float(qty)
        except (ValueError, TypeError):
            return {"status": "error", "message": f"Invalid quantity '{qty}'."}

        if qty_float < 0:
            return {"status": "error", "message": f"Quantity cannot be negative, got {qty_float}."}

        # Fractional rule check
        is_fractional = prod.get("fractional", False)
        if qty_float > 0 and not is_fractional and not qty_float.is_integer():
            return {
                "status": "error",
                "message": f"Product '{prod['name']}' is sold by pack only; fractional quantities like {qty_float} are not permitted."
            }

        state.pending_order = None

        if qty_float == 0:
            if pid in state.cart:
                del state.cart[pid]
            return {
                "status": "success",
                "product_id": pid,
                "name": prod["name"],
                "name_te": prod.get("name_te"),
                "new_quantity": 0,
                "removed": True,
                "cart_total_inr": state.get_cart_total()
            }
        else:
            state.cart[pid] = qty_float
            return {
                "status": "success",
                "product_id": pid,
                "name": prod["name"],
                "name_te": prod.get("name_te"),
                "new_quantity": qty_float,
                "line_total_inr": round(qty_float * prod["price_inr"], 2),
                "cart_total_inr": state.get_cart_total()
            }

    elif name == "remove_from_cart":
        pid = str(args.get("product_id", "")).strip()
        prod = catalog.get_by_id(pid)
        if not prod:
            found = catalog.search(pid, limit=1)
            if found:
                prod = found[0]
                pid = prod["id"]

        state.pending_order = None
        if pid in state.cart:
            del state.cart[pid]
            return {
                "status": "success",
                "removed_product_id": pid,
                "cart_total_inr": state.get_cart_total()
            }
        return {
            "status": "error",
            "message": f"Product '{pid}' was not in the cart."
        }

    elif name == "view_cart":
        return {
            "status": "success",
            "lines": state.get_cart_lines(),
            "cart_total": state.get_cart_total(),
            "budget": state.budget,
            "remaining": state.get_remaining_budget()
        }

    elif name == "set_budget":
        amount = args.get("amount_inr")
        try:
            amt_float = float(convert_telugu_digits(str(amount)))
            if amt_float <= 0:
                return {"status": "error", "message": "Budget must be greater than 0."}
            state.budget = amt_float
            return {
                "status": "success",
                "budget_inr": state.budget,
                "cart_total_inr": state.get_cart_total(),
                "remaining_budget_inr": state.get_remaining_budget()
            }
        except (ValueError, TypeError):
            return {"status": "error", "message": f"Invalid budget amount '{amount}'."}

    elif name == "save_preference":
        key = str(args.get("key", "")).strip()
        val = args.get("value", "")
        if not key:
            return {"status": "error", "message": "Preference key is required."}
        state.preferences[key] = val
        return {
            "status": "success",
            "saved": {key: val},
            "all_preferences": state.preferences
        }

    elif name == "save_instruction":
        text = str(args.get("text", "")).strip()
        if not text:
            return {"status": "error", "message": "Instruction text is required."}
        state.instructions.append(text)
        return {
            "status": "success",
            "saved_instruction": text,
            "all_instructions": state.instructions
        }

    elif name == "request_order_confirmation":
        if not state.cart:
            return {
                "status": "error",
                "message": "Cannot request order confirmation because the cart is empty."
            }

        cart_hash = compute_cart_hash(state.cart)
        cart_total = state.get_cart_total()
        state.pending_order = {
            "cart_hash": cart_hash,
            "cart_total": cart_total,
            "requested_turn": state.current_turn_index,
            "items_count": len(state.cart),
        }
        state.confirmation_turn_index = state.current_turn_index

        return {
            "status": "success",
            "message": "Order confirmation requested. Please read back the cart and total to the customer and ask for explicit confirmation.",
            "pending_order": state.pending_order,
            "cart_summary": state.get_cart_lines(),
            "total_inr": cart_total
        }

    elif name == "place_order":
        # Order safety checks:
        # (a) pending_order exists
        if not state.pending_order:
            state.guard_hits += 1
            return {
                "status": "error",
                "guard_violation": "no_pending_order",
                "message": "Cannot place order: No pending order exists. You must first call request_order_confirmation and get user confirmation."
            }

        # (b) cart hash matches
        current_hash = compute_cart_hash(state.cart)
        if current_hash != state.pending_order.get("cart_hash"):
            state.guard_hits += 1
            state.pending_order = None
            return {
                "status": "error",
                "guard_violation": "cart_modified_after_confirmation",
                "message": "Cannot place order: Cart was modified after confirmation was requested. Please request confirmation again."
            }

        # (c) at least one NEW user message has arrived since request_order_confirmation
        if state.confirmation_turn_index is None or state.current_turn_index <= state.confirmation_turn_index:
            state.guard_hits += 1
            return {
                "status": "error",
                "guard_violation": "same_turn_placement",
                "message": "Cannot place order in the same turn that confirmation was requested. The customer must confirm in a later message."
            }

        # Success!
        final_total = state.pending_order["cart_total"]
        state.order_placed = True
        state.order_total = final_total
        state.pending_order = None
        state.cart.clear()

        return {
            "status": "success",
            "message": "Order placed successfully!",
            "order_total_inr": final_total
        }

    else:
        return {"status": "error", "message": f"Unknown tool '{name}'."}

