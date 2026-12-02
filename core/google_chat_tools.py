"""Google Workspace chat actions shared by Claude, API/local models, and Codex.

Chats, scheduled runs and bots alike (Chris's list items 2, 5 and 16, 2026-12-02; admin-only until then). Why it was
admin-only, and what still holds that: Google was one install-wide sign-in, and `upload` read any file on the computer.
Now every call uses only the work's own user's Google account (google_workspace.owns: never a member's use of an
account from before ownership), a non-admin's or a bot's upload reads only the person's own folders
(core/email_attachments.own_file), bots get these tools only when ticked by name in Access (bot_tool_catalog.OPT_IN),
and every change asks through core/permissions.py with the caller's own admin flag. Deleting, trashing, sharing,
publishing and invitations (ALWAYS_ASK) ask a person every time, at every bot level and in an Auto chat after outside
content; a run nobody watches cannot do them.
"""
from __future__ import annotations

import json
import mimetypes
from pathlib import Path

from core import google_workspace as google, permissions
from core.tool_registry import ToolContext, _tab_task_owner as chat_owner


READS = {
    "drive": {"list", "info", "permissions", "revisions"},
    "sheets": {"get", "values"},
    "forms": {"get", "responses"},
    "calendar": {"list_calendars", "list_events"},
}
ALWAYS_ASK = permissions.GOOGLE_ALWAYS_ASK


def always_ask_name(tool: str, args) -> str | None:
    """The permission name of a Google call that always asks a person (a deletion, a share, a publish, an invitation),
    or None for an ordinary read or change. `tool` is google_drive, google_sheets, google_forms or google_calendar."""
    args = args if isinstance(args, dict) else {}
    action = args.get("action")
    if not isinstance(action, str) or not tool.startswith("google_"):
        return None
    name = f"{tool}_{action}"
    if name in ALWAYS_ASK:
        return name
    from core import bot_policy
    if action == "batch" and bot_policy._batch_deletes(args):
        return f"{tool}_batch_delete"
    if tool == "google_calendar" and action in ("create", "update", "quick_add"):
        event = args.get("event") if isinstance(args.get("event"), dict) else {}
        if event.get("attendees") or (action == "quick_add" and "@" in str(args.get("text") or "")):
            return "google_calendar_invite"
    return None


async def execute(area: str, args: dict, ctx: ToolContext) -> str:
    action = args.get("action")
    allowed = READS.get(area, set()) | {"drive": google_drive_actions, "sheets": google_sheet_actions,
                                       "forms": google_form_actions, "calendar": google_calendar_actions}.get(area, frozenset())
    if action not in allowed:
        return "Unknown Google Workspace action."
    owner = chat_owner(ctx)
    if not owner:
        return "Google Workspace is available only in a chat or run that belongs to a Kairos user."
    wanted = args.get("account")
    if wanted is not None and (not isinstance(wanted, str) or len(wanted) > 320):
        return "Enter a connected Google account address, or omit account."
    try:
        account = google.resolve_own_account(owner, wanted, calendar=area == "calendar", admin=ctx.is_admin)
    except google.GoogleError as problem:
        return str(problem)
    unattended = not ctx.is_admin or bool(ctx.agent_id)
    if action == "upload" and unattended:
        # A non-admin's, a run's or a bot's upload reads only the person's own folders, never the whole computer.
        from core import email_attachments
        try:
            args = {**args, "local_path": str(email_attachments.own_file(args.get("local_path"), ctx.session_id,
                                                                          ctx.agent_id))}
        except email_attachments.AttachmentRefused as problem:
            return f"Not run: {problem}"
    if action not in READS.get(area, set()):
        always = always_ask_name(f"google_{area}", args)
        decision = await permissions.decide(
            surface=ctx.permission_surface,
            tool=always or f"google_{area}_{action}", arguments=args,
            title=f"Google {area.title()}: {action}",
            description="This changes the connected Google account."
                        + (" Deleting, sharing, publishing and invitations always ask you." if always else ""),
            is_admin=ctx.is_admin,
            force_prompt=bool(always and unattended) or bool(ctx.turn_taint and ctx.turn_taint.tainted),
        )
        if decision.behavior != "allow":
            return f"Not run: {decision.reason or 'not approved'}" + (
                " Deleting, sharing, publishing and invitations always need a person's OK; do this from a chat."
                if always and unattended and not ctx.agent_id else "")
    try:
        with google.use_account(account, owner):
            return await _run(area, action, args, ctx, account)
    except google.GoogleError as problem:
        return f"Not run: {problem}"


async def _run(area: str, action: str, args: dict, ctx: ToolContext, account: str) -> str:
    if area == "drive":
        if action == "list":
            result = await google.list_files(query=args.get("query", ""), parent=args.get("parent"),
                                             kind=args.get("kind", "all"), trashed=bool(args.get("trashed")),
                                             page_token=args.get("page_token"), account=account)
        elif action == "info":
            result = await google.file_info(args.get("file_id") or "", account)
        elif action == "upload":
            if not args.get("local_path"):
                return "Choose a local_path to upload."
            path = Path(args["local_path"]).expanduser().resolve(strict=True)
            if not path.is_file() or path.stat().st_size > google.MAX_DOWNLOAD:
                return "Choose an existing file under 25 MB."
            result = await google.upload_file(path.name, path.read_bytes(),
                                              mimetypes.guess_type(path.name)[0] or "application/octet-stream",
                                              args.get("parent"), account)
        elif action in google_drive_actions:
            result = await google.drive_action(action, file_id=args.get("file_id"), name=args.get("name"),
                                               parent=args.get("parent"), permission_id=args.get("permission_id"),
                                               email=args.get("email"), role=args.get("role"),
                                               permission_type=args.get("permission_type"), domain=args.get("domain"),
                                               account=account)
        else:
            return "Unknown Google Drive action."
    elif area == "sheets":
        if action in ("get", "values"):
            result = await google.sheet_get(args.get("file_id") or "", args.get("cell_range") if action == "values" else None, account)
        elif action in google_sheet_actions:
            result = await google.sheet_action(action, file_id=args.get("file_id"), title=args.get("title"),
                                               cell_range=args.get("cell_range"), values=args.get("values"),
                                               requests=args.get("requests"), account=account)
        else:
            return "Unknown Google Sheets action."
    elif area == "forms":
        if action in ("get", "responses"):
            result = await google.form_get(args.get("file_id") or "", responses=action == "responses",
                                           page_token=args.get("page_token"), account=account)
        elif action in google_form_actions:
            result = await google.form_action(action, file_id=args.get("file_id"), title=args.get("title"),
                                              requests=args.get("requests"), published=args.get("published"), account=account)
        else:
            return "Unknown Google Forms action."
    elif area == "calendar":
        if action == "list_calendars":
            result = await google.calendar_list()
        elif action == "list_events":
            result = await google.calendar_events(args.get("calendar_ids") or [args.get("calendar_id") or "primary"],
                                                   args.get("start") or "", args.get("end") or "")
        else:
            result = await google.calendar_action(action, calendar_id=args.get("calendar_id") or "primary",
                                                  event_id=args.get("event_id"), event=args.get("event"), text=args.get("text"))
    else:
        return "Unknown Google Workspace area."
    rendered = json.dumps(result, ensure_ascii=False)
    rendered = rendered[:24000] + ("\n[Result truncated; narrow the request]" if len(rendered) > 24000 else "")
    if action in READS[area]:
        if ctx.turn_taint:
            ctx.turn_taint.mark("Google Workspace content")
        from core.untrusted import wrap_untrusted
        return wrap_untrusted("Google Workspace content", rendered)
    return rendered


google_drive_actions = frozenset({"create_folder", "rename", "move", "copy", "trash", "restore", "star", "unstar", "delete", "permissions", "share", "update_permission", "revoke", "revisions", "upload"})
google_sheet_actions = frozenset({"create", "update", "append", "clear", "batch"})
google_form_actions = frozenset({"create", "batch", "publish"})
google_calendar_actions = frozenset({"create", "update", "delete", "quick_add"})
