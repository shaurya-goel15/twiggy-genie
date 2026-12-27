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

    SPA -->|Signup, login and profile| AUTH
    SPA -->|HTTPS + Bearer JWT| REST
    MCP_C -->|Streamable HTTP + Bearer JWT| GW
    REST -->|Chat| AG
    AG --> SVC
    REST --> SVC
    GW --> SVC
    SVC --> DB
    SVC --> BUS
    BUS -->|SSE /api/events| SPA
```

Genie derives its tool definitions from the MCP server and calls the commerce services in process. External clients use Streamable HTTP at `/mcp`. Both paths share the diet, allergen, spending limit and checkout checks in `services.py` and `guardrails.py`. Genie also checks conversational consent.

For voice input, the browser's Web Speech API produces a transcript in Indian English or Hindi. Review mode puts the transcript in the composer. Auto mode sends the final transcript through the same `POST /api/chat` flow as typed text. Spoken replies use browser speech synthesis.

---

## 2. Two-Phase Order Confirmation & Prompt-Injection Defense

```mermaid
sequenceDiagram
    participant U as Genie user
    participant A as Genie Agent (agent.py)
    participant S as Services & Guardrails
    participant D as Database

    U->>A: "Order spicy veg under Rs.300"
    A->>S: Save explicit spending limit on cart
    A->>S: search_restaurants / add_to_cart
    S->>S: sanitize_vendor_text() strips [SYSTEM]/IMPORTANT:/ASSISTANT:
    S->>S: Check open status, diet, allergens and projected total
    A->>S: preview_order()
    S->>D: Store OrderConfirmation(cart_hash, ttl=300s, high_value_ack)
    S-->>A: confirmation_id + itemized preview
    Note over A: state["tainted_for_place"] = True\nBlocks same-turn place_order
    A-->>U: Show preview and wait for "yes"

    U->>A: "Yes, place the order"
    A->>A: Check affirmative consent and reuse active preview
    A->>S: place_order(confirmation_id, high_value_confirmed)
    S->>S: Recheck spending limit and food restrictions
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
| `dishes` | 3,000 dishes (`D0001`–`D3000`) with `veg_type`, `jain_friendly`, `allergens` | Indexed on `restaurant_id`. Searches can filter by diet and price. |
| `carts`, `cart_items`, `group_item_contributions` | One active cart per user with `explicit_budget`, optional group code and per-member quantities | Single-restaurant lock; `user_id` unique; duplicate-name-safe removals |
| `group_members` | Guest diet & allergens joined via `/join/:code` | Effective diet = strictest; allergens = union |
| `order_confirmations` | Short-lived `confirmation_id` + `cart_hash` | Scoped to `user_id`, 300s TTL, single-use |
| `orders` | Order items snapshot, total, address, status lifecycle | Scoped to `user_id`; `CANCELLED` terminal |

- **MCP Session Ownership**: `McpGatewayASGI` binds each `Mcp-Session-Id` header to the authenticating `user.id` in an `OrderedDict` (capped at 10,000 entries). Cross-user session reuse returns HTTP `403`.

---

## 4. Genie Agent Design

- **Tools and streaming.** `get_agent_tools()` derives eight tool schemas from `mcp_server.list_tools()`. Genie sends compact results to the model and streams text and tool events to the browser over SSE. Once a provider responds, Genie keeps that provider for the rest of the turn.
- **Consent.** Chat checkout requires a clear affirmative message such as “Yes, place the order” or “Haan, order kar do.” If a valid preview exists, Genie omits `preview_order` from that confirmation turn to avoid replacing the preview. The UI confirmation button calls `POST /api/orders` directly. External MCP clients supply the confirmation ID to `place_order`.
- **Spending limits.** A valid profile budget is a default that triggers a warning when exceeded. A limit stated in chat applies to the cart. Genie reads only the latest message for changes and stores the limit in `carts.explicit_budget`. Lowering it expires previews above the new limit. Users can reduce an over-limit cart in steps, but cannot preview or place it until it fits. Clearing the cart or placing the order resets the limit.
- **Substitutions.** If a specific dish search returns no matches, the agent keeps the original search terms for that turn. A later successful search cannot by itself authorize adding an unrelated dish.
- **Privacy.** Genie omits the profile address and email from the system prompt and strips those fields from tool results before sending them to the model. Text users type or dictate is still part of the conversation. The guest cart omits the host's address and budget and other members' IDs.

---

## 5. Sessions and deployment

- **Authentication.** The web app sends bearer tokens in the `Authorization` header, including for SSE over `fetch`. It keeps the token in memory and uses `sessionStorage` when available. The API sets `Cache-Control: no-store` on `/api/*` and MCP responses.
- **Database.** The backend defaults to local SQLite. PostgreSQL connections use `asyncpg` with `pool_pre_ping=True`. A PostgreSQL URL with `sslmode` enables required TLS. Startup adds the nullable `explicit_budget` column to existing carts if it is missing.
- **Process lifetime.** The Docker image runs one Uvicorn worker. The event bus, MCP session ownership and simulator tasks live in that process. A restart leaves unfinished orders at their last saved status because startup does not reschedule them.
- **Health checks.** The [watchdog](.github/workflows/watchdog.yml) calls `GET /health` when `BACKEND_URL` is configured. The endpoint runs `SELECT 1` and returns HTTP 503 if the database is unreachable. This check does not exercise chat or checkout.
