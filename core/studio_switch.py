"""Switching the model on a video (2.4.0 audit gaps, host feature `studio_switch`, off).

Before the person changes the model that works on a video, `preview` says in plain words what the new model is sent and
what it never is. A provider's resume token (Codex's thread, Antigravity's conversation, Claude Code's session) belongs
to the connection and model that made it and is never reused by another: a chat that changes connection loses it
(core/session_manager.py always did), and with this feature on a change of model on the same connection does too. The new
model starts a fresh provider turn from the saved messages instead.
"""
from __future__ import annotations

from typing import Optional

FEATURE = "studio_switch"
TOKEN_KEYS = ("codex_thread_id", "antigravity_conversation_id", "claude_session_id")
SENDS = (
    "A short summary of this video: its shots, look and settings.",
    "The last plan you approved, if there is one.",
    "The rules that stay fixed: locked tracks, the cast and the style pack.",
    "What you changed since Kairos's last turn, in plain sentences.",
    "Your request, and the shot or stretch you selected.",
)
NEVER_SENDS = (
    "Earlier chats with another model: their transcripts stay where they are.",
    "Your source footage and uploaded files, unless you attach one.",
    "Sign-in details, keys and tokens.",
    "The other model's saved conversation: a provider's resume token is never reused by a different connection or model.",
)


def enabled() -> bool:
    from core import host_features
    return host_features.enabled(FEATURE)


def foreign_tokens(session: Optional[dict], endpoint_id: Optional[str], model_id: Optional[str]) -> list[str]:
    """The provider resume tokens a session holds that the connection and model about to run it must not reuse."""
    if not session:
        return []
    held = [k for k in TOKEN_KEYS if session.get(k)]
    if not held:
        return []
    same_endpoint = session.get("model_endpoint_id") == endpoint_id
    same_model = (session.get("model_override") or None) == (model_id or None)
    return [] if same_endpoint and same_model else held


def preview(video_id: str, endpoint_id: Optional[str] = None, model_id: Optional[str] = None) -> dict:
    """{sends, never_sends, connection, resume}: what a switch to this connection and model sends and never sends.
    LookupError when the connection is gone."""
    from core import task_models, video_store
    from core.session_manager import session_manager
    endpoint = task_models.require("text", endpoint_id, "Choose a model connection first.")
    label = (endpoint.get("name") or "your model connection") + (f" ({model_id})" if model_id else
                                                                 f" ({endpoint['model']})" if endpoint.get("model") else "")
    project = video_store.get(video_id)
    dropped = []
    for chat in project.get("chat_ids") or []:
        found = foreign_tokens(session_manager.get_session(chat), endpoint["id"], model_id)
        dropped += [k for k in found if k not in dropped]
    return {"sends": list(SENDS), "never_sends": list(NEVER_SENDS), "connection": label,
            "resume": {"reused": False, "dropped": [{"codex_thread_id": "Codex thread", "antigravity_conversation_id": "Antigravity conversation",
                                                     "claude_session_id": "Claude Code session"}[k] for k in dropped]}}
