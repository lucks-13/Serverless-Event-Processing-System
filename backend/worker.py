import asyncio
from typing import Dict, List, Optional

import db
import store
from byok_client import deliver_event
from models import EventRecord

max_retries = 3
event_queue: asyncio.Queue[EventRecord] = asyncio.Queue()
byok_secrets: Dict[str, str] = {}

def route_event(event_type: str) -> str:
    prefix = event_type.split(".", 1)[0].lower()
    if prefix == "order":
        return "billing_handler"
    if prefix == "iot":
        return "telemetry_handler"
    return "default_handler"

def persist(record: EventRecord) -> None:
    db.save_event_row(
        record.event_id,
        record.event_type,
        record.status,
        record.attempts,
        record.model_dump(),
    )

async def enqueue_event(record: EventRecord, api_key: Optional[str] = None) -> None:
    if api_key:
        byok_secrets[record.event_id] = api_key
    store.events[record.event_id] = record
    store.in_flight_ids.add(record.event_id)
    persist(record)
    await event_queue.put(record)

async def process_once(record: EventRecord) -> None:
    secret = byok_secrets.get(record.event_id)
    mode, fallback_reason = await deliver_event(
        target_url = record.target_url,
        api_key = secret,
        event_payload = {
            "event_id": record.event_id,
            "event_type": record.event_type,
            "payload": record.payload
        },
        simulate_failure = record.simulate_failure,
    )
    record.delivery_mode = mode
    if fallback_reason:
        record.error_message = f"Fallback used: {fallback_reason}"

async def worker_loop() -> None:
    while True:
        record = await event_queue.get()
    try:
        for attempt in range(1, max_retries + 1):
            record.attempts = attempt
        try:
            await process_once(record)
            record.status = "processed"
            if record.delivery_mode == "external":
                record.error_message = None
            store.processed_ids.add(record.event_id)
            store.in_flight_ids.discard(record.event_id)
            byok_secrets.pop(record.event_id, None)
            persist(record)
            break
        except Exception as exc:
            record.error_message = str(exc)
            if attempt < max_retries:
                record.status = "retrying"
                persist(record)
                await asyncio.sleep(0.2 * attempt)
            else:
                record.status = "failed_dlq"
                store.in_flight_ids.discard(record.event_id)
                byok_secrets.pop(record.event_id, None)
                store.dlq.append(record)


    store.events[record.event_id] = record
    store.in_flight_ids.add(record.event_id)
    persist(record)
    await event_queue.put(record)

async def process_once(record: EventRecord) -> None:
    await asyncio.sleep(0.15)
    if record.simulate_failure:
        raise RuntimeError("Simulated downstream processor failure")

async def worker_loop() -> None:
    while True:
        record = await event_queue.get()
        try:
            for attempt in range(1, max_retries + 1):
                record.attempts = attempt
                try:
                    await process_once(record)
                    record.status = "processed"
                    record.error_message = None
                    store.processed_ids.add(record.event_id)
                    store.in_flight_ids.discard(record.event_id)
                    persist(record)
                    break
                except Exception as exc:
                    record.error_message = str(exc)
                    if attempt < max_retries:
                        record.status = "retrying"
                        persist(record)
                        await asyncio.sleep(0.2 * attempt)
                    else:
                        record.status = "failed_dlq"
                        store.in_flight_ids.discard(record.event_id)
                        store.dlq.append(record)
                        persist(record)
        finally:
            event_queue.task_done()

async def replay_dlq(event_id: str) -> bool:
    for idx, item in enumerate(store.dlq):
        if item.event_id == event_id:
            record = store.dlq.pop(idx)
            record.simulate_failure = False
            record.status = "queued"
            record.attempts = 0
            record.error_message = None
            store.in_flight_ids.add(record.event_id)
            persist(record)
            await event_queue.put(record)
            return True
    return False

def get_dlq_items() -> List[EventRecord]:
    return store.dlq

def clear_dlq() -> int:
    count = len(store.dlq)
    for item in store.dlq:
        store.in_flight_ids.discard(item.event_id)
    store.dlq.clear()
    return count
