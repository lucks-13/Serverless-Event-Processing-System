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
    simulate_failure: bool = False
    status: str = "queued"
    attempts: int = 0
    error_message: Optional[str] = None
    created_at: str = Field(
        default_factory=lambda: datetime.now(timezone.utc).isoformat()
    )