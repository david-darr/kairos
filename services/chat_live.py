"""Server-owned chat turns and a shared live feed for every open client.

The model task belongs to the backend, never to a browser response. A viewer
can leave, reconnect, or join from another device without stopping the turn.
"""
import asyncio
import contextlib
import hashlib
import json
import logging
import time
import uuid
from copy import deepcopy

from fastapi import HTTPException

from core import runs, mobile_activity, permissions
from core.auth import SINGLE_USER, auth_manager
from services import chat_service

logger = logging.getLogger(__name__)
_runs: dict[str, dict] = {}
_tasks: dict[str, asyncio.Task] = {}
_past: dict[str, dict[str, dict]] = {}  # session -> ended turn id -> its run (gap fill for earlier turns)
_subscribers: set[asyncio.Queue] = set()
_FINISHED_SECONDS = 300
_HEARTBEAT_SECONDS = 10  # a tiny packet while any run is active; the client calls 30 s of silence lost contact
_WAIT_NOTICE_SECONDS = 60  # no reply text this long: ask Ollama whether the model is loading or working
_DETAIL_SECONDS = 10  # at most one /api/ps check per run this often
_ticker: asyncio.Task | None = None


def require_session(session_id: str, user: str) -> dict:
    from core import accounts
    session = chat_service.session_manager.get_session(session_id)
    if not session:
        raise HTTPException(404, "session not found")
    if not accounts.same_person(session.get("owner_user"), user) and not auth_manager.is_admin(user):
        if session.get("owner_user") is not None or user != SINGLE_USER:
            raise HTTPException(404, "session not found")
    if session.get("forge") and not auth_manager.is_admin(user):
        raise HTTPException(404, "session not found")
    return session


def visible_packet(packet: dict, user: str, app_window: bool = False) -> dict | None:
    def allowed(session_id):
        try:
            require_session(session_id, user)
            return True
        except HTTPException:
            return False
    if packet['type'] == 'heartbeat':
        return packet
    if packet['type'] in ('workspace_changed', 'file_status'):
        from core import accounts
        from services import chat_workspace
        try:
            session = chat_workspace.owned(packet['sessionId'], user)
        except KeyError:
            return None
        if (session.get('workspace_dir') or session.get('forge')) and not accounts.has_machine_access():
            return None
        return packet
    if packet['type'] in ('bg_tasks', 'bg_followup'):
        from services.background_tasks import owner_allowed
        return packet if owner_allowed(packet.get('sessionId'), user) else None
    if packet["type"] == "bot_model_hold":   # a job waiting for a model; a routine's names no conversation
        return packet if packet.get("owner") == user else None
    if packet["type"] in APP_ONLY_PACKETS:
        # Terminal pairing prompts (core/cli_access.py) go to the app window
        # alone; a paired terminal never sees, let alone answers, the next one.
        return packet if app_window else None
    if packet["type"] == "design_changed":
        # The Design canvas's live redraw (routes/design_routes.py): seen by
        # whoever may see that design, whether or not a chat changed it.
        from core import design_store
        try:
            data = design_store.manifest(packet["designId"])
        except LookupError:
            return None
        return packet if design_store.visible_to(data, user, auth_manager.is_admin(user)) else None
    if packet["type"] == "snapshot":
        visible = {**packet, "runs": {sid: run for sid, run in packet["runs"].items() if allowed(sid)}}
        if app_window:
            from core import cli_access
            visible["cliPairs"] = cli_access.pending_pairs()
        return visible
    return packet if allowed(packet["sessionId"]) else None


def _mobile_packet(packet: dict) -> None:
    # A durable notification projection of the live feed, never a second
    # executor or subscriber protocol. Failures cannot stop a model turn.
    try:
        mobile_activity.project_live(packet)
    except Exception:
        logger.error("Could not update mobile chat activity")


def _visible(run: dict) -> dict:
    return deepcopy({key: value for key, value in run.items() if key != "endedAt" and not key.startswith("_")})


def _prune() -> None:
    now = time.time()
    for session_id, run in list(_runs.items()):
        if run.get("endedAt") and now - run["endedAt"] > _FINISHED_SECONDS:
            _runs.pop(session_id, None)


def snapshot() -> dict:
    _prune()
    return {"type": "snapshot", "runs": {session_id: _visible(run) for session_id, run in _runs.items()}}


def is_processing(session_id: str) -> bool:
    """Is a turn running in this session right now? (The run map is private.)"""
    run = _runs.get(session_id)
    return bool(run and run.get("status") == "processing")


def agent_activity(agent_id: str) -> dict | None:
    """Bounded read-only activity for the admin agent summary, without transcripts."""
    active = []
    for session_id, run in list(_runs.items()):
        if run.get("status") != "processing":
            continue
        session = chat_service.session_manager.get_session(session_id)
        if session and run.get("_agent_id") == agent_id:
            active.append(run)
    if not active:
        return None
    latest = max(active, key=lambda run: run.get("startedAt", 0))
    return {"kind": "chat", "working": True, "waiting": any(bool(run.get("permission")) for run in active),
            "name": str(latest.get("sessionTitle") or "Conversation")[:120],
            "detail": str(latest.get("prompt") or "")[:240], "count": len(active)}


def subscribe() -> tuple[asyncio.Queue, dict]:
    # Register before taking the snapshot. Any turn update that follows it is
    # queued for this viewer, so joining never leaves a gap between the two.
    queue: asyncio.Queue = asyncio.Queue(maxsize=256)
    _subscribers.add(queue)
    return queue, snapshot()


def unsubscribe(queue: asyncio.Queue) -> None:
    _subscribers.discard(queue)


_ITEM_KINDS = {"chunk": "text", "interim": "text_end", "tool_step": "tool_step", "tool_event": "tool_event",
               "update": "turn", "started": "turn"}


def _itemize(packet: dict) -> None:
    """What one turn packet is about (2.4.0, Chat §1), while this Kairos has chat_item_ids on: `kind`, a stable
    `itemId` and the `parentId` it belongs under. A turn's own packets name the turn; its text segments (one per run
    of text between interims), steps and events name themselves under it. Ids are positions in the turn's append-only
    lists, so a viewer that reconnects and reads the snapshot holds the same items under the same ids. turnId and
    revision are unchanged; a viewer that does not know these fields ignores them."""
    session_id = packet.get("sessionId")
    run = _runs.get(session_id) if session_id else None
    kind = _ITEM_KINDS.get(packet.get("type"))
    turn_id = packet.get("turnId") or (packet.get("run") or {}).get("turnId")
    if not kind or not run or not run.get("_items") or turn_id != run["turnId"]:
        return
    if kind == "turn":
        packet.update(kind=kind, itemId=turn_id, parentId=None)
        if run.get("_kinds"):
            _categorize(packet, run, kind, None)
        return
    if kind in ("text", "text_end"):
        item = f"{turn_id}:text:{run.get('_segment', 0)}"
        if kind == "text_end":
            run["_segment"] = run.get("_segment", 0) + 1
    else:
        listed = run["toolSteps"] if kind == "tool_step" else run["toolEvents"]
        item = f"{turn_id}:{'step' if kind == 'tool_step' else 'event'}:{len(listed) - 1}"
    packet.update(kind=kind, itemId=item, parentId=turn_id)
    if run.get("_kinds"):
        _categorize(packet, run, kind, packet.get("value"))


def category_of(kind: str, value: dict | None = None, changes: dict | None = None) -> str | None:
    """What a turn item is, for a viewer that draws each differently (2.4.0, Chat §1, host feature chat_item_kinds):
    `text`, `progress` (a tool working), `check` (a test, lint, type or build command, by its words), `file` (a write),
    `proposal` (the turn asks the person: an approval or a question), `error` (a failed step, or the turn failed), or
    None for a turn packet that changes nothing a viewer draws. Never the model's private reasoning: only what the
    packet itself already carries."""
    if kind in ("text", "text_end"):
        return "text"
    if kind == "turn":
        changes = changes or {}
        if changes.get("permission"):
            return "proposal"
        if changes.get("status") == "failed" or changes.get("error"):
            return "error"
        return None
    value = value if isinstance(value, dict) else {}
    if kind == "tool_event":
        return "progress"
    if value.get("phase") == "finished" and value.get("ok") is False:
        return "error"
    try:
        from services import chat_file_status
        if chat_file_status.is_check(value):
            return "check"
    except Exception:
        pass
    if value.get("kind") == "edit":
        return "file"
    return "progress"


def _evidence(run: dict, kind: str, value: dict | None, changes: dict | None) -> dict | None:
    """Where the item's proof lives, as ids only: the run (whose kept timeline holds the step's detail), the tool call
    and, for an approval, its request. Never a tool's output, arguments or a path."""
    pointer = {"runId": run.get("runId")} if run.get("runId") else {}
    if kind == "tool_step" and isinstance(value, dict) and value.get("id"):
        pointer["callId"] = str(value["id"])[:120]
    permission = (changes or {}).get("permission")
    if isinstance(permission, dict) and permission.get("id"):
        pointer["requestId"] = str(permission["id"])[:120]
    return pointer or None


def _categorize(packet: dict, run: dict, kind: str, value: dict | None) -> None:
    category = category_of(kind, value, packet.get("changes"))
    if category is None:
        return
    packet["category"] = category
    if category != "text":
        evidence = _evidence(run, kind, value, packet.get("changes"))
        if evidence:
            packet["evidence"] = evidence


_ENDED_CHARS = 1000  # an ended segment is shown as one line of at most 240 characters (chatStream.js interimLine)


def items(session_id: str, turn_id: str) -> dict | None:
    """What a viewer that missed packets reads to fill the gap (2.4.0, Chat §1, host feature chat_gap_fill): the
    turn as it stands and every item it holds under the ids its packets carried (_itemize). Ended text segments are
    `text_end` items with their text, then steps and events in order; the current segment's text is the run's `text`.
    None when this is not the session's current turn or the turn has no item ids. The caller checks the owner."""
    run = _runs.get(session_id)
    if not run or run["turnId"] != turn_id or not run.get("_items"):
        return _earlier_items(session_id, turn_id)
    turn = run["turnId"]
    listed = [{"itemId": f"{turn}:text:{index}", "kind": "text_end", "parentId": turn, "text": text}
              for index, text in enumerate(run.get("_ended", []))]
    listed += [{"itemId": f"{turn}:step:{index}", "kind": "tool_step", "parentId": turn, "value": deepcopy(step)}
               for index, step in enumerate(run["toolSteps"])]
    listed += [{"itemId": f"{turn}:event:{index}", "kind": "tool_event", "parentId": turn, "value": deepcopy(event)}
               for index, event in enumerate(run["toolEvents"])]
    if run.get("_kinds"):
        for entry in listed:
            _categorize(entry, run, entry["kind"], entry.get("value"))
    state = {key: value for key, value in _visible(run).items() if key not in ("toolSteps", "toolEvents")}
    return {"turnId": turn, "revision": run["revision"], "segment": run.get("_segment", 0), "run": state,
            "items": listed}


_PAST_TURNS = 20  # earlier turns of one chat whose run a gap fill can still find


def _remember_turn(session_id: str, run: dict) -> None:
    """A turn that ended, by its id, so a viewer that missed it can fill it in later (chat_gap_fill_history)."""
    if not run.get("_items") or not run.get("runId"):
        return
    past = _past.setdefault(session_id, {})
    past[run["turnId"]] = {"runId": run["runId"], "status": run["status"]}
    while len(past) > _PAST_TURNS:
        past.pop(next(iter(past)))


def _earlier_items(session_id: str, turn_id: str) -> dict | None:
    """An earlier turn, filled in from what it saved (2.4.0, Chat §1, host feature chat_gap_fill_history): the reply
    as one ended text item and its saved work steps, under the same id scheme, and `settled` so the viewer closes it.
    Only a turn this Kairos ran since it started (by its id), and only from the chat's own saved reply. A stopped or
    failed turn stays as it ended: nothing here can reopen it."""
    try:
        from core import host_features
        if not host_features.enabled("chat_gap_fill_history"):
            return None
    except Exception:
        return None
    known = _past.get(session_id, {}).get(turn_id)
    if not known:
        return None
    from core import session_manager_store
    found = session_manager_store.reply_for_run(session_id, known["runId"])
    if not found:
        return None
    from core import quiet_steps
    index, message = found[0], quiet_steps.shown_message(found[1])
    text = str(message.get("content") or "")
    listed = [{"itemId": f"{turn_id}:text:0", "kind": "text_end", "parentId": turn_id, "text": text[:_ENDED_CHARS]}]
    steps = ((message.get("work") or {}).get("steps") or []) if isinstance(message.get("work"), dict) else []
    listed += [{"itemId": f"{turn_id}:step:{position}", "kind": "tool_step", "parentId": turn_id,
                "value": deepcopy(step)} for position, step in enumerate(steps)]
    return {"turnId": turn_id, "settled": True, "status": known["status"], "messageIndex": index,
            "runId": known["runId"], "text": text, "items": listed}


def _items_on() -> bool:
    """Read once when a turn starts, not on every chunk: the setting is a file read."""
    try:
        from core import host_features
        return host_features.enabled("chat_item_ids")
    except Exception:
        return False


def _kinds_on() -> bool:
    """chat_item_kinds, which needs chat_item_ids. Read once when a turn starts."""
    try:
        from core import host_features
        return host_features.enabled("chat_item_ids") and host_features.enabled("chat_item_kinds")
    except Exception:
        return False


def _file_tracker():
    """A turn's file status tracker (2.4.0, Chat §2), or None while chat_file_status is off. Read once per turn."""
    try:
        from services import chat_file_status
        return chat_file_status.Tracker() if chat_file_status.enabled() else None
    except Exception:
        return None


def _file_status(session_id: str, run: dict, feed) -> None:
    """Send what one event did to the turn's files. Like workspace_changed it stays out of the turn's revisions (a
    viewer that does not know it loses nothing) and is filtered like it (visible_packet). Never stops a turn."""
    tracker = run.get("_files")
    if tracker is None:
        return
    try:
        change = feed(tracker)
        if change:
            broadcast_owner({"type": "file_status", "sessionId": session_id, "turnId": run["turnId"], **change})
    except Exception:
        logger.exception("could not follow the files of a turn in %s", session_id)


def file_status(session_id: str) -> dict:
    """The files of this chat's live or just finished turn as they stand: what a viewer reads when it opens or
    reconnects (the packets are not kept in the snapshot). The caller checks who may read the chat's workspace."""
    run = _runs.get(session_id)
    tracker = run.get("_files") if run else None
    if tracker is None:
        return {"turnId": run["turnId"] if run else None, "running": bool(run and run["status"] == "processing"),
                "seq": 0, "files": []}
    return {"turnId": run["turnId"], "running": run["status"] == "processing", **tracker.snapshot()}


def _broadcast(packet: dict) -> None:
    _itemize(packet)
    _mobile_packet(packet)
    for queue in tuple(_subscribers):
        if queue.full():
            while not queue.empty():
                queue.get_nowait()
            queue.put_nowait(snapshot())
        else:
            queue.put_nowait(packet)


_DRAFT_ROOM = 64  # drafts go to a viewer only while its queue holds fewer than this (a quarter of it): review L3


def _send_drafts(session_id: str, run: dict, packets: list[dict]) -> None:
    """make_draft packets (Makes unit C, core/make_drafts.py): the Makes pane's live view of a make being written.
    Owner-filtered like every turn packet (visible_packet). Never kept: not in the run, so not in a snapshot, and not
    projected to the phone. A viewer that has fallen behind at all (a quarter of its queue waiting) skips them, so
    drafts never take more than a quarter of the queue and the turn's real packets (make_changed among them) keep
    the rest before any reset; the client sees the gap in `seq` and waits for the stored version."""
    for packet in packets:
        packet = {**packet, "sessionId": session_id, "turnId": run["turnId"]}
        for queue in tuple(_subscribers):
            if queue.qsize() < _DRAFT_ROOM:
                queue.put_nowait(packet)


def _draft(session_id: str, run: dict, value: dict) -> None:
    """A tool_input item from chat_service: a piece of a drafted call's arguments, or that call starting or finishing."""
    from core import make_drafts
    drafts = run.get("_drafts")
    if drafts is None:
        drafts = run["_drafts"] = make_drafts.Drafts()
    call_id = value.get("id") or ""
    if value.get("phase") == "started":
        packets = drafts.written(call_id)
    elif value.get("phase") == "finished":
        packets = drafts.finished(call_id, bool(value.get("ok")), value.get("output") or "")
    else:
        _responded(run)
        packets = drafts.feed(call_id, value.get("name") or "", value.get("fragment") or "")
    _send_drafts(session_id, run, packets)


APP_ONLY_PACKETS = ("cli_pair", "cli_pair_closed")


def broadcast_app(packet: dict) -> None:
    """A packet for the app window only (see visible_packet). Not a chat turn,
    so it skips the phone notification projection."""
    for queue in tuple(_subscribers):
        if not queue.full():
            queue.put_nowait(packet)


def _update(session_id: str, run: dict, **changes) -> None:
    run.update(changes)
    run["revision"] += 1
    _broadcast({"type": "update", "sessionId": session_id, "turnId": run["turnId"],
                "revision": run["revision"], "changes": changes})


def renamed(session_id: str) -> None:
    """A chat was renamed: what shows its turn (the floating progress, the notch, the sidebar, the phone's pill) says the name it
    has now, not the one it had when the turn started. A turn that just ended is told too, while its result still shows."""
    run = _runs.get(session_id)
    title = (chat_service.session_manager.get_session(session_id) or {}).get("title") or "Chat"
    if run and run.get("sessionTitle") != title:
        _update(session_id, run, sessionTitle=title)


def _first_title(session: dict, text: str) -> str:
    """A new chat takes its name from its first message (core/session_manager.py add_message), so its first turn does too."""
    title = session.get("title") or "Chat"
    return text[:60] if title == "New Chat" and text.strip() else title


def _finish(session_id: str, run: dict, status: str, error: str | None = None) -> None:
    if run["status"] != "processing":
        return
    _update(session_id, run, status=status, stopping=False, permission=None, error=error,
            waitingSince=None, providerDetail=None, waitingOnOpenAI=False)
    run["endedAt"] = time.time()
    _remember_turn(session_id, run)
    _file_status(session_id, run, lambda tracker: tracker.end())
    from services import chat_workspace
    chat_workspace.forget(session_id)
    checkpoint = chat_service.LIVE_CHECKPOINT.get() or {}
    if run.get("_workspace_written") or (
        checkpoint.get("source") == f"chat:{session_id}" and any(
            root.get("workspace_changes") or root.get("workspace_unprotected")
            for root in checkpoint["roots"]
        )
    ):
        broadcast_owner({"type": "workspace_changed", "sessionId": session_id, "turnId": run["turnId"],
                         "paths": [], "outside": [], "finished": True})


def _responded(run: dict) -> None:
    # The model answered (text or a tool call): stop the wait clock. The packet
    # that carries the text or step tells viewers; nothing extra is sent.
    run["waitingSince"] = None
    run["providerDetail"] = None


def _stepped(run: dict, step: dict) -> None:
    # A tool is running: the model is not the one being waited on. Once it
    # finishes, the model has the result and the clock starts again from then.
    # The step packet itself carries `at`, so viewers mirror this without extra traffic.
    _responded(run)
    run.pop("_checkedAt", None)
    if step.get("phase") == "finished":
        run["waitingSince"] = step.get("at") or time.time()


def _reads_folder(session_id: str, run: dict, source: str, waiting: bool) -> None:
    """This turn waits until its folder is read for undo (core/file_checkpoints.py), or no longer. Work the turn starts in
    another chat carries this context with it, so the source says whose folder it is."""
    if source == f"chat:{session_id}" and run["status"] == "processing" and _runs.get(session_id) is run:
        changes = {"readingFolder": waiting}
        if not waiting:
            changes["waitingSince"] = time.time()    # the model is asked only now
        _update(session_id, run, **changes)


def _ollama_target(session_id: str) -> tuple[str, str] | None:
    """(native root, model) when this chat's model is a loopback Ollama, else None."""
    try:
        from urllib.parse import urlparse
        from core import model_endpoints, ollama_client
        endpoint = chat_service._resolve_endpoint(session_id)
        if not endpoint or endpoint.get("kind") != "local":
            return None
        base_url, model, _key, _ctx = model_endpoints.resolve_runtime(endpoint["id"])
        if not ollama_client.is_ollama_url(base_url) or urlparse(base_url).hostname not in ("localhost", "127.0.0.1", "::1"):
            return None
        return ollama_client.native_root(base_url), model
    except Exception:
        return None


async def _ollama_detail(root: str, model: str) -> str | None:
    """Is the model in Ollama's /api/ps yet? None when the check fails."""
    from core import ollama_client
    try:
        running = await asyncio.wait_for(ollama_client.list_running(root), 3)
    except Exception:
        return None
    tag = lambda name: name if ":" in name else f"{name}:latest"
    loaded = {tag(str(item.get("model") or item.get("name") or "")) for item in running}
    return "Model is working" if tag(model) in loaded else "Loading the model into memory"


async def _check_waits(now: float | None = None) -> None:
    now = now or time.time()
    for session_id, run in list(_runs.items()):
        target, since = run.get("_ollama"), run.get("waitingSince")
        if (run["status"] != "processing" or not target or since is None or now - since < _WAIT_NOTICE_SECONDS
                or now - run.get("_checkedAt", 0) < _DETAIL_SECONDS):
            continue
        run["_checkedAt"] = now
        detail = await _ollama_detail(*target)
        if run["status"] == "processing" and run.get("waitingSince") is not None and detail != run.get("providerDetail"):
            _update(session_id, run, providerDetail=detail)


def _active() -> bool:
    return any(run["status"] == "processing" for run in _runs.values())


async def _keepalive() -> None:
    global _ticker
    try:
        while _active():
            await asyncio.sleep(_HEARTBEAT_SECONDS)
            if not _active():
                break
            for queue in tuple(_subscribers):  # not a chat turn: no phone projection, no snapshot reset
                if not queue.full():
                    queue.put_nowait({"type": "heartbeat"})
            await _check_waits()
    finally:
        if _ticker is asyncio.current_task():
            _ticker = None


def _ensure_ticker() -> None:
    global _ticker
    if _ticker is None or _ticker.done():
        _ticker = asyncio.create_task(_keepalive())


def _client_error(error: Exception) -> str:
    return chat_service.failure_words(error)


def _model_display_name(session_id: str) -> str:
    """The chat's model as the desktop's model picker names it ("Opus 5.5"), for a phone push's title. A
    connection with no catalog shows its model id, as the picker does for a local model; with nothing known the
    push says "Kairos". Never the provider or connection id."""
    from core import model_catalog
    endpoint = chat_service._resolve_endpoint(session_id) or {}
    session = chat_service.session_manager.get_session(session_id) or {}
    model = session.get("model_override") or endpoint.get("model") or ""
    try:
        entry = model_catalog.get_model(endpoint.get("kind") or "", model)
    except Exception:
        entry = None
    name = (entry or {}).get("display_name")
    if not name and endpoint.get("kind") in ("local", "api"):
        name = model
    return str(name or "").strip() or "Kairos"


def start(session_id: str, text: str, attachment_ids: list[str], is_admin: bool,
          reference_context: str, references: list[dict], *, user: str = SINGLE_USER,
          request_id: str | None = None, turn_id: str | None = None, accepted_index: int | None = None,
          claimed: bool = False, turn_note: str = "", chunk_filter=None, from_phone: bool = False,
          by_hand: bool = False, unattended: bool = False, report_to: str | None = None,
          answer_by: str | None = None, model_key: str | None = None, persons_job: bool | str | None = None,
          person_here: bool = False, question_shown: bool = False) -> dict:
    """Begin a server-owned turn. The Bots admission door (services/bot_chat_service.py)
    passes the pieces it already settled: `turn_id` (its generation), the saved
    message's `accepted_index` (so the turn does not append it again), `claimed`
    (it holds the session claim) and, for goal mode, a private `turn_note` and
    a `chunk_filter` that keeps the control envelope out of the live text.
    Nested chats (services/chat_family.py) start turns nobody started by hand: `unattended` (their approvals wait in
    the owner's Inbox, and the kill switch stops them) and `report_to`, the parent chat that gets the answer.
    `model_key`: the model for this answer only ("Run again with…"); it goes with this turn, however the turn ends.
    `persons_job`: whether the person started the job this turn belongs to (core/job_origin.py); not said, only a message
    sent by hand is.
    `question_shown`: what the person asked stands in the chat in their own words already (a call), so no window draws `text`."""
    # `person_here`: the person sent this message just now and is there (services/chat_settings.py watched). Only a route of
    # theirs says so, never a message that waited, a goal's step or a turn that the chat goes on with by itself.
    persons_job = bool(by_hand or from_phone) if persons_job is None else persons_job
    _prune()
    session = require_session(session_id, user)
    fingerprint = hashlib.sha256(json.dumps([text, attachment_ids, references], sort_keys=True).encode()).hexdigest()
    existing = mobile_activity.find_request(user, session_id, request_id) if request_id else None
    if existing:
        if existing["fingerprint"] != fingerprint:
            raise HTTPException(409, "This request ID was already used for a different message")
        return {"turn_id": existing["id"]}
    if not claimed:
        chat_service.claim_session(session_id)
    # An ordinary chat a bot answers in (core/chat_bot.py): this turn is the bot's, unless the person gave this one message
    # to Kairos (`answer_by`), or nobody typed it and the bot is off or gone. With none of its models usable it waits instead.
    from core import chat_bot
    attached = None
    if session.get("attached_agent_id"):
        from services import chat_bot_service
        chat_bot.kairos_turn(session_id, answer_by == "kairos" or (unattended and answer_by is None and chat_bot_service.gives_way(session)))
        attached = chat_bot.answering(session)
        # The bot's own limits hold for it too: it is kept and starts later (`answer_by` "bot": it waited, and may now).
        if attached and unattended and answer_by is None and accepted_index is not None and chat_bot_service.hold_back(
                session, text=text, index=accepted_index, owner=user, context=reference_context, turn_note=turn_note,
                report_to=report_to, is_admin=is_admin, persons_job=persons_job):
            chat_service.release_session(session_id)
            return {"turn_id": None, "queued": True}
    bot_name = chat_bot_service.name_of(attached) if attached else ""
    run = {"turnId": turn_id or uuid.uuid4().hex, "sessionTitle": _first_title(session, text),
           "prompt": text, "text": "", "startedAt": time.time(), "status": "processing",
           "stopping": False, "permission": None, "toolEvents": [], "toolSteps": [], "appResults": [],
           "handoffs": None, "runId": None, "error": None, "revision": 1,
           "provider": (chat_service._resolve_endpoint(session_id) or {}).get("name") or "",
           "waitingSince": time.time(), "providerDetail": None, "_ollama": _ollama_target(session_id),
           "_agent_id": session.get("agent_id") or attached, "_attached": bool(attached), "_owner": user, "_filter": chunk_filter,
           "_unattended": unattended, "_report_to": report_to, "_from_phone": from_phone, "_by_hand": by_hand,
           "_persons_job": persons_job, "_person_here": person_here is True and not unattended, "_items": _items_on(), "_kinds": _kinds_on(),
           "_files": _file_tracker(), "_model_key": model_key}
    if question_shown:
        run["questionShown"] = True
    if references:   # the message's chips as they are saved with it: a window that did not send it draws them too
        run["references"] = references
    if session.get("attached_agent_id"):   # every window heads the live reply with who writes it
        run["answeredBy"] = chat_bot_service.answered_by(session).get("answered_by")
    _runs[session_id] = run
    if run.get("_agent_id"):
        from core import bot_policy
        run["_card_generation"] = bot_policy._bump_generation(session_id)
        store = bot_policy.cards()
        if store is not None:
            store.set_generation(session_id, run["_card_generation"])
    try:
        # A phone push names the model for a model chat; a bot's chat is named after the bot at send time.
        mobile_activity.create_run(run["turnId"], session, user, request_id, fingerprint,
                                   who=bot_name or ("" if run.get("_agent_id") else _model_display_name(session_id)),
                                   from_phone=from_phone, by_hand=by_hand)
        if model_key:
            from services import bot_model_turn
            bot_model_turn.once(session_id, model_key)
        task = asyncio.create_task(_run(session_id, run, attachment_ids, is_admin, reference_context, references,
                                        accepted_index, turn_note))
    except Exception:
        chat_service.release_session(session_id)
        _runs.pop(session_id, None)
        mobile_activity.drop_run(run["turnId"])
        raise
    _tasks[session_id] = task
    _ensure_ticker()
    task.add_done_callback(lambda completed: _task_done(session_id, run, completed))
    _broadcast({"type": "started", "sessionId": session_id, "run": _visible(run)})
    return {"turn_id": run["turnId"]}


def _task_done(session_id: str, run: dict, task: asyncio.Task) -> None:
    # Also covers Stop arriving before the new task gets its first timeslice.
    if not run.get("_started"):
        chat_service.release_session(session_id)
    if _tasks.get(session_id) is task:
        _tasks.pop(session_id, None)
    if run["status"] == "processing":
        _finish(session_id, run, "stopped" if task.cancelled() else "failed",
                None if task.cancelled() else "The reply ended unexpectedly.")
    if not task.cancelled() and task.exception():
        logger.error("live chat task failed for %s", session_id, exc_info=task.exception())
    run["_settled"] = True
    if run.get("_report_to") and not run.get("_waits_for_model"):   # one that waits reports when it has run, or is given up
        from services import chat_family
        chat_family.turn_ended(session_id, run)
    if run.get("_agent_id"):
        from core import bot_policy
        if bot_policy.generation(session_id) == run.get("_card_generation"):
            permissions.cancel_pending(lambda meta: meta.get("surface") == f"chat:{session_id}" and not meta["own"],
                                       "The turn ended, so the action did not run.")
            store = bot_policy.cards()
            if store is not None:
                store.close_thread(session_id, keep=permissions.own_requests(f"chat:{session_id}"))
        # The slot and the claim are free now. Only this turn's own record is
        # touched: a newer turn of the session is never modified from here.
        try:
            from services import bot_chat_service
            if run.get("_attached"):
                bot_chat_service.schedule_drain(run["_agent_id"])   # an ordinary chat keeps no bot queue: only the place is free
            else:
                bot_chat_service.turn_ended(session_id, run)
        except Exception:
            logger.exception("bot turn bookkeeping failed for %s", session_id)
    from core import chat_bot
    from services import chat_bot_service
    if not (_runs.get(session_id) is not run and is_processing(session_id)):
        chat_bot.kairos_turn(session_id, False)
        if run.get("_model_key") and not run.get("_waits_for_model"):   # stopped or failed before the model was put on
            from services import bot_model_turn
            bot_model_turn.not_used(session_id, run["_model_key"])
    chat_bot_service.turn_ended(session_id, run.get("_agent_id"))   # a change of who answers, and messages for a busy bot
    from core import chat_archive
    chat_archive.turn_ended()   # a chat that waited for this reply is archived now


async def _run(session_id: str, run: dict, attachment_ids: list[str], is_admin: bool,
               reference_context: str, references: list[dict], accepted_index: int | None = None,
               turn_note: str = "") -> None:
    from core import bot_policy, job_origin
    endpoint = chat_service._resolve_endpoint(session_id) or {}
    with bot_policy.bind_turn({"bot_id": run.get("_agent_id"), "owner": run.get("_owner"),
                               "session_id": session_id, "provider": endpoint.get("provider"),
                               "unattended": False, "run_id": run.get("runId")}), \
            job_origin.job(run.get("_persons_job")):     # not what the turn was started from (core/job_origin.py)
        await _run_stream(session_id, run, attachment_ids, is_admin, reference_context, references,
                          accepted_index, turn_note)


async def _run_stream(session_id: str, run: dict, attachment_ids: list[str], is_admin: bool,
                      reference_context: str, references: list[dict], accepted_index: int | None = None,
                      turn_note: str = "") -> None:
    run["_started"] = True
    chat_service.LIVE_STEPS.set(True)  # this task's own context only
    checkpoint_token = chat_service.LIVE_CHECKPOINT.set(None)
    chat_service.UNATTENDED_TURN.set(bool(run.get("_unattended")))  # and this: a nested chat's turn nobody watches
    from core import file_checkpoints
    file_checkpoints.WAITING.set(lambda source, waiting: _reads_folder(session_id, run, source, waiting))
    runs.DRAFTS_WATCHED.set(True)      # and so its API or local model streams its tool rounds (core/providers/tool_stream.py)
    try:
        stream = chat_service.stream_message(session_id, run["prompt"], attachment_ids, is_admin,
                                             reference_context, references, claimed=True,
                                             accepted_index=accepted_index, turn_note=turn_note,
                                             **({"person_here": True} if run.get("_person_here") else {}))
        async with contextlib.aclosing(stream):
            async for item in stream:
                # Output after a request used to mean it was settled. A Codex
                # question stays open after its process writes and ends
                # (core/codex_questions.py), so ask the broker first.
                if run["permission"] and (isinstance(item, str) or
                                           isinstance(item, dict) and ("tool_step" in item or "handoffs" in item)) \
                        and permissions.pending_request(run["permission"].get("id", "")) is None:
                    _update(session_id, run, permission=None)
                context = runs.current_for(session_id)
                if context and run["runId"] != context.run_id:
                    _update(session_id, run, runId=context.run_id)
                if isinstance(item, str):
                    _responded(run)
                    visible = run["_filter"].feed(item) if run.get("_filter") else item
                    if not visible:
                        continue
                    run["text"] += visible
                    run["revision"] += 1
                    _broadcast({"type": "chunk", "sessionId": session_id,
                                "turnId": run["turnId"], "revision": run["revision"], "chunk": visible})
                elif isinstance(item, dict):
                    if item.get("type") == "interim":
                        if run.get("_items"):
                            # The ended segment's text, for a viewer that missed this interim (items(), Chat §1).
                            run.setdefault("_ended", []).append(run["text"][:_ENDED_CHARS])
                        run["text"] = ""
                        # The steps' marks pointed into the text that just left the screen: they start again at 0,
                        # so a window that reads the snapshot splits notes from the answer as a watching one does.
                        for step in run["toolSteps"]:
                            step["text_at"] = 0
                        if run.get("_filter"):
                            run["_filter"].reset()
                        run["revision"] += 1
                        run["interimRevision"] = run["revision"]
                        _broadcast({"type": "interim", "sessionId": session_id,
                                    "turnId": run["turnId"], "revision": run["revision"]})
                        continue
                    if item.get("run_id") and run["runId"] != item["run_id"]:
                        _update(session_id, run, runId=item["run_id"])
                    for key, value in item.items():
                        if key == "permission":
                            _update(session_id, run, permission=value)
                        elif key == "permission_closed":
                            if run.get("_agent_id"):
                                from services import bot_cards
                                bot_cards.store().settle_for_request(value, "expired")
                            permission_answered(value)
                        elif key == "handoffs":
                            _update(session_id, run, handoffs=value)
                        elif key == "waiting_on_openai":
                            _update(session_id, run, waitingOnOpenAI=value)
                        elif key == "model_pick":
                            _update(session_id, run, modelPick=value, provider=value.get("name") or run["provider"])
                        elif key == "model_hold":
                            run["_model_hold"] = value
                        elif key == "tool_event":
                            _responded(run)
                            run["toolEvents"].append(value)
                            run["revision"] += 1
                            _broadcast({"type": "tool_event", "sessionId": session_id,
                                        "turnId": run["turnId"], "revision": run["revision"], "value": value})
                        elif key == "app_result":     # a record is sent whole on each change, under one id
                            _responded(run)
                            kept = run["appResults"]
                            place = next((i for i, one in enumerate(kept) if one["id"] == value["id"]), len(kept))
                            kept[place:place + 1] = [value]
                            run["revision"] += 1
                            _broadcast({"type": "app_result", "sessionId": session_id,
                                        "turnId": run["turnId"], "revision": run["revision"], "value": value})
                        elif key == "tool_step":
                            value["text_at"] = len(run["text"])   # what the screen holds: where the working notes end (A2)
                            _stepped(run, value)
                            run["toolSteps"].append(value)
                            run["revision"] += 1
                            _broadcast({"type": "tool_step", "sessionId": session_id,
                                        "turnId": run["turnId"], "revision": run["revision"], "value": value})
                            _file_status(session_id, run, lambda tracker: tracker.step(value))
                        elif key == "workspace_write":
                            from services import chat_workspace
                            checkpoint_id, targets = value
                            write = asyncio.create_task(asyncio.to_thread(
                                chat_workspace.note_write, session_id, run["turnId"], targets,
                                checkpoint_id=checkpoint_id, checkpoint=chat_service.LIVE_CHECKPOINT.get()))
                            try:
                                await asyncio.shield(write)
                            except asyncio.CancelledError:
                                # The final checkpoint needs this receipt even if Stop arrived during the read.
                                await write
                                raise
                            finally:
                                if write.done() and not write.cancelled() and (changed := write.result()):
                                    run["_workspace_written"] = True
                                    broadcast_owner(changed)
                                    _file_status(session_id, run, lambda tracker: tracker.saved(changed.get("paths")))
                        elif key == "tool_input":
                            _draft(session_id, run, value)
        if run.get("_filter"):
            held = run["_filter"].flush()
            if held:
                run["text"] += held
                run["revision"] += 1
                _broadcast({"type": "chunk", "sessionId": session_id,
                            "turnId": run["turnId"], "revision": run["revision"], "chunk": held})
        if run.get("_model_hold"):
            # None of the bot's allowed models can be used: nothing ran and the job waits. To every client the turn
            # has ended with no reply; the card that says why is the conversation's own (bot_chat_service.state).
            if run.get("_attached"):
                from services import chat_bot_service
                run["_waits_for_model"] = chat_bot_service.hold_turn(
                    session_id, run, is_admin=is_admin, attachment_ids=attachment_ids, references=references,
                    context=reference_context, turn_note=turn_note)
            else:
                from services import bot_chat_service
                bot_chat_service.hold_turn(session_id, run)
            run["_stop_reason"] = "model_hold"
            _finish(session_id, run, "stopped")
            return
        from core import session_manager_store
        failed = (session_manager_store.get_run(run["runId"]) or {}).get("outcome") == "failed" if run["runId"] else False
        _finish(session_id, run, "failed" if failed else "done")
    except asyncio.CancelledError:
        _finish(session_id, run, "stopped")
        raise
    except Exception as error:
        logger.exception("live chat failed for %s", session_id)
        # What the incident feed needs (services/bot_incidents.py): a brain's watchdog stopped it, or it never began.
        run["_stalled"] = chat_service.stall_error(error)
        if not run["text"]:
            run["_could_not_start"] = chat_service.start_refusal(error)
        _finish(session_id, run, "failed", _client_error(error))
    finally:
        chat_service.LIVE_CHECKPOINT.reset(checkpoint_token)
        # A draft whose tool never ran (stopped, failed, or the model gave up on the call) is thrown away.
        if run.get("_drafts"):
            _send_drafts(session_id, run, run["_drafts"].drop_all())
        refused = chat_service.START_REFUSED.pop(session_id, None)
        if refused and not run.get("_could_not_start"):
            run["_could_not_start"] = refused
        chat_service.release_session(session_id)
        if run.get("status") == "done":
            try:
                chat_service.prepare_native_compaction(session_id)
            except Exception:
                logger.exception("could not schedule idle compaction for %s", session_id)


def stop(session_id: str, turn_id: str | None = None, reason: str = "person") -> bool:
    """Stop the running turn. With `turn_id` the stop applies only to that turn:
    a late request for a finished one never reaches the next (False).
    `reason` is "person" (a Stop press: the thread's queue pauses and a quiet
    note is saved) or "steer" (an interruption the caller is about to follow)."""
    run = _runs.get(session_id)
    task = _tasks.get(session_id)
    if not run or not task or run["status"] != "processing":
        return False
    if turn_id is not None and run["turnId"] != turn_id:
        return False
    if not run["stopping"]:
        run["_stop_reason"] = reason
        _update(session_id, run, stopping=True)
        task.cancel()
    return True


def stop_turn(session_id: str, turn_id: str, reason: str = "person") -> str:
    """"stopping" while the named turn is being stopped, "already-stopped" when
    it is over or was replaced. Repeats are harmless."""
    run = _runs.get(session_id)
    if not run or run["turnId"] != turn_id or run["status"] != "processing":
        return "already-stopped"
    stop(session_id, turn_id, reason)
    return "stopping"


def current_turn(session_id: str) -> dict | None:
    """The newest turn of a session, as a small public record, or None."""
    run = _runs.get(session_id)
    if not run:
        return None
    return {"turn_id": run["turnId"], "status": run["status"], "stopping": run["stopping"],
            "started_at": run["startedAt"], "permission": bool(run.get("permission")),
            "text": run.get("text", "")}


def running_count() -> int:
    """Chat turns running right now, every account together (the Mac's Quit question)."""
    return sum(1 for run in _runs.values() if run["status"] == "processing")


def running_threads(agent_id: str) -> list[str]:
    """Sessions of one bot with a turn running right now."""
    return [sid for sid, run in _runs.items() if run["status"] == "processing" and run.get("_agent_id") == agent_id]


async def wait_settled(session_id: str, turn_id: str, timeout: float = 20.0) -> bool:
    """Wait until the named turn has ended and released its claim; False on timeout."""
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        run = _runs.get(session_id)
        if run is None or run["turnId"] != turn_id or (run.get("_settled") and not chat_service.is_busy(session_id)):
            return True
        await asyncio.sleep(0.02)
    return False


def text_control_turn(session_id: str, user: str, prompt: str, line: str, control: dict) -> dict:
    """A header change typed in words (services/chat_text_controls.py, 2026-11-30), told to every open client
    as a turn that starts and finishes at once: `started`, the line as one `chunk` (so a client that shows
    only text, the Kairos CLI, shows it too), an `update` with the change itself as `textControl`, then done.
    Clients already read those packets; the phone app reads the chat again when a turn ends, which is how its
    header learns the new mode or model. No model runs and no push is sent (mobile_activity has no record of
    this turn)."""
    _prune()
    if is_processing(session_id):
        raise HTTPException(409, "This chat is busy. Wait for the current response to finish.")
    run = {"turnId": uuid.uuid4().hex, "sessionTitle": (chat_service.session_manager.get_session(session_id) or {}).get("title") or "Chat",
           "prompt": prompt, "text": "", "startedAt": time.time(), "status": "processing", "stopping": False,
           "permission": None, "toolEvents": [], "toolSteps": [], "handoffs": None, "runId": None, "error": None,
           "revision": 1, "provider": "", "waitingSince": None, "providerDetail": None, "textControl": None,
           "_owner": user, "_started": True, "_settled": True, "_items": _items_on(),
           "_kinds": _kinds_on()}
    _runs[session_id] = run
    _broadcast({"type": "started", "sessionId": session_id, "run": _visible(run)})
    run["text"] = line
    run["revision"] += 1
    _broadcast({"type": "chunk", "sessionId": session_id, "turnId": run["turnId"], "revision": run["revision"], "chunk": line})
    _update(session_id, run, textControl=control)
    _finish(session_id, run, "done")
    return {"turn_id": run["turnId"]}


def note_text_control(session_id: str, line: str) -> None:
    """An approval answered in words while its turn runs: a line on the live turn for every open client."""
    run = _runs.get(session_id)
    if run and run["status"] == "processing":
        _update(session_id, run, textControlNote=line)


def permission_answered(request_id: str) -> None:
    for session_id, run in _runs.items():
        if run["status"] == "processing" and (run.get("permission") or {}).get("id") == request_id:
            _update(session_id, run, permission=None)


async def shutdown() -> None:
    tasks = list(_tasks.values())
    if _ticker:
        tasks.append(_ticker)
    for task in tasks:
        task.cancel()
    if tasks:
        await asyncio.gather(*tasks, return_exceptions=True)


def broadcast_owner(packet: dict) -> None:
    """Owner-filtered by visible_packet; skips mobile notification projection."""
    for queue in tuple(_subscribers):
        if queue.full():
            while not queue.empty():
                queue.get_nowait()
            queue.put_nowait(snapshot())
        else:
            queue.put_nowait(deepcopy(packet))


def broadcast_followup(session_id: str, message: dict) -> None:
    broadcast_owner({'type': 'bg_followup', 'sessionId': session_id,
                     'message': {key: message.get(key) for key in ('role', 'content', 'ts', 'run_id', 'background_followup')}})
