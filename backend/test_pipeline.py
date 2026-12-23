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
        async with AsyncClient(transport = transport, base_url = "http://test")