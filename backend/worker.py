import asyncio
from typing import List

import store
from models import EventRecord

max_retries = 3
event_queue: asyncio.Queue[EventRecord] = asyncio.Queue()

async def enqueue_event(record: EventRecord) -> None:
    store.events[record.event_id] = record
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
                    break
                except Exception as exc:
                    record.error_message = str(exc)
                    if attempt < max_retries:
                        record.status = "retrying"
                        await asyncio.sleep(0.2 * attempt)
                    else:
                        record.status = "failed_dlq"
                        store.dlq.append(record)
        finally:
            event_queue.task
