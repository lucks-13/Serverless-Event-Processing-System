import asyncio
import json
import urllib.error
import urllib.request
from typing import Any, Dict, Optional,Tuple

def post_json_sync(
        url: str,
        body: Dict[str, ]
)