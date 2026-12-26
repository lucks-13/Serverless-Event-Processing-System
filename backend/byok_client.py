import asyncio
import json
import urllib.error
import urllib.request
from typing import Any, Dict, Optional, Tuple
from urllib.parse import urljoin
from security import validate_target_url

class SafeRedirectHandler(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        resolved = urljoin(req.full_url, newurl)
        validate_target_url(resolved)
        return super().redirect_request(req, fp, code, msg, headers, resolved)

def post_json_sync(url: str, body: Dict[str, Any], api_key: Optional[str], timeout_sec: float = 4.0) -> Tuple[bool, str]:
    headers = {
        "Content-Type" : "application/json",
        "User-Agent" : "EventProcessor-BYOK/1.0",
    }
    if api_key:
        headers["Authorization"] = f"Bearer {api_key}"
        headers["X-API-Key"] = api_key
    req = urllib.request.Request(url = url, data = json.dumps(body).encode("utf-8"), headers = headers, method = "POST")
    opener = urllib.request.build_opener(SafeRedirectHandler())
    try:
        with opener.open(req, timeout = timeout_sec) as resp:
            if 200 <= resp.status < 300:
                return True, f"external_{resp.status}"
            return False, f"external_http_{resp.status}"
    except ValueError as exc:
        return False, f"blocked_redirect:{exc}"
    except urllib.error.HTTPError as exc:
        return False, f"external_http_{exc.code}"
    except Exception as exc:
        return False, f"external_error:{exc}"

async def deliver_event(target_url : Optional[str], api_key : Optional[str], event_payload : Dict[str, Any], simulate_failure : bool) -> Tuple[str, Optional[str]]:
    await asyncio.sleep(0.1)
    if simulate_failure:
        raise RuntimeError("Simulated downstream processor failure")
    if not target_url:
        return "simulated", None
    ok, detail = await asyncio.to_thread(post_json_sync, target_url, event_payload, api_key)
    if ok:
        return "external", None
    return "simulated_fallback", detail