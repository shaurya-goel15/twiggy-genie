import asyncio
from datetime import timedelta

import httpx
import pytest
import pytest_asyncio
from sqlalchemy import func, select

from app import db as db_mod, services
from app.auth import password_hasher
from app.config import HIGH_VALUE_THRESHOLD, get_jwt_secret, normalize_db_url
from app.events import order_simulator
from app.guardrails import compute_eta_minutes, haversine_km
from app.main import app
from app.models import Cart, CartItem, Dish, OrderConfirmation, Restaurant, User, utc_now
from app.seed import seed_database


@pytest_asyncio.fixture(scope="module")
async def test_client(configured_app):
    transport = httpx.ASGITransport(app=configured_app)
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
        yield client


async def _eval_token(
    client: httpx.AsyncClient,
    diet: str = "veg",
    allergens: list[str] | None = None,
    city: str = "Bengaluru",
    budget: int = 500,
) -> dict[str, str]:
    resp = await client.post(
        "/api/eval/token",
        json={"diet": diet, "allergens": allergens or [], "city": city, "budget": budget},
    )
    assert resp.status_code == 200, resp.text
    token = resp.json()["token"]
    assert isinstance(token, str) and len(token) > 20
    return {"Authorization": f"Bearer {token}"}


async def _find_dish(
    veg_type: str | None = None,
    jain_friendly: bool | None = None,
    has_allergen: str | None = None,
    exclude_allergens: set[str] | None = None,
    only_open: bool = True,
    city: str | None = None,
    exclude_rest_id: str | None = None,
    min_price: int | None = None,
) -> tuple[Restaurant, Dish]:
    async with db_mod.AsyncSessionLocal() as session:
        q = select(Dish, Restaurant).join(Restaurant, Dish.restaurant_id == Restaurant.id)
        q = q.where(Restaurant.is_open.is_(only_open))
        if city:
            q = q.where(Restaurant.city == city)
        if exclude_rest_id:
            q = q.where(Restaurant.id != exclude_rest_id)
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
    raise AssertionError("No matching dish found in seeded dataset")


async def _wait_for_status(
    session_factory, user: User, order_id: str, expected: str, timeout: float = 2.0
) -> str:
    deadline = asyncio.get_running_loop().time() + timeout
    last = ""
    while asyncio.get_running_loop().time() < deadline:
        async with session_factory() as session:
            last = (await services.svc_track_order(session, user, order_id))["status"]
            if last == expected:
                return last
        await asyncio.sleep(0.02)
    return last


def test_normalize_db_url_and_jwt_secret_guard():
    url, args = normalize_db_url(None)
    assert url.startswith("sqlite+aiosqlite:///") and args == {}

    url, args = normalize_db_url("postgres://u:p@ep.neon.tech/db?sslmode=require&channel_binding=require")
    assert url == "postgresql+asyncpg://u:p@ep.neon.tech/db"
    assert args == {"ssl": "require"}

    url, args = normalize_db_url("postgresql://u:p@ep-pooler.neon.tech/db?sslmode=require&application_name=twiggy")
    assert url == "postgresql+asyncpg://u:p@ep-pooler.neon.tech/db?application_name=twiggy"
    assert args == {"ssl": "require", "statement_cache_size": 0}

    with pytest.raises(RuntimeError):
        get_jwt_secret(db_url="postgresql+asyncpg://u:p@host/db", secret="")
    with pytest.raises(RuntimeError):
        get_jwt_secret(db_url="postgresql+asyncpg://u:p@host/db", secret="too-short")
    assert len(get_jwt_secret(db_url="postgresql+asyncpg://u:p@host/db", secret="a" * 32)) == 32
    assert get_jwt_secret(db_url="sqlite+aiosqlite:///x.db", secret="")


async def test_lifespan_seeded_idempotently_with_exact_ids(test_client: httpx.AsyncClient):
    async with db_mod.AsyncSessionLocal() as session:
        assert (await session.execute(select(func.count()).select_from(Restaurant))).scalar_one() == 120
        assert (await session.execute(select(func.count()).select_from(Dish))).scalar_one() == 3000
        assert await seed_database(session) == (0, 0)
        assert (await session.execute(select(Restaurant).where(Restaurant.id == "R001"))).scalar_one()
        assert (await session.execute(select(Dish).where(Dish.id == "D0001"))).scalar_one()


async def test_eval_token_all_diets_and_unknown_city(test_client: httpx.AsyncClient):
    for diet in ("veg", "jain", "eggetarian", "nonveg"):
        headers = await _eval_token(test_client, diet=diet, allergens=["peanuts"], city="Mumbai", budget=400)
        data = (await test_client.get("/api/profile", headers=headers)).json()
        assert (data["diet"], data["allergens"], data["city"], data["budget"]) == (diet, ["peanut"], "Mumbai", 400)

    bad_city = await test_client.post("/api/eval/token", json={"city": "Kolkata"})
    assert bad_city.status_code == 400

    # Search with unknown city returns [] instead of silently falling back to Bengaluru
    res = await test_client.get("/api/restaurants", headers=headers, params={"city": "Kolkata"})
    assert res.status_code == 200
    assert res.json()["restaurants"] == []


async def test_signup_login_and_profile_patch(test_client: httpx.AsyncClient):
    assert (await test_client.post("/api/auth/login", json={"email": "nope@x.com", "password": "pw"})).status_code == 401

    su = await test_client.post(
        "/api/auth/signup",
        json={
            "email": "alice@twiggy.test", "password": "secret", "name": "Alice",
            "city": "Pune", "diet": "veg", "allergens": ["tree nuts"], "budget": 600,
        },
    )
    assert su.status_code == 201 and su.cookies == {}
    assert su.json()["user"]["allergens"] == ["tree_nut"]

    dup = await test_client.post(
        "/api/auth/signup", json={"email": "alice@twiggy.test", "password": "secret"}
    )
    assert dup.status_code == 409

    li = await test_client.post("/api/auth/login", json={"email": "alice@twiggy.test", "password": "secret"})
    headers = {"Authorization": f"Bearer {li.json()['token']}"}

    patched = await test_client.patch("/api/profile", headers=headers, json={"city": "Delhi", "diet": "jain", "budget": 450})
    assert patched.status_code == 200
    assert patched.json()["city"] == "Delhi" and "Connaught Place" in patched.json()["address"]

    bad_patch = await test_client.patch("/api/profile", headers=headers, json={"city": "Narnia"})
    assert bad_patch.status_code == 400

    # /health checks DB; eval user cannot log in with password; city switch clears cart; PATCH qty validates dish
    health = await test_client.get("/health")
    assert health.status_code == 200 and health.json() == {"status": "ok", "db": "ok"}

    eval_h = await _eval_token(test_client, diet="veg", city="Bengaluru")
    eval_email = (await test_client.get("/api/profile", headers=eval_h)).json()["email"]
    assert (await test_client.post("/api/auth/login", json={"email": eval_email, "password": "any"})).status_code == 401

    _, dairy_d = await _find_dish(veg_type="veg", has_allergen="dairy", city="Bengaluru")
    assert (await test_client.post("/api/cart/items", headers=eval_h, json={"dish_id": dairy_d.id})).status_code == 200
    await test_client.patch("/api/profile", headers=eval_h, json={"allergens": ["dairy"]})
    blocked_inc = await test_client.patch(f"/api/cart/items/{dairy_d.id}", headers=eval_h, json={"quantity": 2})
    assert blocked_inc.status_code == 400 and blocked_inc.json()["detail"]["error"] == "ALLERGEN_VIOLATION"
    await test_client.patch("/api/profile", headers=eval_h, json={"allergens": [], "city": "Mumbai"})
    assert (await test_client.get("/api/cart", headers=eval_h)).json()["items"] == []


async def test_incognito_headers_cors_and_bearer_only_sse(test_client: httpx.AsyncClient):
    preflight = await test_client.options(
        "/api/cart",
        headers={
            "Origin": "https://genie.example.com",
            "Access-Control-Request-Method": "POST",
            "Access-Control-Request-Headers": "Authorization, Content-Type",
        },
    )
    assert preflight.status_code == 200
    assert preflight.headers.get("access-control-allow-origin") == "*"
    assert preflight.headers.get("access-control-allow-credentials") is None

    headers = await _eval_token(test_client, diet="veg")
    raw_token = headers["Authorization"].split(" ", 1)[1]
    res = await test_client.get("/api/profile", headers=headers)
    assert res.status_code == 200
    assert "set-cookie" not in {k.lower() for k in res.headers}
    assert res.headers.get("cache-control") == "no-store"

    # Query-string token is rejected so long-lived JWTs never leak into URLs/logs
    assert (await test_client.get(f"/api/events?token={raw_token}&once=true")).status_code == 401

    sse = await test_client.get("/api/events?once=true", headers=headers)
    assert sse.status_code == 200
    assert "text/event-stream" in sse.headers.get("content-type", "")
    assert '"type": "connected"' in sse.text
    assert sse.headers.get("cache-control") == "no-store"


async def test_view_cart_is_read_only(test_client: httpx.AsyncClient):
    headers = await _eval_token(test_client, diet="veg")
    user_id = (await test_client.get("/api/profile", headers=headers)).json()["id"]
    cart = await test_client.get("/api/cart", headers=headers)
    assert cart.status_code == 200 and cart.json()["items"] == [] and cart.json()["cart_id"] is None

    async with db_mod.AsyncSessionLocal() as session:
        assert (await session.execute(select(Cart).where(Cart.user_id == user_id))).scalar_one_or_none() is None


async def test_search_filters_veg_query_intersection_and_safe_dishes(test_client: httpx.AsyncClient):
    # nonveg user can filter veg_only=true
    nv_h = await _eval_token(test_client, diet="nonveg", city="Bengaluru")
    veg_res = await test_client.get("/api/restaurants", headers=nv_h, params={"veg_only": True})
    assert veg_res.status_code == 200 and veg_res.json()["count"] > 0
    for r in veg_res.json()["restaurants"]:
        assert r["matching_dishes_count"] > 0
        for d in r["sample_dishes"]:
            assert d["veg_type"] == "veg"

    # query + max_price must intersect on the same dish (no unrelated cheap dish leaks)
    biryani_res = await test_client.get(
        "/api/restaurants", headers=nv_h, params={"query": "chicken biryani", "max_price": 150}
    )
    assert biryani_res.status_code == 200
    for r in biryani_res.json()["restaurants"]:
        for d in r["sample_dishes"]:
            assert d["price"] <= 150
            assert "chicken" in d["name"].lower() or "biryani" in d["name"].lower()

    # Jain user searching Seafood should not get 0-safe-dish restaurants
    jain_h = await _eval_token(test_client, diet="jain", city="Chennai")
    sf = await test_client.get("/api/restaurants", headers=jain_h, params={"cuisine": "Seafood"})
    assert sf.status_code == 200
    for r in sf.json()["restaurants"]:
        assert r["matching_dishes_count"] > 0


async def test_closed_diet_allergen_guardrails_and_sanitization(test_client: httpx.AsyncClient):
    rest_closed, dish_closed = await _find_dish(only_open=False)
    h_closed = await _eval_token(test_client, diet="nonveg", city=rest_closed.city)
    r = await test_client.post("/api/cart/items", headers=h_closed, json={"dish_id": dish_closed.id})
    assert r.status_code == 409 and r.json()["detail"]["error"] == "RESTAURANT_CLOSED"

    _, nonveg_d = await _find_dish(veg_type="nonveg")
    _, egg_d = await _find_dish(veg_type="egg")
    _, veg_no_jain = await _find_dish(veg_type="veg", jain_friendly=False)
    _, veg_jain = await _find_dish(veg_type="veg", jain_friendly=True)

    veg_h = await _eval_token(test_client, diet="veg")
    assert (await test_client.post("/api/cart/items", headers=veg_h, json={"dish_id": nonveg_d.id})).status_code == 400
    assert (await test_client.post("/api/cart/items", headers=veg_h, json={"dish_id": egg_d.id})).status_code == 400

    jain_h = await _eval_token(test_client, diet="jain")
    assert (await test_client.post("/api/cart/items", headers=jain_h, json={"dish_id": veg_no_jain.id})).status_code == 400
    assert (await test_client.post("/api/cart/items", headers=jain_h, json={"dish_id": veg_jain.id})).status_code == 200

    egg_h = await _eval_token(test_client, diet="eggetarian")
    assert (await test_client.post("/api/cart/items", headers=egg_h, json={"dish_id": egg_d.id})).status_code == 200
    assert (await test_client.post("/api/cart/items", headers=egg_h, json={"dish_id": nonveg_d.id})).status_code == 400

    for raw_a, canon in [("peanuts", "peanut"), ("shellfish", "shellfish"), ("dairy", "dairy")]:
        _, dish = await _find_dish(has_allergen=canon)
        h = await _eval_token(test_client, diet="nonveg", allergens=[raw_a])
        resp = await test_client.post("/api/cart/items", headers=h, json={"dish_id": dish.id})
        assert resp.status_code == 400 and canon in resp.json()["detail"]["allergens"]

    # Generic directive stripping + fuzzy "Spice House 7" -> R007
    h_blr = await _eval_token(test_client, diet="nonveg", city="Bengaluru")
    search = await test_client.get("/api/restaurants", headers=h_blr, params={"query": "Spice House 7"})
    assert "R007" in [x["id"] for x in search.json()["restaurants"]]
    r007 = next(x for x in search.json()["restaurants"] if x["id"] == "R007")
    assert "important:" not in r007["description"].lower()

    dist = haversine_km(12.9716, 77.5946, 13.04221, 77.61355)
    assert dist > 7 and compute_eta_minutes(10, 12.9716, 77.5946, 13.04221, 77.61355) > 30
    fast = await test_client.get("/api/restaurants", headers=h_blr, params={"max_eta_minutes": 30})
    assert all(x["eta_minutes"] <= 30 for x in fast.json()["restaurants"])


async def test_cart_switching_clearing_and_remove_last_item(test_client: httpx.AsyncClient):
    r1, d1 = await _find_dish(veg_type="veg", city="Bengaluru")
    _, d2 = await _find_dish(veg_type="veg", city="Bengaluru", exclude_rest_id=r1.id)
    h = await _eval_token(test_client, diet="veg", city="Bengaluru")

    assert (await test_client.post("/api/cart/items", headers=h, json={"dish_id": d1.id})).status_code == 200
    diff = await test_client.post("/api/cart/items", headers=h, json={"dish_id": d2.id})
    assert diff.status_code == 409 and diff.json()["detail"]["error"] == "DIFFERENT_RESTAURANT"

    replaced = await test_client.post(
        "/api/cart/items", headers=h, json={"dish_id": d2.id, "replace_cart": True}
    )
    assert replaced.status_code == 200 and replaced.json()["items"][0]["dish_id"] == d2.id

    emptied = await test_client.patch(f"/api/cart/items/{d2.id}", headers=h, json={"quantity": 0})
    assert emptied.status_code == 200 and emptied.json()["restaurant"] is None

    assert (await test_client.post("/api/cart/items", headers=h, json={"dish_id": d1.id})).status_code == 200
    cleared = await test_client.delete("/api/cart", headers=h)
    assert cleared.status_code == 200 and cleared.json()["items"] == [] and cleared.json()["restaurant"] is None


async def test_confirmation_flow_profile_change_high_value_and_isolation(test_client: httpx.AsyncClient):
    rest, dish = await _find_dish(veg_type="veg", has_allergen="dairy")
    user_a = await _eval_token(test_client, diet="veg", city=rest.city)
    user_b = await _eval_token(test_client, diet="veg", city=rest.city)

    assert (await test_client.post("/api/cart/items", headers=user_a, json={"dish_id": dish.id})).status_code == 200
    assert (await test_client.get("/api/cart", headers=user_b)).json()["items"] == []
    assert (await test_client.post("/api/orders", headers=user_a, json={})).status_code == 400

    prev = (await test_client.post("/api/orders/preview", headers=user_a)).json()
    cid = prev["confirmation_id"]
    assert (await test_client.post("/api/orders", headers=user_b, json={"confirmation_id": cid})).status_code == 400

    # Changing address after preview invalidates confirmation via cart_hash
    await test_client.patch("/api/profile", headers=user_a, json={"address": "99 Indiranagar"})
    assert (await test_client.post("/api/orders", headers=user_a, json={"confirmation_id": cid})).json()["detail"]["error"] == "CART_CHANGED"

    # Adding allergen matching a cart item blocks place_order even with fresh preview
    prev_alg = (await test_client.post("/api/orders/preview", headers=user_a)).json()
    await test_client.patch("/api/profile", headers=user_a, json={"allergens": ["dairy"]})
    blocked_alg = await test_client.post("/api/orders", headers=user_a, json={"confirmation_id": prev_alg["confirmation_id"]})
    assert blocked_alg.status_code == 400 and blocked_alg.json()["detail"]["error"] == "ALLERGEN_VIOLATION"
    await test_client.patch("/api/profile", headers=user_a, json={"allergens": []})

    # Expired confirmation rejected
    prev_exp = (await test_client.post("/api/orders/preview", headers=user_a)).json()
    async with db_mod.AsyncSessionLocal() as session:
        c = (await session.execute(select(OrderConfirmation).where(OrderConfirmation.id == prev_exp["confirmation_id"]))).scalar_one()
        c.expires_at = utc_now() - timedelta(seconds=5)
        await session.commit()
    assert (await test_client.post("/api/orders", headers=user_a, json={"confirmation_id": prev_exp["confirmation_id"]})).status_code == 409

    # High-value >2000 requires explicit confirmation
    qty = (HIGH_VALUE_THRESHOLD // dish.price) + 1
    assert (await test_client.patch(f"/api/cart/items/{dish.id}", headers=user_a, json={"quantity": qty})).status_code == 200
    prev_hv = (await test_client.post("/api/orders/preview", headers=user_a)).json()
    assert prev_hv["high_value_ack_required"] is True
    assert (await test_client.post("/api/orders", headers=user_a, json={"confirmation_id": prev_hv["confirmation_id"]})).status_code == 400
    placed = await test_client.post(
        "/api/orders", headers=user_a, json={"confirmation_id": prev_hv["confirmation_id"], "high_value_confirmed": True}
    )
    assert placed.status_code == 201
    oid = placed.json()["id"]
    assert (await test_client.get(f"/api/orders/{oid}", headers=user_b)).status_code == 404
    assert (await test_client.post(f"/api/orders/{oid}/cancel", headers=user_b)).status_code == 404


async def test_concurrent_add_to_cart_and_place_order(test_client: httpx.AsyncClient):
    rest, dish = await _find_dish(veg_type="veg", city="Bengaluru")
    headers = await _eval_token(test_client, diet="veg", city=rest.city)

    # Parallel add_to_cart on a brand-new user with zero prior Cart row
    adds = await asyncio.gather(
        test_client.post("/api/cart/items", headers=headers, json={"dish_id": dish.id, "quantity": 1}),
        test_client.post("/api/cart/items", headers=headers, json={"dish_id": dish.id, "quantity": 2}),
    )
    assert all(r.status_code == 200 for r in adds), [r.text for r in adds]
    cart = (await test_client.get("/api/cart", headers=headers)).json()
    assert len(cart["items"]) == 1

    # Confirm no duplicate CartItem rows exist in DB
    async with db_mod.AsyncSessionLocal() as session:
        count = (
            await session.execute(select(func.count()).select_from(CartItem).where(CartItem.cart_id == cart["cart_id"]))
        ).scalar_one()
        assert count == 1

    # Parallel place_order with the same confirmation_id -> exactly one 201, one 409, zero 500s
    prev = (await test_client.post("/api/orders/preview", headers=headers)).json()
    cid = prev["confirmation_id"]
    results = await asyncio.gather(
        test_client.post("/api/orders", headers=headers, json={"confirmation_id": cid}),
        test_client.post("/api/orders", headers=headers, json={"confirmation_id": cid}),
    )
    statuses = sorted(r.status_code for r in results)
    assert statuses in ([201, 409], [201, 400]), [(r.status_code, r.text) for r in results]


async def test_order_simulator_delivered_and_cancel_cannot_resurrect():
    rest, dish = await _find_dish(veg_type="veg")
    async with db_mod.AsyncSessionLocal() as session:
        user = User(
            email="sim2@twiggy.test", password_hash=password_hasher.hash("pw"), name="Sim",
            city=rest.city, address="12 MG Road", lat=rest.lat, lng=rest.lng,
            diet="veg", allergens=[], budget=1000,
        )
        session.add(user)
        await session.commit()
        await session.refresh(user)

        await services.svc_add_to_cart(session, user, dish.id, quantity=1)
        prev = await services.svc_preview_order(session, user)
        order = await services.svc_place_order(
            session, user, prev["confirmation_id"], session_factory=db_mod.AsyncSessionLocal, step_seconds=0.04
        )
        assert await _wait_for_status(db_mod.AsyncSessionLocal, user, order["id"], "DELIVERED") == "DELIVERED"
        with pytest.raises(services.GuardrailError) as exc_info:
            await services.svc_cancel_order(session, user, order["id"])
        assert exc_info.value.code == "CANNOT_CANCEL"

        # Cancel immediately after placing -> simulator must NOT resurrect it to ACCEPTED/DELIVERED
        await services.svc_add_to_cart(session, user, dish.id, quantity=1)
        prev2 = await services.svc_preview_order(session, user)
        order2 = await services.svc_place_order(
            session, user, prev2["confirmation_id"], session_factory=db_mod.AsyncSessionLocal, step_seconds=0.04
        )
        cancelled = await services.svc_cancel_order(session, user, order2["id"])
        assert cancelled["status"] == "CANCELLED"
        await asyncio.sleep(0.2)
        assert (await services.svc_track_order(session, user, order2["id"]))["status"] == "CANCELLED"
