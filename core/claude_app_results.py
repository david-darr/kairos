"""What Claude Code's own connector calls returned, for core/app_results.py (host feature `chat_app_results`).

Claude Code connects to MCP servers and calls their tools itself; Kairos sees the call and its result pass by in the
stream (measured with 2.1.310, specs/connector-results.md). The typed result travels on the message, not in the block a
model reads. Files other than pictures arrive as a line that names where Claude Code saved them: only a path inside this
conversation's own folder is opened, since an app can write such a line too. Progress is not passed on.

A bot's connector calls and Kairos's own tools do not come through here: core/mcp_bridge.py records the first, and the
second are no app's.
"""
import asyncio
import logging
import re
from pathlib import Path
from typing import Optional

from core import app_results, app_spend, app_views, bot_tool_catalog

logger = logging.getLogger(__name__)

STATUS_SECONDS, READ_SECONDS = 15, 25
_OWN = ("mcp__hive_mind__", f"mcp__{bot_tool_catalog.PROXY_SERVER}__")


def _plain(name: str) -> str:
    return re.sub(r"[^a-zA-Z0-9_-]", "_", str(name or ""))


class Watcher:
    """One Claude connection's connector calls. Nothing here is awaited by the stream that calls it."""

    def __init__(self, brain):
        self._brain = brain
        self._open: dict[str, "app_results.Call"] = {}
        self._waits: set[str] = set()       # the person is being asked, or said no: this can come before the call is seen here
        self._refused: set[str] = set()
        self._paid: dict[str, str] = {}     # paid calls that are out: call id -> its number (core/app_spend.py)
        self._about: dict[str, Optional[dict]] = {}     # what the person said yes to, for a call that is not seen here yet
        self._seen: set[str] = set()        # Claude Code sends a message again after a retry: one call stays one record
        self._conversation: Optional[str] = None
        self._status: Optional[asyncio.Task] = None

    def saw(self, message) -> None:
        """Any message names the conversation it belongs to, which is where its files are kept."""
        if type(message).__name__ == "ResultMessage":     # the turn is over: nothing of it is waited for any more
            self._open.clear(), self._waits.clear(), self._refused.clear(), self._seen.clear()
            self.unanswered()
        found = getattr(message, "session_id", None)
        if isinstance(found, str) and re.fullmatch(r"[0-9a-fA-F-]{8,64}", found):
            self._conversation = found

    def started(self, call_id: str, name: str, arguments: dict) -> None:
        if not name.startswith("mcp__") or name.startswith(_OWN) or not app_results.enabled():
            return
        if call_id in self._refused:
            self._refused.discard(call_id)
            return
        if call_id in self._seen:
            return
        self._seen.add(call_id)
        item, tool = registered(name, self._brain.integration_ids)
        from core import connector_modes
        call = app_results.begin(self._brain.session_id, name, arguments, server=item["name"] if item else "", name=tool,
                                 item=item, read=connector_modes.kind_of(item, tool) == "read", admin=self._brain.is_admin)
        if call is not None:
            call.sent = call_id not in self._waits
            self._open[call_id] = call
            if call_id in self._paid:
                call.paid_for(self._about.pop(call_id, None))
                app_spend.goes_with(self._paid[call_id], call.copy())

    def paid(self, call_id: str, server: str, tool: str, arguments: dict, connection: Optional[str] = None, about: Optional[dict] = None) -> None:
        """The person said yes to a call that is paid for: it goes out now. `about`: app_spend.told."""
        call = self._open.get(call_id)
        if call is not None:
            call.paid_for(about)
        else:
            self._about[call_id] = about
        self._paid[call_id] = app_spend.going_out(server, tool, arguments, self._brain.session_id, call.copy() if call else None, connection, asked=about)

    def unanswered(self) -> None:
        """The turn or the connection is over: what is still out got no answer."""
        for ident in self._paid.values():
            app_spend.ended(ident, False)
        self._paid.clear(), self._about.clear()

    def asking(self, call_id) -> None:
        """The person is being asked first: until they answer, nothing went out."""
        if call_id:
            self._waits.add(call_id)
            if call_id in self._open:
                self._open[call_id].sent = False

    def answered(self, call_id, allowed: bool) -> None:
        self._waits.discard(call_id)
        call = self._open.get(call_id)
        if call is not None:
            call.went_out() if allowed else call.drop()
        elif not allowed:
            self._refused.add(call_id)

    def finished(self, call_id: str, block, message) -> None:
        call, failed = self._open.pop(call_id, None), bool(getattr(block, "is_error", False))
        lost = failed and app_results.no_answer(getattr(block, "content", None))    # nothing that says what became of it
        app_spend.ended(self._paid.pop(call_id, None), not lost)
        if call is None:
            return
        if lost and call.may_have_happened:
            call.failed(app_results.text_of(getattr(block, "content", None)), uncertain=True)
            return
        blocks = [one for one in getattr(message, "content", None) or () if getattr(one, "tool_use_id", None)]
        whole = getattr(message, "tool_use_result", None) if len(blocks) == 1 else None
        raw = dict(whole) if isinstance(whole, dict) else {"content": getattr(block, "content", None)}
        if raw.get("content") is None:
            raw["content"] = getattr(block, "content", None)
        raw["isError"] = failed
        call.finished(raw, saved_in=self._files(), view=None if raw["isError"] or not app_views.enabled() else lambda: self._page(call))

    def _files(self) -> Optional[Path]:
        from core import cli_env
        if not self._conversation:
            return None
        root = Path(cli_env.claude_dir(self._brain.cli_account)) / "projects"
        try:
            return next((found for found in root.glob(f"*/{self._conversation}/tool-results") if found.is_dir()), None)
        except OSError:
            return None

    async def _servers(self) -> list:
        """Claude Code's list of servers and their tools, asked for once a connection (it holds what each tool declares)."""
        if self._status is None or (self._status.done() and (self._status.cancelled() or self._status.exception())):
            self._status = asyncio.ensure_future(asyncio.wait_for(self._brain._client.get_mcp_status(), STATUS_SECONDS))
        return (await asyncio.shield(self._status)).get("mcpServers") or []

    async def tools_beside(self, name: str) -> Optional[list]:
        """What Claude Code lists of the server behind this tool name, a claude.ai connector that Kairos holds no record of:
        [{"name", "description", "read_only"}], or None when the list does not come."""
        server = name[5:].partition("__")[0]
        try:
            found = next((one for one in await asyncio.wait_for(self._servers(), 8) if _plain(one.get("name")) == server), None)
        except Exception:
            return None
        return [{"name": str(one.get("name") or ""), "description": str(one.get("description") or ""),
                 "read_only": (one.get("annotations") or {}).get("readOnly") is True} for one in (found or {}).get("tools") or []] or None

    async def _page(self, call) -> Optional[tuple]:
        """The page this tool names: (address, reader, whether its buttons can call), or None."""
        server, _, tool = call.record["tool"][5:].partition("__")
        found = next((one for one in await self._servers() if _plain(one.get("name")) == server), None)
        spec = next((one for one in (found or {}).get("tools") or [] if _plain(one.get("name")) == tool), None)
        uri = (app_views.tool_ui((spec or {}).get("_meta")) or {}).get("uri")
        if not uri:
            return None
        if call.item:
            from core import integrations, mcp_client
            config = integrations.list_mcp_servers_runtime([call.item["id"]]).get(call.item["name"])
            if config:
                return uri, lambda address: mcp_client.read_resource(config, address), True
        client = self._brain._client

        async def through_claude(address: str) -> dict:
            # A claude.ai connector: only Claude Code holds its sign-in. Its page is shown; its buttons cannot call.
            return await asyncio.wait_for(client._query._send_control_request(
                {"subtype": "mcp_read_resource", "serverName": found["name"], "uri": address}), READ_SECONDS)
        return uri, through_claude, False


def registered(name: str, only_ids, records: Optional[dict] = None) -> tuple[Optional[dict], str]:
    """(the connector on Settings > Connectors behind a Claude tool name, or None; the tool's own name). `records`: the
    connectors, for a caller that asks about many tools at once."""
    from core import integrations
    server, _, tool = name[5:].partition("__")
    for item in (integrations._load() if records is None else records).values():
        if item.get("kind") != "mcp_server" or (only_ids is not None and item["id"] not in only_ids) or _plain(item["name"]) != server:
            continue
        own = next((one for one in item.get("discovered_tools") or {} if integrations.claude_tool_name(item["name"], one) == name), tool)
        return item, own
    return None, tool
