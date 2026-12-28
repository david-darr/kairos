"""archive_chats: archive the person's own chats, from a chat (host features `chat_archive`, `chat_archive_from_chat`).

Below Full the tool only prepares: one card lists the chats, and nothing moves until the person presses Archive on it.
At Full (a chat on Full access, or Kip at Full) it goes ahead through the one gate and shows a finished card with Undo: an
archive changes nothing inside a chat and is always reversible. The owner comes from the conversation, never from an
argument. Starred chats and the chat asking are left out unless they are named.
"""
import logging
import time
import uuid

from core.tool_registry import WRITE, _object, _str, register

logger = logging.getLogger(__name__)

NAMES = frozenset({"archive_chats"})
DAY = 86400


def hidden_names(bot_id=None) -> frozenset:
    """Listed only while its features are on, and only for Kairos's own chats and Kip."""
    from services import chat_archive_batches, kip_full_access
    if not chat_archive_batches.enabled() or (bot_id and not kip_full_access.is_kip(bot_id)):
        return NAMES
    return frozenset()


def _find(items: list[dict], ref: str, name: str) -> list[dict]:
    wanted = ref.strip()
    return [i for i in items if i["id"] == wanted] or \
        [i for i in items if str(i.get(name) or "").strip().casefold() == wanted.casefold()]


async def _at_full(ctx, here: dict, args: dict) -> bool:
    """Whether this call may go ahead without the card. A bot's own level was judged by the gate before this handler; a
    chat on Auto asks the same gate here. A turn that read outside text shows the card there; a bot or Kip at Full goes ahead, with Undo."""
    if ctx.agent_id:
        from core import bot_policy, full_autonomy
        return (full_autonomy.on_for(ctx.agent_id, ctx.session_id)
                or bot_policy.effective_policy(ctx.agent_id, ctx.session_id).mode == "full")
    from core import session_manager_store
    tainted = bool(getattr(getattr(ctx, "turn_taint", None), "tainted", False)) or bool(session_manager_store.turn_mark(here))
    if not ctx.is_admin or here.get("permission_mode") != "auto" or tainted:
        return False
    from core import permissions
    decision = await permissions.decide(surface=ctx.permission_surface, tool="archive_chats", arguments=args,
                                        title="Archive chats", is_admin=ctx.is_admin)
    return decision.behavior == "allow"


@register(
    "archive_chats",
    "Archive the person's own chats when they ask. Archived chats leave the lists but nothing is deleted: they stay "
    "searchable, their schedules keep running, and they come back when the person writes in them. Name chats by exact "
    "title or id ('this' is the current chat), or choose them with quiet_days and/or project. Up to 100 at once; starred "
    "chats and this chat are left out unless named. With Full access it is done at once with Undo; otherwise the person checks one card first. "
    "It never deletes.",
    _object({"chats": {"type": "array", "maxItems": 100, "items": _str("A chat's exact title or id, or 'this'")},
             "quiet_days": {"type": "integer", "minimum": 1, "maximum": 3650,
                            "description": "Every chat with no activity for this many days"},
             "project": _str("Only chats in this project (its name or id)"),
             "reason": _str("Why these chats, in a few plain words, such as: Not opened since October")}, ("reason",)),
    effect=WRITE,
)
async def _archive_chats(args, ctx):
    from core import projects
    from core.session_manager import session_manager
    from services import chat_archive_batches as batches, kip_full_access
    if not batches.enabled():
        return "Unknown tool."
    here = session_manager.get_session(ctx.session_id) if ctx.session_id else None
    kip = kip_full_access.is_kip(ctx.agent_id) if ctx.agent_id else False
    if here is None or ctx.helper or ctx.task_id or ((ctx.agent_id or here.get("agent_id")) and not kip):
        return "Not archived: chats are archived from one of the person's own chats, or by Kip."
    from core.auth import SINGLE_USER
    owner = here.get("owner_user") or getattr(ctx, "owner_user", None) or SINGLE_USER
    refs, days, wanted = args.get("chats") or [], args.get("quiet_days"), args.get("project")
    if not isinstance(refs, list) or len(refs) > batches.MAX_ITEMS or not all(isinstance(r, str) and r.strip() for r in refs):
        return f"Not archived: chats is a list of up to {batches.MAX_ITEMS} titles or ids."
    if days is not None and (type(days) is not int or days < 1):
        return "Not archived: quiet_days is a whole number of days."
    if not refs and days is None and not (isinstance(wanted, str) and wanted.strip()):
        return "Not archived: say which chats: chats, quiet_days or project."
    target = None
    if isinstance(wanted, str) and wanted.strip():
        found = _find(projects.list_projects(), wanted, "name")
        if len(found) != 1:
            return f"Not archived: {'more than one project is' if found else 'no project is'} called {wanted!r}."
        target = found[0]["id"]
    mine = [c for c in session_manager.list_sessions(owner_user=None if owner == SINGLE_USER else owner)
            if not c.get("is_forge") and (target is None or c.get("project_id") == target)]
    notes, chosen = [], []
    if refs:
        for ref in refs:
            found = [c for c in mine if c["id"] == ctx.session_id] if ref.strip().casefold() == "this" else _find(mine, ref, "title")
            if len(found) == 1:
                chosen.append(found[0])
            else:
                notes.append(f"- {ref}: " + ("several chats have that title; use an id: " + ", ".join(c["id"] for c in found[:5])
                                             if found else "no chat in the lists has that title"))
    else:
        chosen = [c for c in mine if c["id"] != ctx.session_id and not c.get("starred")]
    if days is not None:
        cutoff = time.time() - days * DAY
        chosen = [c for c in chosen if (c.get("updated_at") or 0) < cutoff]
    chosen = list({c["id"]: c for c in chosen}.values())
    ids = {c["id"] for c in chosen}
    chosen = [c for c in chosen if c.get("parent_id") not in ids]      # a nested chat goes with the chat above it
    if not chosen:
        return "Nothing to archive: no chat matches." + ("\n" + "\n".join(notes) if notes else "")
    chosen.sort(key=lambda c: c.get("updated_at") or 0)
    left = max(0, len(chosen) - batches.MAX_ITEMS)
    batch = batches.make(chosen, session_id=ctx.session_id, owner=owner, reason=args.get("reason") or "", left=left,
                         by="Kip" if kip else "Kairos")
    count = len(batch["items"])
    done = None
    if await _at_full(ctx, here, args):
        done = batches.apply_at_full(batch)
    try:
        session_manager.append_message(
            ctx.session_id, "assistant", f"Archived {done['done']} chats." if done else f"Proposed archiving {count} chats.",
            extra={"type": "chat_archive", "id": uuid.uuid4().hex[:12], "chat_archive": batches.card_of(batch)})
    except Exception:
        logger.exception("the archive card could not be added to %s", ctx.session_id)
    more = f" {left} more match; offer to do those next." if left else ""
    tail = ("\nNot found:\n" + "\n".join(notes)) if notes else ""
    if done:
        waits = f" {done['waiting']} goes when its reply ends." if done["waiting"] else ""
        return f"Archived {done['done']} of {done['asked']} chats. The card in this conversation has Undo.{waits}{more}{tail}"
    return (f"Prepared one card with {count} chats. NOTHING is archived yet: the person checks the list and presses Archive "
            f"on the card. Say so in one sentence.{more}{tail}")
