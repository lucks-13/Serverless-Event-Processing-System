import db
import store
import worker
import pytest
import asyncio
from main import app
from worker import worker_loop
from httpx import ASGITransport, AsyncClient

@pytest.fixture(autouse = True)
def reset_store(tmp_path, monkeypatch):
    test_db = tmp_path / "test_events.db"
    monkeypatch.setattr(db, "DB_PATH", test_db)
    monkeypatch.delenv("APP_MODE", raising = False)
    monkeypatch.delenv("ADMIN_TOKEN", raising = False)
    monkeypatch.delenv("ALLOW_PRIVATE_TARGETS", raising = False)
    monkeypatch.delenv("CORS_ORIGINS", raising = False)
    db.init_db()
    store.processed_ids.clear()
    store.in_flight_ids.clear()
    store.dlq_ids.clear()
    store.events.clear()
    store.dlq.clear()
    worker.byok_secrets.clear()
    worker.event_queue = asyncio.Queue()

async def wait_for_dlq(client : AsyncClient, expected_count : int, timeout_sec : float = 3.0):
    deadline = asyncio.get_running_loop().time() + timeout_sec
    last_dlq = []
    while True:
        dlq = (await client.get("/dlq")).json()
        last_dlq = dlq
        if len(dlq) == expected_count:
            return dlq
        if asyncio.get_running_loop().time() >= deadline:
            return last_dlq
        await asyncio.sleep(0.1)

def test_ingest_duplicate_dlq_and_replay():
    async def run():
        worker_task = asyncio.create_task(worker_loop())
        try:
            transport = ASGITransport(app = app)
            async with AsyncClient(transport = transport, base_url = "http://test") as client:
                res = await client.post(
                    "/events",
                    json = {
                        "event_id" : "evt-1",
                        "event_type" : "order.created",
                        "payload" : {"amt" : 10},
                        "api_key" : "secret-test-key"
                    }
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
                    json = {"event_id" : "evt-1", "event_type" : "order.created", "payload" : {"amt" : 10}}
                )
                assert dup.status_code == 202
                assert dup.json()["status"] == "duplicate"
                filtered = (await client.get("/events", params = {"status" : "processed"})).json()
                assert len(filtered) == 1
                assert filtered[0]["payload"]["routed_to"] == "billing_handler"
                fail_res = await client.post(
                    "/events",
                    json = {"event_id" : "evt-fail", "event_type" : "iot.alert", "simulate_failure" : True}
                )
                assert fail_res.status_code == 202
                dlq = await wait_for_dlq(client, expected_count = 1)
                assert len(dlq) == 1
                assert dlq[0]["event_id"] == "evt-fail"
                dlq_dup = await client.post(
                    "/events",
                    json = {"event_id" : "evt-fail", "event_type" : "iot.alert"}
                )
                assert dlq_dup.status_code == 202
                assert dlq_dup.json()["status"] == "duplicate"

                replay = await client.post("/dlq/evt-fail/replay")
                assert replay.status_code == 200
                dlq_after = await wait_for_dlq(client, expected_count = 0)
                assert dlq_after == []
        finally:
            worker_task.cancel()
            with pytest.raises(asyncio.CancelledError):
                await worker_task
    asyncio.run(run())

def test_demo_seed_and_dlq_clear():
    async def run():
        worker_task = asyncio.create_task(worker_loop())
        try:
            transport = ASGITransport(app = app)
            async with AsyncClient(transport = transport, base_url = "http://test") as client:
                seed_res = await client.post("/demo/seed")
                assert seed_res.status_code == 202
                seed_body = seed_res.json()
                assert seed_body["duplicate_demo"] == "duplicate"
                assert any(
                    item["event_id"] == "demo-dlq-303" and item["status"] == "queued"
                    for item in seed_body["seeded"]
                )
                dlq = await wait_for_dlq(client, expected_count = 1)
                assert len(dlq) == 1
                assert dlq[0]["event_id"] == "demo-dlq-303"
                cleared = await client.delete("/dlq")
                assert cleared.status_code == 200
                assert cleared.json()["removed_count"] == 1
                assert (await client.get("/dlq")).json() == []
        finally:
            worker_task.cancel()
            with pytest.raises(asyncio.CancelledError):
                await worker_task
    asyncio.run(run())

def test_auth(monkeypatch):
    async def run():
        monkeypatch.setenv("APP_MODE", "internal")
        monkeypatch.setenv("ALLOW_PRIVATE_TARGETS", "false")
        monkeypatch.delenv("ADMIN_TOKEN", raising = False)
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
                        "target_url" : "http://127.0.0.1:8000/hook",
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
            with pytest.raises(asyncio.CancelledError):
                await worker_task
    asyncio.run(run())

def test_audit_and_prometheus(monkeypatch):
    async def run():
        monkeypatch.setenv("APP_MODE", "internal")
        monkeypatch.setenv("ADMIN_TOKEN", "ops-secret")
        monkeypatch.setenv("ALLOW_PRIVATE_TARGETS", "false")
        worker_task = asyncio.create_task(worker_loop())
        try:
            transport = ASGITransport(app = app)
            async with AsyncClient(transport = transport, base_url = "http://test") as client:
                seed_res = await client.post(
                    "/demo/seed",
                    headers = {"X-Admin-Token" : "ops-secret"}
                )
                assert seed_res.status_code == 202
                dlq = await wait_for_dlq(client, expected_count = 1)
                assert len(dlq) == 1
                replay_all = await client.post(
                    "/dlq/replay-all",
                    headers = {"X-Admin-Token" : "ops-secret"}
                )
                assert replay_all.status_code == 200
                assert replay_all.json()["replayed_count"] == 1
                await wait_for_dlq(client, expected_count = 0)
                audit_denied = await client.get("/audit")
                assert audit_denied.status_code == 401
                audit_res = await client.get(
                    "/audit",
                    headers = {"X-Admin-Token" : "ops-secret"}
                )
                assert audit_res.status_code == 200
                actions = [row["action"] for row in audit_res.json()]
                assert "demo.seed" in actions
                assert "dlq.replay_all" in actions
                prom_res = await client.get("/metrics/prometheus")
                assert prom_res.status_code == 200
                assert "event_processor_dlq_size" in prom_res.text
                assert "http_requests_total" in prom_res.text
        finally:
            worker_task.cancel()
            with pytest.raises(asyncio.CancelledError):
                await worker_task
    asyncio.run(run())

def test_requeue_processed_event():
    async def run():
        worker_task = asyncio.create_task(worker_loop())
        try:
            transport = ASGITransport(app = app)
            async with AsyncClient(transport = transport, base_url = "http://test") as client:
                res = await client.post(
                    "/events",
                    json = {
                        "event_id" : "evt-requeue-1",
                        "event_type" : "order.created",
                        "payload" : {"amt" : 25}
                    }
                )
                assert res.status_code == 202
                await asyncio.sleep(0.35)
                requeue = await client.post(
                    "/events/evt-requeue-1/requeue",
                    json = {"payload" : {"amt" : 99}}
                )
                assert requeue.status_code == 202
                await asyncio.sleep(0.35)
                events_res = await client.get("/events")
                ev = next(e for e in events_res.json() if e["event_id"] == "evt-requeue-1")
                assert ev["status"] == "processed"
                assert ev["payload"]["amt"] == 99
        finally:
            worker_task.cancel()
            with pytest.raises(asyncio.CancelledError):
                await worker_task
    asyncio.run(run())

def test_batch_ingest_and_get_event():
    async def run():
        worker_task = asyncio.create_task(worker_loop())
        try:
            transport = ASGITransport(app = app)
            async with AsyncClient(transport = transport, base_url = "http://test") as client:
                oversized = await client.post(
                    "/events/batch",
                    json = {
                        "events" : [
                            {"event_id" : f"over-{i}", "event_type" : "order.created"}
                            for i in range(101)
                        ]
                    }
                )
                assert oversized.status_code == 422
                res = await client.post(
                    "/events/batch",
                    json = {
                        "events" : [
                            {"event_id" : "batch-1", "event_type" : "order.created", "payload" : {"amt" : 5}},
                            {"event_id" : "batch-2", "event_type" : "iot.temperature", "payload" : {"c" : 22}}
                        ]
                    }
                )
                assert res.status_code == 202
                assert res.json()["queued"] == 2
                dup_res = await client.post(
                    "/events/batch",
                    json = {
                        "events" : [
                            {"event_id" : "batch-1", "event_type" : "order.created", "payload" : {"amt" : 5}}
                        ]
                    }
                )
                assert dup_res.status_code == 202
                assert dup_res.json()["results"][0]["status"] == "duplicate"
                single = await client.get("/events/batch-2")
                assert single.status_code == 200
                assert single.json()["payload"]["routed_to"] == "telemetry_handler"
                missing = await client.get("/events/does-not-exist")
                assert missing.status_code == 404
        finally:
            worker_task.cancel()
            with pytest.raises(asyncio.CancelledError):
                await worker_task
    asyncio.run(run())

def test_search_and_delete_event():
    async def run():
        worker_task = asyncio.create_task(worker_loop())
        try:
            transport = ASGITransport(app = app)
            async with AsyncClient(transport = transport, base_url = "http://test") as client:
                res = await client.post(
                    "/events",
                    json = {
                        "event_id" : "evt-search-9",
                        "event_type" : "order.refunded",
                        "payload" : {"ticket" : "INV-8842"},
                        "api_key" : "temp-secret"
                    }
                )
                assert res.status_code == 202
                conflict = await client.delete("/events/evt-search-9")
                assert conflict.status_code == 409
                await asyncio.sleep(0.35)
                found = await client.get("/events/search", params = {"q" : "inv-8842"})
                assert found.status_code == 200
                assert [r["event_id"] for r in found.json()] == ["evt-search-9"]
                deleted = await client.delete("/events/evt-search-9")
                assert deleted.status_code == 200
                assert deleted.json()["status"] == "deleted"
                assert "evt-search-9" not in worker.byok_secrets
                missing = await client.get("/events/evt-search-9")
                assert missing.status_code == 404
        finally:
            worker_task.cancel()
            with pytest.raises(asyncio.CancelledError):
                await worker_task
    asyncio.run(run())

def test_routing_summary_and_prune():
    async def run():
        worker_task = asyncio.create_task(worker_loop())
        try:
            transport = ASGITransport(app = app)
            async with AsyncClient(transport = transport, base_url = "http://test") as client:
                res = await client.post(
                    "/events",
                    json = {"event_id" : "evt-route-1", "event_type" : "order.paid", "payload" : {}}
                )
                assert res.status_code == 202
                await asyncio.sleep(0.35)
                summary = await client.get("/events/routing-summary")
                assert summary.status_code == 200
                assert summary.json()["billing_handler"]["processed"] == 1
                pruned = await client.post("/admin/prune", json = {"older_than_minutes" : 1440})
                assert pruned.status_code == 200
                assert pruned.json()["removed_count"] == 0
        finally:
            worker_task.cancel()
            with pytest.raises(asyncio.CancelledError):
                await worker_task
    asyncio.run(run())

def test_export_events_json_and_jsonl():
    async def run():
        worker_task = asyncio.create_task(worker_loop())
        try:
            transport = ASGITransport(app = app)
            async with AsyncClient(transport = transport, base_url = "http://test") as client:
                res = await client.post(
                    "/events",
                    json = {"event_id" : "evt-exp-1", "event_type" : "order.created", "payload" : {"amt" : 15}}
                )
                assert res.status_code == 202
                await asyncio.sleep(0.35)
                json_res = await client.get("/events/export", params = {"format" : "json"})
                assert json_res.status_code == 200
                assert any(row["event_id"] == "evt-exp-1" for row in json_res.json())
                jsonl_res = await client.get("/events/export", params = {"format" : "jsonl"})
                assert jsonl_res.status_code == 200
                assert "evt-exp-1" in jsonl_res.text
        finally:
            worker_task.cancel()
            with pytest.raises(asyncio.CancelledError):
                await worker_task
    asyncio.run(run())