import asyncio
import pytest
from httpx import ASGITransport, AsyncClient

import db
import store
import worker
from main import app
from worker import worker_loop

@pytest.fixture(autouse=True)
def reset_store(tmp_path, monkeypatch):
    monkeypatch.setattr(db, "DB_PATH", tmp_path / "test_events.db")
    monkeypatch.delenv("APP_MODE", raising=False)
    monkeypatch.delenv("ADMIN_TOKEN", raising=False)
    monkeypatch.delenv("ALLOW_PRIVATE_TARGETS", raising=False)
    monkeypatch.delenv("CORS_ORIGINS", raising=False)
    db.init_db()
    store.processed_ids.clear()
    store.in_flight_ids.clear()
    store.events.clear()
    store.dlq.clear()
    worker.byok_secrets.clear()
    while not worker.event_queue.empty():
        worker.event_queue.get_nowait()
        worker.event_queue.task_done()

def test_ingest_duplicate_dlq_and_replay():
    async def run():
        worker_task = asyncio.create_task(worker_loop())
        try:
            transport = ASGITransport(app=app)
            async with AsyncClient(transport=transport, base_url="http://test") as client:
                res = await client.post(
                    "/events",
                    json={
                        "event_id": "evt-1",
                        "event_type": "order.created",
                        "payload": {"amt": 10},
                        "api_key": "secret-test-key",
                    },
                )
                assert res.status_code == 202
                assert res.json()["status"] == "queued"
                assert res.json()["record"]["has_byok"] is True
                assert "api_key" not in res.json()["record"]

                await asyncio.sleep(0.35)
                metrics = (await client.get("/metrics")).json()
                assert metrics["processed"] == 1

                dup = await client.post(
                    "/events",
                    json={"event_id": "evt-1", "event_type": "order.created", "payload": {"amt": 10}},
                )
                assert dup.status_code == 202
                assert dup.json()["status"] == "duplicate"

                filtered = (await client.get("/events", params={"status": "processed"})).json()
                assert len(filtered) == 1
                assert filtered[0]["payload"]["routed_to"] == "billing_handler"

                fail_res = await client.post(
                    "/events",
                    json={"event_id": "evt-fail", "event_type": "iot.alert", "simulate_failure": True},
                )
                assert fail_res.status_code == 202

                await asyncio.sleep(1.2)
                dlq = (await client.get("/dlq")).json()
                assert len(dlq) == 1
                assert dlq[0]["event_id"] == "evt-fail"

                replay = await client.post("/dlq/evt-fail/replay")
                assert replay.status_code == 200
                await asyncio.sleep(0.35)
                assert (await client.get("/dlq")).json() == []
        finally:
            worker_task.cancel()

    asyncio.run(run())

def test_demo_seed_and_dlq_clear():
    async def run():
        worker_task = asyncio.create_task(worker_loop())
        try:
            transport = ASGITransport(app=app)
            async with AsyncClient(transport=transport, base_url="http://test") as client:
                seed_res = await client.post("/demo/seed")
                assert seed_res.status_code == 202
                assert seed_res.json()["duplicate_demo"] == "duplicate"

                await asyncio.sleep(1.2)
                dlq = (await client.get("/dlq")).json()
                assert len(dlq) == 1
                assert dlq[0]["event_id"] == "demo-dlq-303"

                cleared = await client.delete("/dlq")
                assert cleared.status_code == 200
                assert cleared.json()["removed_count"] == 1
                assert (await client.get("/dlq")).json() == []
        finally:
            worker_task.cancel()

    asyncio.run(run())

def test_auth(monkeypatch):
    async def run():
        monkeypatch.setenv("APP_MODE", "internal")
        monkeypatch.setenv("ALLOW_PRIVATE_TARGETS", "false")
        monkeypatch.delenv("ADMIN_TOKEN", raising=False)
        worker_task = asyncio.create_task(worker_loop())
        try:
            transport = ASGITransport(app = app)
            async with AsyncClient(transport = transport, base_url = "http://test") as client:
                missing_cfg = await client.post("/demo/seed")
                assert missing_cfg.status_code == 503
                monkeypatch.setenv("ADMIN_TOKEN", "ops-secret")
                unauthorized = await client.post("/demo/seed")
                assert unauthorized.status_code == 401
                blocked_url = await client.post(
                    "/events",
                    json = {
                        "event_id" : "evt-ssrf",
                        "event_type" : "order.created",
                        "target_url" : "http://127.0.0.1:8000/hook"
                    }
                )
                assert blocked_url.status_code == 422

                authorized = await client.post(
                    "/demo/seed",
                    headers = {"X-Admin-Token" : "ops-secret"}
                )
                assert authorized.status_code == 202
        finally:
            worker_task.cancel()
    asyncio.run(run())