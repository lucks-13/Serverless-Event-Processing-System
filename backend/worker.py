import db
import store
import asyncio
from byok_client import deliver_event
from config import get_max_retries, get_retry_base_delay
from models import EventRecord
from typing import Any, Dict, List, Optional

max_retries = 3
event_queue : asyncio.Queue[EventRecord] = asyncio.Queue()
byok_secrets : Dict[str, str] = {}

def route_event(event_type : str) -> str:
    prefix = event_type.split(".", 1)[0].lower()
    if prefix == "order":
        return "billing_handler"
    if prefix == "iot":
        return "telemetry_handler"
    return "default_handler"

def persist(record : EventRecord) -> None:
    db.save_event_row(
        record.event_id,
        record.event_type,
        record.status,
        record.attempts,
        record.model_dump()
    )

def discard_byok_secret(event_id : str) -> None:
    byok_secrets.pop(event_id, None)

async def enqueue_event(record : EventRecord, api_key : Optional[str] = None) -> None:
    if api_key:
        byok_secrets[record.event_id] = api_key
    store.events[record.event_id] = record
    store.in_flight_ids.add(record.event_id)
    persist(record)
    await event_queue.put(record)

async def process_once(record : EventRecord) -> None:
    secret = byok_secrets.get(record.event_id)
    mode, fallback_reason = await deliver_event(
        target_url = record.target_url,
        api_key = secret,
        event_payload = {
            "event_id" : record.event_id,
            "event_type" : record.event_type,
            "payload" : record.payload,
        },
        simulate_failure = record.simulate_failure,
    )
    record.delivery_mode = mode
    if fallback_reason:
        record.error_message = f"Fallback used : {fallback_reason}"

async def worker_loop() -> None:
    retries = get_max_retries()
    base_delay = get_retry_base_delay()
    while True:
        record = await event_queue.get()
        try:
            for attempt in range(1, retries + 1):
                record.attempts = attempt
                try:
                    await process_once(record)
                    record.status = "processed"
                    if record.delivery_mode == "external":
                        record.error_message = None
                    store.processed_ids.add(record.event_id)
                    store.in_flight_ids.discard(record.event_id)
                    store.dlq_ids.discard(record.event_id)
                    discard_byok_secret(record.event_id)
                    persist(record)
                    break
                except Exception as exc:
                    record.error_message = str(exc)
                    if attempt < retries:
                        record.status = "retrying"
                        persist(record)
                        await asyncio.sleep(base_delay * attempt)
                    else:
                        record.status = "failed_dlq"
                        store.in_flight_ids.discard(record.event_id)
                        store.dlq_ids.add(record.event_id)
                        discard_byok_secret(record.event_id)
                        store.dlq.append(record)
                        persist(record)
        finally:
            event_queue.task_done()

async def replay_dlq(event_id : str) -> bool:
    for idx, item in enumerate(store.dlq):
        if item.event_id == event_id:
            record = store.dlq.pop(idx)
            record.simulate_failure = False
            record.status = "queued"
            record.attempts = 0
            record.error_message = None
            store.dlq_ids.discard(event_id)
            store.in_flight_ids.add(record.event_id)
            persist(record)
            await event_queue.put(record)
            return True
    return False

async def requeue_event(event_id : str, payload_override : Optional[Dict[str, Any]] = None, target_url : Optional[str] = None, api_key : Optional[str] = None, simulate_failure : bool = False) -> Optional[EventRecord]:
    existing = store.events.get(event_id)
    if not existing:
        return None
    store.processed_ids.discard(event_id)
    store.dlq_ids.discard(event_id)
    store.dlq[:] = [item for item in store.dlq if item.event_id != event_id]
    next_payload = (
        {**payload_override, "routed_to" : route_event(existing.event_type)}
        if payload_override is not None
        else {**existing.payload, "routed_to" : route_event(existing.event_type)}
    )
    existing.payload = next_payload
    existing.simulate_failure = simulate_failure
    if target_url is not None:
        existing.target_url = target_url
    if api_key:
        byok_secrets[event_id] = api_key
        existing.has_byok = True
    existing.status = "queued"
    existing.attempts = 0
    existing.error_message = None
    existing.delivery_mode = "simulated"
    store.in_flight_ids.add(event_id)
    persist(existing)
    await event_queue.put(existing)
    return existing

def get_dlq_items() -> List[EventRecord]:
    return store.dlq

def clear_dlq() -> int:
    count = len(store.dlq)
    for item in store.dlq:
        store.in_flight_ids.discard(item.event_id)
        store.dlq_ids.discard(item.event_id)
        store.events.pop(item.event_id, None)
        discard_byok_secret(item.event_id)
        db.delete_event_row(item.event_id)
    store.dlq.clear()
    return count