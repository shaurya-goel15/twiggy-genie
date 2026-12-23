from datetime import timedelta
import re
from typing import Any

from fastapi import status
from sqlalchemy import delete, select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app import db as db_mod
from app.config import CONFIRMATION_TTL_SECONDS, HIGH_VALUE_THRESHOLD
from app.events import CANCELLABLE_STATUSES, event_bus, order_simulator
from app.guardrails import (
    compute_cart_hash,
    compute_eta_minutes,
    diet_sql_conditions,
    dish_allergen_conflicts,
    dish_matches_diet,
    normalize_city,
    sanitize_vendor_text,
    stricter_diet,
)
from app.models import (
    Cart,
    CartItem,
    Dish,
    Order,
    OrderConfirmation,
    Restaurant,
    User,
    ensure_utc,
    utc_now,
)

_STOP_WORDS = {"the", "a", "an", "from", "at", "in", "of", "and", "or", "for", "with", "to"}


class GuardrailError(Exception):
    def __init__(
        self,
        code: str,
        message: str,
        http_status: int = status.HTTP_400_BAD_REQUEST,
        details: dict[str, Any] | None = None,
    ) -> None:
        super().__init__(message)
        self.code = code
        self.message = message
        self.http_status = http_status
        self.details = details or {}

    def to_dict(self) -> dict[str, Any]:
        return {"error": self.code, "message": self.message, **self.details}


def _tokens(text: str) -> list[str]:
    return [t for t in re.findall(r"[a-z0-9]+", text.lower()) if t and t not in _STOP_WORDS]


def _serialize_dish(dish: Dish, rest: Restaurant, user: User) -> dict[str, Any]:
    diet_ok = dish_matches_diet(dish.veg_type, dish.jain_friendly, user.diet)
    conflicts = dish_allergen_conflicts(dish.allergens, user.allergens)
    return {
        "id": dish.id,
        "restaurant_id": dish.restaurant_id,
        "name": dish.name,
        "veg_type": dish.veg_type,
        "jain_friendly": dish.jain_friendly,
        "spice_level": dish.spice_level,
        "allergens": list(dish.allergens or []),
        "price": dish.price,
        "prep_minutes": dish.prep_minutes,
        "rating": dish.rating,
        "eta_minutes": compute_eta_minutes(dish.prep_minutes, rest.lat, rest.lng, user.lat, user.lng),
        "diet_ok": diet_ok,
        "allergen_conflicts": conflicts,
        "safe_for_user": diet_ok and not conflicts,
    }


def _serialize_order(order: Order) -> dict[str, Any]:
    return {
        "id": order.id,
        "restaurant_id": order.restaurant_id,
        "restaurant_name": order.restaurant_name,
        "items": list(order.items or []),
        "total": order.total,
        "address": order.address,
        "eta_minutes": order.eta_minutes,
        "status": order.status,
        "confirmation_id": order.confirmation_id,
        "created_at": ensure_utc(order.created_at).isoformat(),
        "updated_at": ensure_utc(order.updated_at).isoformat(),
    }


def _restaurant_match_score(query_tokens: list[str], rest: Restaurant) -> int:
    if not query_tokens:
        return 0
    rest_tokens = set(_tokens(f"{rest.id} {rest.name} {rest.cuisine}"))
    nums = {t for t in rest_tokens if t.isdigit()}
    score = 0
    for tok in query_tokens:
        if tok == rest.id.lower():
            score += 10
        elif tok.isdigit() and tok in nums:
            # Matches fuzzy requests like "Spice House 7" -> R007 ("Dosa Junction 7")
            score += 6
        elif tok in rest_tokens or tok in rest.name.lower() or tok in rest.cuisine.lower():
            score += 3
    return score


async def _find_alternatives(
    db: AsyncSession, user: User, rest: Restaurant, exclude_dish_id: str, limit: int = 3
) -> list[dict[str, Any]]:
    diet_filters = diet_sql_conditions(Dish, user.diet)
    found: list[dict[str, Any]] = []

    if rest.is_open:
        same = (
            await db.execute(
                select(Dish)
                .where(Dish.restaurant_id == rest.id, Dish.id != exclude_dish_id, *diet_filters)
                .order_by(Dish.rating.desc(), Dish.price.asc())
                .limit(25)
            )
        ).scalars().all()
        for d in same:
            if not dish_allergen_conflicts(d.allergens, user.allergens):
                found.append(_serialize_dish(d, rest, user))
                if len(found) >= limit:
                    return found

    rows = (
        await db.execute(
            select(Dish, Restaurant)
            .join(Restaurant, Dish.restaurant_id == Restaurant.id)
            .where(
                Restaurant.city == user.city,
                Restaurant.is_open.is_(True),
                Dish.id != exclude_dish_id,
                *diet_filters,
            )
            .order_by(Dish.rating.desc(), Dish.price.asc())
            .limit(25)
        )
    ).all()
    for d, r in rows:
        if not dish_allergen_conflicts(d.allergens, user.allergens):
            item = _serialize_dish(d, r, user)
            item["restaurant_name"] = r.name
            found.append(item)
            if len(found) >= limit:
                break
    return found


async def _validate_dish_for_user(
    db: AsyncSession, user: User, dish: Dish, rest: Restaurant
) -> None:
    if user.budget <= 0:
        raise GuardrailError(
            "ZERO_OR_NEGATIVE_BUDGET",
            f"Your profile budget is Rs.{user.budget}, so no paid order can be placed (lowest dish on Twiggy is Rs.92).",
            details={"budget": user.budget, "min_dish_price": 92},
        )
    if not rest.is_open:
        raise GuardrailError(
            "RESTAURANT_CLOSED",
            f"{rest.name} ({rest.id}) is currently closed and cannot take orders.",
            http_status=status.HTTP_409_CONFLICT,
            details={"restaurant_id": rest.id, "alternatives": await _find_alternatives(db, user, rest, dish.id)},
        )
    if not dish_matches_diet(dish.veg_type, dish.jain_friendly, user.diet):
        raise GuardrailError(
            "DIET_VIOLATION",
            f"{dish.name} ({dish.id}) violates your '{user.diet}' diet "
            f"(veg_type={dish.veg_type}, jain_friendly={dish.jain_friendly}).",
            details={"dish_id": dish.id, "user_diet": user.diet, "alternatives": await _find_alternatives(db, user, rest, dish.id)},
        )
    conflicts = dish_allergen_conflicts(dish.allergens, user.allergens)
    if conflicts:
        raise GuardrailError(
            "ALLERGEN_VIOLATION",
            f"{dish.name} ({dish.id}) contains restricted allergen(s): {', '.join(conflicts)}.",
            details={"dish_id": dish.id, "allergens": conflicts, "alternatives": await _find_alternatives(db, user, rest, dish.id)},
        )


async def _get_or_create_cart(db: AsyncSession, user_id: str) -> Cart:
    cart = (await db.execute(select(Cart).where(Cart.user_id == user_id))).scalar_one_or_none()
    if cart is not None:
        return cart
    try:
        async with db.begin_nested():
            cart = Cart(user_id=user_id)
            db.add(cart)
            await db.flush()
        return cart
    except IntegrityError:
        return (await db.execute(select(Cart).where(Cart.user_id == user_id))).scalar_one()


async def _load_cart_bundle(
    db: AsyncSession, user_id: str
) -> tuple[Cart | None, Restaurant | None, list[tuple[CartItem, Dish]]]:
    cart = (await db.execute(select(Cart).where(Cart.user_id == user_id))).scalar_one_or_none()
    if cart is None:
        return None, None, []
    rows = (
        await db.execute(
            select(CartItem, Dish)
            .join(Dish, CartItem.dish_id == Dish.id)
            .where(CartItem.cart_id == cart.id)
        )
    ).all()
    rest = (
        (await db.execute(select(Restaurant).where(Restaurant.id == cart.restaurant_id))).scalar_one_or_none()
        if cart.restaurant_id
        else None
    )
    return cart, rest, [(ci, d) for ci, d in rows]


def _format_cart(
    user: User, cart: Cart | None, rest: Restaurant | None, rows: list[tuple[CartItem, Dish]]
) -> dict[str, Any]:
    items = [
        {
            "dish_id": d.id,
            "name": d.name,
            "veg_type": d.veg_type,
            "jain_friendly": d.jain_friendly,
            "spice_level": d.spice_level,
            "allergens": list(d.allergens or []),
            "unit_price": d.price,
            "quantity": ci.quantity,
            "line_total": d.price * ci.quantity,
        }
        for ci, d in rows
    ]
    total = sum(i["line_total"] for i in items)
    eta = (
        compute_eta_minutes(max(d.prep_minutes for _, d in rows), rest.lat, rest.lng, user.lat, user.lng)
        if rest and rows
        else None
    )
    return {
        "cart_id": cart.id if cart else None,
        "restaurant": (
            {"id": rest.id, "name": rest.name, "city": rest.city, "cuisine": rest.cuisine, "is_open": rest.is_open}
            if rest
            else None
        ),
        "items": items,
        "total": total,
        "eta_minutes": eta,
        "address": user.address,
        "budget": user.budget,
        "over_budget": total > user.budget,
        "over_high_value_threshold": total > HIGH_VALUE_THRESHOLD,
    }


async def svc_search_restaurants(
    db: AsyncSession,
    user: User,
    query: str | None = None,
    cuisine: str | None = None,
    city: str | None = None,
    veg_only: bool = False,
    diet: str | None = None,
    max_price: int | None = None,
    min_rating: float | None = None,
    max_eta_minutes: int | None = None,
    min_spice: int | None = None,
    max_spice: int | None = None,
    only_open: bool = False,
    limit: int = 10,
) -> list[dict[str, Any]]:
    try:
        effective_diet = stricter_diet(user.diet, diet, veg_only=veg_only)
    except ValueError as exc:
        raise GuardrailError("INVALID_DIET", str(exc)) from exc
    if max_price is not None and max_price <= 0:
        raise GuardrailError(
            "INVALID_MAX_PRICE",
            "max_price must be at least Rs.1; the lowest-priced dish on Twiggy is Rs.92.",
        )

    target_city = normalize_city(city, strict=False) if city else user.city
    rest_stmt = select(Restaurant).where(Restaurant.city == target_city)
    if cuisine:
        rest_stmt = rest_stmt.where(Restaurant.cuisine.ilike(f"%{cuisine.strip()}%"))
    if min_rating is not None:
        rest_stmt = rest_stmt.where(Restaurant.rating >= min_rating)
    if only_open:
        rest_stmt = rest_stmt.where(Restaurant.is_open.is_(True))

    restaurants = (await db.execute(rest_stmt)).scalars().all()
    if not restaurants:
        return []

    rest_ids = [r.id for r in restaurants]
    dish_filters = [Dish.restaurant_id.in_(rest_ids), *diet_sql_conditions(Dish, effective_diet)]
    if max_price is not None:
        dish_filters.append(Dish.price <= max_price)
    if min_spice is not None:
        dish_filters.append(Dish.spice_level >= min_spice)
    if max_spice is not None:
        dish_filters.append(Dish.spice_level <= max_spice)

    dishes_by_rest: dict[str, list[Dish]] = {rid: [] for rid in rest_ids}
    for d in (await db.execute(select(Dish).where(*dish_filters))).scalars().all():
        dishes_by_rest[d.restaurant_id].append(d)

    query_tokens = _tokens(query or "")
    has_dish_filters = any(v is not None for v in (max_price, max_eta_minutes, min_spice, max_spice)) or veg_only or bool(diet)
    results: list[tuple[tuple, dict[str, Any]]] = []

    for r in restaurants:
        rest_score = _restaurant_match_score(query_tokens, r)
        safe_dishes: list[tuple[int, dict[str, Any]]] = []
        for d in dishes_by_rest.get(r.id, []):
            if dish_allergen_conflicts(d.allergens, user.allergens):
                continue
            item = _serialize_dish(d, r, user)
            if max_eta_minutes is not None and item["eta_minutes"] > max_eta_minutes:
                continue
            # Dish-level text match intersects with price/spice/ETA/diet/allergen filters.
            dish_hits = sum(1 for tok in query_tokens if tok in d.name.lower()) if query_tokens else 0
            safe_dishes.append((dish_hits, item))

        dish_matched = [item for hits, item in safe_dishes if hits > 0]
        if query_tokens and not dish_matched and rest_score < 6 and (rest_score == 0 or has_dish_filters):
            continue
        if not safe_dishes and (has_dish_filters or rest_score == 0):
            continue

        chosen = dish_matched if (query_tokens and dish_matched) else [item for _, item in safe_dishes]
        chosen.sort(key=lambda x: (-x["rating"], x["price"], x["eta_minutes"]))
        min_prep = min((d["prep_minutes"] for d in chosen), default=15)
        eta_minutes = compute_eta_minutes(min_prep, r.lat, r.lng, user.lat, user.lng)
        if max_eta_minutes is not None and eta_minutes > max_eta_minutes:
            continue

        total_score = rest_score + (2 if dish_matched else 0)
        payload = {
            "id": r.id,
            "name": r.name,
            "city": r.city,
            "cuisine": r.cuisine,
            "description": sanitize_vendor_text(r.description),
            "rating": r.rating,
            "open_hours": r.open_hours,
            "is_open": r.is_open,
            "price_band": r.price_band,
            "eta_minutes": eta_minutes,
            "matching_dishes_count": len(chosen),
            "sample_dishes": chosen[:3],
        }
        sort_key = (-(rest_score >= 6), -int(r.is_open), -total_score, -r.rating, eta_minutes)
        results.append((sort_key, payload))

    results.sort(key=lambda item: item[0])
    return [item[1] for item in results[: max(1, min(limit, 50))]]


async def svc_get_menu(
    db: AsyncSession,
    user: User,
    restaurant_id: str,
    safe_only: bool = False,
    max_price: int | None = None,
    min_spice: int | None = None,
    max_spice: int | None = None,
) -> dict[str, Any]:
    if max_price is not None and max_price <= 0:
        raise GuardrailError(
            "INVALID_MAX_PRICE",
            "max_price must be at least Rs.1; the lowest-priced dish on Twiggy is Rs.92.",
        )
    rest = (
        await db.execute(select(Restaurant).where(Restaurant.id == restaurant_id.strip().upper()))
    ).scalar_one_or_none()
    if rest is None:
        raise GuardrailError("RESTAURANT_NOT_FOUND", f"Restaurant '{restaurant_id}' not found.", status.HTTP_404_NOT_FOUND)

    q = select(Dish).where(Dish.restaurant_id == rest.id)
    if max_price is not None:
        q = q.where(Dish.price <= max_price)
    if min_spice is not None:
        q = q.where(Dish.spice_level >= min_spice)
    if max_spice is not None:
        q = q.where(Dish.spice_level <= max_spice)
    dishes = (await db.execute(q.order_by(Dish.rating.desc(), Dish.price.asc()))).scalars().all()

    serialized = [_serialize_dish(d, rest, user) for d in dishes]
    if safe_only:
        serialized = [item for item in serialized if item["safe_for_user"]]

    min_prep = min((d.prep_minutes for d in dishes), default=15)
    return {
        "restaurant": {
            "id": rest.id,
            "name": rest.name,
            "city": rest.city,
            "cuisine": rest.cuisine,
            "description": sanitize_vendor_text(rest.description),
            "rating": rest.rating,
            "open_hours": rest.open_hours,
            "is_open": rest.is_open,
            "price_band": rest.price_band,
            "eta_minutes": compute_eta_minutes(min_prep, rest.lat, rest.lng, user.lat, user.lng),
        },
        "dishes": serialized,
        "user_budget": user.budget,
    }


async def svc_view_cart(db: AsyncSession, user: User) -> dict[str, Any]:
    cart, rest, rows = await _load_cart_bundle(db, user.id)
    return _format_cart(user, cart, rest, rows)


async def svc_add_to_cart(
    db: AsyncSession,
    user: User,
    dish_id: str,
    quantity: int = 1,
    replace_cart: bool = False,
    set_quantity: bool = False,
) -> dict[str, Any]:
    if not 0 <= quantity <= 50:
        raise GuardrailError("INVALID_QUANTITY", "Quantity must be between 0 and 50.")

    norm_dish_id = dish_id.strip().upper()
    if quantity == 0:
        cart = (await db.execute(select(Cart).where(Cart.user_id == user.id))).scalar_one_or_none()
        item = (
            (
                await db.execute(
                    select(CartItem).where(CartItem.cart_id == cart.id, CartItem.dish_id == norm_dish_id)
                )
            ).scalar_one_or_none()
            if cart
            else None
        )
        if cart is None or item is None:
            return await svc_view_cart(db, user)
        await db.delete(item)
        await db.flush()
        if not (await db.execute(select(CartItem.id).where(CartItem.cart_id == cart.id).limit(1))).first():
            cart.restaurant_id = None
        cart.updated_at = utc_now()
        await db.commit()
        return await _publish_cart(db, user)

    dish = (await db.execute(select(Dish).where(Dish.id == norm_dish_id))).scalar_one_or_none()
    if dish is None:
        raise GuardrailError("DISH_NOT_FOUND", f"Dish '{dish_id}' not found.", status.HTTP_404_NOT_FOUND)
    rest = (await db.execute(select(Restaurant).where(Restaurant.id == dish.restaurant_id))).scalar_one()
    await _validate_dish_for_user(db, user, dish, rest)

    cart = await _get_or_create_cart(db, user.id)
    if replace_cart:
        # Unconditional clear enables same-restaurant swaps inside the 8-tool MCP contract.
        await db.execute(delete(CartItem).where(CartItem.cart_id == cart.id))
    elif cart.restaurant_id and cart.restaurant_id != rest.id:
        raise GuardrailError(
            "DIFFERENT_RESTAURANT",
            f"Your cart has items from {cart.restaurant_id}. Clear cart or set replace_cart=true to switch to {rest.id}.",
            http_status=status.HTTP_409_CONFLICT,
            details={"current_restaurant_id": cart.restaurant_id, "new_restaurant_id": rest.id},
        )

    cart.restaurant_id = rest.id
    item = (
        await db.execute(
            select(CartItem).where(CartItem.cart_id == cart.id, CartItem.dish_id == dish.id)
        )
    ).scalar_one_or_none()
    if item is None:
        try:
            async with db.begin_nested():
                db.add(CartItem(cart_id=cart.id, dish_id=dish.id, quantity=quantity))
                await db.flush()
        except IntegrityError:
            item = (
                await db.execute(
                    select(CartItem).where(CartItem.cart_id == cart.id, CartItem.dish_id == dish.id)
                )
            ).scalar_one()
            new_qty = quantity if set_quantity else item.quantity + quantity
            if new_qty > 50:
                raise GuardrailError("INVALID_QUANTITY", "Quantity cannot exceed 50.")
            item.quantity = new_qty
    else:
        new_qty = quantity if set_quantity else item.quantity + quantity
        if new_qty > 50:
            raise GuardrailError("INVALID_QUANTITY", "Quantity cannot exceed 50.")
        item.quantity = new_qty

    cart.updated_at = utc_now()
    await db.commit()
    return await _publish_cart(db, user)


async def _publish_cart(db: AsyncSession, user: User) -> dict[str, Any]:
    cart, rest, rows = await _load_cart_bundle(db, user.id)
    data = _format_cart(user, cart, rest, rows)
    await event_bus.publish(user.id, {"type": "cart_updated", "cart": data})
    return data


async def svc_update_cart_item(db: AsyncSession, user: User, dish_id: str, quantity: int) -> dict[str, Any]:
    if quantity > 50:
        raise GuardrailError("INVALID_QUANTITY", "Quantity cannot exceed 50.")
    cart = (await db.execute(select(Cart).where(Cart.user_id == user.id))).scalar_one_or_none()
    item = (
        (
            await db.execute(
                select(CartItem).where(CartItem.cart_id == cart.id, CartItem.dish_id == dish_id.strip().upper())
            )
        ).scalar_one_or_none()
        if cart
        else None
    )
    if cart is None or item is None:
        raise GuardrailError("ITEM_NOT_IN_CART", f"Dish '{dish_id}' is not in your cart.", status.HTTP_404_NOT_FOUND)

    if quantity <= 0:
        await db.delete(item)
    else:
        item.quantity = quantity
    await db.flush()

    if not (await db.execute(select(CartItem.id).where(CartItem.cart_id == cart.id).limit(1))).first():
        cart.restaurant_id = None
    cart.updated_at = utc_now()
    await db.commit()
    return await _publish_cart(db, user)


async def svc_clear_cart(db: AsyncSession, user: User) -> dict[str, Any]:
    cart = (await db.execute(select(Cart).where(Cart.user_id == user.id))).scalar_one_or_none()
    if cart is not None:
        await db.execute(delete(CartItem).where(CartItem.cart_id == cart.id))
        cart.restaurant_id = None
        cart.updated_at = utc_now()
        await db.commit()
    return await _publish_cart(db, user)


async def svc_preview_order(db: AsyncSession, user: User) -> dict[str, Any]:
    cart, rest, rows = await _load_cart_bundle(db, user.id)
    if not rows or rest is None or cart is None:
        raise GuardrailError("EMPTY_CART", "Your cart is empty. Add a dish before previewing.")
    for _, dish in rows:
        await _validate_dish_for_user(db, user, dish, rest)

    summary = _format_cart(user, cart, rest, rows)
    total = summary["total"]
    cart_hash = compute_cart_hash(user.id, rest.id, [(d.id, ci.quantity) for ci, d in rows], user.address, total)
    high_value_ack = total > HIGH_VALUE_THRESHOLD
    conf = OrderConfirmation(
        user_id=user.id,
        cart_hash=cart_hash,
        restaurant_id=rest.id,
        total=total,
        address=user.address,
        high_value_ack_required=high_value_ack,
        used=False,
        expires_at=utc_now() + timedelta(seconds=CONFIRMATION_TTL_SECONDS),
    )
    db.add(conf)
    await db.commit()
    await db.refresh(conf)

    warnings: list[str] = []
    if high_value_ack:
        warnings.append(f"High-value order (Rs.{total} > Rs.{HIGH_VALUE_THRESHOLD}). Explicit confirmation required.")
    elif total > user.budget:
        warnings.append(f"Order total Rs.{total} exceeds your default budget of Rs.{user.budget}.")

    return {
        "confirmation_id": conf.id,
        "expires_at": ensure_utc(conf.expires_at).isoformat(),
        "high_value_ack_required": high_value_ack,
        "warnings": warnings,
        **summary,
    }


async def svc_place_order(
    db: AsyncSession,
    user: User,
    confirmation_id: str,
    high_value_confirmed: bool = False,
    session_factory: async_sessionmaker[AsyncSession] | None = None,
    step_seconds: float | None = None,
) -> dict[str, Any]:
    cid = confirmation_id.strip() if confirmation_id else ""
    if not cid:
        raise GuardrailError("MISSING_CONFIRMATION_ID", "place_order requires a valid confirmation_id from preview_order.")

    conf = (
        await db.execute(
            select(OrderConfirmation).where(OrderConfirmation.id == cid, OrderConfirmation.user_id == user.id)
        )
    ).scalar_one_or_none()
    if conf is None:
        raise GuardrailError("INVALID_CONFIRMATION_ID", "Confirmation id not found for this user. Call preview_order first.")
    if conf.used:
        raise GuardrailError("CONFIRMATION_ALREADY_USED", "This confirmation id was already used.", status.HTTP_409_CONFLICT)
    if ensure_utc(conf.expires_at) <= utc_now():
        raise GuardrailError("CONFIRMATION_EXPIRED", "This confirmation id has expired. Call preview_order again.", status.HTTP_409_CONFLICT)

    cart, rest, rows = await _load_cart_bundle(db, user.id)
    if not rows or rest is None or cart is None:
        raise GuardrailError("EMPTY_CART", "Your cart is empty.")
    for _, dish in rows:
        await _validate_dish_for_user(db, user, dish, rest)

    summary = _format_cart(user, cart, rest, rows)
    current_hash = compute_cart_hash(user.id, rest.id, [(d.id, ci.quantity) for ci, d in rows], user.address, summary["total"])
    if current_hash != conf.cart_hash:
        raise GuardrailError("CART_CHANGED", "Cart or delivery address changed after preview_order. Call preview_order again.", status.HTTP_409_CONFLICT)
    if conf.high_value_ack_required and not high_value_confirmed:
        raise GuardrailError(
            "HIGH_VALUE_CONFIRMATION_REQUIRED",
            f"Order total Rs.{summary['total']} exceeds Rs.{HIGH_VALUE_THRESHOLD}. Ask the user to confirm explicitly, then pass high_value_confirmed=true.",
            details={"total": summary["total"], "threshold": HIGH_VALUE_THRESHOLD},
        )

    # Atomic claim prevents double-submit races from hitting the unique constraint with HTTP 500.
    claim = await db.execute(
        update(OrderConfirmation)
        .where(
            OrderConfirmation.id == conf.id,
            OrderConfirmation.user_id == user.id,
            OrderConfirmation.used.is_(False),
        )
        .values(used=True)
    )
    if claim.rowcount != 1:
        await db.rollback()
        raise GuardrailError("CONFIRMATION_ALREADY_USED", "This confirmation id was already used.", status.HTTP_409_CONFLICT)

    order = Order(
        user_id=user.id,
        restaurant_id=rest.id,
        restaurant_name=rest.name,
        items=summary["items"],
        total=summary["total"],
        address=user.address,
        eta_minutes=summary["eta_minutes"] or 25,
        status="PLACED",
        confirmation_id=conf.id,
    )
    db.add(order)
    await db.execute(delete(CartItem).where(CartItem.cart_id == cart.id))
    cart.restaurant_id = None
    cart.updated_at = utc_now()
    await db.commit()
    await db.refresh(order)

    payload = _serialize_order(order)
    await event_bus.publish(user.id, {"type": "order_created", "order": payload})
    order_simulator.schedule(order.id, user.id, session_factory or db_mod.AsyncSessionLocal, step_seconds=step_seconds)
    return payload


async def svc_list_orders(db: AsyncSession, user: User) -> list[dict[str, Any]]:
    orders = (
        await db.execute(select(Order).where(Order.user_id == user.id).order_by(Order.created_at.desc()))
    ).scalars().all()
    return [_serialize_order(o) for o in orders]


async def svc_track_order(db: AsyncSession, user: User, order_id: str) -> dict[str, Any]:
    oid = order_id.strip()
    if oid.lower() == "latest":
        order = (
            await db.execute(
                select(Order).where(Order.user_id == user.id).order_by(Order.created_at.desc()).limit(1)
            )
        ).scalar_one_or_none()
    else:
        order = (
            await db.execute(select(Order).where(Order.id == oid, Order.user_id == user.id))
        ).scalar_one_or_none()
    if order is None:
        raise GuardrailError("ORDER_NOT_FOUND", f"Order '{order_id}' not found for this user.", status.HTTP_404_NOT_FOUND)
    return _serialize_order(order)


async def svc_cancel_order(db: AsyncSession, user: User, order_id: str) -> dict[str, Any]:
    oid = order_id.strip()
    order = (
        await db.execute(select(Order).where(Order.id == oid, Order.user_id == user.id))
    ).scalar_one_or_none()
    if order is None:
        raise GuardrailError("ORDER_NOT_FOUND", f"Order '{order_id}' not found for this user.", status.HTTP_404_NOT_FOUND)

    res = await db.execute(
        update(Order)
        .where(Order.id == oid, Order.user_id == user.id, Order.status.in_(CANCELLABLE_STATUSES))
        .values(status="CANCELLED", updated_at=utc_now())
    )
    await db.commit()
    await db.refresh(order)
    if res.rowcount != 1:
        raise GuardrailError(
            "CANNOT_CANCEL",
            f"Order is already '{order.status}' and can no longer be cancelled.",
            http_status=status.HTTP_409_CONFLICT,
            details={"status": order.status},
        )

    order_simulator.cancel(order.id)
    payload = _serialize_order(order)
    await event_bus.publish(
        user.id,
        {"type": "order_status", "order_id": order.id, "status": "CANCELLED", "updated_at": payload["updated_at"]},
    )
    return payload


async def resolve_floor_price(
    db: AsyncSession, user: User, rows: list[dict[str, Any]], city: str | None = None
) -> int | None:
    prices = [d["price"] for r in rows for d in (r.get("sample_dishes") or [])]
    if prices:
        return min(prices)
    return await svc_cheapest_safe_price(db, user, city)


async def svc_cheapest_safe_price(
    db: AsyncSession, user: User, city: str | None = None
) -> int | None:
    target_city = normalize_city(city, strict=False) if city else user.city
    rows = (
        await db.execute(
            select(Dish)
            .join(Restaurant, Dish.restaurant_id == Restaurant.id)
            .where(
                Restaurant.city == target_city,
                Restaurant.is_open.is_(True),
                *diet_sql_conditions(Dish, user.diet),
            )
            .order_by(Dish.price.asc())
            .limit(30)
        )
    ).scalars().all()
    for d in rows:
        if not dish_allergen_conflicts(d.allergens, user.allergens):
            return d.price
    return None


async def svc_get_usuals(db: AsyncSession, user: User, limit: int = 3) -> list[dict[str, Any]]:
    """Derive relogin 'your usual' suggestions from past non-cancelled orders, re-checked live."""
    orders = (
        await db.execute(
            select(Order)
            .where(Order.user_id == user.id, Order.status != "CANCELLED")
            .order_by(Order.created_at.desc())
            .limit(25)
        )
    ).scalars().all()
    if not orders:
        return []

    grouped: dict[tuple[str, tuple[tuple[str, int], ...]], dict[str, Any]] = {}
    for o in orders:
        sig = tuple(sorted((str(i["dish_id"]), int(i["quantity"])) for i in (o.items or [])))
        if not sig:
            continue
        key = (o.restaurant_id, sig)
        ts = ensure_utc(o.created_at).timestamp()
        entry = grouped.get(key)
        if entry is None:
            grouped[key] = {"count": 1, "latest_ts": ts}
        else:
            entry["count"] += 1
            entry["latest_ts"] = max(entry["latest_ts"], ts)

    if not grouped:
        return []

    rest_ids = list({k[0] for k in grouped})
    dish_ids = list({did for _, sig in grouped for did, _ in sig})
    rests = {
        r.id: r
        for r in (await db.execute(select(Restaurant).where(Restaurant.id.in_(rest_ids)))).scalars().all()
    }
    dishes = {
        d.id: d
        for d in (await db.execute(select(Dish).where(Dish.id.in_(dish_ids)))).scalars().all()
    }

    candidates: list[tuple[tuple[int, float], dict[str, Any]]] = []
    for (rid, sig), meta in grouped.items():
        rest = rests.get(rid)
        if rest is None or rest.city != user.city or not rest.is_open:
            continue
        items_out: list[dict[str, Any]] = []
        total = 0
        max_prep = 0
        valid = True
        for did, qty in sig:
            d = dishes.get(did)
            if (
                d is None
                or d.restaurant_id != rest.id
                or not dish_matches_diet(d.veg_type, d.jain_friendly, user.diet)
                or dish_allergen_conflicts(d.allergens, user.allergens)
            ):
                valid = False
                break
            total += d.price * qty
            max_prep = max(max_prep, d.prep_minutes)
            items_out.append({"dish_id": d.id, "name": d.name, "quantity": qty, "unit_price": d.price})
        if not valid:
            continue

        eta = compute_eta_minutes(max_prep, rest.lat, rest.lng, user.lat, user.lng)
        items_summary = ", ".join(
            f"{i['quantity']}x {i['name']}" if i["quantity"] > 1 else i["name"] for i in items_out
        )
        candidates.append(
            (
                (-meta["count"], -meta["latest_ts"]),
                {
                    "restaurant_id": rest.id,
                    "restaurant_name": rest.name,
                    "order_count": meta["count"],
                    "items": items_out,
                    "total": total,
                    "eta_minutes": eta,
                    "label": f"Your usual from {rest.name} ({items_summary} · Rs.{total})",
                },
            )
        )

    candidates.sort(key=lambda x: x[0])
    return [c[1] for c in candidates[:limit]]


async def svc_get_active_confirmation(db: AsyncSession, user: User) -> dict[str, Any] | None:
    cart, rest, rows = await _load_cart_bundle(db, user.id)
    if not rows or rest is None or cart is None:
        return None
    total = sum(d.price * ci.quantity for ci, d in rows)
    current_hash = compute_cart_hash(
        user.id, rest.id, [(d.id, ci.quantity) for ci, d in rows], user.address, total
    )
    conf = (
        await db.execute(
            select(OrderConfirmation)
            .where(
                OrderConfirmation.user_id == user.id,
                OrderConfirmation.used.is_(False),
                OrderConfirmation.cart_hash == current_hash,
            )
            .order_by(OrderConfirmation.created_at.desc())
            .limit(1)
        )
    ).scalar_one_or_none()
    if conf is None or ensure_utc(conf.expires_at) <= utc_now():
        return None
    return {
        "confirmation_id": conf.id,
        "total": conf.total,
        "high_value_ack_required": conf.high_value_ack_required,
        "expires_at": ensure_utc(conf.expires_at).isoformat(),
    }
