from typing import List
from models import EventIn


def get_demo_events() -> List[EventIn]:
    return [
        EventIn(
            event_id="demo-order-101",
            event_type="order.created",
            payload={"order_id": "ORD-101", "amount": 129.0, "currency": "USD", "tier": "pro"},
        ),
        EventIn(
            event_id="demo-order-102",
            event_type="order.paid",
            payload={"order_id": "ORD-102", "amount": 49.0, "currency": "USD", "gateway": "stripe"},
        ),
        EventIn(
            event_id="demo-order-103",
            event_type="order.refunded",
            payload={"order_id": "ORD-088", "amount": 19.5, "reason": "duplicate_charge"},
        ),
        EventIn(
            event_id="demo-iot-201",
            event_type="iot.temperature",
            payload={"device_id": "sensor-blr-01", "celsius": 28.6, "zone": "rack-a"},
        ),
        EventIn(
            event_id="demo-iot-202",
            event_type="iot.temperature",
            payload={"device_id": "sensor-blr-02", "celsius": 34.2, "zone": "rack-b"},
        ),
        EventIn(
            event_id="demo-webhook-205",
            event_type="audit.export",
            payload={"report": "daily-ledger", "rows": 420},
            target_url="https://example.com/webhooks/events",
        ),
        EventIn(
            event_id="demo-dlq-303",
            event_type="iot.alert",
            payload={"device_id": "sensor-err-9", "code": "TIMEOUT", "severity": "high"},
            simulate_failure=True,
        ),
        EventIn(
            event_id="demo-dlq-304",
            event_type="order.chargeback",
            payload={"order_id": "ORD-054", "code": "DOWNSTREAM_503"},
            simulate_failure=True,
        ),
    ]