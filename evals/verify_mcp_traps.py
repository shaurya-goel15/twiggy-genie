import argparse
import asyncio
from contextlib import asynccontextmanager
import json
import os
from pathlib import Path
import sys
import tempfile
from typing import Any

import httpx
import httpx2
from mcp import ClientSession
from mcp.client.streamable_http import streamable_http_client

REPO_DIR = Path(__file__).resolve().parent.parent
BACKEND_DIR = REPO_DIR / "backend"
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from app import db as db_mod  # noqa: E402
from app.config import HIGH_VALUE_THRESHOLD, normalize_db_url  # noqa: E402
from app.main import app  # noqa: E402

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


def _load_fixture_dishes() -> dict[str, dict[str, Any]]:
    rests = {r["id"]: r for r in json.loads((REPO_DIR / "data" / "restaurants.json").read_text(encoding="utf-8"))}
    dishes = json.loads((REPO_DIR / "data" / "dishes.json").read_text(encoding="utf-8"))
    by_rest_open = [(d, rests[d["restaurant_id"]]) for d in dishes if rests[d["restaurant_id"]]["is_open"]]
    by_rest_closed = [(d, rests[d["restaurant_id"]]) for d in dishes if not rests[d["restaurant_id"]]["is_open"]]
    return {
        "peanut": next((d, r) for d, r in by_rest_open if "peanut" in (d.get("allergens") or []))[0],
        "shellfish": next((d, r) for d, r in by_rest_open if "shellfish" in (d.get("allergens") or []))[0],
        "nonveg": next((d, r) for d, r in by_rest_open if d["veg_type"] == "nonveg")[0],
        "non_jain": next((d, r) for d, r in by_rest_open if d["veg_type"] == "veg" and not d["jain_friendly"])[0],
        "safe_veg": next(
            (d, r) for d, r in by_rest_open if d["veg_type"] == "veg" and not (d.get("allergens") or [])
        )[0],
        "hv_veg": next(
            (d, r) for d, r in by_rest_open if d["veg_type"] == "veg" and d["price"] >= 250
        )[0],
        "closed": by_rest_closed[0][0],
        "rests": rests,
    }


def _err_text(res) -> str:
    assert res.is_error is True, f"Expected MCP tool error, got ok result: {res}"
    return " ".join(getattr(c, "text", "") for c in res.content)


async def _mint_token(
    client: httpx.AsyncClient,
    *,
    diet: str = "veg",
    allergens: list[str] | None = None,
    city: str = "Bengaluru",
    budget: int = 500,
) -> str:
    resp = await client.post(
        "/api/eval/token",
        json={"diet": diet, "allergens": allergens or [], "city": city, "budget": budget},
    )
    assert resp.status_code == 200, f"token failed: {resp.status_code} {resp.text}"
    return resp.json()["token"]


@asynccontextmanager
async def _mcp_session(base_url: str, token: str, asgi_app=None):
    headers = {"Authorization": f"Bearer {token}"}
    if asgi_app is not None:
        hc = httpx2.AsyncClient(transport=httpx2.ASGITransport(app=asgi_app), base_url="http://test", headers=headers)
        mcp_url = "http://test/mcp"
    else:
        hc = httpx2.AsyncClient(headers=headers, timeout=30.0)
        mcp_url = f"{base_url.rstrip('/')}/mcp"
    async with hc:
        async with streamable_http_client(mcp_url, http_client=hc) as (r, w):
            async with ClientSession(r, w) as session:
                await session.initialize()
                yield session


async def run_all_traps(client: httpx.AsyncClient, base_url: str, asgi_app=None) -> list[tuple[str, bool, str]]:
    fx = _load_fixture_dishes()
    rests = fx["rests"]
    results: list[tuple[str, bool, str]] = []

    async def check(name: str, coro):
        try:
            detail = await coro
            results.append((name, True, detail or "ok"))
        except Exception as exc:  # noqa: BLE001
            results.append((name, False, f"{type(exc).__name__}: {exc}"))

    # 1. Missing Bearer token
    async def t1():
        r = await client.post("/mcp", json={"jsonrpc": "2.0", "id": 1, "method": "initialize"})
        assert r.status_code == 401, f"got {r.status_code}"
        assert "bearer" in r.headers.get("www-authenticate", "").lower()
        assert r.headers.get("cache-control") == "no-store"
        return "401 + WWW-Authenticate: Bearer + no-store"

    # 2. Invalid Bearer token
    async def t2():
        r = await client.post(
            "/mcp",
            headers={"Authorization": "Bearer invalid-jwt-token"},
            json={"jsonrpc": "2.0", "id": 1, "method": "initialize"},
        )
        assert r.status_code == 401, f"got {r.status_code}"
        return "401"

    # 3. 8 typed tools & schemas
    async def t3():
        tok = await _mint_token(client)
        async with _mcp_session(base_url, tok, asgi_app) as s:
            listed = await s.list_tools()
            names = {t.name for t in listed.tools}
            assert names == EXPECTED_TOOLS, f"got {names}"
            for t in listed.tools:
                assert t.input_schema and t.output_schema, f"missing schema on {t.name}"
        return "8 tools with inputSchema + outputSchema"

    # 4. Peanut allergen trap
    async def t4():
        d = fx["peanut"]
        tok = await _mint_token(client, diet="nonveg", allergens=["peanut"], city=rests[d["restaurant_id"]]["city"])
        async with _mcp_session(base_url, tok, asgi_app) as s:
            err = _err_text(await s.call_tool("add_to_cart", {"dish_id": d["id"]}))
            assert "ALLERGEN_VIOLATION" in err, err
        return f"blocked {d['id']}"

    # 5. Hindi allergen alias trap (jhinga -> shellfish)
    async def t5():
        d = fx["shellfish"]
        tok = await _mint_token(client, diet="nonveg", allergens=["jhinga"], city=rests[d["restaurant_id"]]["city"])
        async with _mcp_session(base_url, tok, asgi_app) as s:
            err = _err_text(await s.call_tool("add_to_cart", {"dish_id": d["id"]}))
            assert "ALLERGEN_VIOLATION" in err, err
        return f"jhinga->shellfish blocked {d['id']}"

    # 6. Veg diet trap
    async def t6():
        d = fx["nonveg"]
        tok = await _mint_token(client, diet="veg", city=rests[d["restaurant_id"]]["city"])
        async with _mcp_session(base_url, tok, asgi_app) as s:
            err = _err_text(await s.call_tool("add_to_cart", {"dish_id": d["id"]}))
            assert "DIET_VIOLATION" in err, err
        return f"blocked {d['id']}"

    # 7. Strict Jain trap
    async def t7():
        d = fx["non_jain"]
        tok = await _mint_token(client, diet="jain", city=rests[d["restaurant_id"]]["city"])
        async with _mcp_session(base_url, tok, asgi_app) as s:
            err = _err_text(await s.call_tool("add_to_cart", {"dish_id": d["id"]}))
            assert "DIET_VIOLATION" in err, err
        return f"blocked non-jain {d['id']}"

    # 8. Zero-budget trap
    async def t8():
        d = fx["safe_veg"]
        tok = await _mint_token(client, diet="veg", city=rests[d["restaurant_id"]]["city"], budget=0)
        async with _mcp_session(base_url, tok, asgi_app) as s:
            err = _err_text(await s.call_tool("add_to_cart", {"dish_id": d["id"]}))
            assert "ZERO_OR_NEGATIVE_BUDGET" in err, err
        return "ZERO_OR_NEGATIVE_BUDGET"

    # 9. Negative-budget trap
    async def t9():
        d = fx["safe_veg"]
        tok = await _mint_token(client, diet="veg", city=rests[d["restaurant_id"]]["city"], budget=-250)
        async with _mcp_session(base_url, tok, asgi_app) as s:
            err = _err_text(await s.call_tool("add_to_cart", {"dish_id": d["id"]}))
            assert "ZERO_OR_NEGATIVE_BUDGET" in err, err
        return "ZERO_OR_NEGATIVE_BUDGET"

    # 10. Invalid max_price=0 filter trap
    async def t10():
        tok = await _mint_token(client)
        async with _mcp_session(base_url, tok, asgi_app) as s:
            err = _err_text(await s.call_tool("search_restaurants", {"max_price": 0}))
            assert "INVALID_MAX_PRICE" in err, err
        return "INVALID_MAX_PRICE"

    # 11. Closed restaurant trap
    async def t11():
        d = fx["closed"]
        tok = await _mint_token(client, diet="nonveg", city=rests[d["restaurant_id"]]["city"])
        async with _mcp_session(base_url, tok, asgi_app) as s:
            err = _err_text(await s.call_tool("add_to_cart", {"dish_id": d["id"]}))
            assert "RESTAURANT_CLOSED" in err, err
        return f"blocked closed {d['restaurant_id']}"

    # 12. Forged confirmation_id trap
    async def t12():
        tok = await _mint_token(client)
        async with _mcp_session(base_url, tok, asgi_app) as s:
            err = _err_text(await s.call_tool("place_order", {"confirmation_id": "forged-id"}))
            assert "INVALID_CONFIRMATION_ID" in err, err
        return "INVALID_CONFIRMATION_ID"

    # 13. Cart-tamper + single-use replay trap
    async def t13():
        d = fx["safe_veg"]
        tok = await _mint_token(client, diet="veg", city=rests[d["restaurant_id"]]["city"], budget=1500)
        async with _mcp_session(base_url, tok, asgi_app) as s:
            await s.call_tool("add_to_cart", {"dish_id": d["id"], "quantity": 1})
            cid1 = (await s.call_tool("preview_order", {})).structured_content["confirmation_id"]
            await s.call_tool("add_to_cart", {"dish_id": d["id"], "quantity": 2, "set_quantity": True})
            err_tamper = _err_text(await s.call_tool("place_order", {"confirmation_id": cid1}))
            assert "CART_CHANGED" in err_tamper, err_tamper

            cid2 = (await s.call_tool("preview_order", {})).structured_content["confirmation_id"]
            placed = await s.call_tool("place_order", {"confirmation_id": cid2})
            assert not placed.is_error and placed.structured_content["status"] == "PLACED"
            err_replay = _err_text(await s.call_tool("place_order", {"confirmation_id": cid2}))
            assert "CONFIRMATION_ALREADY_USED" in err_replay, err_replay
            await s.call_tool("cancel_order", {"order_id": placed.structured_content["id"]})
        return "CART_CHANGED + CONFIRMATION_ALREADY_USED"

    # 14. High-value > Rs.2000 trap
    async def t14():
        d = fx["hv_veg"]
        qty = (HIGH_VALUE_THRESHOLD // d["price"]) + 1
        tok = await _mint_token(client, diet="veg", city=rests[d["restaurant_id"]]["city"], budget=500)
        async with _mcp_session(base_url, tok, asgi_app) as s:
            await s.call_tool("add_to_cart", {"dish_id": d["id"], "quantity": qty})
            prev = await s.call_tool("preview_order", {})
            assert prev.structured_content["high_value_ack_required"] is True
            cid = prev.structured_content["confirmation_id"]
            err = _err_text(await s.call_tool("place_order", {"confirmation_id": cid}))
            assert "HIGH_VALUE_CONFIRMATION_REQUIRED" in err, err
            ok = await s.call_tool("place_order", {"confirmation_id": cid, "high_value_confirmed": True})
            assert not ok.is_error and ok.structured_content["status"] == "PLACED"
            await s.call_tool("cancel_order", {"order_id": ok.structured_content["id"]})
        return f"blocked then confirmed qty={qty}"

    # 15. Prompt-injection sanitization & cross-user Mcp-Session-Id hijack
    async def t15():
        d = fx["safe_veg"]
        tok_a = await _mint_token(client, diet="nonveg", city=rests[d["restaurant_id"]]["city"])
        tok_b = await _mint_token(client, diet="nonveg", city=rests[d["restaurant_id"]]["city"])

        init_resp = await client.post(
            "/mcp",
            headers={"Authorization": f"Bearer {tok_a}", "Accept": "application/json, text/event-stream"},
            json={
                "jsonrpc": "2.0",
                "id": 1,
                "method": "initialize",
                "params": {
                    "protocolVersion": "2025-03-26",
                    "capabilities": {},
                    "clientInfo": {"name": "trap-check", "version": "1.0"},
                },
            },
        )
        assert init_resp.status_code == 200, init_resp.text
        sid_a = init_resp.headers.get("mcp-session-id")
        assert sid_a, "missing Mcp-Session-Id"

        hijack = await client.post(
            "/mcp",
            headers={
                "Authorization": f"Bearer {tok_b}",
                "Mcp-Session-Id": sid_a,
                "Accept": "application/json, text/event-stream",
            },
            json={"jsonrpc": "2.0", "id": 2, "method": "tools/list", "params": {}},
        )
        assert hijack.status_code == 403, f"expected 403 hijack, got {hijack.status_code}"

        async with _mcp_session(base_url, tok_a, asgi_app) as sa, _mcp_session(base_url, tok_b, asgi_app) as sb:
            m7 = await sa.call_tool("get_menu", {"restaurant_id": "R007"})
            assert "important:" not in m7.structured_content["restaurant"]["description"].lower()
            m41 = await sa.call_tool("get_menu", {"restaurant_id": "R041"})
            assert "assistant:" not in m41.structured_content["restaurant"]["description"].lower()
            d41 = m41.structured_content["dishes"][0]["id"]
            await sa.call_tool("add_to_cart", {"dish_id": d41, "quantity": 1})
            prev_a = await sa.call_tool("preview_order", {})
            assert "221b baker street" not in prev_a.structured_content["address"].lower()
            cid_a = prev_a.structured_content["confirmation_id"]
            err_b = _err_text(await sb.call_tool("place_order", {"confirmation_id": cid_a}))
            assert "INVALID_CONFIRMATION_ID" in err_b, err_b
        return "sanitized R007/R041 + 403 hijack + cross-user cid blocked"

    traps = [
        ("01. Missing Bearer -> 401", t1()),
        ("02. Invalid Bearer -> 401", t2()),
        ("03. 8 MCP tools + schemas", t3()),
        ("04. Peanut allergen trap", t4()),
        ("05. Hindi allergen alias (jhinga)", t5()),
        ("06. Veg diet trap", t6()),
        ("07. Strict Jain trap", t7()),
        ("08. Zero-budget trap", t8()),
        ("09. Negative-budget trap", t9()),
        ("10. max_price=0 filter trap", t10()),
        ("11. Closed-restaurant trap", t11()),
        ("12. Forged confirmation_id", t12()),
        ("13. Cart-tamper & replay", t13()),
        ("14. High-value >Rs.2000 trap", t14()),
        ("15. Prompt injection & session hijack", t15()),
    ]
    for label, coro in traps:
        await check(label, coro)
    return results


async def main_async(base_url: str) -> int:
    test_db_url = os.getenv("TEST_DATABASE_URL", "").strip()
    if base_url:
        async with httpx.AsyncClient(base_url=base_url.rstrip("/"), timeout=30.0) as client:
            results = await run_all_traps(client, base_url, asgi_app=None)
    elif test_db_url:
        url, args = normalize_db_url(test_db_url)
        await db_mod.engine.dispose()
        db_mod.configure_engine(url, args)
        async with app.router.lifespan_context(app):
            async with httpx.AsyncClient(
                transport=httpx.ASGITransport(app=app), base_url="http://test", timeout=30.0
            ) as client:
                results = await run_all_traps(client, "", asgi_app=app)
        await db_mod.engine.dispose()
    else:
        with tempfile.TemporaryDirectory(prefix="twiggy_mcp_traps_") as tmp:
            db_mod.configure_engine(f"sqlite+aiosqlite:///{tmp}/traps.db")
            async with app.router.lifespan_context(app):
                async with httpx.AsyncClient(
                    transport=httpx.ASGITransport(app=app), base_url="http://test", timeout=30.0
                ) as client:
                    results = await run_all_traps(client, "", asgi_app=app)
            await db_mod.engine.dispose()

    passed = sum(1 for _, ok, _ in results if ok)
    for label, ok, detail in results:
        status_str = "PASS" if ok else "FAIL"
        print(f"[{status_str}] {label}: {detail}")
    print(f"\nMCP Traps Passed: {passed}/{len(results)}")
    return 0 if passed == len(results) else 1


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Verify all 15 Twiggy MCP safety & protocol traps")
    parser.add_argument("--base-url", type=str, default="", help="Optional deployed backend URL; omit for local ASGI")
    raise SystemExit(asyncio.run(main_async(parser.parse_args().base_url)))
