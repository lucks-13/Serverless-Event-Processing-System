from typing import Dict, List, Set
from models import EventRecord

processed_ids : Set[str] = set()
in_flight_ids : Set[str] = set()
dlq_ids : Set[str] = set()
events : Dict[str, EventRecord] = {}
dlq : List[EventRecord] = []

def is_duplicate(event_id : str) -> bool:
    return event_id in processed_ids or event_id in in_flight_ids or event_id in dlq_ids