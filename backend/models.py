from datetime import datetime, timezone
from typing import Any, Dict, Optional
from pydantic import BaseModel, Field

class EventIn(BaseModel):
    event_id: str
    event_type: str
    payload: Dict[str, Any] = Field(default_factory = dict)
    simulate_failure: bool = False

class EventRecord(BaseModel):
    event_id: str
    event_type: str
    payload: Dict[str, Any]
    status:  "queued"
    attempts: 