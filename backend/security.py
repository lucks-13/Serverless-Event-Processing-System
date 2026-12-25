import ipaddress
import socket
from typing import Optional
from urllib.parse import urlparse
from fastapi import Header, HTTPException
from config import allow_private_targets, get_admin_token, get_app_mode

def require_admin_token(x_admin_token : Optional[str] = Header(default = None)) -> None:
    if get_app_mode() != "internal":
        return
    expected = get_admin_token()
    if not expected:
        raise HTTPException(
            status_code = 503,
            detail = "ADMIN_TOKEN must be configured in internal mode"
        )
    if x_admin_token != expected:
        raise HTTPException(
            status_code = 401,
            detail = "Invalid or missing X-Admin-Token"
        )


def validate_target_url(target_url : Optional[str]) -> Optional[str]:
    if not target_url:
        return None
    parsed = urlparse(target_url.strip())
    if parsed.scheme not in ("http", "https") or not parsed.hostname:
        raise ValueError("target_url must use http or https with a valid host")
    if allow_private_targets():
        return target_url.strip()
    host = parsed.hostname.lower()
    if host in ("localhost", "metadata.google.internal"):
        raise ValueError("Blocked internal / metadata target_url in internal mode")
    try:
        infos = socket.getaddrinfo(host, None)
    except socket.gaierror as exc:
        raise ValueError(f"Unable to resolve target_url host : {exc}") from exc
    for info in infos:
        ip_str = info[4][0]
        ip_obj = ipaddress.ip_address(ip_str)
        if (
            ip_obj.is_private
            or ip_obj.is_loopback
            or ip_obj.is_link_local
            or ip_obj.is_reserved
            or ip_obj.is_multicast
        ):
            raise ValueError("Blocked private / loopback IP target_url in internal mode")
    return target_url.strip()