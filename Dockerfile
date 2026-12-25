FROM ghcr.io/astral-sh/uv:python3.12-bookworm-slim

WORKDIR /app

COPY backend/pyproject.toml backend/uv.lock /app/backend/
RUN uv --directory backend sync --frozen --no-dev --no-install-project

COPY backend /app/backend
COPY data /app/data

EXPOSE 8000

# shortcut: --workers 1 keeps MCP session owners, SSE event_bus, and order_simulator in-process; move to Redis before multi-worker scaling
CMD ["sh", "-c", "uv --directory backend run --no-sync uvicorn app.main:app --host 0.0.0.0 --port ${PORT:-8000} --workers 1"]
