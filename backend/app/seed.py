import asyncio
import json

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app import db as db_mod
from app.config import DATA_DIR
from app.models import Dish, Restaurant


async def seed_database(session: AsyncSession) -> tuple[int, int]:
    """Idempotently seed restaurants (R001-R120) and dishes (D0001-D3000) keeping exact IDs."""
    rest_count = (await session.execute(select(func.count()).select_from(Restaurant))).scalar_one()
    if rest_count >= 120:
        return (0, 0)

    restaurants_raw = json.loads((DATA_DIR / "restaurants.json").read_text(encoding="utf-8"))
    dishes_raw = json.loads((DATA_DIR / "dishes.json").read_text(encoding="utf-8"))

    existing_rest_ids = set((await session.execute(select(Restaurant.id))).scalars().all())
    existing_dish_ids = set((await session.execute(select(Dish.id))).scalars().all())

    new_restaurants = [
        Restaurant(**{k: r[k] for k in r if k in Restaurant.__table__.columns})
        for r in restaurants_raw
        if r["id"] not in existing_rest_ids
    ]
    new_dishes = [
        Dish(**{k: d[k] for k in d if k in Dish.__table__.columns})
        for d in dishes_raw
        if d["id"] not in existing_dish_ids
    ]

    if new_restaurants:
        session.add_all(new_restaurants)
        await session.flush()
    if new_dishes:
        session.add_all(new_dishes)
    await session.commit()
    return (len(new_restaurants), len(new_dishes))


async def _main() -> None:
    await db_mod.init_db()
    async with db_mod.AsyncSessionLocal() as session:
        r_count, d_count = await seed_database(session)
        print(f"Seeded {r_count} restaurants and {d_count} dishes.")


if __name__ == "__main__":
    asyncio.run(_main())
