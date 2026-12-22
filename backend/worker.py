import asyncio
from typing import List

import store
from models import EventRecord

max_retries = 3
event_queue: asyncio.Queue[EventRecord] = asyncio.Queue()

async def enqueue_event(record: EventRecord) -> None:
    store.events[record.event_id] = record
    await event_queue.put(record)

async process_once(record: Eve)