"""Microsoft 365 calendar and files tools for chats, scheduled runs and bots (2026-12-03), mirroring
core/google_chat_tools.py. Outlook mail goes through the shared email tools (core/email_read.py, email_send.py,
email_write.py, email_attachments.py), so its sends keep send_email's approval, the blocked-recipient list and the
kill switch.

Every call uses only an account the work's own Kairos user connected (core/microsoft_graph.py), and only the switches
the person turned on for it (calendar read or write, files read or write). Bots get these tools only when ticked by
name in Access, with the account named (core/bot_tool_catalog.py OPT_IN, services/bot_grants.py). Every change asks
through core/permissions.py with the caller's own admin flag; deleting, sharing, making a link, removing a share and
invitations (ALWAYS_ASK) ask a person every time in a run or a bot, and in a chat once the turn read outside content.
An update to an event that already has attendees counts as an invitation: Outlook mails them the change. Deleting a meeting
the person organised cancels it for its guests, so it asks under a name of its own, at Full too.
"""
from __future__ import annotations

import json
from pathlib import Path

from core import microsoft_graph as graph, permissions
from core.tool_registry import ToolContext, _tab_task_owner as chat_owner

# download is a read too: like read_email_attachment it saves the file into the person's own folder, never opened.
READS = {"calendar": {"list_calendars", "list_events", "get"},
         "files": {"list", "shared", "search", "info", "read", "download", "permissions"}}
WRITES = {"calendar": {"create", "update", "delete"},
          "files": {"upload", "create_folder", "rename", "move", "delete", "share", "link", "unshare"}}
ALWAYS_ASK = permissions.MICROSOFT_ALWAYS_ASK
READ_MAX = 15 * 1024 * 1024


def always_ask_name(tool: str, args) -> str | None:
    """The permission name of a call that always asks a person, from its arguments alone, or None."""
    args = args if isinstance(args, dict) else {}
    action = args.get("action")
    if not isinstance(action, str) or tool not in ("microsoft_calendar", "microsoft_files"):
        return None
    name = f"{tool}_{action}"
    if name in ALWAYS_ASK:
        return name
    if tool == "microsoft_calendar" and action in ("create", "update"):
        event = args.get("event") if isinstance(args.get("event"), dict) else {}
        if event.get("attendees"):
            return "microsoft_calendar_invite"
    return None


def handler_asks(tool: str, args) -> bool:
    """Whether the handler makes the one approval card itself (review S2): every always-ask call, and any calendar
    update of an existing event, whose attendees only the handler can see (it reads the event first). A bot's gate
    (core/permissions.gate_bot_call) then skips its own card, so the person sees one card, never zero and never two."""
    args = args if isinstance(args, dict) else {}
    if always_ask_name(tool, args):
        return True
    return tool == "microsoft_calendar" and args.get("action") == "update" and bool(args.get("event_id"))


def _guests_of(event: dict) -> list[str]:
    """The other people of an event: everyone on it but the one who called it."""
    address = lambda who: str(((who or {}).get("emailAddress") or {}).get("address") or "")  # noqa: E731
    host = address(event.get("organizer")).lower()
    rows = event.get("attendees")
    return [address(guest) for guest in (rows if isinstance(rows, list) else []) if not host or address(guest).lower() != host]


def _emails(value) -> list[str]:
    if isinstance(value, list):
        items = value
    else:
        items = str(value or "").split(",")
    out = [str(v).strip() for v in items if str(v).strip()]
    if len(out) > 50 or any("@" not in v or len(v) > 254 for v in out):
        raise graph.MicrosoftError("email is one or more addresses, comma-separated")
    return out


async def execute(area: str, args: dict, ctx: ToolContext) -> str:
    action = args.get("action")
    if action not in READS.get(area, set()) | WRITES.get(area, set()):
        return "Unknown Microsoft 365 action."
    owner = chat_owner(ctx)
    if not owner:
        return "Microsoft 365 is available only in a chat or run that belongs to a Kairos user."
    wanted = args.get("account")
    if wanted is not None and (not isinstance(wanted, str) or len(wanted) > 320):
        return "Enter a connected Microsoft account address, or omit account."
    reading = action in READS[area]
    try:
        account = graph.require(owner, wanted, f"{area}_{'read' if reading else 'write'}")
    except graph.MicrosoftError as problem:
        return f"Not run: {problem}"
    unattended = not ctx.is_admin or bool(ctx.agent_id)
    if action == "upload" and unattended:
        # A non-admin's, a run's or a bot's upload reads only the person's own folders, as for Google Drive.
        from core import email_attachments
        try:
            args = {**args, "local_path": str(email_attachments.own_file(args.get("local_path"), ctx.session_id,
                                                                          ctx.agent_id))}
        except email_attachments.AttachmentRefused as problem:
            return f"Not run: {problem}"
    if not reading:
        always, asked_with = always_ask_name(f"microsoft_{area}", args), args
        guests = []
        if area == "calendar" and action == "update" and args.get("event_id"):
            try:   # an existing meeting's attendees hear about any change: that is an invitation too
                current = await graph.calendar_event(account, str(args.get("event_id")))
                there = _guests_of(current)
                if current.get("attendees"):
                    always, asked_with = "microsoft_calendar_invite", {**args, "guests": there}
                if isinstance(args.get("event"), dict) and "attendees" in args["event"]:
                    # Outlook takes the list as the whole of it: whoever is not on it any more is told the meeting is cancelled.
                    stay = {address.lower() for address in _guests_of(graph._event_body(args["event"]))}
                    guests = [address for address in there if address.lower() not in stay]
                    always = "microsoft_calendar_cancel" if guests else always
            except graph.MicrosoftError as problem:
                return f"Not run: {problem}"
        if area == "calendar" and action == "delete":
            try:   # Outlook tells the guests of a meeting the person organised that it is cancelled, and that cannot be taken back
                current = await graph.calendar_event(account, str(args.get("event_id") or ""))
            except graph.MicrosoftError as problem:
                return f"Not run: {problem}"
            if current.get("isOrganizer") is not False:
                guests = [str((guest.get("emailAddress") or {}).get("address") or "") for guest in current.get("attendees") or []]
            always = "microsoft_calendar_cancel" if guests else always
        who = graph.label(account)
        from core import full_autonomy
        alone = full_autonomy.on_for(ctx.agent_id, ctx.session_id)      # at Full the gate says why it asks
        from core import unconfirmed
        # Whoever hears of it: the guests of the meeting as it is, and those the change names.
        people = sorted({*(asked_with.get("guests") or []), *guests, *(_guests_of(graph._event_body(args["event"])) if isinstance(args.get("event"), dict) else [])})
        again = unconfirmed.held(owner, "microsoft", area, action, args, people)
        decision = await permissions.decide(
            surface=ctx.permission_surface, tool=always or f"microsoft_{area}_{action}", arguments=asked_with,
            title=f"Microsoft 365 {area}: {action} ({who})",
            description=(f"Check first: {again}\n" if again else "") + f"This changes {who}'s Microsoft {'calendar' if area == 'calendar' else 'files'}."
                        + (" Deleting, sharing, links and invitations always ask you." if always and not alone else "")
                        + full_autonomy.cancels_for(guests) + _detail(area, action, args),
            is_admin=ctx.is_admin,
            force_prompt=bool(always and unattended) or bool(ctx.turn_taint and ctx.turn_taint.tainted) or bool(again),
            bot_context={"hold": again} if again else None)
        if decision.behavior != "allow" and again:
            return f"Not run: {decision.reason or 'not approved'} It was held: {again} Tell the person; do not make it another way."
        if decision.behavior != "allow":
            return f"Not run: {decision.reason or 'not approved'}" + (
                " Deleting, sharing, links and invitations always need a person's OK." if always and not alone else "")
        from core import safety_controls
        held = safety_controls.halted(owner)   # the kill switch may have been turned on while the card waited
        if held:
            return f"Not run: {held}"
        if area == "calendar":   # the blocked list may have changed while an invitation's card waited (review N5)
            try:
                safety_controls.check_recipients(safety_controls.recipients_in(asked_with), user=owner, what="send")
            except safety_controls.Blocked as problem:
                return f"Not run: {problem}"
    try:
        result = await _run(area, action, args, account, owner)
        if not reading:
            unconfirmed.settled(owner, "microsoft", area, action, args, people)
    except graph.MicrosoftError as problem:
        if problem.reason == "not_confirmed" and not reading:       # never "Not run": that would invite a second try
            unconfirmed.note(owner, "microsoft", area, action, args, people)
            what, where = ("event", "calendar") if area == "calendar" else ("change", "file")
            return (f"Not confirmed: Microsoft took too long to answer. The {what} may still have been made"
                    + (" and its guests told" if area == "calendar" and (always or "").endswith(("_invite", "_cancel")) else "")
                    + f". Look at the {where} before you try again, and tell the person.")
        return f"Not run: {problem}"
    except ValueError as problem:   # safety_controls.Blocked: a blocked recipient
        return f"Not run: {problem}"
    except OSError as problem:
        return f"Not run: {problem}"
    rendered = json.dumps({"account": graph.label(account), "result": result}, ensure_ascii=False)
    rendered = rendered[:24000] + ("\n[Result truncated; narrow the request]" if len(rendered) > 24000 else "")
    if action in READS[area]:
        if ctx.turn_taint:
            ctx.turn_taint.mark("Microsoft 365 content")
        from core.untrusted import wrap_untrusted
        return wrap_untrusted("Microsoft 365 content", rendered)
    return rendered


def _detail(area: str, action: str, args: dict) -> str:
    lines = []
    if area == "calendar":
        event = args.get("event") if isinstance(args.get("event"), dict) else {}
        for key in ("subject", "start", "end"):
            if event.get(key):
                lines.append(f"{key.title()}: {json.dumps(event[key], ensure_ascii=False)[:200]}")
        if event.get("attendees"):
            lines.append(f"Attendees: {json.dumps(event['attendees'], ensure_ascii=False)[:500]}")
        if args.get("event_id"):
            lines.append(f"Event: {str(args['event_id'])[:120]}")
    else:
        for key in ("item_id", "name", "local_path", "email", "role", "link_type", "parent_id"):
            if args.get(key):
                lines.append(f"{key.replace('_', ' ').title()}: {str(args[key])[:300]}")
        scope = {"anonymous": "Anyone with the link, without signing in", "organization": "Anyone in the organization",
                 "users": "Only the people it is shared with"}.get(str(args.get("link_scope") or ""))
        if action == "link" and scope:   # review N2: who the link reaches, in plain words
            lines.append(f"Who can open it: {scope}")
        if action == "move":
            lines.append("If the destination folder is shared, the people it is shared with can open this too.")
    return ("\n" + "\n".join(lines)) if lines else ""


async def _run(area: str, action: str, args: dict, account: str, owner: str):
    if area == "calendar":
        if action == "list_calendars":
            return await graph.calendar_list(account)
        if action == "list_events":
            return await graph.calendar_events(account, args.get("calendar_id"), args.get("start") or "",
                                               args.get("end") or "")
        return await graph.calendar_action(account, action, calendar_id=args.get("calendar_id"),
                                           event_id=args.get("event_id"), event=args.get("event"))
    drive, item = args.get("drive_id") or None, args.get("item_id") or None
    if action in ("list", "shared"):
        return await graph.files_list(account, drive, item, shared=action == "shared")
    if action == "search":
        return await graph.files_search(account, args.get("query") or "",
                                        "onedrive" if args.get("within") == "onedrive" else "all")
    if action == "info":
        info = await graph.files_info(account, drive, item or "")
        return {**graph._file_row(info), "description": info.get("description")}
    if action in ("read", "download"):
        from core import email_attachments
        got = await graph.files_content(account, drive, item or "", READ_MAX)
        name = email_attachments.safe_name(got["name"])
        if action == "read":
            import asyncio
            text = await asyncio.to_thread(email_attachments.extract_text, name, got["data"])
            if text is not None:
                cap = email_attachments.TEXT_CAP
                return {"name": name, "size": email_attachments.size_text(got["size"]),
                        "text": text[:cap] + ("\n[cut: the rest is longer than Kairos reads at once]" if len(text) > cap else "")}
        import asyncio
        path = await asyncio.to_thread(email_attachments.save, name, got["data"])
        return {"name": name, "size": email_attachments.size_text(got["size"]), "saved_to": path,
                "note": "Saved to your files and not opened. Kairos never runs it."}
    if action == "upload":
        if not args.get("local_path"):
            raise graph.MicrosoftError("Choose a local_path to upload.")
        path = Path(args["local_path"]).expanduser().resolve(strict=True)
        if not path.is_file() or path.stat().st_size > graph.MAX_DOWNLOAD:
            raise graph.MicrosoftError("Choose an existing file under 25 MB.")
        return await graph.files_upload(account, args.get("name") or path.name, path.read_bytes(), drive_id=drive,
                                        parent_id=args.get("parent_id"))
    emails = _emails(args.get("email")) if action == "share" else None
    if emails:
        from core import safety_controls
        safety_controls.check_recipients(emails, user=owner, what="send")   # again after the card waited
    return await graph.files_action(account, action, drive_id=drive, item_id=item, name=args.get("name"),
                                    parent_id=args.get("parent_id"), emails=emails, role=args.get("role"),
                                    link_type=args.get("link_type"), link_scope=args.get("link_scope"),
                                    permission_id=args.get("permission_id"), message=args.get("message"))
