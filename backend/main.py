import db
import time
import json
import store
import asyncio
from typing import Any, Dict, List, Optional
from pydantic import BaseModel
from contextlib import asynccontextmanager
from fastapi import Depends, FastAPI, HTTPException, Query, Request, Response
from fastapi.middleware.cors import CORSMiddleware
from config import (
    allow_public_demo_ops,
    allow_public_demo_seed,
    get_app_mode,
    get_cors_origins,
    get_max_retries,
    get_public_seed_cooldown_sec,
    get_retry_base_delay,
)
from models import EventIn, EventRecord
from security import require_admin_token, validate_target_url
from seed import get_demo_events
from worker import byok_secrets, clear_dlq, discard_byok_secret, enqueue_event, event_queue, get_dlq_items, replay_dlq, requeue_event, route_event, worker_loop
from datetime import datetime, timedelta, timezone

REQUEST_COUNT = 0
REQUEST_ERRORS = 0
REQUEST_DURATION_SUM_SEC = 0.0
_last_public_seed_at = 0.0

class PruneIn(BaseModel):
    older_than_minutes : int = 1440

class BatchEventsIn(BaseModel):
    events : List[EventIn]

class RequeueIn(BaseModel):
    payload : Optional[Dict[str, Any]] = None
    target_url : Optional[str] = None
    api_key : Optional[str] = None
    simulate_failure : bool = False

def hydrate_from_db() -> None:
    db.init_db()
    for row in db.load_event_rows():
        record = EventRecord(**row)
        store.events[record.event_id] = record
        if record.status == "processed":
            store.processed_ids.add(record.event_id)
        elif record.status == "failed_dlq":
            store.dlq.append(record)
            store.dlq_ids.add(record.event_id)
        elif record.status in ("queued", "retrying"):
            store.in_flight_ids.add(record.event_id)

@asynccontextmanager
async def lifespan(app : FastAPI):
    hydrate_from_db()
    task = asyncio.create_task(worker_loop())
    try:
        yield
    finally:
        task.cancel()
        try:
            await task
        except asyncio.CancelledError:
            pass

app = FastAPI(title = "Serverless Event Processing System", lifespan = lifespan)

origins = get_cors_origins()
app.add_middleware(
    CORSMiddleware,
    allow_origins = origins,
    allow_credentials = origins != ["*"],
    allow_methods = ["*"],
    allow_headers = ["*"]
)

@app.middleware("http")
async def metrics_middleware(request : Request, call_next):
    global REQUEST_COUNT, REQUEST_ERRORS, REQUEST_DURATION_SUM_SEC
    start = time.perf_counter()
    try:
        response = await call_next(request)
    except Exception:
        REQUEST_COUNT += 1
        REQUEST_ERRORS += 1
        REQUEST_DURATION_SUM_SEC += time.perf_counter() - start
        raise
    elapsed = time.perf_counter() - start
    REQUEST_COUNT += 1
    REQUEST_DURATION_SUM_SEC += elapsed
    if response.status_code >= 500:
        REQUEST_ERRORS += 1
    return response

@app.get("/health")
async def health():
    mode = get_app_mode()
    return {
        "status" : "ok",
        "mode" : mode,
        "byok_supported" : True,
        "auth_required" : mode == "internal",
        "fallback_mode" : "simulated",
        "public_demo_ops" : allow_public_demo_ops()
    }

@app.post("/events", status_code = 202)
async def ingest_event(payload : EventIn):
    if store.is_duplicate(payload.event_id):
        existing = store.events.get(payload.event_id)
        return {
            "status" : "duplicate",
            "event_id" : payload.event_id,
            "record" : existing,
        }

    try:
        safe_target_url = validate_target_url(payload.target_url)
    except ValueError as exc:
        raise HTTPException(status_code = 422, detail = str(exc)) from exc

    record = EventRecord(
        event_id = payload.event_id,
        event_type = payload.event_type,
        payload = {**payload.payload, "routed_to" : route_event(payload.event_type)},
        simulate_failure = payload.simulate_failure,
        target_url = safe_target_url,
        has_byok = bool(payload.api_key)
    )
    await enqueue_event(record, api_key = payload.api_key)
    return {"status" : "queued", "event_id" : record.event_id, "record" : record}

@app.post("/events/batch", status_code = 202)
async def ingest_events_batch(body : BatchEventsIn):
    if len(body.events) > 100:
        raise HTTPException(status_code = 422, detail = "Batch size cannot exceed 100 events")
    results = []
    for payload in body.events:
        if store.is_duplicate(payload.event_id):
            results.append({"event_id" : payload.event_id, "status" : "duplicate"})
            continue
        try:
            safe_target_url = validate_target_url(payload.target_url)
        except ValueError as exc:
            results.append({
                "event_id" : payload.event_id,
                "status" : "invalid",
                "detail" : str(exc)
            })
            continue
        record = EventRecord(
            event_id = payload.event_id,
            event_type = payload.event_type,
            payload = {**payload.payload, "routed_to" : route_event(payload.event_type)},
            simulate_failure = payload.simulate_failure,
            target_url = safe_target_url,
            has_byok = bool(payload.api_key)
        )
        await enqueue_event(record, api_key = payload.api_key)
        results.append({"event_id" : record.event_id, "status" : "queued"})
    queued_count = sum(1 for r in results if r["status"] == "queued")
    return {
        "total" : len(results),
        "queued" : queued_count,
        "results" : results
    }

@app.post("/events/{event_id}/requeue", status_code = 202, dependencies = [Depends(require_admin_token)])
async def requeue_existing_event(event_id : str, body : Optional[RequeueIn] = None):
    req = body or RequeueIn()
    try:
        safe_target_url = (
            validate_target_url(req.target_url) if req.target_url is not None else None
        )
    except ValueError as exc:
        raise HTTPException(status_code = 422, detail = str(exc)) from exc
    record = await requeue_event(
        event_id = event_id,
        payload_override = req.payload,
        target_url = safe_target_url,
        api_key = req.api_key,
        simulate_failure = req.simulate_failure
    )
    if not record:
        raise HTTPException(status_code = 404, detail = "Event not found")
    db.record_audit(
        action = "event.requeue",
        actor_mode = get_app_mode(),
        target_id = event_id,
        detail = f"simulate_failure = {req.simulate_failure} has_byok = {bool(req.api_key)}"
    )
    return {"status" : "queued", "event_id" : event_id, "record" : record}

@app.post("/events/{event_id}/public-requeue", status_code = 202)
async def public_requeue_existing_event(event_id : str, body : Optional[RequeueIn] = None):
    if not allow_public_demo_ops():
        raise HTTPException(status_code = 403, detail = "Public demo operations are disabled")
    req = body or RequeueIn()
    try:
        safe_target_url = (
            validate_target_url(req.target_url) if req.target_url is not None else None
        )
    except ValueError as exc:
        raise HTTPException(status_code = 422, detail = str(exc)) from exc
    record = await requeue_event(
        event_id = event_id,
        payload_override = req.payload,
        target_url = safe_target_url,
        api_key = req.api_key,
        simulate_failure = req.simulate_failure
    )
    if not record:
        raise HTTPException(status_code = 404, detail = "Event not found")
    db.record_audit(
        action = "event.public_requeue",
        actor_mode = "public_sandbox",
        target_id = event_id,
        detail = f"simulate_failure = {req.simulate_failure} has_byok = {bool(req.api_key)}"
    )
    return {"status" : "queued", "event_id" : event_id, "record" : record}

@app.post("/demo/seed", status_code = 202, dependencies = [Depends(require_admin_token)])
async def seed_demo():
    mode = get_app_mode()
    results = []
    for item in get_demo_events():
        if store.is_duplicate(item.event_id):
            results.append({"event_id" : item.event_id, "status" : "duplicate"})
            continue
        try:
            safe_target_url = validate_target_url(item.target_url)
        except ValueError as exc:
            raise HTTPException(status_code = 422, detail = str(exc)) from exc
        record = EventRecord(
            event_id = item.event_id,
            event_type = item.event_type,
            payload = {**item.payload, "routed_to" : route_event(item.event_type)},
            simulate_failure = item.simulate_failure,
            target_url = safe_target_url,
            has_byok = bool(item.api_key)
        )
        await enqueue_event(record, api_key = item.api_key)
        results.append({"event_id" : record.event_id, "status" : "queued"})
    dup_check = await ingest_event(get_demo_events()[0])
    db.record_audit(
        action = "demo.seed",
        actor_mode = mode,
        target_id = "demo-batch",
        detail = f"seeded = {len(results)} dup_check = {dup_check['status']}"
    )
    return {"seeded" : results, "duplicate_demo" : dup_check["status"]}

@app.post("/demo/public-seed", status_code = 202)
async def public_seed_demo(request : Request):
    global _last_public_seed_at
    if not allow_public_demo_seed():
        raise HTTPException(status_code = 403, detail = "Public demo seeding is disabled")

    cooldown = get_public_seed_cooldown_sec()
    now = time.monotonic()
    elapsed = now - _last_public_seed_at
    if _last_public_seed_at > 0 and elapsed < cooldown:
        retry_after = int(cooldown - elapsed) + 1
        raise HTTPException(
            status_code = 429,
            detail = f"Public demo seed rate-limited; retry in {retry_after}s",
        )
    _last_public_seed_at = now

    results = []
    for item in get_demo_events():
        if store.is_duplicate(item.event_id):
            results.append({"event_id" : item.event_id, "status" : "duplicate"})
            continue
        try:
            safe_target_url = validate_target_url(item.target_url)
        except ValueError as exc:
            raise HTTPException(status_code = 422, detail = str(exc)) from exc
        record = EventRecord(
            event_id = item.event_id,
            event_type = item.event_type,
            payload = {**item.payload, "routed_to" : route_event(item.event_type)},
            simulate_failure = item.simulate_failure,
            target_url = safe_target_url,
            has_byok = bool(item.api_key)
        )
        await enqueue_event(record, api_key = item.api_key)
        results.append({"event_id" : record.event_id, "status" : "queued"})
    dup_check = await ingest_event(get_demo_events()[0])
    actor_ip = request.client.host if request.client else "public"
    db.record_audit(
        action = "demo.public_seed",
        actor_mode = "public_sandbox",
        target_id = actor_ip,
        detail = f"seeded = {len(results)} dup_check = {dup_check['status']}"
    )
    return {
        "seeded" : results,
        "duplicate_demo" : dup_check["status"],
        "mode" : "public_sandbox",
    }

@app.get("/worker/status")
async def worker_status():
    return {
        "queue_depth" : event_queue.qsize(),
        "in_flight" : len(store.in_flight_ids),
        "dlq_size" : len(store.dlq),
        "pending_byok_secrets" : len(byok_secrets),
        "max_retries" : get_max_retries(),
        "retry_base_delay" : get_retry_base_delay()
    }

@app.get("/events")
async def list_events(status : Optional[str] = Query(default=None), event_type : Optional[str] = Query(default=None)):
    items = list(store.events.values())
    if status:
        items = [r for r in items if r.status == status]
    if event_type:
        items = [r for r in items if r.event_type == event_type]
    return items

@app.get("/events/search")
async def search_events(q : str = Query(default = "", min_length = 1)):
    needle = q.strip().lower()
    matches = []
    for record in store.events.values():
        haystack = " ".join([
            record.event_id,
            record.event_type,
            record.status,
            record.delivery_mode,
            str(record.payload)
        ]).lower()
        if needle in haystack:
            matches.append(record)
    return matches

@app.get("/events/routing-summary")
async def routing_summary():
    summary : Dict[str, Dict[str, int]] = {}
    for record in store.events.values():
        handler = str(record.payload.get("routed_to") or route_event(record.event_type))
        bucket = summary.setdefault(handler, {"total" : 0, "processed" : 0, "failed_dlq" : 0, "active" : 0})
        bucket["total"] += 1
        if record.status == "processed":
            bucket["processed"] += 1
        elif record.status == "failed_dlq":
            bucket["failed_dlq"] += 1
        else:
            bucket["active"] += 1
    return summary

@app.get("/events/export")
async def export_events(format : str = Query(default = "json", pattern = "^(json|jsonl)$"), status : Optional[str] = Query(default = None), event_type : Optional[str] = Query(default = None)):
    items = list(store.events.values())
    if status:
        items = [r for r in items if r.status == status]
    if event_type:
        items = [r for r in items if r.event_type == event_type]
    serialized = [r.model_dump() for r in items]
    if format == "jsonl":
        body = "\n".join(json.dumps(row) for row in serialized) + ("\n" if serialized else "")
        return Response(
            content = body,
            media_type = "application/x-ndjson; charset=utf-8",
            headers = {"Content-Disposition" : 'attachment; filename="events.jsonl"'}
        )
    return Response(
        content = json.dumps(serialized, indent = 2),
        media_type = "application/json; charset=utf-8",
        headers = {"Content-Disposition" : 'attachment; filename="events.json"'}
    )

@app.get("/events/{event_id}")
async def get_event(event_id : str):
    record = store.events.get(event_id)
    if not record:
        raise HTTPException(status_code = 404, detail = "Event not found")
    return record

@app.post("/admin/prune", dependencies = [Depends(require_admin_token)])
async def prune_old_events(body: Optional[PruneIn] = None):
    req = body or PruneIn()
    minutes = max(1, req.older_than_minutes)
    cutoff = datetime.now(timezone.utc) - timedelta(minutes = minutes)
    cutoff_iso = cutoff.isoformat()
    removed_ids = [
        event_id
        for event_id, record in store.events.items()
        if record.status in ("processed", "failed_dlq")
        and event_id not in store.in_flight_ids
        and record.created_at < cutoff_iso
    ]
    for event_id in removed_ids:
        store.events.pop(event_id, None)
        store.processed_ids.discard(event_id)
        store.dlq_ids.discard(event_id)
        discard_byok_secret(event_id)
        store.dlq[:] = [item for item in store.dlq if item.event_id != event_id]
    db_removed = db.delete_events_before(cutoff_iso)
    removed_count = max(len(removed_ids), db_removed)
    db.record_audit(
        action = "admin.prune",
        actor_mode = get_app_mode(),
        target_id = "events-retention",
        detail = f"older_than_minutes = {minutes} removed = {removed_count}"
    )
    return {"status" : "pruned", "removed_count" : removed_count, "cutoff" : cutoff_iso}

@app.delete("/events/{event_id}", dependencies = [Depends(require_admin_token)])
async def delete_event(event_id : str):
    record = store.events.get(event_id)
    if not record:
        raise HTTPException(status_code = 404, detail = "Event not found")
    if record.event_id in store.in_flight_ids:
        raise HTTPException(status_code = 409, detail = "Cannot delete an in flight event")
    store.events.pop(event_id, None)
    store.processed_ids.discard(event_id)
    store.dlq_ids.discard(event_id)
    discard_byok_secret(event_id)
    store.dlq[:] = [item for item in store.dlq if item.event_id != event_id]
    db.delete_event_row(event_id)
    db.record_audit(
        action = "event.delete",
        actor_mode = get_app_mode(),
        target_id = event_id,
        detail = f"previous_status = {record.status}"
    )
    return {"status" : "deleted", "event_id" : event_id}

@app.get("/dlq")
async def list_dlq():
    return get_dlq_items()

@app.post("/dlq/{event_id}/replay", dependencies = [Depends(require_admin_token)])
async def replay_dlq_event(event_id : str):
    ok = await replay_dlq(event_id)
    if not ok:
        raise HTTPException(status_code = 404, detail = "Event not found in DLQ")
    db.record_audit(
        action = "dlq.replay",
        actor_mode = get_app_mode(),
        target_id = event_id,
        detail = "requeued single DLQ item"
    )
    return {"status" : "requeued", "event_id" : event_id}

@app.post("/dlq/{event_id}/public-replay")
async def public_replay_dlq_event(event_id : str):
    if not allow_public_demo_ops():
        raise HTTPException(status_code = 403, detail = "Public demo operations are disabled")
    ok = await replay_dlq(event_id)
    if not ok:
        raise HTTPException(status_code = 404, detail = "Event not found in DLQ")
    db.record_audit(
        action = "dlq.public_replay",
        actor_mode = "public_sandbox",
        target_id = event_id,
        detail = "requeued single DLQ item"
    )
    return {"status" : "requeued", "event_id" : event_id}

@app.post("/dlq/replay-all", dependencies = [Depends(require_admin_token)])
async def replay_all_dlq_events():
    dlq_snapshot = list(get_dlq_items())
    replayed_ids = []
    for item in dlq_snapshot:
        if await replay_dlq(item.event_id):
            replayed_ids.append(item.event_id)
    db.record_audit(
        action = "dlq.replay_all",
        actor_mode = get_app_mode(),
        target_id = "dlq-batch",
        detail = f"replayed = {len(replayed_ids)}"
    )
    return {
        "status" : "requeued",
        "replayed_count" : len(replayed_ids),
        "event_ids" : replayed_ids
    }

@app.post("/dlq/public-replay-all")
async def public_replay_all_dlq_events():
    if not allow_public_demo_ops():
        raise HTTPException(status_code = 403, detail = "Public demo operations are disabled")
    dlq_snapshot = list(get_dlq_items())
    replayed_ids = []
    for item in dlq_snapshot:
        if await replay_dlq(item.event_id):
            replayed_ids.append(item.event_id)
    db.record_audit(
        action = "dlq.public_replay_all",
        actor_mode = "public_sandbox",
        target_id = "dlq-batch",
        detail = f"replayed = {len(replayed_ids)}"
    )
    return {
        "status" : "requeued",
        "replayed_count" : len(replayed_ids),
        "event_ids" : replayed_ids
    }

@app.delete("/dlq", dependencies = [Depends(require_admin_token)])
async def purge_dlq():
    removed = clear_dlq()
    db.record_audit(
        action = "dlq.purge",
        actor_mode = get_app_mode(),
        target_id = "dlq-batch",
        detail = f"removed_count = {removed}",
    )
    return {"status" : "cleared", "removed_count" : removed}

@app.get("/audit", dependencies = [Depends(require_admin_token)])
async def list_audit(limit : int = Query(default = 50, ge = 1, le = 500)):
    return db.list_audit_rows(limit = limit)

@app.get("/metrics")
async def get_metrics():
    records = list(store.events.values())
    processed = sum(1 for r in records if r.status == "processed")
    failed_dlq = sum(1 for r in records if r.status == "failed_dlq")
    retrying = sum(1 for r in records if r.status == "retrying")
    queued = sum(1 for r in records if r.status == "queued")
    avg_attempts = (
        round(sum(r.attempts for r in records) / len(records), 2)
        if records
        else 0.0
    )
    return {
        "total_events" : len(records),
        "processed" : processed,
        "retrying" : retrying,
        "queued" : queued,
        "failed_dlq" : failed_dlq,
        "dlq_size" : len(store.dlq),
        "in_flight" : len(store.in_flight_ids),
        "unique_processed_ids" : len(store.processed_ids),
        "avg_attempts" : avg_attempts
    }

@app.get("/metrics/prometheus")
async def get_prometheus_metrics():
    records = list(store.events.values())
    processed = sum(1 for r in records if r.status == "processed")
    failed_dlq = sum(1 for r in records if r.status == "failed_dlq")
    retrying = sum(1 for r in records if r.status == "retrying")
    queued = sum(1 for r in records if r.status == "queued")
    sim_count = sum(1 for r in records if r.delivery_mode == "simulated")
    ext_count = sum(1 for r in records if r.delivery_mode == "external")
    fallback_count = sum(1 for r in records if r.delivery_mode == "simulated_fallback")
    lines = [
        "# HELP event_processor_events_total Total events tracked by status",
        "# TYPE event_processor_events_total gauge",
        f'event_processor_events_total{{status="processed"}} {processed}',
        f'event_processor_events_total{{status="retrying"}} {retrying}',
        f'event_processor_events_total{{status="queued"}} {queued}',
        f'event_processor_events_total{{status="failed_dlq"}} {failed_dlq}',
        "# HELP event_processor_dlq_size Current Dead Letter Queue depth",
        "# TYPE event_processor_dlq_size gauge",
        f"event_processor_dlq_size {len(store.dlq)}",
        "# HELP event_processor_in_flight Current in-flight event count",
        "# TYPE event_processor_in_flight gauge",
        f"event_processor_in_flight {len(store.in_flight_ids)}",
        "# HELP event_processor_delivery_mode_total Events grouped by delivery mode",
        "# TYPE event_processor_delivery_mode_total gauge",
        f'event_processor_delivery_mode_total{{mode="simulated"}} {sim_count}',
        f'event_processor_delivery_mode_total{{mode="external"}} {ext_count}',
        f'event_processor_delivery_mode_total{{mode="simulated_fallback"}} {fallback_count}',
        "# HELP http_requests_total Total HTTP requests handled by FastAPI",
        "# TYPE http_requests_total counter",
        f"http_requests_total {REQUEST_COUNT}",
        "# HELP http_request_errors_total Total 5xx or unhandled HTTP requests",
        "# TYPE http_request_errors_total counter",
        f"http_request_errors_total {REQUEST_ERRORS}",
        "# HELP http_request_duration_seconds_sum Cumulative HTTP request duration",
        "# TYPE http_request_duration_seconds_sum counter",
        f"http_request_duration_seconds_sum {REQUEST_DURATION_SUM_SEC:.6f}",
    ]
    return Response(
        content = "\n".join(lines) + "\n",
        media_type = "text/plain; version=0.0.4; charset=utf-8",
    )