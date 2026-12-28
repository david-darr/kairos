"""Channel registry — Settings > Connections > Channels and connectors (David's ask 2026-08-31: rename
Discord's Settings section to "Channels" and make it a real place to add
secondary comms channels, not a Discord-only panel). Discord is the only
real channel today (core/channels/discord_channel.py); this registry exists
so a second channel later is one more entry, not a rewrite of Settings or
the task-delivery wiring below — not a fake multi-channel picker with
options that don't work.
"""
from core import discord_bots_store
from core.channels import discord_channel


def list_channels() -> list[dict]:
    """The current account's delivery targets (Multi-Account group 6): its own Discord bots and connectors."""
    bots = [b for b in discord_bots_store.list_bots() if discord_bots_store.mine(b)]
    channels = [
        {
            "id": "discord",
            "label": "Discord",
            "configured": len(bots) > 0,
        },
    ]
    # Named per-channel targets (David's ask 2026-09-10: always deliver to a
    # specific channel, not just DM the allowed user) — one selectable entry
    # per configured named channel, across every bot. "discord" above still
    # means "DM the allowed user" and keeps working for any task already
    # pointed at it.
    for bot in bots:
        for entry in bot.get("channels", []):
            channels.append({
                "id": f"discord:{bot['id']}:{entry['id']}",
                "label": f"Discord — #{entry['label']} ({bot['name']})",
                "configured": True,
            })
    # Other platforms (core/connectors): every enabled connector that has a
    # place for notifications.
    from core.connectors import KINDS, store as connector_store
    for record in connector_store.list_records():
        cls = KINDS.get(record["kind"])
        if not cls or not record.get("enabled") or not connector_store.mine(record):
            continue
        has_target = not cls.two_way or bool((record.get("settings") or {}).get(cls.target_field or ""))
        if has_target:
            channels.append({"id": f"conn:{record['id']}", "label": f"{cls.label} — {record['name']}", "configured": True})
    return channels


async def send_to_channel(channel_id: str, text: str) -> bool:
    """Best-effort proactive delivery (task output, David's ask 2026-08-31).
    Returns False rather than raising on any failure/unknown channel — a
    delivery miss shouldn't fail whatever produced the text. The one exception: email_send.Unconfirmed, a send that got no
    answer and may have arrived, so that nobody sends it again."""
    if channel_id == "discord":
        return await discord_channel.send_direct_message(text)
    if channel_id.startswith("reach:"):
        # A bot's message_me (services/reach_me.py): the account's Reach me order, with fallback, at send time.
        from services import reach_me
        return await reach_me.outbox_send(channel_id[len("reach:"):], text)
    if channel_id.startswith("conn:"):
        from core.connectors import hub
        return await hub.deliver(channel_id[len("conn:"):], text)
    if channel_id.startswith("discord:"):
        parts = channel_id.split(":", 2)
        if len(parts) == 3:
            _, bot_id, entry_id = parts
            return await discord_channel.send_to_named_channel(bot_id, entry_id, text)
    return False
