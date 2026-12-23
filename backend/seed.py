from typing import List
from models import EventIn

def get_demo_events() -> List
from models import EventIn

def get_demo_events() -> List[EventIn]:
    return [
        EventIn(
            event_id = "demo-order-101",
            event_type = "order.created",
            payload = {"order_id": }
        )
    ]