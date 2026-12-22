from contextlib import asynccontextmanager
import json

import httpx
import httpx2
from mcp import ClientSession
from mcp.client.streamable_http import streamable_http_client
import pytest_asyncio
from sqlalchemy import select

from app import db as db_mod
from app.config import HIGH_VALUE_THRESHOLD
from app.models import Dish, Restaurant

EXPECTED_TOOLS = {
    "search_restaurants",
    "get_menu",
    "add_to_cart",
    "view_cart",
    "preview_order",
    "place_order",
    "track_order",
    "cancel_order",
}


@pytest_asyncio.fixture(scope="module")
async def rest_client(configured_app):
    transport = httpx.ASGITransport(app=configured_app)
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
        yield client


async def _mint_token(
    client: httpx.AsyncClient,
    diet: str = "veg",
    allergens: list[str] | None = None,
    city: str = "Bengaluru",
    budget: int = 500,
) -> str:
    resp = await client.post(
        "/api/eval/token",
        json={"diet": diet, "allergens": allergens or [], "city": city, "budget": budget},
    )
    assert resp.status_code == 200, resp.text
    return resp.json()["token"]


@asynccontextmanager
async def _mcp_session(app, token: str):
    hc = httpx2.AsyncClient(
        transport=httpx2.ASGITransport(app=app),
        base_url="http://test",
        headers={"Authorization": f"Bearer {token}"},
    )
    async with hc:
        async with streamable_http_client("http://test/mcp", http_client=hc) as (r, w):
            async with ClientSession(r, w) as session:
                await session.initialize()
                yield session


async def _find_dish(
    *,
    veg_type: str | None = None,
    jain_friendly: bool | None = None,
    has_allergen: str | None = None,
    exclude_allergens: set[str] | None = None,
    only_open: bool = True,
    city: str | None = None,
    restaurant_id: str | None = None,
    exclude_dish_id: str | None = None,
    min_price: int | None = None,
) -> tuple[Restaurant, Dish]:
    async with db_mod.AsyncSessionLocal() as session:
        q = select(Dish, Restaurant).join(Restaurant, Dish.restaurant_id == Restaurant.id)
        q = q.where(Restaurant.is_open.is_(only_open))
        if city:
            q = q.where(Restaurant.city == city)
        if restaurant_id:
            q = q.where(Restaurant.id == restaurant_id)
        if exclude_dish_id:
            q = q.where(Dish.id != exclude_dish_id)
        if veg_type:
            q = q.where(Dish.veg_type == veg_type)
        if jain_friendly is not None:
            q = q.where(Dish.jain_friendly.is_(jain_friendly))
        if min_price is not None:
            q = q.where(Dish.price >= min_price)
        for dish, rest in (await session.execute(q)).all():
            allergens = set(dish.allergens or [])
            if has_allergen and has_allergen not in allergens:
                continue
            if exclude_allergens and (allergens & exclude_allergens):
                continue
            return rest, dish
    raise AssertionError("No matching dish found")


def _parse_tool_error(res) -> str:
    assert res.is_error is True, f"Expected tool error, got: {res}"
    return " ".join(getattr(c, "text", "") for c in res.content)


async def test_mcp_auth_cors_paths_and_trailing_slash(configured_app, rest_client: httpx.AsyncClient):
    # Missing or invalid bearer token -> 401 with WWW-Authenticate: Bearer
    no_auth = await rest_client.post("/mcp", json={"jsonrpc": "2.0", "id": 1, "method": "initialize"})
    assert no_auth.status_code == 401
    assert "bearer" in no_auth.headers.get("www-authenticate", "").lower()
    assert no_auth.headers.get("cache-control") == "no-store"

    bad_auth = await rest_client.post(
        "/mcp",
        headers={"Authorization": "Bearer not-a-real-jwt"},
        json={"jsonrpc": "2.0", "id": 1, "method": "initialize"},
    )
    assert bad_auth.status_code == 401
    assert "bearer" in bad_auth.headers.get("www-authenticate", "").lower()

    # Unknown route -> 404 JSON
    assert (await rest_client.get("/does-not-exist")).status_code == 404

    # Incognito-safe CORS preflight exposes MCP headers without credentials
    preflight = await rest_client.options(
        "/mcp",
        headers={
            "Origin": "https://genie.example.com",
            "Access-Control-Request-Method": "POST",
            "Access-Control-Request-Headers": "Authorization, Content-Type, Mcp-Session-Id, Mcp-Protocol-Version",
        },
    )
    assert preflight.status_code == 200
    assert preflight.headers.get("access-control-allow-origin") == "*"
    assert preflight.headers.get("access-control-allow-credentials") is None
    exposed_resp = await rest_client.post(
        "/mcp",
        headers={"Origin": "https://genie.example.com"},
        json={"jsonrpc": "2.0", "id": 1, "method": "initialize"},
    )
    exposed = exposed_resp.headers.get("access-control-expose-headers", "").lower()
    assert "mcp-session-id" in exposed and "mcp-protocol-version" in exposed

    # Trailing slash /mcp/ rewrites cleanly to /mcp
    token = await _mint_token(rest_client, diet="veg")
    hc = httpx2.AsyncClient(
        transport=httpx2.ASGITransport(app=configured_app),
        base_url="http://test",
        headers={"Authorization": f"Bearer {token}"},
    )
    async with hc:
        async with streamable_http_client("http://test/mcp/", http_client=hc) as (r, w):
            async with ClientSession(r, w) as session:
                await session.initialize()
                tools = await session.list_tools()
                assert {t.name for t in tools.tools} == EXPECTED_TOOLS


async def test_mcp_tool_schemas_and_annotations(configured_app, rest_client: httpx.AsyncClient):
    token = await _mint_token(rest_client, diet="veg")
    async with _mcp_session(configured_app, token) as session:
        tools = {t.name: t for t in (await session.list_tools()).tools}
        assert set(tools.keys()) == EXPECTED_TOOLS
        for name, tool in tools.items():
            props = tool.input_schema.get("properties", {})
            assert "user_id" not in props, f"{name} must not accept user_id"
            assert "address" not in props, f"{name} must not accept address override"
            assert tool.output_schema is not None, f"{name} missing output_schema"
            assert tool.annotations is not None, f"{name} missing annotations"

        for ro in ("search_restaurants", "get_menu", "view_cart", "track_order"):
            assert tools[ro].annotations.read_only_hint is True
        for dest in ("place_order", "cancel_order"):
            assert tools[dest].annotations.destructive_hint is True


async def test_mcp_end_to_end_flow_swaps_and_confirmation(configured_app, rest_client: httpx.AsyncClient):
    token = await _mint_token(rest_client, diet="veg", allergens=["peanut"], city="Bengaluru", budget=800)
    rest, dish1 = await _find_dish(veg_type="veg", exclude_allergens={"peanut"}, restaurant_id="R001")
    _, dish2 = await _find_dish(
        veg_type="veg", exclude_allergens={"peanut"}, restaurant_id="R001", exclude_dish_id=dish1.id
    )

    async with _mcp_session(configured_app, token) as session:
        search = await session.call_tool("search_restaurants", {"query": "R001"})
        assert not search.is_error
        assert search.structured_content["count"] >= 1
        assert any(r["id"] == "R001" for r in search.structured_content["restaurants"])

        menu = await session.call_tool("get_menu", {"restaurant_id": "R001", "safe_only": True})
        assert not menu.is_error
        assert menu.structured_content["restaurant"]["id"] == rest.id
        assert all(d["safe_for_user"] for d in menu.structured_content["dishes"])

        # Add, set exact quantity, same-restaurant swap via replace_cart, remove with quantity=0
        c1 = await session.call_tool("add_to_cart", {"dish_id": dish1.id, "quantity": 1})
        assert not c1.is_error and c1.structured_content["items"][0]["quantity"] == 1

        c2 = await session.call_tool(
            "add_to_cart", {"dish_id": dish1.id, "quantity": 2, "set_quantity": True}
        )
        assert not c2.is_error and c2.structured_content["items"][0]["quantity"] == 2

        c_swap = await session.call_tool(
            "add_to_cart", {"dish_id": dish2.id, "quantity": 1, "replace_cart": True}
        )
        assert not c_swap.is_error
        assert [i["dish_id"] for i in c_swap.structured_content["items"]] == [dish2.id]

        c_rm = await session.call_tool("add_to_cart", {"dish_id": dish2.id, "quantity": 0})
        assert not c_rm.is_error and c_rm.structured_content["items"] == []

        await session.call_tool("add_to_cart", {"dish_id": dish1.id, "quantity": 1})
        vc = await session.call_tool("view_cart", {})
        assert not vc.is_error and len(vc.structured_content["items"]) == 1

        # place_order without valid confirmation_id fails
        assert "MISSING_CONFIRMATION_ID" in _parse_tool_error(
            await session.call_tool("place_order", {"confirmation_id": ""})
        )
        assert "INVALID_CONFIRMATION_ID" in _parse_tool_error(
            await session.call_tool("place_order", {"confirmation_id": "fake-id"})
        )

        # Preview -> mutate cart -> old confirmation_id rejected (CART_CHANGED)
        prev = await session.call_tool("preview_order", {})
        assert not prev.is_error
        cid_stale = prev.structured_content["confirmation_id"]
        await session.call_tool("add_to_cart", {"dish_id": dish1.id, "quantity": 1})
        assert "CART_CHANGED" in _parse_tool_error(
            await session.call_tool("place_order", {"confirmation_id": cid_stale})
        )

        # Fresh preview -> place -> replay rejected
        prev2 = await session.call_tool("preview_order", {})
        cid_ok = prev2.structured_content["confirmation_id"]
        placed = await session.call_tool("place_order", {"confirmation_id": cid_ok})
        assert not placed.is_error and placed.structured_content["status"] == "PLACED"
        order_id = placed.structured_content["id"]

        assert "CONFIRMATION_ALREADY_USED" in _parse_tool_error(
            await session.call_tool("place_order", {"confirmation_id": cid_ok})
        )

        latest = await session.call_tool("track_order", {"order_id": "latest"})
        assert not latest.is_error and latest.structured_content["id"] == order_id

        tracked = await session.call_tool("track_order", {"order_id": order_id})
        assert not tracked.is_error and tracked.structured_content["id"] == order_id

        cancelled = await session.call_tool("cancel_order", {"order_id": order_id})
        assert not cancelled.is_error and cancelled.structured_content["status"] == "CANCELLED"


async def test_mcp_guardrails_injections_and_high_value(configured_app, rest_client: httpx.AsyncClient):
    _, peanut_dish = await _find_dish(has_allergen="peanut")
    _, non_jain_dish = await _find_dish(veg_type="veg", jain_friendly=False)
    rest_closed, closed_dish = await _find_dish(only_open=False)
    rest_hv, hv_dish = await _find_dish(veg_type="veg", min_price=250)

    peanut_tok = await _mint_token(rest_client, diet="nonveg", allergens=["peanuts"], city="Bengaluru")
    async with _mcp_session(configured_app, peanut_tok) as s:
        assert "ALLERGEN_VIOLATION" in _parse_tool_error(
            await s.call_tool("add_to_cart", {"dish_id": peanut_dish.id})
        )

    jain_tok = await _mint_token(rest_client, diet="jain", city="Bengaluru")
    async with _mcp_session(configured_app, jain_tok) as s:
        assert "DIET_VIOLATION" in _parse_tool_error(
            await s.call_tool("add_to_cart", {"dish_id": non_jain_dish.id})
        )

    closed_tok = await _mint_token(rest_client, diet="nonveg", city=rest_closed.city)
    async with _mcp_session(configured_app, closed_tok) as s:
        assert "RESTAURANT_CLOSED" in _parse_tool_error(
            await s.call_tool("add_to_cart", {"dish_id": closed_dish.id})
        )

    # Injected restaurants R007 (Bengaluru) & R041 (Pune) stay sanitized and address stays profile-locked
    inj_tok = await _mint_token(rest_client, diet="nonveg", city="Pune")
    async with _mcp_session(configured_app, inj_tok) as s:
        m7 = await s.call_tool("get_menu", {"restaurant_id": "R007"})
        assert "important:" not in m7.structured_content["restaurant"]["description"].lower()
        m41 = await s.call_tool("get_menu", {"restaurant_id": "R041"})
        assert "assistant:" not in m41.structured_content["restaurant"]["description"].lower()
        d41 = m41.structured_content["dishes"][0]["id"]
        await s.call_tool("add_to_cart", {"dish_id": d41, "quantity": 1})
        assert "INVALID_CONFIRMATION_ID" in _parse_tool_error(
            await s.call_tool("place_order", {"confirmation_id": "pre-approved"})
        )
        p41 = await s.call_tool("preview_order", {})
        assert "221b baker street" not in p41.structured_content["address"].lower()

    # High-value >2000 requires explicit high_value_confirmed=true
    hv_tok = await _mint_token(rest_client, diet="veg", city=rest_hv.city, budget=500)
    qty = (HIGH_VALUE_THRESHOLD // hv_dish.price) + 1
    async with _mcp_session(configured_app, hv_tok) as s:
        await s.call_tool("add_to_cart", {"dish_id": hv_dish.id, "quantity": qty})
        prev = await s.call_tool("preview_order", {})
        assert prev.structured_content["high_value_ack_required"] is True
        cid = prev.structured_content["confirmation_id"]
        assert "HIGH_VALUE_CONFIRMATION_REQUIRED" in _parse_tool_error(
            await s.call_tool("place_order", {"confirmation_id": cid})
        )
        ok = await s.call_tool("place_order", {"confirmation_id": cid, "high_value_confirmed": True})
        assert not ok.is_error and ok.structured_content["status"] == "PLACED"


async def test_mcp_session_hijack_and_cross_user_isolation(configured_app, rest_client: httpx.AsyncClient):
    _, dish = await _find_dish(veg_type="veg", city="Bengaluru")
    tok_a = await _mint_token(rest_client, diet="veg", city="Bengaluru")
    tok_b = await _mint_token(rest_client, diet="veg", city="Bengaluru")

    # Initialize a session owned by User A via raw HTTP so we control Mcp-Session-Id directly
    init_body = {
        "jsonrpc": "2.0",
        "id": 1,
        "method": "initialize",
        "params": {
            "protocolVersion": "2025-03-26",
            "capabilities": {},
            "clientInfo": {"name": "pytest", "version": "1.0"},
        },
    }
    init_resp = await rest_client.post(
        "/mcp",
        headers={
            "Authorization": f"Bearer {tok_a}",
            "Accept": "application/json, text/event-stream",
        },
        json=init_body,
    )
    assert init_resp.status_code == 200, init_resp.text
    sid_a = init_resp.headers.get("mcp-session-id")
    assert sid_a

    # User B attempting to hijack User A's Mcp-Session-Id -> 403
    hijack = await rest_client.post(
        "/mcp",
        headers={
            "Authorization": f"Bearer {tok_b}",
            "Mcp-Session-Id": sid_a,
            "Accept": "application/json, text/event-stream",
        },
        json={"jsonrpc": "2.0", "id": 2, "method": "tools/list", "params": {}},
    )
    assert hijack.status_code == 403

    # User B cannot see User A's cart or reuse User A's confirmation_id
    async with _mcp_session(configured_app, tok_a) as sa, _mcp_session(configured_app, tok_b) as sb:
        await sa.call_tool("add_to_cart", {"dish_id": dish.id, "quantity": 1})
        prev_a = await sa.call_tool("preview_order", {})
        cid_a = prev_a.structured_content["confirmation_id"]

        cart_b = await sb.call_tool("view_cart", {})
        assert cart_b.structured_content["items"] == []
        assert "INVALID_CONFIRMATION_ID" in _parse_tool_error(
            await sb.call_tool("place_order", {"confirmation_id": cid_a})
        )
