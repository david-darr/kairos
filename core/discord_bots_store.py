"""Multiple connected Discord bots (David's ask 2026-09-01: "you should be
able to see all the bots you have connected to") — the original design only
supported one bot via core/settings.py's single discord_bot_token_encrypted
key. JSON-backed list, same convention as core/model_endpoints.py. Each bot
gets its own token, optional allowed-user-id lock, and optional default
model endpoint (so messaging it doesn't hit chat_service's "no model added"
message — a session-per-channel has no model unless one is actually set).
"""
import logging
import os
import time
import uuid
from typing import Optional

from core.atomic_io import read_json, write_json_atomic
from core.constants import DATA_DIR
from core.secret_storage import decrypt_for, encrypt_for

logger = logging.getLogger(__name__)

BOTS_FILE = os.path.join(DATA_DIR, "discord_bots.json")


def _load() -> dict:
    """Self-healing one-time migration (same pattern as
    core/model_endpoints.py's num_ctx backfill): the original single-bot
    design stored its token under core/settings.py's
    discord_bot_token_encrypted key — a real bot David already had
    configured there before this file existed. Migrated in automatically on
    first load rather than silently dropped, and only once (the old keys
    are cleared right after so this doesn't re-run or duplicate).

    Also remaps any real conversation history under the old single shared
    "discord" channel-session key onto the new per-bot "discord:<bot_id>"
    key — found live, 2026-09-01: without this, a real prior conversation
    (including the exact one that prompted this whole fix — "hello?" /
    the "no model added" reply) would silently orphan behind the new
    scheme, and the next message would start a brand new, empty session
    instead of continuing it."""
    data = read_json(BOTS_FILE, {})
    if not data:
        from core import settings as settings_store
        legacy_token = settings_store.get_setting("discord_bot_token_encrypted")
        if legacy_token:
            bot_id = uuid.uuid4().hex[:12]
            data[bot_id] = {
                "id": bot_id,
                "name": "Discord Bot",
                "token_encrypted": legacy_token,
                "allowed_user_id": settings_store.get_setting("discord_allowed_user_id"),
                "model_endpoint_id": None,
            }
            write_json_atomic(BOTS_FILE, data)
            settings_store.update_settings(discord_bot_token_encrypted=None, discord_allowed_user_id=None)

            from core.atomic_io import read_json as _read_json, write_json_atomic as _write_json_atomic
            from core.constants import DATA_DIR as _DATA_DIR
            channel_sessions_file = os.path.join(_DATA_DIR, "channel_sessions.json")
            mapping = _read_json(channel_sessions_file, {})
            if "discord" in mapping:
                mapping[f"discord:{bot_id}"] = mapping.pop("discord")
                _write_json_atomic(channel_sessions_file, mapping)
    # Whether a bot's chat may hold other people's messages: noted once for each bot from before guests had chats of their own.
    older = [bot for bot in data.values() if "was_open" not in bot]
    for bot in older:
        bot["was_open"] = not bot.get("allowed_user_id") or any(c.get("mode") == "open" for c in bot.get("channels", []))
    if older:
        try:
            write_json_atomic(BOTS_FILE, data)
        except OSError:   # a busy file: noted again at the next read, and never a reason not to start
            logger.warning("discord bots: could not save the file; trying again at the next read")
    return data


CHANNEL_MODES = {"normal", "open", "silent"}


def account_of(bot: dict) -> str:
    """The account a Discord bot answers as (Multi-Account group 6: "channel bots answer as the account
    that set them up"). One made before accounts had folders is the first admin's, where it always ran.
    The gateways themselves stay one per bot for the whole install."""
    from core import accounts
    return bot.get("account") or accounts.local_account()


def mine(bot: dict) -> bool:
    """Whether a bot belongs to the account this work runs as."""
    from core import accounts
    try:
        return account_of(bot) == accounts.effective_account()
    except accounts.NoAccount:
        return False


def _masked(bot: dict) -> dict:
    return {
        "id": bot["id"],
        "name": bot["name"],
        "allowed_user_id": bot.get("allowed_user_id"),
        "model_endpoint_id": bot.get("model_endpoint_id"),
        "has_token": bool(bot.get("token_encrypted")),
        "account": account_of(bot),
        # Per-Discord-channel overrides (David's ask 2026-09-10): "open"
        # answers anyone in that channel regardless of allowed_user_id;
        # "silent" never answers there at all, no matter who; anything not
        # listed here keeps today's default (DMs and any other channel are
        # gated by allowed_user_id, same as before this existed). Any entry
        # here — including a silent one — also becomes a selectable
        # scheduled-task delivery target (core/channels/registry.py), so one
        # entry can be both "never talks back" and "where the daily brief
        # gets posted."
        "channels": bot.get("channels", []),
        # The voice channel (in a server the bot is in) this bot may join to talk with its one allowed user. Off
        # (None) until set; see services/discord_voice.py.
        "voice_channel_id": bot.get("voice_channel_id"),
    }


def list_bots() -> list[dict]:
    return [_masked(b) for b in _load().values()]


def records() -> list[dict]:
    """The saved records themselves, for work inside Kairos: never for a reply to a screen."""
    return list(_load().values())


def get_bot(bot_id: str) -> Optional[dict]:
    return _load().get(bot_id)


def _user_id(value: Optional[str]) -> Optional[str]:
    """A name would match nobody, so the person would quietly stay a guest of their own bot."""
    cleaned = str(value or "").strip()
    if cleaned and not cleaned.isdigit():
        raise ValueError("A Discord user ID is digits only.")
    return cleaned or None


def create_bot(name: str, token: str, allowed_user_id: Optional[str] = None,
                model_endpoint_id: Optional[str] = None) -> dict:
    data = _load()
    bot_id = uuid.uuid4().hex[:12]
    from core import accounts
    account = accounts.effective_account()
    data[bot_id] = {
        "id": bot_id,
        "name": name,
        "account": account,
        "token_encrypted": encrypt_for(account, token),
        "allowed_user_id": _user_id(allowed_user_id),
        "model_endpoint_id": model_endpoint_id or None,
        "was_open": False,
    }
    write_json_atomic(BOTS_FILE, data)
    return _masked(data[bot_id])


def update_bot(bot_id: str, name: Optional[str] = None, token: Optional[str] = None,
                allowed_user_id: Optional[str] = None, model_endpoint_id: Optional[str] = None) -> dict:
    data = _load()
    bot = data.get(bot_id)
    if bot is None:
        raise KeyError(f"no such bot: {bot_id}")
    if name is not None:
        bot["name"] = name
    if token:
        bot["token_encrypted"] = encrypt_for(account_of(bot), token)
    if allowed_user_id is not None:
        if allowed_user_id != bot.get("allowed_user_id"):
            allowed_user_id = _user_id(allowed_user_id)
        bot["allowed_user_id"] = allowed_user_id or None
    if model_endpoint_id is not None:
        bot["model_endpoint_id"] = model_endpoint_id or None
    write_json_atomic(BOTS_FILE, data)
    return _masked(bot)


def set_settled(bot_id: str, tasks: list) -> None:
    """The first start with guest chats has dealt with this bot, and found these tasks (core/channels/channel_made.py)."""
    data = _load()
    if bot_id in data:
        data[bot_id].update(settled_at=time.time(), settled_tasks=tasks)
        write_json_atomic(BOTS_FILE, data)


def set_voice_channel(bot_id: str, channel_id: Optional[str]) -> dict:
    """Allow this bot to join one voice channel (its Discord ID, digits only), or turn voice off with an empty value."""
    cleaned = str(channel_id or "").strip()
    if cleaned and not cleaned.isdigit():
        raise ValueError("A Discord channel ID is digits only.")
    data = _load()
    bot = data.get(bot_id)
    if bot is None:
        raise KeyError(f"no such bot: {bot_id}")
    bot["voice_channel_id"] = cleaned or None
    write_json_atomic(BOTS_FILE, data)
    return _masked(bot)


def delete_bot(bot_id: str) -> None:
    data = _load()
    data.pop(bot_id, None)
    write_json_atomic(BOTS_FILE, data)


def add_channel(bot_id: str, discord_channel_id: str, label: str, mode: str) -> dict:
    if mode not in CHANNEL_MODES:
        raise ValueError(f"mode must be one of {sorted(CHANNEL_MODES)}, got {mode!r}")
    data = _load()
    bot = data.get(bot_id)
    if bot is None:
        raise KeyError(f"no such bot: {bot_id}")
    entry = {
        "id": uuid.uuid4().hex[:8],
        "discord_channel_id": discord_channel_id.strip(),
        "label": label.strip() or discord_channel_id.strip(),
        "mode": mode,
    }
    bot.setdefault("channels", []).append(entry)
    write_json_atomic(BOTS_FILE, data)
    return _masked(bot)


def update_channel(bot_id: str, entry_id: str, label: Optional[str] = None,
                    mode: Optional[str] = None) -> dict:
    if mode is not None and mode not in CHANNEL_MODES:
        raise ValueError(f"mode must be one of {sorted(CHANNEL_MODES)}, got {mode!r}")
    data = _load()
    bot = data.get(bot_id)
    if bot is None:
        raise KeyError(f"no such bot: {bot_id}")
    entry = next((c for c in bot.get("channels", []) if c["id"] == entry_id), None)
    if entry is None:
        raise KeyError(f"no such channel entry: {entry_id}")
    if label is not None:
        entry["label"] = label.strip() or entry["discord_channel_id"]
    if mode is not None:
        entry["mode"] = mode
    write_json_atomic(BOTS_FILE, data)
    return _masked(bot)


def remove_channel(bot_id: str, entry_id: str) -> dict:
    data = _load()
    bot = data.get(bot_id)
    if bot is None:
        raise KeyError(f"no such bot: {bot_id}")
    before = len(bot.get("channels", []))
    bot["channels"] = [c for c in bot.get("channels", []) if c["id"] != entry_id]
    if len(bot["channels"]) == before:
        raise KeyError(f"no such channel entry: {entry_id}")
    write_json_atomic(BOTS_FILE, data)
    return _masked(bot)


def resolve_token(bot_id: str) -> Optional[str]:
    bot = get_bot(bot_id)
    if bot is None or not bot.get("token_encrypted"):
        return None
    return decrypt_for(account_of(bot), bot["token_encrypted"])
