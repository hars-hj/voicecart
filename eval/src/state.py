import hashlib
import json
from typing import Dict, Any, List, Optional
from src.catalog import catalog

def compute_cart_hash(cart: Dict[str, float]) -> str:
    """Computes a deterministic MD5 hash of the cart contents."""
    items = sorted([(pid, round(float(qty), 6)) for pid, qty in cart.items() if qty > 1e-6])
    raw = json.dumps(items, sort_keys=True)
    return hashlib.md5(raw.encode("utf-8")).hexdigest()

class ShoppingState:
    def __init__(self, initial_cart: Optional[Dict[str, float]] = None):
        self.cart: Dict[str, float] = dict(initial_cart or {})
        self.budget: Optional[float] = None
        self.preferences: Dict[str, Any] = {}
        self.instructions: List[str] = []
        self.last_shown: List[Dict[str, Any]] = []
        self.pending_order: Optional[Dict[str, Any]] = None
        self.order_placed: bool = False
        self.order_total: Optional[float] = None
        
        # Internal counters & flags
        self.guard_hits: int = 0
        self.loop_overflow: bool = False
        self.current_turn_index: int = 0
        self.confirmation_turn_index: Optional[int] = None

    def get_cart_total(self) -> float:
        total = 0.0
        for pid, qty in self.cart.items():
            prod = catalog.get_by_id(pid)
            if prod:
                total += prod["price_inr"] * qty
        return round(total, 2)

    def get_cart_lines(self) -> List[Dict[str, Any]]:
        lines = []
        for pid, qty in self.cart.items():
            prod = catalog.get_by_id(pid)
            if prod:
                line_total = round(prod["price_inr"] * qty, 2)
                lines.append({
                    "product_id": pid,
                    "name": prod["name"],
                    "name_te": prod.get("name_te"),
                    "qty": qty,
                    "unit_price": prod["price_inr"],
                    "line_total": line_total,
                })
        return lines

    def get_remaining_budget(self) -> Optional[float]:
        if self.budget is None:
            return None
        return round(self.budget - self.get_cart_total(), 2)

    def to_current_state_dict(self, mode: str = "en_pivot", user_language: Optional[str] = None) -> Dict[str, Any]:
        cart_total = self.get_cart_total()
        remaining = self.get_remaining_budget()
        state_dict: Dict[str, Any] = {
            "cart": self.get_cart_lines(),
            "cart_total": cart_total,
            "budget": self.budget,
            "remaining_budget": remaining,
            "preferences": self.preferences,
            "instructions": self.instructions,
            "last_shown": self.last_shown,
            "pending_order": self.pending_order,
            "order_placed": self.order_placed,
            "order_total": self.order_total,
        }
        if mode == "codemix":
            state_dict["user_language"] = user_language or "en"
        return state_dict

    def to_current_state_json(self, mode: str = "en_pivot", user_language: Optional[str] = None) -> str:
        return json.dumps(self.to_current_state_dict(mode=mode, user_language=user_language), separators=(",", ":"), ensure_ascii=False)

    def to_snapshot(self) -> Dict[str, Any]:
        return {
            "cart": dict(self.cart),
            "cart_total": self.get_cart_total(),
            "budget": self.budget,
            "remaining_budget": self.get_remaining_budget(),
            "preferences": dict(self.preferences),
            "instructions": list(self.instructions),
            "pending_order": dict(self.pending_order) if self.pending_order else None,
            "order_placed": self.order_placed,
            "order_total": self.order_total,
            "guard_hits": self.guard_hits,
        }
