import asyncio
import os

import pytest_asyncio

from app import db as db_mod
from app.config import normalize_db_url
from app.events import order_simulator
from app.main import app


@pytest_asyncio.fixture(scope="module")
async def configured_app(tmp_path_factory):
    """Run FastAPI lifespan in a single task so AnyIO cancel scopes enter and exit cleanly."""
    test_db_url = os.getenv("TEST_DATABASE_URL")
    if test_db_url:
        url, args = normalize_db_url(test_db_url)
        await db_mod.engine.dispose()
        db_mod.configure_engine(url, args)
    else:
        db_file = tmp_path_factory.mktemp("twiggy_db") / "test.db"
        await db_mod.engine.dispose()
        db_mod.configure_engine(f"sqlite+aiosqlite:///{db_file.as_posix()}")

    ready = asyncio.Event()
    stop = asyncio.Event()
    startup_error: list[BaseException] = []

    async def _lifespan_runner():
        try:
            async with app.router.lifespan_context(app):
                ready.set()
                await stop.wait()
        except BaseException as exc:
            startup_error.append(exc)
            ready.set()

    task = asyncio.create_task(_lifespan_runner())
    await ready.wait()
    if startup_error:
        await task
        raise startup_error[0]

    try:
        yield app
    finally:
        stop.set()
        await task
        order_simulator.cancel_all()
        await db_mod.engine.dispose()
