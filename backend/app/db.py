from collections.abc import AsyncGenerator

from sqlalchemy import event, inspect, text
from sqlalchemy.ext.asyncio import (
    AsyncEngine,
    AsyncSession,
    async_sessionmaker,
    create_async_engine,
)
from sqlalchemy.orm import DeclarativeBase

from app.config import DATABASE_URL, DB_CONNECT_ARGS


class Base(DeclarativeBase):
    pass


def _build_engine(url: str, connect_args: dict | None = None) -> AsyncEngine:
    args = dict(connect_args or {})
    if url.startswith("sqlite"):
        args.setdefault("timeout", 15)
        eng = create_async_engine(url, connect_args=args)

        @event.listens_for(eng.sync_engine, "connect")
        def _enable_sqlite_fks(dbapi_conn, _record):
            cur = dbapi_conn.cursor()
            cur.execute("PRAGMA foreign_keys=ON")
            cur.close()

        return eng
    return create_async_engine(url, connect_args=args, pool_pre_ping=True)


engine: AsyncEngine = _build_engine(DATABASE_URL, DB_CONNECT_ARGS)
AsyncSessionLocal: async_sessionmaker[AsyncSession] = async_sessionmaker(
    engine, expire_on_commit=False
)


def configure_engine(url: str, connect_args: dict | None = None) -> None:
    """Dispose old engine and rebind module engine/sessionmaker (used by tests)."""
    global engine, AsyncSessionLocal
    engine.sync_engine.dispose()
    engine = _build_engine(url, connect_args)
    AsyncSessionLocal = async_sessionmaker(engine, expire_on_commit=False)


async def init_db() -> None:
    from app import models  # noqa: F401 - register metadata

    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)

        def _migrate_carts_explicit_budget(sync_conn):
            cols = {c["name"] for c in inspect(sync_conn).get_columns("carts")}
            if "explicit_budget" not in cols:
                sync_conn.execute(text("ALTER TABLE carts ADD COLUMN explicit_budget INTEGER"))

        await conn.run_sync(_migrate_carts_explicit_budget)


async def get_db() -> AsyncGenerator[AsyncSession, None]:
    async with AsyncSessionLocal() as session:
        yield session
