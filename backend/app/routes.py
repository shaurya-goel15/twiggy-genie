import asyncio
import json
from typing import Any, Literal

from fastapi import APIRouter, Depends, Query, Request, status
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field
from sqlalchemy.ext.asyncio import AsyncSession

from app.agent import stream_agent_turn
from app.auth import get_current_user
from app.db import get_db
from app.events import event_bus
from app.models import User
from app.services import (
    GuardrailError,
    resolve_floor_price,
    svc_add_to_cart,
    svc_cancel_order,
    svc_clear_cart,
    svc_get_active_confirmation,
    svc_get_group_cart,
    svc_get_menu,
    svc_get_time_recommendations,
    svc_get_usuals,
    svc_group_add_item,
    svc_join_group,
    svc_list_orders,
    svc_place_order,
    svc_preview_order,
    svc_search_restaurants,
    svc_start_group_order,
    svc_track_order,
    svc_update_cart_item,
    svc_view_cart,
)

commerce_router = APIRouter(prefix="/api", tags=["commerce"])


class AddCartItemRequest(BaseModel):
    dish_id: str
    quantity: int = Field(default=1, ge=0, le=50)
    replace_cart: bool = False
    set_quantity: bool = False


class UpdateCartItemRequest(BaseModel):
    quantity: int = Field(..., ge=0, le=50)


class PlaceOrderRequest(BaseModel):
    confirmation_id: str = Field(default="")
    high_value_confirmed: bool = False


class ChatMessageIn(BaseModel):
    role: Literal["user", "assistant"]
    content: str = Field(default="", max_length=4000)


class ChatRequest(BaseModel):
    messages: list[ChatMessageIn] = Field(..., min_length=1, max_length=200)


class GroupJoinRequest(BaseModel):
    name: str = Field(..., min_length=1, max_length=80)
    diet: str = Field(default="veg")
    allergens: list[str] = Field(default_factory=list)


class GroupAddItemRequest(BaseModel):
    member_id: str
    dish_id: str
    quantity: int = Field(default=1, ge=0, le=50)


@commerce_router.get("/restaurants")
async def list_restaurants(
    query: str | None = None,
    cuisine: str | None = None,
    city: str | None = None,
    veg_only: bool = False,
    diet: str | None = None,
    max_price: int | None = Query(default=None),
    min_rating: float | None = Query(default=None, ge=0, le=5),
    max_eta_minutes: int | None = Query(default=None, ge=1),
    min_spice: int | None = Query(default=None, ge=1, le=5),
    max_spice: int | None = Query(default=None, ge=1, le=5),
    only_open: bool = False,
    limit: int = Query(default=10, ge=1, le=50),
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict[str, Any]:
    rows = await svc_search_restaurants(
        db, user, query=query, cuisine=cuisine, city=city, veg_only=veg_only, diet=diet,
        max_price=max_price, min_rating=min_rating, max_eta_minutes=max_eta_minutes,
        min_spice=min_spice, max_spice=max_spice, only_open=only_open, limit=limit,
    )
    floor = await resolve_floor_price(db, user, rows, city)
    return {"restaurants": rows, "count": len(rows), "user_budget": user.budget, "cheapest_safe_price": floor}


@commerce_router.get("/restaurants/{restaurant_id}/menu")
async def get_menu(
    restaurant_id: str,
    safe_only: bool = False,
    max_price: int | None = Query(default=None),
    min_spice: int | None = Query(default=None, ge=1, le=5),
    max_spice: int | None = Query(default=None, ge=1, le=5),
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict[str, Any]:
    return await svc_get_menu(db, user, restaurant_id, safe_only, max_price, min_spice, max_spice)


@commerce_router.get("/preferences")
async def get_preferences(
    user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)
) -> dict[str, Any]:
    return {
        "usuals": await svc_get_usuals(db, user),
        "time_recommendations": await svc_get_time_recommendations(db, user),
    }


@commerce_router.get("/cart")
async def view_cart(user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)) -> dict[str, Any]:
    return {
        **(await svc_view_cart(db, user)),
        "active_preview": await svc_get_active_confirmation(db, user),
    }


@commerce_router.post("/cart/items")
async def add_cart_item(
    payload: AddCartItemRequest, user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)
) -> dict[str, Any]:
    return await svc_add_to_cart(
        db, user, payload.dish_id, payload.quantity, payload.replace_cart, payload.set_quantity
    )


@commerce_router.patch("/cart/items/{dish_id}")
async def update_cart_item(
    dish_id: str, payload: UpdateCartItemRequest, user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)
) -> dict[str, Any]:
    return await svc_update_cart_item(db, user, dish_id, payload.quantity)


@commerce_router.delete("/cart")
async def clear_cart(user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)) -> dict[str, Any]:
    return await svc_clear_cart(db, user)


@commerce_router.post("/cart/group")
async def start_group_order(
    user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)
) -> dict[str, Any]:
    return await svc_start_group_order(db, user)


@commerce_router.get("/group/{code}")
async def get_group_order(
    code: str, member_id: str | None = Query(default=None), db: AsyncSession = Depends(get_db)
) -> dict[str, Any]:
    return await svc_get_group_cart(db, code, viewer_member_id=member_id)


@commerce_router.post("/group/{code}/join")
async def join_group_order(
    code: str, payload: GroupJoinRequest, db: AsyncSession = Depends(get_db)
) -> dict[str, Any]:
    return await svc_join_group(db, code, payload.name, payload.diet, payload.allergens)


@commerce_router.post("/group/{code}/items")
async def add_group_order_item(
    code: str, payload: GroupAddItemRequest, db: AsyncSession = Depends(get_db)
) -> dict[str, Any]:
    return await svc_group_add_item(db, code, payload.member_id, payload.dish_id, payload.quantity)


@commerce_router.post("/orders/preview")
async def preview_order(user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)) -> dict[str, Any]:
    return await svc_preview_order(db, user)


@commerce_router.post("/orders", status_code=status.HTTP_201_CREATED)
async def place_order(
    payload: PlaceOrderRequest, user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)
) -> dict[str, Any]:
    return await svc_place_order(db, user, payload.confirmation_id, payload.high_value_confirmed)


@commerce_router.get("/orders")
async def list_orders(user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)) -> dict[str, Any]:
    return {"orders": await svc_list_orders(db, user)}


@commerce_router.get("/orders/{order_id}")
async def track_order(order_id: str, user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)) -> dict[str, Any]:
    return await svc_track_order(db, user, order_id)


@commerce_router.post("/orders/{order_id}/cancel")
async def cancel_order(order_id: str, user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)) -> dict[str, Any]:
    return await svc_cancel_order(db, user, order_id)


@commerce_router.post("/chat")
async def chat_stream(
    payload: ChatRequest,
    user: User = Depends(get_current_user),
) -> StreamingResponse:
    """Streaming SSE chat endpoint for Genie with visible tool calls."""
    history = [m.model_dump() for m in payload.messages if m.content.strip()][-20:]
    if not history or history[-1]["role"] != "user":
        raise GuardrailError("EMPTY_MESSAGE", "Chat message must end with a non-empty user turn.")

    async def gen():
        try:
            async for evt in stream_agent_turn(user.id, history):
                yield f"data: {json.dumps(evt)}\n\n"
        except GuardrailError as err:
            yield f"data: {json.dumps({'type': 'error', **err.to_dict()})}\n\n"

    return StreamingResponse(
        gen(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-store", "X-Accel-Buffering": "no"},
    )


@commerce_router.get("/events")
async def events_stream(
    request: Request,
    once: bool = Query(default=False),
    user: User = Depends(get_current_user),
) -> StreamingResponse:
    """Incognito-safe SSE stream using Authorization: Bearer (consumed via fetch() streaming)."""
    queue = event_bus.subscribe(user.id)

    async def gen():
        try:
            yield f"data: {json.dumps({'type': 'connected', 'user_id': user.id})}\n\n"
            if once:
                return
            while not await request.is_disconnected():
                try:
                    event = await asyncio.wait_for(queue.get(), timeout=15.0)
                    yield f"data: {json.dumps(event)}\n\n"
                except asyncio.TimeoutError:
                    yield ": keepalive\n\n"
        finally:
            event_bus.unsubscribe(user.id, queue)

    return StreamingResponse(
        gen(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-store", "X-Accel-Buffering": "no"},
    )
