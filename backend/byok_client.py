import asyncio
import json
import urllib.error
import urllib.request
from typing import Any, Dict, Optional,Tuple

def post_json_sync(
        url: str,
        body: Dict[str, Any],
        api_key: Optional[str],
        timeout_sec: float = 4.0,
) -> Tuple[bool, str]:
    headers = {
        "Content-Type": "application/json",
        "User-Agent": "EventProcessor-BYOK/1.0"
    }
    if api_key:
        headers["Authorization"] = f"Bearer {api_key}"
        headers["X-API-Key"] = api_key

    req = urllib.request.Request(
        url = url,
        data = json.dumps(body).encode("utf-8"),
        headers = headers,
        method = "POST"
    )
    try:
        with urllib.request.urlopen(req, timeout = timeout_sec) as resp:
            if 200 <= resp.status < 300:
                return True, f"external_{resp.status}"
            return False, f"external_http_{resp.status}"
    except urllib.error.HTTPError as exc:
        return False, f"external_http_{exc.code}"
    except Exception as exc:
        return False, f"external_error:{exc}"

async def deliver_event(
        target_url: Optional[str],
        api_key: Optional[str],
        event_
)