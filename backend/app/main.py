from contextlib import asynccontextmanager

from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from sqlalchemy import text

from app import db as db_mod
from app.auth import auth_router
from app.config import CORS_ORIGINS, get_jwt_secret
from app.events import order_simulator
from app.mcp_server import mcp_gateway, mcp_lifespan
from app.routes import commerce_router
from app.seed import seed_database
from app.services import GuardrailError


@asynccontextmanager
async def lifespan(_app: FastAPI):
    get_jwt_secret()
    await db_mod.init_db()
    async with db_mod.AsyncSessionLocal() as session:
        await seed_database(session)
    async with mcp_lifespan():
        yield
    order_simulator.cancel_all()


app = FastAPI(title="Twiggy Genie API", version="0.1.0", lifespan=lifespan)

# Incognito-safe CORS: allow_credentials=False so Bearer auth works cross-origin without cookies.
app.add_middleware(
    CORSMiddleware,
    allow_origins=CORS_ORIGINS,
    allow_credentials=False,
    allow_methods=["*"],
    allow_headers=[
        "Authorization",
        "Content-Type",
        "Mcp-Session-Id",
        "Mcp-Protocol-Version",
        "Last-Event-ID",
    ],
    expose_headers=["Mcp-Session-Id", "Mcp-Protocol-Version"],
)


@app.exception_handler(GuardrailError)
async def handle_guardrail_error(_request: Request, exc: GuardrailError) -> JSONResponse:
    return JSONResponse(status_code=exc.http_status, content={"detail": exc.to_dict()})


@app.middleware("http")
async def no_store_api_cache(request: Request, call_next):
    response = await call_next(request)
    if request.url.path.startswith(("/api/", "/mcp")):
        response.headers["Cache-Control"] = "no-store"
    return response


@app.get("/health")
async def health():
    try:
        async with db_mod.AsyncSessionLocal() as session:
            await session.execute(text("SELECT 1"))
        return {"status": "ok", "db": "ok"}
    except Exception:
        return JSONResponse(status_code=503, content={"status": "error", "db": "unreachable"})


app.include_router(auth_router)
app.include_router(commerce_router)
app.mount("/", mcp_gateway)
