import asyncio
from collections import defaultdict

from sqlalchemy import update
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.config import ORDER_STEP_SECONDS
from app.models import Order, utc_now

ORDER_FLOW = ["PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED"]
CANCELLABLE_STATUSES = ("PLACED", "ACCEPTED")


class EventBus:
    """In-memory per-user pub/sub for SSE live updates."""

    def __init__(self) -> None:
        self._subscribers: dict[str, set[asyncio.Queue]] = defaultdict(set)

    def subscribe(self, user_id: str) -> asyncio.Queue:
        q: asyncio.Queue = asyncio.Queue(maxsize=100)
        self._subscribers[user_id].add(q)
        return q

    def unsubscribe(self, user_id: str, q: asyncio.Queue) -> None:
        subs = self._subscribers.get(user_id)
        if not subs:
            return
        subs.discard(q)
        if not subs:
            self._subscribers.pop(user_id, None)

    async def publish(self, user_id: str, event: dict) -> None:
        for q in list(self._subscribers.get(user_id, ())):
            if q.full():
                try:
                    q.get_nowait()
                except asyncio.QueueEmpty:
                    pass
            try:
                q.put_nowait(event)
            except asyncio.QueueFull:
                pass


class OrderSimulator:
    """Advances orders PLACED -> ACCEPTED -> PREPARING -> OUT_FOR_DELIVERY -> DELIVERED."""

    def __init__(self) -> None:
        self._tasks: dict[str, asyncio.Task] = {}

    def schedule(
        self,
        order_id: str,
        user_id: str,
        session_factory: async_sessionmaker[AsyncSession],
        step_seconds: float | None = None,
    ) -> None:
        delay = ORDER_STEP_SECONDS if step_seconds is None else step_seconds
        self.cancel(order_id)
        self._tasks[order_id] = asyncio.create_task(
            self._run(order_id, user_id, session_factory, delay)
        )

    def cancel(self, order_id: str) -> None:
        task = self._tasks.pop(order_id, None)
        if task and not task.done():
            task.cancel()

    async def _run(
        self,
        order_id: str,
        user_id: str,
        session_factory: async_sessionmaker[AsyncSession],
        delay: float,
    ) -> None:
        try:
            for next_status in ORDER_FLOW[1:]:
                await asyncio.sleep(delay)
                now = utc_now()
                async with session_factory() as session:
                    res = await session.execute(
                        update(Order)
                        .where(
                            Order.id == order_id,
                            Order.status.not_in(("CANCELLED", "DELIVERED")),
                        )
                        .values(status=next_status, updated_at=now)
                    )
                    await session.commit()
                    if res.rowcount != 1:
                        return
                await event_bus.publish(
                    user_id,
                    {
                        "type": "order_status",
                        "order_id": order_id,
                        "status": next_status,
                        "updated_at": now.isoformat(),
                    },
                )
        except asyncio.CancelledError:
            return
        finally:
            self._tasks.pop(order_id, None)

    def cancel_all(self) -> None:
        for task in list(self._tasks.values()):
            if not task.done():
                task.cancel()
        self._tasks.clear()


event_bus = EventBus()
order_simulator = OrderSimulator()
