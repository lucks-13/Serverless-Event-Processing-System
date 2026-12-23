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
        "Conten"
    }