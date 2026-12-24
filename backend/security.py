import ipaddress
import socket
from typing import Optional
from urllib.parse import urlparse
from fastapi import Header, HTTPException
from config import allow_private_targets, get_admin_token, get_app_mode

def require_admin_token(x_admin_token: Optional[str] = Header(default = None)) -> None:
    if get_app_mode() != "internal":
        return
    excepted = get_admin_token()
    if not excepted:
        raise HTTPException(status_code = 503, detail = "ADMIN_TOKEN must be configured in internal mode")
    if x_admin_token != excepted:
        raise HTTPException(status_code = 401, detail = "Invalid or missing X-Admin-Token")

def validate_target_url(target_url: Optional[str]) -> Optional[str]:
    if not target_url:
        return None
    parsed = urlparse(target_url.strip())
    if 