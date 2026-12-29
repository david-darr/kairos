"""file_chats: put the person's chats into one of their projects, or take them out, from a chat (2.4.0, host feature
`chat_filing_from_chat`).

The same change as the chat menu's Project choice (routes/session_routes.py set_session_project). Only plain chats of
the turn's own owner, up to MAX_CHATS at once; a bot's conversation never lives in a project. Nothing is deleted or
rewritten, and the reply says where each chat was, so it can be put back. After outside content the person is asked first. A chat that is answering is left alone, except
the one asking: it moves when its reply has ended, because a project is only read when a chat connects.
"""
import asyncio
import logging

from core.tool_registry import WRITE, _object, _str, register

logger = logging.getLogger(__name__)

FEATURE = "chat_filing_from_chat"
MAX_CHATS = 30
WAIT_SECONDS = 3600     # how long the asking chat's own move waits for its reply to end
_waiting: set = set()   # the tasks doing that, held so they are not collected


def enabled() -> bool:
    from core import host_features
    return host_features.enabled(FEATURE)


def kips(agent_id) -> bool:
    """Kip files the owner's chats too, in his own conversation, while he has full access (host feature `app_reach`)."""
    from services import app_reach, kip_full_access
    return bool(agent_id) and app_reach.enabled() and kip_full_access.enabled() and kip_full_access.is_kip(agent_id)


async def _move(session_id: str, project_id) -> None:
    from core.session_manager import session_manager
    from services import chat_service
    async with chat_service.session_operation(session_id):
        session_manager.set_project(session_id, project_id)
        await chat_service.close_session_brain(session_id)


async def _move_when_idle(session_id: str, project_id) -> None:
    from core.session_manager import session_manager
    from services import chat_service
    for _ in range(WAIT_SECONDS):
        await asyncio.sleep(1)
        if not chat_service.is_busy(session_id):
            try:
                return await _move(session_id, project_id)
            except Exception:  # noqa: BLE001 - a new turn may have started, or the chat was deleted
                if session_manager.get_session(session_id) is None:
                    return
    logger.warning("file_chats: %s never went idle, so it was not moved", session_id)


def _find(items: list[dict], ref: str, name: str) -> list[dict]:
    wanted = ref.strip()
    return [i for i in items if i["id"] == wanted] or \
        [i for i in items if str(i.get(name) or "").strip().casefold() == wanted.casefold()]


@register(
    "file_chats",
    "Move the person's chats into one of their projects, or out of any project, when they ask. Up to 30 chats at once, by "
    "exact title or id (search_sessions finds them); 'this' is the current chat. Several projects take one call each. It "
    "only changes where a chat is filed and which project instructions it follows. It cannot archive or delete a chat.",
    _object({"chats": {"type": "array", "minItems": 1, "maxItems": MAX_CHATS, "items": _str("A chat's exact title or id, or 'this'")},
             "project": _str("The project's name or id; an empty string takes the chats out of their project")},
            ("chats", "project")),
    effect=WRITE,
)
async def _file_chats(args, ctx):
    from core import projects
    from core.session_manager import session_manager
    from services import chat_service
    if not enabled():
        return "Unknown tool."
    here = session_manager.get_session(ctx.session_id) if ctx.session_id else None
    kip = kips(ctx.agent_id)
    if here is None or ((ctx.agent_id or here.get("agent_id")) and not kip) or ctx.helper or ctx.task_id:
        return "Not moved: chats are filed from one of the person's own chats."
    owner = here.get("owner_user")
    if kip:
        from services import app_reach
        try:
            owner, here = app_reach.person(ctx), None
        except ValueError as problem:
            return str(problem)
    refs, wanted = args.get("chats"), args.get("project")
    if not isinstance(refs, list) or not 1 <= len(refs) <= MAX_CHATS or not all(isinstance(r, str) and r.strip() for r in refs):
        return f"Not moved: chats is a list of 1 to {MAX_CHATS} titles or ids."
    if not isinstance(wanted, str):
        return "Not moved: project is a project's name, or an empty string for none."
    known = projects.list_projects()
    target = None
    if wanted.strip():
        found = _find(known, wanted, "name")
        if len(found) != 1:
            names = ", ".join(p["name"] for p in known) or "none yet"
            if ctx.turn_taint and any(p.get("name_from_outside") for p in known):   # as look_in_app does
                ctx.turn_taint.mark("project names")
            return f"Not moved: {'more than one project is' if found else 'no project is'} called {wanted!r}. Projects: {names}."
        target = found[0]
    names = {p["id"]: p["name"] for p in known}
    place = f"in {target['name']}" if target else "in no project"
    chats = [c for c in session_manager.list_sessions(owner_user=owner) if not c.get("agent_id")]
    if not kip and ctx.turn_taint and ctx.turn_taint.tainted:   # Kip's call was asked about at the gate
        # The turn read outside content, so the person says yes to these very chats first.
        from core import permissions
        found = {ref: [here] if ref.strip().casefold() == "this" else _find(chats, ref, "title") for ref in refs}
        named = [f"- {rows[0]['title']}" for rows in found.values() if len(rows) == 1]
        decision = await permissions.decide(
            surface=ctx.permission_surface, tool="file_chats", arguments=args, target=target["name"] if target else None,
            title=f"File chats in {target['name']}" if target else "Take chats out of their project",
            description="A chat follows the instructions of the project it is in.\n" + "\n".join(named),
            is_admin=ctx.is_admin, force_prompt=True) if named else None
        if decision and decision.behavior != "allow":
            return f"Not moved: {decision.reason or 'not approved'}"
    lines, done = [], set()
    for ref in refs:
        found = [here] if here and ref.strip().casefold() == "this" else _find(chats, ref, "title")
        if len(found) != 1:
            lines.append(f"- {ref}: not moved, {'several chats have that title; use an id: ' + ', '.join(c['id'] for c in found[:5]) if found else 'no chat has that title'}")
            continue
        chat = found[0]
        if chat["id"] in done:
            continue
        done.add(chat["id"])
        was, goal = chat.get("project_id"), target["id"] if target else None
        before = f"was in {names.get(was, 'a removed project')}" if was else "was in no project"
        if was == goal:
            lines.append(f"- {chat['title']}: already {place}")
        elif chat["id"] == ctx.session_id:
            task = asyncio.create_task(_move_when_idle(chat["id"], goal))
            _waiting.add(task)
            task.add_done_callback(_waiting.discard)
            lines.append(f"- {chat['title']} (this chat): will be {place} once this reply ends ({before})")
        elif chat_service.is_busy(chat["id"]):
            lines.append(f"- {chat['title']}: not moved, it is answering right now; try again when it is done")
        else:
            try:
                await _move(chat["id"], goal)
                lines.append(f"- {chat['title']}: now {place} ({before})")
            except Exception:  # noqa: BLE001 - one chat never stops the rest
                logger.exception("file_chats: %s could not be moved", chat["id"])
                lines.append(f"- {chat['title']}: not moved, it could not be changed just now")
    return "\n".join(lines)
