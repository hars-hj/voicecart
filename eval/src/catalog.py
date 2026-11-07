import re
import json
from pathlib import Path
from typing import List, Dict, Any, Optional

from src.telugu import (
    normalize_text,
    convert_telugu_digits,
    compute_ngram_similarity,
    strip_telugu_inflection,
)

CATALOG_PATH = Path(__file__).resolve().parent.parent / "data" / "catalog.json"

GENERIC_ALIASES = {
    "పప్పు", "దాల్", "dal", "pappu",
    "నూనె", "ఆయిల్", "oil", "nune",
    "బియ్యం", "రైస్", "rice", "chawal",
    "పాలు", "milk", "paalu",
    "ప్యాకెట్", "packet", "టిన్", "tin", "పౌచ్", "pouch", "loose", "bag"
}

class Catalog:
    def __init__(self, path: Optional[Path] = None):
        self.path = path or CATALOG_PATH
        with open(self.path, "r", encoding="utf-8") as f:
            self.products: List[Dict[str, Any]] = json.load(f)
        self.by_id: Dict[str, Dict[str, Any]] = {p["id"]: p for p in self.products}

    def get_by_id(self, product_id: str) -> Optional[Dict[str, Any]]:
        return self.by_id.get(str(product_id).strip())

    def search(
        self,
        query: str,
        max_price: Optional[float] = None,
        in_stock_only: Optional[bool] = None,
        diet: Optional[str] = None,
        limit: int = 5
    ) -> List[Dict[str, Any]]:
        raw_q = convert_telugu_digits(query or "")
        q = normalize_text(raw_q)
        q_no_space = re.sub(r"\s+", "", q)

        # Generate base/uninflected forms for Telugu words (e.g. కందిపప్పే -> కందిపప్పు)
        query_variants = [q]
        if q_no_space and q_no_space != q:
            query_variants.append(q_no_space)
        for base in strip_telugu_inflection(q):
            if base not in query_variants:
                query_variants.append(base)
            base_no_space = re.sub(r"\s+", "", base)
            if base_no_space and base_no_space not in query_variants:
                query_variants.append(base_no_space)

        tokens = [t for t in re.split(r"\s+", q) if t]

        scored: List[tuple[float, float, str, Dict[str, Any]]] = []
        for p in self.products:
            # Filters
            if in_stock_only and not p.get("in_stock", False):
                continue
            if max_price is not None and p["price_inr"] > max_price:
                continue
            if diet is not None and p.get("diet") != diet:
                continue

            name_en = normalize_text(p["name"])
            name_te = normalize_text(p.get("name_te", ""))
            brand = normalize_text(p["brand"])
            aliases_en = [normalize_text(a) for a in p.get("aliases", [])]
            aliases_te = [normalize_text(a) for a in p.get("aliases_te", [])]
            all_aliases = aliases_en + aliases_te

            name_te_no_space = re.sub(r"\s+", "", name_te)
            name_en_no_space = re.sub(r"\s+", "", name_en)

            score = 0.0

            if q:
                # 1. Exact match on product name (English or Telugu)
                if q == name_en or q == name_te:
                    score += 1000.0
                elif any(v == name_te or v == name_te_no_space or v == name_en or v == name_en_no_space for v in query_variants):
                    score += 900.0

                # 2. Exact match on aliases
                for a in all_aliases:
                    a_no_space = re.sub(r"\s+", "", a)
                    is_generic = a in GENERIC_ALIASES or a_no_space in GENERIC_ALIASES
                    alias_exact_weight = 300.0 if is_generic else 600.0
                    alias_variant_weight = 250.0 if is_generic else 500.0

                    if q == a or q_no_space == a_no_space:
                        score += alias_exact_weight
                    elif any(v == a or v == a_no_space for v in query_variants):
                        score += alias_variant_weight

                # 3. Match in brand
                if q == brand or any(v == brand for v in query_variants):
                    score += 350.0
                elif brand and brand in q:
                    score += 150.0

                # 4. Substring matches
                # If query is in name or alias
                if len(q) >= 3:
                    if q in name_en or q in name_te:
                        score += 250.0
                    for a in all_aliases:
                        if len(a) >= 3 and (q in a or a in q):
                            is_gen = a in GENERIC_ALIASES
                            score += 80.0 if is_gen else 200.0

                # Check tokens
                for t in tokens:
                    if len(t) < 2:
                        continue
                    if t in name_en or t in name_te:
                        score += 40.0
                    if any(t == a for a in all_aliases):
                        score += 30.0
                    elif any(t in a for a in all_aliases):
                        score += 15.0
                    if t == brand or t in brand:
                        score += 25.0

                # 5. Fuzzy character n-gram match (character 2-gram and 3-gram)
                # Compute best similarity against name_te, name_en, and specific aliases
                all_targets = [name_te, name_en] + [a for a in all_aliases if a not in GENERIC_ALIASES]
                best_sim = 0.0
                for tgt in all_targets:
                    if not tgt:
                        continue
                    sim = compute_ngram_similarity(q, tgt)
                    for v in query_variants:
                        v_sim = compute_ngram_similarity(v, tgt)
                        if v_sim > sim:
                            sim = v_sim
                    if sim > best_sim:
                        best_sim = sim

                # Configurable internal threshold: 0.55
                if best_sim >= 0.55:
                    score += round(best_sim * 100.0, 1)

                if score <= 0.0:
                    continue

            else:
                score = 1.0

            # Deterministic sorting: (score desc, rating desc, product_id asc)
            scored.append((score, p.get("rating", 0.0), p["id"], p))

        # Sort: score descending, then rating descending, then product ID ascending for deterministic tie-breaking
        scored.sort(key=lambda x: (x[0], x[1], -ord(x[2][0]) if x[2] else 0), reverse=True)
        return [p for _, _, _, p in scored[:limit]]

    def derive_unit_rate(self, product: Dict[str, Any]) -> Optional[Dict[str, Any]]:
        """Calculates price per kg or per litre where derivable from the pack string."""
        pack = product.get("pack", "").lower()
        price = product.get("price_inr", 0.0)

        # Match kg
        m_kg = re.search(r"(\d+(?:\.\d+)?)\s*kg", pack)
        if m_kg:
            qty_kg = float(m_kg.group(1))
            if qty_kg > 0:
                rate = round(price / qty_kg, 2)
                return {"rate_per_unit": rate, "unit": "kg", "pack_size": f"{qty_kg} kg"}

        # Match g (grams)
        m_g = re.search(r"(\d+(?:\.\d+)?)\s*g\b", pack)
        if m_g:
            qty_g = float(m_g.group(1))
            if qty_g > 0:
                rate = round((price / qty_g) * 1000.0, 2)
                return {"rate_per_unit": rate, "unit": "kg", "pack_size": f"{qty_g} g"}

        # Match L (litres)
        m_l = re.search(r"(\d+(?:\.\d+)?)\s*l\b", pack)
        if m_l:
            qty_l = float(m_l.group(1))
            if qty_l > 0:
                rate = round(price / qty_l, 2)
                return {"rate_per_unit": rate, "unit": "litre", "pack_size": f"{qty_l} L"}

        # Match ml (millilitres)
        m_ml = re.search(r"(\d+(?:\.\d+)?)\s*ml\b", pack)
        if m_ml:
            qty_ml = float(m_ml.group(1))
            if qty_ml > 0:
                rate = round((price / qty_ml) * 1000.0, 2)
                return {"rate_per_unit": rate, "unit": "litre", "pack_size": f"{qty_ml} ml"}

        # Loose per kg
        if "per kg" in pack or "loose" in pack:
            return {"rate_per_unit": price, "unit": "kg", "pack_size": "1 kg"}

        # Single piece / egg
        if "1 piece" in pack or "piece" in pack:
            return {"rate_per_unit": price, "unit": "piece", "pack_size": "1 piece"}

        return None

# Singleton catalog instance
catalog = Catalog()
