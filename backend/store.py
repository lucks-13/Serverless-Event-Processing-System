from typing import Dict, List, Set

from models import EventRecord

processed_ids: Set[str] = set()
events: Dict[str, EventRecord] = {}
dlq: List[EventRecord] = []

def 