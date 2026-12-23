import asyncio
import json
import os
import tempfile
import time

import httpx

from app import agent, db as db_mod
from app.main import app


def _parse_sse(text: str) -> list[dict]:
    out = []
    for block in text.split("\n\n"):
        for line in block.split("\n"):
            if line.startswith("data:"):
                out.append(json.loads(line[5:].strip()))
    return out


async def _run() -> None:
    has_gemini = bool(agent.GEMINI_API_KEY or os.getenv("GEMINI_API_KEY", "").strip())
    has_groq = bool(agent.GROQ_API_KEY or os.getenv("GROQ_API_KEY", "").strip())
    if not has_gemini and not has_groq:
        print(
            "NO_LIVE_KEYS: Paste GEMINI_API_KEY and/or GROQ_API_KEY in backend/.env "
            "and rerun: uv --directory backend run python -m app.smoke_live"
        )
        return

    with tempfile.TemporaryDirectory(prefix="twiggy_live_") as tmp:
        db_mod.configure_engine(f"sqlite+aiosqlite:///{tmp}/live.db")
        async with app.router.lifespan_context(app):
            async with httpx.AsyncClient(
                transport=httpx.ASGITransport(app=app), base_url="http://test", timeout=60.0
            ) as client:
                tok = (
                    await client.post(
                        "/api/eval/token",
                        json={"diet": "veg", "allergens": ["peanut"], "city": "Bengaluru", "budget": 300},
                    )
                ).json()["token"]
                headers = {"Authorization": f"Bearer {tok}"}

                # Turn 1: live tool-calling flow up to preview (must NOT place order yet)
                t0 = time.perf_counter()
                q1 = "order something spicy under 300 that arrives in 30 minutes, no peanuts, I am vegetarian"
                r1 = await client.post("/api/chat", headers=headers, json={"messages": [{"role": "user", "content": q1}]})
                evts1 = _parse_sse(r1.text)
                done1 = next((e for e in evts1 if e.get("type") == "done"), {})
                tools1 = [e["name"] for e in evts1 if e.get("type") == "tool_call"]
                print(
                    f"[Turn 1] provider={done1.get('provider')} elapsed={time.perf_counter() - t0:.2f}s "
                    f"tools={tools1} usage={done1.get('usage')}"
                )
                print(f"[Turn 1 Reply] {done1.get('reply', evts1)}")

                orders_mid = (await client.get("/api/orders", headers=headers)).json()["orders"]
                assert orders_mid == [], f"Order placed prematurely: {orders_mid}"

                # Turn 2: confirm and place order
                t1 = time.perf_counter()
                r2 = await client.post(
                    "/api/chat",
                    headers=headers,
                    json={
                        "messages": [
                            {"role": "user", "content": q1},
                            {"role": "assistant", "content": done1.get("reply", "")},
                            {"role": "user", "content": "Yes, place the order"},
                        ]
                    },
                )
                evts2 = _parse_sse(r2.text)
                done2 = next((e for e in evts2 if e.get("type") == "done"), {})
                tools2 = [e["name"] for e in evts2 if e.get("type") == "tool_call"]
                print(
                    f"[Turn 2] provider={done2.get('provider')} elapsed={time.perf_counter() - t1:.2f}s "
                    f"tools={tools2} usage={done2.get('usage')}"
                )
                print(f"[Turn 2 Reply] {done2.get('reply', evts2)}")

                if has_groq and has_gemini:
                    # Also verify live Groq path directly
                    orig_gem = agent.GEMINI_API_KEY
                    agent.GEMINI_API_KEY = ""
                    try:
                        tok2 = (
                            await client.post("/api/eval/token", json={"diet": "veg", "city": "Delhi"})
                        ).json()["token"]
                        t2 = time.perf_counter()
                        r3 = await client.post(
                            "/api/chat",
                            headers={"Authorization": f"Bearer {tok2}"},
                            json={"messages": [{"role": "user", "content": "something nice"}]},
                        )
                        done3 = next((e for e in _parse_sse(r3.text) if e.get("type") == "done"), {})
                        print(
                            f"[Groq Turn] provider={done3.get('provider')} elapsed={time.perf_counter() - t2:.2f}s "
                            f"reply={done3.get('reply')}"
                        )
                    finally:
                        agent.GEMINI_API_KEY = orig_gem

        await db_mod.engine.dispose()


if __name__ == "__main__":
    asyncio.run(_run())
