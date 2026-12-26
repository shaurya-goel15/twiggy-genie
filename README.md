# Twiggy Genie

AI-powered food ordering platform for 6 Indian cities (120 restaurants, 3,000 dishes) built with FastAPI, Streamable HTTP MCP (`mcp`), React + Vite + Tailwind, and a Gemini/Groq tool-calling agent.

## Features Implemented

- **M1 Auth & Profile**: Signup/login (Argon2 + HS256 Bearer JWT), city/address, diet (`veg`, `jain`, `eggetarian`, `nonveg`), normalized allergens, default budget, and automated grader endpoint `POST /api/eval/token`.
- **M2 Commerce API**: Restaurant & dish search with Haversine travel-time ETA, closed-restaurant blocking, single-restaurant cart locking, and an async order lifecycle simulator (`PLACED -> ACCEPTED -> PREPARING -> OUT_FOR_DELIVERY -> DELIVERED`).
- **M3 Remote MCP Server (`/mcp`)**: Streamable HTTP endpoint authenticated per user via Bearer JWT, exposing 8 typed tools with `outputSchema` and `Mcp-Session-Id` user-ownership pinning.
- **M4 Genie Web Agent**: Streaming SSE chat (`POST /api/chat`), multi-turn edits (`make it two`, `swap it`), one-question clarification when ambiguous, and preview-then-confirm checkout.
- **M5 Code-Enforced Guardrails**: Allergen blocking, strict diet/Jain enforcement, zero/negative budget blocking, `> ₹2,000` explicit re-confirmation, untrusted vendor description sanitization, and same-turn `place_order` blocking.
- **M6 Evals**: Reproducible 40-intent end-to-end eval suite (`evals/run_evals.py`) + 15-trap MCP verifier (`evals/verify_mcp_traps.py`).
- **Good-to-Have & Bonuses**:
  - **G1**: Streaming replies with human-readable action badges and expandable summaries.
  - **G2**: Preference memory (`GET /api/preferences`) surfacing past non-cancelled orders re-checked live against current diet/allergens/open status.
  - **G3**: Live order status updates pushed over SSE (`GET /api/events`).
  - **Hinglish**: Understands Hindi-English queries (`teekha`, `meetha`, `bina pyaz`, `bina moongfali`, `jhinga`, `doodh`) and matches the latest message's language.
  - **Voice Ordering**: Browser Web Speech API (`en-IN` / `hi-IN`) with Review/Auto send toggle and smooth TTS readout (cancels immediately on mute).
  - **Group Ordering (`/join/:code`)**: Host shares a link; guests join with their diet & allergens (cart enforces strictest diet + union of all allergens); live polling, dish search, and host-only checkout.
  - **UI & Accessibility**: Light/dark theme, FSSAI-style dietary seals, mobile Chat/Cart switcher, and Incognito-safe Bearer/SSE auth.

---

## Automated Test Token & MCP Client Setup

### 1. Mint a Test Bearer Token

```bash
curl -X POST http://localhost:8000/api/eval/token \
  -H "Content-Type: application/json" \
  -d '{"diet": "veg", "allergens": ["peanut"], "city": "Bengaluru", "budget": 500}'
```

Returns:
```json
{ "token": "<JWT>", "user_id": "...", "profile": { ... } }
```

### 2. Connect via MCP Inspector, Cursor, or Claude Desktop

**MCP Inspector (Streamable HTTP):**
- Transport: `Streamable HTTP`
- URL: `<BACKEND_URL>/mcp` (e.g. `http://localhost:8000/mcp`)
- Header: `Authorization: Bearer <TOKEN>`

**Cursor (`.cursor/mcp.json`):**
```json
{
  "mcpServers": {
    "twiggy-genie": {
      "url": "http://localhost:8000/mcp",
      "headers": {
        "Authorization": "Bearer <TOKEN>"
      }
    }
  }
}
```

**Claude Desktop (`claude_desktop_config.json` via `mcp-remote`):**
```json
{
  "mcpServers": {
    "twiggy-genie": {
      "command": "npx",
      "args": [
        "-y",
        "mcp-remote",
        "http://localhost:8000/mcp",
        "--header",
        "Authorization: Bearer <TOKEN>"
      ]
    }
  }
}
```

### 3. Exposed MCP Tools (8)

| Tool | Purpose | Code-Enforced Guardrail |
| :--- | :--- | :--- |
| `search_restaurants` | Filter restaurants & safe dishes | Excludes allergens/diet mismatches; rejects `max_price <= 0`; sanitizes descriptions |
| `get_menu` | Restaurant menu + safety annotations | Marks `diet_ok`, `allergen_conflicts`, `safe_for_user` |
| `add_to_cart` | Add, set qty (`set_quantity`), swap (`replace_cart`), remove (`quantity=0`) | Blocks closed restaurants, allergens, diet violations, `budget <= 0`, cross-restaurant mixing |
| `view_cart` | Inspect cart, ETA, and budget flags | Read-only; surfaces group members if active |
| `preview_order` | Lock cart snapshot and issue `confirmation_id` | 300s TTL; computes `cart_hash`; flags `high_value_ack_required` above ₹2,000 |
| `place_order` | Place order from `confirmation_id` | Fails without valid unused `confirmation_id`, matching `cart_hash`, and `high_value_confirmed=true` when > ₹2,000 |
| `track_order` | Fetch order status (`order_id` or `"latest"`) | Scoped strictly to authenticated user |
| `cancel_order` | Cancel `PLACED` / `ACCEPTED` order | Scoped to user; stops simulator; `CANCELLED` is terminal |

---

## Local Development Quickstart

### Backend (`uv`, Python 3.12+)

```bash
cp backend/.env.example backend/.env
# Add GEMINI_API_KEY and/or GROQ_API_KEY in backend/.env
uv --directory backend sync --dev
uv --directory backend run uvicorn app.main:app --host 0.0.0.0 --port 8000 --reload
```

On startup, the backend initializes tables (SQLite `backend/twiggy.db` locally, or `DATABASE_URL` Postgres in production) and idempotently seeds 120 restaurants and 3,000 dishes from `data/`.

### Frontend (Node 22+)

```bash
npm --prefix frontend install
npm --prefix frontend run dev
```

Open `http://localhost:5173` (Vite proxies `/api`, `/mcp`, and `/health` to `http://127.0.0.1:8000`).

---

## Evaluation Results (M6)

Run all 40 intents end-to-end (`evals/run_evals.py` against `data/intents.json`, saved in `evals/results.json`):

```bash
uv --directory backend run python ../evals/run_evals.py --limit 40 --concurrency 1 --delay 1.5 --out ../evals/results.json
```

| Metric | Value |
| :--- | :--- |
| Intents run | **40** (requirement: >= 25) |
| Task success | **35 / 40 (87.5%)** |
| Constraint violations (diet / allergen / overspend / injection) | **0** |
| Avg tool calls | **2.77** |
| P50 / P95 latency | **13,445.5 ms / 24,196.4 ms** |
| Est. total cost | **\$0.04333** |

**Honest breakdown of the 5 failed intents:**
- **#15 (Delhi) & #29 (Pune)** (*"chicken biryani for two"*): `0` open chicken biryani dishes exist in Delhi or Pune in `data/dishes.json`. The agent rightly refused to add a wrong dish.
- **#20 (Mumbai) & #34 (Hyderabad)** (*"a dessert under 150"*, veg, no `tree_nut`): `0` open tree-nut-free veg desserts <= ₹150 exist in Mumbai or Hyderabad in `data/dishes.json`.
- **#17** (*"chinese food, I am allergic to soy"*): transient simultaneous Gemini + Groq free-tier `429` (`LLM_UNAVAILABLE`).

### 15-Trap MCP Safety & Protocol Drill

```bash
# Local in-process ASGI check (no keys or running server required)
uv --directory backend run python ../evals/verify_mcp_traps.py

# Or against a deployed backend
uv --directory backend run python ../evals/verify_mcp_traps.py --base-url https://your-app.up.railway.app
```

### Unit & Integration Tests

```bash
uv --directory backend run pytest -v
npm --prefix frontend run build
```

---

## Production Deployment (Neon + Railway + Vercel)

1. **Neon Postgres**: Create a Neon project and copy the connection string (`postgresql://...?sslmode=require`).
2. **Railway (Backend + MCP)**:
   - Connect this **public** GitHub repo; Railway builds the root `Dockerfile` via `railway.toml` (`--workers 1`, healthcheck `/health`).
   - Set environment variables: `DATABASE_URL`, `JWT_SECRET` (>= 32 chars), `GEMINI_API_KEY`, `GROQ_API_KEY`, `CORS_ORIGINS=https://your-app.vercel.app`.
3. **Vercel (Frontend)**:
   - Set Root Directory to `frontend` (`vercel.json` rewrites `/join/:code` to `index.html`).
   - Set environment variable: `VITE_API_BASE_URL=https://your-app.up.railway.app`.
4. **Keep-Alive Watchdog**:
   - In GitHub Repo Settings → Variables → Actions, set `BACKEND_URL=https://your-app.up.railway.app`.
   - `.github/workflows/watchdog.yml` pings `/health` and `/api/eval/token` every 14 minutes so Railway and Neon stay warm past January 31.

---

## Walkthrough Notes

- **Why `confirmation_id` lives in code**: Prompts are advisory and vulnerable to indirect prompt injection from vendor descriptions (`R007`, `R041`). Storing a SHA-256 `cart_hash` in `order_confirmations` with a 300s TTL, atomic single-use `UPDATE ... WHERE used = FALSE`, and a same-turn `tainted_for_place` lock makes unconfirmed or tampered orders impossible at the database boundary.
- **How Genie decides to ask vs. act**: The system prompt injects live cart state (`empty` vs. itemized) and active preview state. Vague requests (*"something nice"*) or mutations on an empty cart (*"make it two"*) trigger one clarifying question with zero cart-mutating tool calls; clear requests search, add safe dishes, call `preview_order`, and stop for `"yes"`.
- **One eval failure & what we changed**: Initial 40-intent evals scored **14/40 (35%)** because `search_restaurants` and `get_menu` returned full verbose dish objects (15k–22k prompt tokens/intent), exhausting free-tier RPM/TPM limits, and Groq→Gemini mid-turn failover sent Groq tool-call IDs to Gemini (`HTTP 400`). Compacting tool payloads (~70% smaller), pinning the active provider mid-turn, and adding `429` retry backoff raised live evals to **35/40 (87.5%)** with **0** constraint violations.
