"""A delivery self-test for phone alerts (2.4.0 field runs, field report item 4; host feature `alert_self_test`).

The owner presses "Send a test alert" in Settings > Reach me. One test message goes through the same road a real
alert takes (services/reach_me.py deliver, as Kip, through the owner's own order), and the answer says which way took
it and whether that way reaches a phone. With no phone paired and no phone way set up, the status line says so in
plain words instead of reporting a success that reached nobody. Nothing is sent twice, and the text carries no
account detail. Never run by a bot or on a schedule: only the signed-in owner's own press (the route).
"""
from __future__ import annotations

import logging
import time
from typing import Optional

from core import accounts

logger = logging.getLogger(__name__)

TEST_TEXT = "Kairos test alert: if you can read this on your phone, alerts reach you."
# Ways that put the message on a phone itself. "app" does only while a phone has Kairos notifications on.
PHONE_WAYS = ("telegram", "whatsapp", "imessage", "signal", "sms", "discord")
_LAST: dict[str, float] = {}
MIN_GAP = 20.0   # seconds between two tests, so a held key cannot spam the phone


def enabled() -> bool:
    from core import host_features
    return host_features.enabled("alert_self_test")


def _owner(account: str) -> str:
    from core import reach_me as settings
    return settings.owner_of(account)


def phone_status(account: Optional[str] = None) -> dict:
    """Is there any phone to reach? {paired, push_devices, ways, ready, line}."""
    from core import mobile_activity, phone_devices
    from services import reach_me
    account = account or accounts.effective_account()
    owner = _owner(account)
    try:
        paired = [d for d in phone_devices.devices_for(owner) if d.get("kind") == "phone"]
    except Exception:  # noqa: BLE001
        paired = []
    try:
        push = [d for d in mobile_activity.devices(owner) if (d.get("preferences") or {}).get("bot_results", True)]
    except Exception:  # noqa: BLE001
        push = []
    ways = [row["label"] for row in reach_me.message_status(account) if row["id"] in PHONE_WAYS and row["ready"]]
    ready = bool(paired or push or ways)
    if ready:
        parts = []
        if paired:
            parts.append(f"{len(paired)} phone{'s' if len(paired) != 1 else ''} paired")
        if push:
            parts.append(f"notifications on {len(push)} device{'s' if len(push) != 1 else ''}")
        if ways:
            parts.append("also " + ", ".join(ways))
        line = "Ready: " + "; ".join(parts) + "."
    else:
        line = ("No phone is paired and no messaging way to a phone is set up, so alerts reach only this computer. "
                "Pair the iPhone app in Settings > Remote access, or set up Telegram, WhatsApp or a text way in "
                "Settings > Connectors > Messaging.")
    return {"paired": len(paired), "push_devices": len(push), "ways": ways, "ready": ready, "line": line}


async def send_test(account: Optional[str] = None) -> dict:
    """Send one test through the owner's order and say what reached the phone. {ok, reached_phone, channel, label,
    line, status, tried}."""
    from core import reach_me as settings
    from services import front_desk, reach_me
    account = account or accounts.effective_account()
    status = phone_status(account)
    now = time.time()
    if now - _LAST.get(account, 0) < MIN_GAP:
        return {"ok": False, "reached_phone": False, "channel": None, "label": "", "tried": [], "status": status,
                "line": "A test went a moment ago. Wait a few seconds and send another."}
    _LAST[account] = now
    if not status["ready"]:
        return {"ok": False, "reached_phone": False, "channel": None, "label": "", "tried": [], "status": status,
                "line": status["line"]}
    with accounts.as_account(account):
        bot_id = front_desk.bot_id()
        if not bot_id:
            return {"ok": False, "reached_phone": False, "channel": None, "label": "", "tried": [], "status": status,
                    "line": "Kip is not set up on this account, so there is nobody to send the test. " + status["line"]}
        from core.email_send import Unconfirmed
        try:
            result = await reach_me.deliver(account, bot_id, TEST_TEXT)
        except reach_me.ReachRefused as problem:
            return {"ok": False, "reached_phone": False, "channel": None, "label": "", "tried": [], "status": status,
                    "line": f"Not sent: {problem}"}
        except Unconfirmed as problem:
            return {"ok": False, "reached_phone": False, "channel": None, "label": "", "tried": [], "status": status,
                    "line": f"Look at your phone: {problem}"}
    channel = result.get("channel")
    label = settings.MESSAGE_LABELS.get(channel, channel or "") if channel else ""
    tried = result.get("tried") or []
    if not result.get("ok") or not channel:
        why = "; ".join(f"{settings.MESSAGE_LABELS.get(t['channel'], t['channel'])}: {t['reason']}" for t in tried)
        return {"ok": False, "reached_phone": False, "channel": None, "label": "", "tried": tried, "status": status,
                "line": "The test did not reach you. " + (why or "Nothing in your order took it.")}
    if channel == "app":
        # "In the app" is a phone only while a phone has Kairos notifications on; otherwise only this computer saw it.
        phone = bool(status["push_devices"] or status["paired"])
        line = (f"Sent through {label}: it is in the app feed, and a push went to your phone."
                if phone else f"Sent through {label}, but no phone has Kairos notifications on, so only this computer "
                              "has it.")
    else:
        phone = channel in PHONE_WAYS
        line = f"Sent through {label}. Check your phone."
    if tried:
        line += " Skipped first: " + "; ".join(
            f"{settings.MESSAGE_LABELS.get(t['channel'], t['channel'])} ({t['reason']})" for t in tried) + "."
    return {"ok": True, "reached_phone": phone, "channel": channel, "label": label, "line": line, "tried": tried,
            "status": status}
