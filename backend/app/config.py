from pathlib import Path
import os
from dotenv import load_dotenv

BASE_DIR = Path(__file__).resolve().parent.parent
DATA_DIR = BASE_DIR.parent / "data"

load_dotenv(BASE_DIR / ".env", override=False)
load_dotenv(BASE_DIR.parent / ".env.local", override=False)
load_dotenv(BASE_DIR.parent / ".env", override=False)


def normalize_db_url(raw: str | None) -> tuple[str, dict]:
    """Support local SQLite out of the box and Neon Postgres (sslmode=require) via asyncpg."""
    if not raw:
        return f"sqlite+aiosqlite:///{(BASE_DIR / 'twiggy.db').as_posix()}", {}
    url = raw.strip()
    connect_args: dict = {}
    if url.startswith("postgres://"):
        url = "postgresql+asyncpg://" + url[len("postgres://") :]
    elif url.startswith("postgresql://"):
        url = "postgresql+asyncpg://" + url[len("postgresql://") :]
    if "asyncpg" in url and "sslmode=" in url:
        base, _, query = url.partition("?")
        kept = [p for p in query.split("&") if not p.startswith(("sslmode=", "channel_binding="))]
        url = f"{base}?{'&'.join(kept)}" if kept else base
        connect_args["ssl"] = "require"
    if "asyncpg" in url and "-pooler" in url:
        connect_args["statement_cache_size"] = 0
    return url, connect_args


DATABASE_URL, DB_CONNECT_ARGS = normalize_db_url(os.getenv("DATABASE_URL"))
JWT_SECRET = os.getenv("JWT_SECRET", "")
JWT_ALG = "HS256"
JWT_TTL_SECONDS = 60 * 60 * 24 * 45  # 45 days (covers window past Jan 31)

ORDER_STEP_SECONDS = float(os.getenv("ORDER_STEP_SECONDS", "8"))
HIGH_VALUE_THRESHOLD = 2000
CONFIRMATION_TTL_SECONDS = 300
CORS_ORIGINS = [o.strip() for o in os.getenv("CORS_ORIGINS", "*").split(",") if o.strip()] or ["*"]

GEMINI_API_KEY = os.getenv("GEMINI_API_KEY", "").strip()
GEMINI_MODEL = os.getenv("GEMINI_MODEL", "gemini-3.5-flash-lite").strip()
GEMINI_BASE_URL = os.getenv(
    "GEMINI_BASE_URL", "https://generativelanguage.googleapis.com/v1beta/openai"
).strip()

GROQ_API_KEY = os.getenv("GROQ_API_KEY", "").strip()
GROQ_MODEL = os.getenv("GROQ_MODEL", "openai/gpt-oss-20b").strip()
GROQ_BASE_URL = os.getenv("GROQ_BASE_URL", "https://api.groq.com/openai/v1").strip()

LLM_TIMEOUT_SECONDS = float(os.getenv("LLM_TIMEOUT_SECONDS", "30"))
MAX_AGENT_TOOL_ROUNDS = 6

CITY_CENTERS: dict[str, tuple[float, float, str]] = {
    "Bengaluru": (12.9716, 77.5946, "12 MG Road, Bengaluru"),
    "Mumbai": (19.0760, 72.8777, "44 Linking Road, Bandra, Mumbai"),
    "Delhi": (28.6139, 77.2090, "18 Connaught Place, New Delhi"),
    "Hyderabad": (17.3850, 78.4867, "9 Banjara Hills Rd 12, Hyderabad"),
    "Chennai": (13.0827, 80.2707, "27 Anna Salai, T. Nagar, Chennai"),
    "Pune": (18.5204, 73.8567, "5 FC Road, Shivajinagar, Pune"),
}


def get_jwt_secret(db_url: str | None = None, secret: str | None = None) -> str:
    url = DATABASE_URL if db_url is None else db_url
    key = (JWT_SECRET if secret is None else secret).strip()
    if not url.startswith("sqlite") and len(key) < 32:
        raise RuntimeError("JWT_SECRET must be set (>= 32 chars) in production")
    # shortcut: dev fallback only when using local SQLite
    return key or "twiggy-local-sqlite-dev-secret-not-for-prod"
