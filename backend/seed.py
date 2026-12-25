from typing import List
from models import EventIn

def get_demo_events() -> List[EventIn]:
    return [
        EventIn(
            event_id = "demo-order-101",
            event_type = "order.created",
            payload = {"order_id" : "ORD-101", "amount" : 129.0, "currency" : "USD"}
        ),
        EventIn(
            event_id = "demo-iot-202",
            event_type = "iot.temperature",
            payload = {"device_id" : "sensor-blr-02", "celsius" : 31.4}
        ),
        EventIn(
            event_id = "demo-dlq-303",
            event_type = "iot.alert",
            payload = {"device_id" : "sensor-err-9", "code" : "TIMEOUT"},
            simulate_failure = True
        )
    ]