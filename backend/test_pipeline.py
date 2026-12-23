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
async def test_ingest_du