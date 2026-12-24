"""Configured connectors (data/connectors.json). Secrets are stored
encrypted (core/secret_storage) and never returned by the API; the person
sees only whether each one is set."""
import logging
import os
import time
import uuid
from typing import Optional

from core.atomic_io import read_json, write_json_atomic
from core.constants import DATA_DIR
from core.secret_storage import decrypt_for, encrypt_for

logger = logging.getLogger(__name__)

CONNECTORS_FILE = os.path.join(DATA_DIR, "connectors.json")


def _load() -> dict:
    data = read_json(CONNECTORS_FILE, {})
    # Whether its chats may hold other people's messages: noted once for each connector from before guests had their own.
    older = [record for record in data.values() if "was_open" not in record]
    for record in older:
        record["was_open"] = bool(record.get("open"))
    if older:
        try:
            _save(data)
        except OSError:   # a busy file: noted again at the next read, and never a reason not to start
            logger.warning("connectors: could not save the file; trying again at the next read")
    return data


def _save(data: dict) -> None:
    write_json_atomic(CONNECTORS_FILE, data)


def list_records() -> list[dict]:
    return sorted(_load().values(), key=lambda r: r["created_at"])


def get_record(connector_id: str) -> Optional[dict]:
    return _load().get(connector_id)


def secrets_of(record: dict) -> dict:
    account = account_of(record)
    return {key: decrypt_for(account, value) for key, value in (record.get("secrets") or {}).items() if value}


def public(record: dict, fields: tuple) -> dict:
    """What the API shows: everything but secret values."""
    secret_keys = {f.key for f in fields if f.secret}
    shown = {k: v for k, v in record.items() if k != "secrets"}
    shown["secrets_set"] = {key: bool((record.get("secrets") or {}).get(key)) for key in secret_keys}
    return shown


def _split(values: dict, fields: tuple) -> tuple[dict, dict]:
    settings, secrets = {}, {}
    known = {f.key: f for f in fields}
    for key, value in values.items():
        if key not in known:
            raise ValueError(f"unknown setting: {key}")
        text = "" if value is None else str(value).strip()
        if known[key].host and text and "." not in text.strip("."):
            raise ValueError(f"{known[key].label}: give the whole name, such as {known[key].placeholder}")
        (secrets if known[key].secret else settings)[key] = text
    return settings, secrets


def account_of(record: dict) -> str:
    """The account a connector answers as (Multi-Account group 6). One made before accounts had folders is the
    first admin's. The listeners themselves stay one per connector for the whole install (core/connectors/hub.py)."""
    from core import accounts
    return record.get("account") or accounts.local_account()


def mine(record: dict) -> bool:
    from core import accounts
    try:
        return account_of(record) == accounts.effective_account()
    except accounts.NoAccount:
        return False


def create(kind: str, name: str, values: dict, fields: tuple, allowed_senders: list, open_to_anyone: bool,
           model_endpoint_id: Optional[str]) -> dict:
    name = " ".join((name or "").split())
    if not name:
        raise ValueError("give the connector a name")
    settings, secrets = _split(values, fields)
    missing = [f.label for f in fields if f.required and not (settings.get(f.key) or secrets.get(f.key))]
    if missing:
        raise ValueError(f"missing: {', '.join(missing)}")
    account = _current_account()
    record = {
        "id": uuid.uuid4().hex[:10], "kind": kind, "name": name, "enabled": True,
        "settings": settings, "secrets": {k: encrypt_for(account, v) for k, v in secrets.items() if v},
        "allowed_senders": _senders(allowed_senders), "open": bool(open_to_anyone),
        "model_endpoint_id": model_endpoint_id or None, "created_at": time.time(),
        "account": account, "was_open": False,
    }
    data = _load()
    data[record["id"]] = record
    _save(data)
    return record


def _current_account() -> str:
    from core import accounts
    return accounts.effective_account()


def update(connector_id: str, fields: tuple, *, name=None, values=None, allowed_senders=None,
           open_to_anyone=None, model_endpoint_id=..., enabled=None) -> dict:
    data = _load()
    record = data.get(connector_id)
    if record is None:
        raise KeyError(connector_id)
    if name is not None:
        if not " ".join(name.split()):
            raise ValueError("give the connector a name")
        record["name"] = " ".join(name.split())
    if values:
        settings, secrets = _split(values, fields)
        record["settings"].update(settings)
        for key, value in secrets.items():
            if value:  # an empty secret field means "keep the saved one"
                record["secrets"][key] = encrypt_for(account_of(record), value)
    if allowed_senders is not None:
        record["allowed_senders"] = _senders(allowed_senders)
    if open_to_anyone is not None:
        record["open"] = bool(open_to_anyone)
    if model_endpoint_id is not ...:
        record["model_endpoint_id"] = model_endpoint_id or None
    if enabled is not None:
        record["enabled"] = bool(enabled)
    _save(data)
    return record


def set_settled(connector_id: str, tasks: list) -> None:
    """The first start with guest chats has dealt with this connector, and found these tasks (core/channels/channel_made.py)."""
    data = _load()
    if connector_id in data:
        data[connector_id].update(settled_at=time.time(), settled_tasks=tasks)
        _save(data)


def delete(connector_id: str) -> None:
    data = _load()
    data.pop(connector_id, None)
    _save(data)


def _senders(values) -> list[str]:
    seen = []
    for value in values or []:
        value = str(value).strip()
        if value and value not in seen:
            seen.append(value)
    return seen
