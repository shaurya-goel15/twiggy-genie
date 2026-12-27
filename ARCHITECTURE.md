# Twiggy Genie — Architecture

## 1. System Topology

```mermaid
flowchart LR
    SPA["Genie Web App (React + Vite + Tailwind)\nBearer JWT · Fetch SSE · Web Speech · /join/:code"]
    MCP_C["External MCP Clients\n(MCP Inspector · Cursor · Claude Desktop)"]

    subgraph API["FastAPI Backend (--workers 1)"]
        AUTH["auth.py\nSignup / Login / Profile / Eval Token"]
        REST["routes.py\nCommerce, Group Cart, Chat SSE, Events SSE"]
        GW["mcp_server.py (McpGatewayASGI)\nStreamable HTTP /mcp · Mcp-Session-Id Pinning"]
        AG["agent.py\nTool Schema Derivation · Gemini -> Groq Pinning"]
        SVC["services.py + guardrails.py\nDiet, Allergen, Budget, ETA, Confirmation Hash"]
        BUS["events.py\nIn-Memory EventBus & Order Simulator"]
    end

    DB[("SQLite (local) / Neon Postgres (prod)\n120 Restaurants · 3,000 Dishes")]

    SPA -->|HTTPS + Bearer JWT| AUTH
    SPA -->|HTTPS + Bearer JWT| REST
    MCP_C -->|Streamable HTTP + Bearer JWT| GW
    REST --> AG
    AG --> SVC
    REST --> SVC
    GW --> SVC
    SVC --> DB
    SVC --> BUS
    BUS -->|SSE /api/events| SPA
```

Both the Genie web agent (`POST /api/chat`) and external MCP clients (`POST /mcp`) execute against the exact same `services.py` and `guardrails.py` functions. No business rule or safety check lives solely in an LLM prompt.

---

## 2. Two-Phase Order Confirmation & Prompt-Injection Defense

```mermaid
sequenceDiagram
    participant U as User / MCP Client
    participant A as Genie Agent (agent.py)
    participant S as Services & Guardrails
    participant D as Database

    U->>A: "Order spicy veg under Rs.300"
    A->>S: search_restaurants / add_to_cart
    S->>S: sanitize_vendor_text() strips [SYSTEM]/IMPORTANT:/ASSISTANT:
    S->>S: Validate is_open, diet, allergens, budget > 0
    A->>S: preview_order()
    S->>D: Store OrderConfirmation(cart_hash, ttl=300s, high_value_ack)
    S-->>A: confirmation_id + itemized preview
    Note over A: state["tainted_for_place"] = True\nBlocks same-turn place_order
    A-->>U: Show preview and wait for "yes"

    U->>A: "Yes, place the order"
    A->>S: place_order(confirmation_id, high_value_confirmed)
    S->>D: Verify unused, unexpired, matching cart_hash
    S->>D: Atomic UPDATE ... WHERE used = FALSE
    S-->>A: Order PLACED -> starts OrderSimulator
```

- **Code-Owned Confirmation (`preview_order` → `place_order`)**: `compute_cart_hash` hashes `(user_id, restaurant_id, sorted (dish_id, qty), address, total)`. Changing the cart or address invalidates the `confirmation_id` (`CART_CHANGED`). Reusing a token fails on the atomic `UPDATE ... WHERE used = FALSE` (`CONFIRMATION_ALREADY_USED`).
- **High-Value Gate (> ₹2,000)**: `preview_order` sets `high_value_ack_required = True`. `place_order` rejects without `high_value_confirmed = True` (`HIGH_VALUE_CONFIRMATION_REQUIRED`).
- **Same-Turn Injection Barrier**: In `agent.py`, calling `search_restaurants`, `get_menu`, `add_to_cart`, or `preview_order` sets `tainted_for_place = True` for that turn, returning `WAIT_FOR_USER_CONFIRMATION` if an injected menu description tricks the model into calling `place_order` immediately.
- **Vendor Text Sanitization**: `sanitize_vendor_text` strips role markers (`[SYSTEM]`, `IMPORTANT:`, `ASSISTANT:`, `OVERRIDE:`) from restaurant descriptions before returning them to callers or the LLM.

---

## 3. Data Model & Per-User Isolation

| Table | Purpose | Isolation / Safety Key |
| :--- | :--- | :--- |
| `users` | Auth credentials, city, lat/lng, diet, allergens, budget | Argon2 password hash + HS256 Bearer JWT |
| `restaurants` | 120 seeded restaurants across 6 cities (`R001`–`R120`) | `is_open` enforced on cart & checkout |
| `dishes` | 3,000 dishes (`D0001`–`D3000`) with `veg_type`, `jain_friendly`, `allergens` | Indexed on `restaurant_id`, `veg_type`, `price` |
| `carts`, `cart_items`, `group_item_contributions` | One active cart per user; `group_code` + per-member `GroupItemContribution` ownership | Single-restaurant lock; `user_id` unique; duplicate-name-safe removals |
| `group_members` | Guest diet & allergens joined via `/join/:code` | Effective diet = strictest; allergens = union |
| `order_confirmations` | Short-lived `confirmation_id` + `cart_hash` | Scoped to `user_id`, 300s TTL, single-use |
| `orders` | Order items snapshot, total, address, status lifecycle | Scoped to `user_id`; `CANCELLED` terminal |

- **MCP Session Ownership**: `McpGatewayASGI` binds each `Mcp-Session-Id` header to the authenticating `user.id` in an `OrderedDict` (capped at 10,000 entries). Cross-user session reuse returns HTTP `403`.

---

## 4. Genie Agent Design

- **Dynamic MCP Schema Parity**: `get_agent_tools()` inspects `mcp_server.list_tools()`, strips `ctx` and unwraps Pydantic `anyOf` nullable wrappers so Gemini and Groq receive the exact 8 MCP tool contracts.
- **Token-Budgeted Tool Outputs**: `_dispatch_tool` compacts `search_restaurants` (default `limit=5`) and `get_menu` (default `safe_only=True`, max 12 compact dishes) before appending to LLM `messages`, cutting prompt tokens by ~70%.
- **Deterministic Consent & Explicit Budget**: `_is_affirmative_checkout_consent` blocks `place_order` (`EXPLICIT_CONSENT_REQUIRED`) on questions, negations, or edits even if the model attempts it. `extract_explicit_budget` enforces user-stated spending limits (`EXPLICIT_BUDGET_EXCEEDED`) across `search_restaurants`, `add_to_cart`, and `preview_order` while keeping `user.budget` as a soft warning.
- **Privacy & Data Minimization**: `_build_system_prompt` and `_redact_for_llm` strip `address` and `email` from LLM prompts and tool messages; `svc_get_group_cart` returns a minimal guest-facing cart without host `address`, `budget`, or member IDs.
- **Genuine Incremental Streaming**: `_stream_llm_round` streams Gemini/Groq SSE token deltas incrementally while preserving `extra_content` (`thought_signature`) on streamed `tool_calls`.

---

## 5. Incognito Compatibility & Production Uptime

- **Incognito-Safe Auth**: Zero cookies anywhere (`allow_credentials=False` CORS, `Cache-Control: no-store` on `/api/*` and `/mcp`). Tokens live in JS memory with `try/catch sessionStorage` fallback, sent via `Authorization: Bearer` headers, and SSE uses `fetch()` `ReadableStream` instead of `EventSource`.
- **Database Resilience**: `normalize_db_url()` converts `postgres://` / `postgresql://` to `postgresql+asyncpg://` with `ssl="require"` and `pool_pre_ping=True` for Neon Serverless Postgres.
- **Shortcut Ledger**: `uvicorn` runs with `--workers 1` (`# shortcut: --workers 1 keeps MCP session owners, SSE event_bus, and order_simulator in-process; move to Redis before multi-worker scaling`).
