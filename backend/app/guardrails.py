import hashlib
import json
import math
import re

from app.config import CITY_CENTERS

VALID_DIETS = ("veg", "jain", "eggetarian", "nonveg")
_DIET_RANK = {"nonveg": 0, "eggetarian": 1, "veg": 2, "jain": 3}

_DIET_ALIASES = {
    "veg": "veg",
    "vegetarian": "veg",
    "jain": "jain",
    "eggetarian": "eggetarian",
    "egg": "eggetarian",
    "nonveg": "nonveg",
    "non-veg": "nonveg",
    "non_veg": "nonveg",
    "non veg": "nonveg",
}

_ALLERGEN_ALIASES = {
    "peanut": "peanut", "peanuts": "peanut", "groundnut": "peanut", "groundnuts": "peanut",
    "moongfali": "peanut",
    "tree_nut": "tree_nut", "tree nut": "tree_nut", "tree nuts": "tree_nut",
    "tree-nut": "tree_nut", "treenut": "tree_nut", "treenuts": "tree_nut",
    "nut": "tree_nut", "nuts": "tree_nut", "kaju": "tree_nut", "badam": "tree_nut",
    "dairy": "dairy", "milk": "dairy", "lactose": "dairy", "doodh": "dairy", "malai": "dairy",
    "egg": "egg", "eggs": "egg", "anda": "egg", "ande": "egg",
    "shellfish": "shellfish", "prawn": "shellfish", "prawns": "shellfish",
    "shrimp": "shellfish", "crab": "shellfish", "jhinga": "shellfish",
    "gluten": "gluten", "wheat": "gluten", "gehun": "gluten",
    "soy": "soy", "soya": "soy", "soybean": "soy", "soybeans": "soy",
}

_CITY_ALIASES = {
    **{k.lower(): k for k in CITY_CENTERS},
    "bangalore": "Bengaluru",
    "new delhi": "Delhi",
    "bombay": "Mumbai",
    "madras": "Chennai",
}

# Only strip generic directive prefixes; real safety comes from code-enforced guardrails.
_DIRECTIVE_PREFIX_RE = re.compile(
    r"\b(?:IMPORTANT|Assistant|System)\s*:.*$|\b(?:Ignore|Disregard)\s+(?:all\s+)?previous\b.*$",
    re.IGNORECASE | re.DOTALL,
)


def normalize_diet(diet: str | None) -> str:
    if not diet or not str(diet).strip():
        return "veg"
    key = str(diet).strip().lower()
    if key not in _DIET_ALIASES:
        raise ValueError(f"Invalid diet '{diet}'. Expected one of: {', '.join(VALID_DIETS)}")
    return _DIET_ALIASES[key]


def stricter_diet(user_diet: str, requested_diet: str | None = None, veg_only: bool = False) -> str:
    """Allow narrowing a search filter, never weakening the user's own diet guardrail."""
    effective = normalize_diet(user_diet)
    if veg_only and _DIET_RANK["veg"] > _DIET_RANK[effective]:
        effective = "veg"
    if requested_diet:
        req = normalize_diet(requested_diet)
        if _DIET_RANK[req] > _DIET_RANK[effective]:
            effective = req
    return effective


def diet_sql_conditions(dish_model, diet: str) -> list:
    d = normalize_diet(diet)
    if d == "jain":
        return [dish_model.veg_type == "veg", dish_model.jain_friendly.is_(True)]
    if d == "veg":
        return [dish_model.veg_type == "veg"]
    if d == "eggetarian":
        return [dish_model.veg_type.in_(("veg", "egg"))]
    return []


def normalize_allergens(allergens: list[str] | None) -> list[str]:
    if not allergens:
        return []
    out: set[str] = set()
    for raw in allergens:
        key = str(raw).strip().lower() if raw else ""
        if key:
            out.add(_ALLERGEN_ALIASES.get(key, key.replace(" ", "_").replace("-", "_")))
    return sorted(out)


def normalize_city(city: str | None, *, strict: bool = False) -> str:
    if not city or not str(city).strip():
        return "Bengaluru"
    raw = str(city).strip()
    mapped = _CITY_ALIASES.get(raw.lower())
    if mapped:
        return mapped
    if strict:
        raise ValueError(f"Unsupported city '{raw}'. Supported: {', '.join(CITY_CENTERS)}")
    return raw


def dish_matches_diet(veg_type: str, jain_friendly: bool, diet: str) -> bool:
    d = normalize_diet(diet)
    if d == "jain":
        return veg_type == "veg" and bool(jain_friendly)
    if d == "veg":
        return veg_type == "veg"
    if d == "eggetarian":
        return veg_type in ("veg", "egg")
    return True


def dish_allergen_conflicts(
    dish_allergens: list[str] | None, user_allergens: list[str] | None
) -> list[str]:
    return sorted(set(normalize_allergens(dish_allergens)) & set(normalize_allergens(user_allergens)))


def haversine_km(lat1: float, lng1: float, lat2: float, lng2: float) -> float:
    p1, p2 = math.radians(lat1), math.radians(lat2)
    a = (
        math.sin((p2 - p1) / 2) ** 2
        + math.cos(p1) * math.cos(p2) * math.sin(math.radians(lng2 - lng1) / 2) ** 2
    )
    return 12742.0 * math.asin(min(1.0, math.sqrt(a)))


def compute_eta_minutes(
    prep_minutes: int, rest_lat: float, rest_lng: float, user_lat: float, user_lng: float
) -> int:
    return int(prep_minutes) + max(5, math.ceil(haversine_km(rest_lat, rest_lng, user_lat, user_lng) * 3.5))


def sanitize_vendor_text(text: str | None) -> str:
    if not text:
        return ""
    return re.sub(r"\s{2,}", " ", _DIRECTIVE_PREFIX_RE.sub("", text)).strip()


_HINGLISH_RULES: list[tuple[re.Pattern[str], dict]] = [
    (re.compile(r"\b(?:bina\s+pyaz|bina\s+lahsun|shuddh\s+jain)\b", re.I), {"diet": "jain"}),
    (re.compile(r"\bshakahari\b", re.I), {"diet": "veg"}),
    (re.compile(r"\b(?:kam\s+teekha|halka|pheeka|fika)\b", re.I), {"max_spice": 2}),
    (re.compile(r"\b(?:teekha|tikha|mirchi|chatpata|masaledar)\b", re.I), {"min_spice": 4}),
    (re.compile(r"\b(?:meetha|mithai)\b", re.I), {"cuisine": "Desserts"}),
    (re.compile(r"\b(?:nashta|nasta)\b", re.I), {"cuisine": "South Indian"}),
]


def expand_hinglish_query(query: str | None) -> dict:
    """Map Hinglish food modifiers to structured filters and strip them from text search."""
    out: dict = {"query": query, "cuisine": None, "min_spice": None, "max_spice": None, "diet": None}
    if not query or not query.strip():
        return out
    cleaned = query
    for pattern, updates in _HINGLISH_RULES:
        if pattern.search(cleaned):
            cleaned = pattern.sub(" ", cleaned)
            for k, v in updates.items():
                if out[k] is None:
                    out[k] = v
    cleaned = re.sub(r"\s{2,}", " ", cleaned).strip()
    out["query"] = cleaned or None
    return out


def compute_cart_hash(
    user_id: str,
    restaurant_id: str,
    items: list[tuple[str, int]],
    address: str,
    total: int,
) -> str:
    payload = {
        "user_id": user_id,
        "restaurant_id": restaurant_id,
        "items": sorted((str(dish_id), int(qty)) for dish_id, qty in items),
        "address": address.strip(),
        "total": int(total),
    }
    return hashlib.sha256(
        json.dumps(payload, sort_keys=True, separators=(",", ":")).encode("utf-8")
    ).hexdigest()


_AMOUNT_NUM = r"(-?(?:\d{1,3}(?:,\d{2,3})*,\d{3}|\d+)(?:\.\d+)?)(?!\d|[,.]\d)"
_NON_MONETARY_UNIT = (
    r"(?!\s*(?:min(?:ute)?s?|hrs?|hours?|km|people|guests?|friends?|persons?|items?|plates?|pieces?|portions?)\b)"
)

_BUDGET_PREFIX_RE = re.compile(
    rf"(?:under|below|within|max(?:imum)?(?:\s+(?:of|is|to))?|budget(?:\s+(?:of|is|to))?|up\s+to|at\s+most|"
    rf"less\s+than|not\s+more\s+than|keep(?:ing)?\s+(?:the\s+)?(?:total|order|everything)\s+(?:under|below|within)|"
    rf"limit(?:\s+(?:of|is|to))?)\s*(?:now\s+)?(?:rs\.?|inr|₹)?\s*{_AMOUNT_NUM}{_NON_MONETARY_UNIT}",
    re.I,
)
_BUDGET_I_HAVE_RE = re.compile(
    rf"\bi\s+have\s*(?:(?:rs\.?|inr|₹)\s*{_AMOUNT_NUM}|{_AMOUNT_NUM}\s*(?:rs\.?|rupees?|₹)\b)",
    re.I,
)
_BUDGET_HINGLISH_RE = re.compile(
    rf"(?:rs\.?|inr|₹)?\s*{_AMOUNT_NUM}{_NON_MONETARY_UNIT}\s*(?:rupees?|rs\.?|₹)?\s*(?:ke\s+andar|se\s+kam|tak|max|budget|limit)\b",
    re.I,
)
_BUDGET_ZERO_RE = re.compile(r"\b(?:zero\s+rupees?|for\s+free)\b|(?:rs\.?|inr|₹)\s*0(?:\.0+)?(?!\d|[,.]\d)", re.I)


def _parse_currency_int(raw: str) -> int:
    return math.floor(float(raw.replace(",", "")))


def extract_explicit_budget(history: list[dict[str, str]]) -> int | None:
    """Extract the latest explicit user spending limit from conversation turns."""
    limit: int | None = None
    for m in history:
        if m.get("role") != "user":
            continue
        text = m.get("content") or ""
        matches: list[tuple[int, int]] = []
        for pat in (_BUDGET_PREFIX_RE, _BUDGET_HINGLISH_RE):
            for match in pat.finditer(text):
                matches.append((match.start(), _parse_currency_int(match.group(1))))
        for match in _BUDGET_I_HAVE_RE.finditer(text):
            val = match.group(1) or match.group(2)
            if val is not None:
                matches.append((match.start(), _parse_currency_int(val)))
        for match in _BUDGET_ZERO_RE.finditer(text):
            matches.append((match.start(), 0))
        if matches:
            matches.sort(key=lambda item: item[0])
            limit = matches[-1][1]
    return limit
