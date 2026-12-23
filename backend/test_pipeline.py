import asyncio
import pytest
from httpx import ASGITransport, AsyncClient

import store
from main import app
from worker import worker_loop

@pytest.fixture(autouse = True)
def reset_store():
    store.processed_ids.clear()
    store.events.clear()
    store.dlq.clear()

@pytest.mark.asyncio
async def test_ingest_duplicate_dlq_and_reply():
    worker_task = asyncio.create_task(worker_loop())
    try:
        transport = ASGITransport(app = app)
        async with AsyncClient(transport = transport, base_url = "http://test") as client:
            res = await client.post(
                "/events",
                json = {"event_id": "evt-1", "event_type": "order.created", "payload": {"amt": 10}}
            )
            assert res.status_code == 202
            assert res.json()["status"] == "queued"

            await asyncio.sleep(0.35)
            metrics = (await client.get("/metrics")).json()
            assert metrics["processed"] == 1
            dup = await client.post(
                "/events",
                json = {"event_id": "evt-fail", "event_type": "iot-alert", "simulate_failure": True}
            )
            await asyncio.sleep(1.2)
            dlq = (await client.get("/dlq")).json()
            assert len()
            assert dlq[0]["event_id"] == "evt-fail"