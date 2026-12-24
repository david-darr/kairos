"""The address list a phone or another computer's Kairos is told (Cloudflare plan 4.4 and 6.2, unit U8).

`GET /api/phone/session` and `POST /api/phone/pair/start` carry `addresses`: every way to reach this Kairos that is
up right now, best first. A client tries them in that order and keeps the list for when it is offline.

    {"kind": "cloudflare" | "tailscale" | "home", "url": "https://...", ...}

- cloudflare: the Kairos address (`<name>.kairos-agents.com`), only while it is on and cloudflared is connected
  (core/remote_address.py live_url).
- tailscale: the tailnet listener (core/remote_access.py), only while it is running.
- home: reserved for unit U9, the same-network shortcut. It will carry `fingerprint` (the SHA-256 of its own
  certificate, hex) beside `url`, and goes FIRST in the list. Nothing builds it yet; clients ignore a kind they do
  not know.

Only addresses that are up are announced, so an empty list means "nothing reaches this Kairos from outside".
`identity` is this install's stable key (the same one GET /api/phone/identity proves with): a client that pinned it
checks any address it has not used before, before sending a credential there.
"""
from __future__ import annotations

import logging
from typing import Optional

logger = logging.getLogger(__name__)

KINDS = ("home", "cloudflare", "tailscale")   # preference order


def _home() -> Optional[dict]:
    """U9 fills this in: {"kind": "home", "url": "https://<lan address>:<port>", "fingerprint": "<sha256 hex>"}."""
    return None


def _cloudflare() -> Optional[dict]:
    from core import remote_address
    url = remote_address.live_url()
    return {"kind": "cloudflare", "url": url} if url else None


def _tailscale() -> Optional[dict]:
    from core import remote_access
    url = remote_access.current_url()
    return {"kind": "tailscale", "url": url} if url else None


def addresses() -> list[dict]:
    found = []
    for build in (_home, _cloudflare, _tailscale):
        try:
            entry = build()
        except Exception:  # noqa: BLE001 - one broken source must not hide the others
            logger.warning("phone_addresses: %s failed", getattr(build, "__name__", build), exc_info=True)
            continue
        if entry:
            found.append(entry)
    return found


def identity() -> Optional[dict]:
    """{"install": <sha-256 of the public key, hex>, "public_key": <base64url>} or None when it can't be read."""
    from core import remote_address
    try:
        return remote_address.identity_public()
    except Exception:  # noqa: BLE001
        return None
