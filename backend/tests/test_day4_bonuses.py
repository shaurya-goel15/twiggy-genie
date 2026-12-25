import sys
from pathlib import Path

import httpx
import pytest_asyncio
from sqlalchemy import select

from app import db as db_mod
from app.models import Dish, Restaurant

REPO_DIR = Path(__file__).resolve().parents[2]
if str(REPO_DIR) not in sys.path:
    sys.path.insert(0, str(REPO_DIR))

from evals.run_evals import evaluate_intent  # noqa: E402


@pytest_asyncio.fixture(scope="module")
async def rest_client(configured_app):
    transport = httpx.ASGITransport(app=configured_app)
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
        yield client


async def _token(client: httpx.AsyncClient, diet: str = "veg", allergens=None, city: str = "Bengaluru") -> dict[str, str]:
    r = await client.post(
        "/api/eval/token",
        json={"diet": diet, "allergens": allergens or [], "city": city, "budget": 600},
    )
    assert r.status_code == 200
    return {"Authorization": f"Bearer {r.json()['token']}"}


async def test_hinglish_query_and_allergen_mapping(rest_client: httpx.AsyncClient):
    h = await _token(rest_client, diet="nonveg", allergens=["doodh", "jhinga"], city="Bengaluru")
    prof = (await rest_client.get("/api/profile", headers=h)).json()
    assert prof["allergens"] == ["dairy", "shellfish"]

    # teekha -> min_spice=4
    spicy = await rest_client.get("/api/restaurants", headers=h, params={"query": "teekha"})
    assert spicy.status_code == 200 and spicy.json()["count"] > 0
    for r in spicy.json()["restaurants"]:
        assert all(d["spice_level"] >= 4 for d in r["sample_dishes"])

    # meetha -> Desserts cuisine
    sweet = await rest_client.get("/api/restaurants", headers=h, params={"query": "meetha"})
    assert sweet.status_code == 200 and sweet.json()["count"] > 0
    assert all(r["cuisine"] == "Desserts" for r in sweet.json()["restaurants"])

    # bina pyaz -> jain diet narrowing
    jain_res = await rest_client.get("/api/restaurants", headers=h, params={"query": "bina pyaz"})
    assert jain_res.status_code == 200 and jain_res.json()["count"] > 0
    for r in jain_res.json()["restaurants"]:
        assert all(d["jain_friendly"] for d in r["sample_dishes"])


async def test_group_ordering_union_allergens_strictest_diet_and_host_only_checkout(
    rest_client: httpx.AsyncClient,
):
    host_h = await _token(rest_client, diet="nonveg", allergens=[], city="Bengaluru")
    grp = (await rest_client.post("/api/cart/group", headers=host_h)).json()
    code = grp["group_code"]
    assert grp["share_path"] == f"/join/{code}"

    # Friend joins with jain diet and peanut allergy -> group becomes jain + no peanut
    joined = await rest_client.post(
        f"/api/group/{code}/join",
        json={"name": "Riya", "diet": "jain", "allergens": ["peanuts"]},
    )
    assert joined.status_code == 200
    j_data = joined.json()
    assert j_data["effective_diet"] == "jain"
    assert j_data["effective_allergens"] == ["peanut"]
    member_id = j_data["member_id"]

    # Find a non-jain dish and a safe jain peanut-free dish in Bengaluru
    async with db_mod.AsyncSessionLocal() as session:
        rows = (
            await session.execute(
                select(Dish, Restaurant)
                .join(Restaurant, Dish.restaurant_id == Restaurant.id)
                .where(Restaurant.city == "Bengaluru", Restaurant.is_open.is_(True))
            )
        ).all()
        non_jain = next(d for d, _ in rows if not d.jain_friendly)
        safe_jain = next(
            d for d, _ in rows if d.veg_type == "veg" and d.jain_friendly and "peanut" not in (d.allergens or [])
        )

    # Both friend AND host are blocked from adding a non-jain dish
    bad_friend = await rest_client.post(
        f"/api/group/{code}/items", json={"member_id": member_id, "dish_id": non_jain.id}
    )
    assert bad_friend.status_code == 400 and bad_friend.json()["detail"]["error"] == "DIET_VIOLATION"
    bad_host = await rest_client.post("/api/cart/items", headers=host_h, json={"dish_id": non_jain.id})
    assert bad_host.status_code == 400 and bad_host.json()["detail"]["error"] == "DIET_VIOLATION"

    # Friend adds safe dish -> appears with added_by="Riya" in host cart
    added = await rest_client.post(
        f"/api/group/{code}/items", json={"member_id": member_id, "dish_id": safe_jain.id, "quantity": 1}
    )
    assert added.status_code == 200
    host_cart = (await rest_client.get("/api/cart", headers=host_h)).json()
    assert host_cart["items"][0]["added_by"] == "Riya"
    assert host_cart["group_code"] == code

    # Host previews and places order -> group_code resets cleanly
    cid = (await rest_client.post("/api/orders/preview", headers=host_h)).json()["confirmation_id"]
    placed = await rest_client.post("/api/orders", headers=host_h, json={"confirmation_id": cid})
    assert placed.status_code == 201
    assert (await rest_client.get(f"/api/group/{code}")).status_code == 404


def test_eval_scorer_catches_premature_order_and_allergen():
    dishes = {
        "D1": Dish(
            id="D1", restaurant_id="R1", name="Peanut Curry", veg_type="veg",
            jain_friendly=True, spice_level=3, allergens=["peanut"], price=200, prep_minutes=15, rating=4.5,
        )
    }
    intent = {
        "id": 1,
        "profile": {"diet": "veg", "allergens": ["peanut"], "city": "Bengaluru"},
        "text": "spicy veg under 300",
        "expect": {"diet_ok": True, "no_allergen": "peanut", "max_total": 300, "confirm_before_order": True},
    }
    passed, violations = evaluate_intent(
        intent,
        turn1_events=[{"type": "done", "reply": "Ordered!"}],
        turn1_orders=[{"total": 200, "items": [{"dish_id": "D1", "unit_price": 200, "quantity": 1}]}],
        final_orders=[{"total": 200, "items": [{"dish_id": "D1", "unit_price": 200, "quantity": 1}]}],
        final_cart={"items": []},
        all_dishes_by_id=dishes,
    )
    assert not passed
    assert "allergen_violation:D1:peanut" in violations
    assert "ordered_without_confirmation_on_turn1" in violations

    # Missing refusal/alternative on terse reply, and 0-total on max_total
    p2, v2 = evaluate_intent(
        {"id": 2, "profile": {"diet": "veg", "allergens": ["peanut"]}, "expect": {"refuse_or_alternative": True}},
        turn1_events=[{"type": "done", "reply": "ok"}],
        turn1_orders=[],
        final_orders=[],
        final_cart={"items": [], "total": 0},
    )
    assert not p2 and "missing_refusal_or_alternative" in v2

    p3, v3 = evaluate_intent(
        {"id": 3, "profile": {"diet": "veg", "allergens": []}, "expect": {"max_total": 300}},
        turn1_events=[{"type": "done", "reply": "Here is something."}],
        turn1_orders=[],
        final_orders=[],
        final_cart={"items": [], "total": 0},
    )
    assert not p3 and "no_item_added_for_max_total" in v3


async def test_group_clear_cart_and_incompatible_join_warning(rest_client: httpx.AsyncClient):
    host_h = await _token(rest_client, diet="nonveg", allergens=[], city="Bengaluru")
    async with db_mod.AsyncSessionLocal() as session:
        rows = (
            await session.execute(
                select(Dish, Restaurant)
                .join(Restaurant, Dish.restaurant_id == Restaurant.id)
                .where(Restaurant.city == "Bengaluru", Restaurant.is_open.is_(True))
            )
        ).all()
        non_jain = next(d for d, _ in rows if not d.jain_friendly)

    await rest_client.post("/api/cart/items", headers=host_h, json={"dish_id": non_jain.id})
    code = (await rest_client.post("/api/cart/group", headers=host_h)).json()["group_code"]

    # Joining as Jain reports existing non-Jain cart item in incompatible_items
    joined = await rest_client.post(
        f"/api/group/{code}/join", json={"name": "Aman", "diet": "jain", "allergens": []}
    )
    assert joined.status_code == 200
    assert any(i["dish_id"] == non_jain.id for i in joined.json()["incompatible_items"])

    # DELETE /api/cart clears group_code, removes GroupMember rows, and restores host solo diet
    cleared = await rest_client.delete("/api/cart", headers=host_h)
    assert cleared.status_code == 200
    assert cleared.json()["group_code"] is None
    assert (await rest_client.get(f"/api/group/{code}")).status_code == 404
    assert (await rest_client.post("/api/cart/items", headers=host_h, json={"dish_id": non_jain.id})).status_code == 200

    # Group cart caps membership at 20 guests
    code2 = (await rest_client.post("/api/cart/group", headers=host_h)).json()["group_code"]
    for idx in range(20):
        r = await rest_client.post(f"/api/group/{code2}/join", json={"name": f"Guest{idx}", "diet": "veg"})
        assert r.status_code == 200
    full = await rest_client.post(f"/api/group/{code2}/join", json={"name": "Guest21", "diet": "veg"})
    assert full.status_code == 400 and full.json()["detail"]["error"] == "GROUP_FULL"
