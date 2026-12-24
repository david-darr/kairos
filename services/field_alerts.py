"""Tell a run's owner something needs them, on their phone too (2.4.0, a user's field report).

Unattended work used to fail quietly: a parked approval, an expired card, a lost connector, a sign-in about to run
out. This sends one short alert to the owner through Reach me (services/reach_me.py message_me: their order, daily
limit, quiet hours and STOP all apply), sent as their Kip, and once per key, so a routine that keeps failing the same
way does not repeat itself. The Kairos events feed gets the same line on the desktop.

The owner's account is the one the work runs as (core/accounts.py), never a model argument. Nothing here asks a
model. With no Kip, or Reach me refusing, the alert is recorded and not retried.
"""
from __future__ import annotations

import asyncio
import hashlib
import logging
import threading
import time
from typing import Optional

from core.atomic_io import read_json, write_json_atomic

logger = logging.getLogger(__name__)

KEEP = 500          # alert keys remembered per account
TEXT_CHARS = 600
_LOCK = threading.Lock()


def _file() -> str:
    from core import accounts
    return accounts.path("field_alerts.json")


def sent(key: str) -> bool:
    return any(row.get("key") == key for row in read_json(_file(), []) if isinstance(row, dict))


def history() -> list[dict]:
    """The account's alerts, newest last (key, text, at, outcome)."""
    return [row for row in read_json(_file(), []) if isinstance(row, dict)]


def _claim(key: str, text: str) -> bool:
    with _LOCK:
        rows = history()
        if any(row.get("key") == key for row in rows):
            return False
        rows.append({"key": key, "text": text[:TEXT_CHARS], "at": time.time(), "outcome": "queued"})
        write_json_atomic(_file(), rows[-KEEP:])
        return True


def _settle(key: str, outcome: str) -> None:
    with _LOCK:
        rows = history()
        for row in rows:
            if row.get("key") == key:
                row["outcome"] = outcome[:240]
        write_json_atomic(_file(), rows[-KEEP:])


def _kip_id() -> Optional[str]:
    try:
        from services import front_desk
        return front_desk.bot_id()
    except Exception:  # noqa: BLE001 - no Kip on this account: the desktop notice still shows
        return None


async def tell_owner(key: str, text: str, *, level: str = "warning") -> Optional[str]:
    """Send `text` to the current account's owner once for `key`. Returns Reach me's answer, or None when this key
    was already told."""
    text = " ".join(str(text or "").split())[:TEXT_CHARS]
    if not text or not _claim(key, text):
        return None
    try:
        from core import events
        events.emit("owner.alert", text, level=level)
    except Exception:  # noqa: BLE001
        logger.exception("could not show the alert on the desktop")
    bot_id = _kip_id()
    if not bot_id:
        _settle(key, "no Kip to send it")
        return "Shown in Kairos; no Kip on this account to send it to your phone."
    from core import accounts
    from services import reach_me
    ident = "field-alert-" + hashlib.sha256(key.encode()).hexdigest()[:24]
    try:
        result = await reach_me.message_me(accounts.effective_account(), bot_id, text, ident)
    except reach_me.ReachRefused as problem:
        result = f"Not sent: {problem}"
    except Exception:  # noqa: BLE001 - an alert never breaks the work that raised it
        logger.exception("could not send an owner alert")
        result = "Not sent: the alert failed."
    _settle(key, result)
    return result


def tell_owner_soon(key: str, text: str, *, level: str = "warning") -> None:
    """The same from code that is not async: scheduled on the running loop, or run now when there is none."""
    try:
        loop = asyncio.get_running_loop()
    except RuntimeError:
        loop = None
    if loop is not None:
        loop.create_task(tell_owner(key, text, level=level))
        return
    try:
        asyncio.run(tell_owner(key, text, level=level))
    except Exception:  # noqa: BLE001
        logger.exception("could not send an owner alert")
