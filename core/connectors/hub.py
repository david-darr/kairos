"""Runs the configured connectors and decides what every incoming message
means, the same way for every platform (see core/connectors/base.py).

The rules match Discord's (core/channels/discord_channel.py):
- A message from anyone not on the connector's allow list is ignored,
  unless the connector was explicitly opened to anyone.
- Allow-listed senders on a connector that is not open may address agents
  (core/channels/agent_routing.py): talk to one, give it a job, or reply to
  its notification. Agents run in Auto, so nobody else ever can.
- Everything else from an allow-listed sender is an everyday chat, one per
  conversation, non-admin - the same as a Discord channel's chat.
- Anyone else on an open connector is a guest: plain answers in a chat of
  their own, and nothing else (core/channels/guest_chat.py).
"""
import asyncio
import logging
import time
from typing import Optional

from core import attachments, events
from core.channels import agent_routing, guest_chat
from core.connectors import store
from core.connectors.base import Connector, ConnectorError, Inbound, may_have_arrived

logger = logging.getLogger(__name__)

RESTART_BACKOFF = (5, 15, 60, 300)


def chunk(text: str, limit: int) -> list[str]:
    """Split on paragraph, then line, then hard boundaries."""
    text = text or ""
    pieces = []
    while len(text) > limit:
        cut = text.rfind("\n\n", 0, limit)
        if cut <= 0:
            cut = text.rfind("\n", 0, limit)
        if cut <= 0:
            cut = limit
        pieces.append(text[:cut].rstrip())
        text = text[cut:].lstrip("\n")
    if text.strip():
        pieces.append(text)
    return pieces


class Hub:
    def __init__(self, kinds: dict, transport=None):
        self.kinds = kinds
        self.transport = transport  # tests: one mock transport for every adapter
        self.adapters: dict[str, Connector] = {}
        self.tasks: dict[str, asyncio.Task] = {}
        self.status: dict[str, dict] = {}
        self._background: set = set()

    # -- lifecycle -----------------------------------------------------------------

    def build(self, record: dict) -> Connector:
        cls = self.kinds.get(record["kind"])
        if cls is None:
            raise ConnectorError(f"unknown platform: {record['kind']}")
        return cls(record, store.secrets_of(record), self, self.transport)

    async def start_all(self) -> None:
        for record in store.list_records():
            if record.get("enabled"):
                await self.start(record["id"])

    async def start(self, connector_id: str) -> None:
        await self.stop(connector_id)
        record = store.get_record(connector_id)
        if record is None or not record.get("enabled"):
            self._set(connector_id, "off")
            return
        try:
            adapter = self.build(record)
        except Exception as e:  # a bad saved setting must not stop the app
            self._set(connector_id, "error", str(e))
            return
        self.adapters[connector_id] = adapter
        self.tasks[connector_id] = asyncio.get_running_loop().create_task(self._supervise(adapter))

    async def stop(self, connector_id: str) -> None:
        task = self.tasks.pop(connector_id, None)
        self.adapters.pop(connector_id, None)
        if task:
            task.cancel()
            try:
                await task
            except (asyncio.CancelledError, Exception):
                pass
        self._set(connector_id, "off")

    async def stop_all(self) -> None:
        for connector_id in list(self.tasks):
            await self.stop(connector_id)

    async def _supervise(self, adapter: Connector) -> None:
        """Run the receive loop; on failure, record why and try again later
        rather than giving up or spinning."""
        connector_id, failures = adapter.record["id"], 0
        while True:
            self._set(connector_id, "connected" if not adapter.two_way or adapter.webhook else "listening")
            try:
                await adapter.run()
                return
            except asyncio.CancelledError:
                raise
            except Exception as e:
                failures += 1
                delay = RESTART_BACKOFF[min(failures, len(RESTART_BACKOFF)) - 1]
                self._set(connector_id, "error", f"{e} (retrying in {delay}s)")
                logger.warning("connector %s (%s) stopped: %s", adapter.record["name"], adapter.kind, e)
                await asyncio.sleep(delay)

    def _set(self, connector_id: str, state: str, detail: str = "") -> None:
        current = self.status.get(connector_id, {})
        self.status[connector_id] = {**current, "state": state, "detail": detail, "since": time.time()}

    # -- messages ------------------------------------------------------------------

    async def receive(self, adapter: Connector, inbound: Inbound) -> None:
        # Everything a message starts runs as the account that set this connector up (Multi-Account group 6).
        from core import accounts
        from core.connectors import store as connector_store
        with accounts.as_account(connector_store.account_of(adapter.record)):
            await self._receive(adapter, inbound)

    async def _receive(self, adapter: Connector, inbound: Inbound) -> None:
        record = adapter.record
        allowed = {sender for sender in record.get("allowed_senders") or [] if sender}   # a message can come without a sender
        open_to_anyone = bool(record.get("open"))
        unconfirmed = inbound.sender.removeprefix("unverified:") if inbound.sender.startswith("unverified:") else ""
        if unconfirmed in allowed:   # shown on the connector's page: it may have been the person's own mail
            self.status.setdefault(record["id"], {})["ignored"] = (
                f"A message from {unconfirmed} did not count as yours: your mail server did not confirm the sender. If you wrote it, "
                "fill in your mail server's name in this page's settings and send it again.")
        elif inbound.sender in allowed:
            self.status.get(record["id"], {}).pop("ignored", None)
        if inbound.sender not in allowed and not open_to_anyone:
            logger.info("connector %s: ignored a message from %s (not on the allow list)", record["name"], inbound.sender)
            return
        self.status.setdefault(record["id"], {})["last_message_at"] = time.time()
        text = (inbound.text or "").strip()
        if not text and not inbound.attachments:
            return
        if await self._stop_or_start(adapter, inbound, text, allowed):
            return
        from dataclasses import asdict
        from core import tab_hooks
        tab_hooks.emit_message({"kind": "connector", "connection_id": record["id"]}, asdict(inbound))
        if inbound.sender not in allowed:
            await self._answer_guest(adapter, inbound, text)
            return
        trusted = not open_to_anyone
        try:
            reply = await self._reply(adapter, inbound, text, trusted)
        except Exception:
            logger.exception("connector %s failed to handle a message", record["name"])
            reply = "Something went wrong on my end handling that. Check the app logs."
        if reply:
            await self.send_reply(adapter, inbound.conversation, reply)

    async def _answer_guest(self, adapter: Connector, inbound: Inbound, text: str) -> None:
        """A sender the person has not named, on an open connector: who wrote decides, so no tools, no staged files and
        none of the person's chat. The reply goes out as written; a file link in it is never turned into a file."""
        record = adapter.record
        try:
            reply = await guest_chat.answer(f"conn:{record['id']}", inbound.conversation, record["name"], text,
                                            had_files=bool(inbound.attachments),
                                            model_endpoint_id=record.get("model_endpoint_id"))
        except Exception:
            logger.exception("connector %s failed to answer a guest", record["name"])
            reply = "Something went wrong on my end. Please try again later."
        for piece in chunk(reply, adapter.message_limit):
            await adapter.send(inbound.conversation, piece)

    async def _stop_or_start(self, adapter: Connector, inbound: Inbound, text: str, allowed: set) -> bool:
        """The one STOP (core/reach_me.py): STOP or START from the person themselves (an allowed sender, or the
        sender this connector delivers to; others may write in the same group) pauses or resumes every proactive message and call from this account's
        bots. True when it was one, so it goes no further."""
        if inbound.attachments or not inbound.sender or (inbound.sender not in allowed and inbound.sender != adapter.default_target):
            return False
        from core import reach_me
        sms = adapter.kind == "sms"
        answer = reach_me.handle_reply(text, adapter.kind, sms=sms)
        if answer is None:
            return False
        logger.info("connector %s: the person replied %s", adapter.record["name"], reach_me.command_of(text, sms=sms))
        if not sms:      # Twilio answers STOP and START on texts itself, and blocks texts after STOP until START
            try:
                await self.send_reply(adapter, inbound.conversation, answer)
            except Exception:
                logger.exception("connector %s: could not confirm a STOP or START", adapter.record["name"])
        return True

    async def _reply(self, adapter: Connector, inbound: Inbound, text: str, trusted: bool) -> Optional[str]:
        record = adapter.record
        if trusted and inbound.replying_to and text:
            answered = agent_routing.answer_reply(inbound.replying_to, text)
            if answered is not None:
                return answered
        ids = self._stage(inbound)
        addressed = agent_routing.match_agent(text) if trusted else None
        if addressed:
            agent, rest = addressed
            # The owner's own words: alone with Kairos, and the one person let in, or the one it writes to.
            owner = {sender for sender in record.get("allowed_senders") or [] if sender} == {inbound.sender} \
                or inbound.sender == adapter.default_target
            return await agent_routing.direct(agent, rest, f"conn:{record['id']}", adapter.label, ids,
                                              theirs=bool(inbound.sender) and inbound.private and owner)
        from services import chat_service
        # A conversation named after its sender is a direct one: nobody else ever wrote there.
        shared = bool(record.get("was_open")) and inbound.conversation != inbound.sender
        session_id = guest_chat.person_chat(f"conn:{record['id']}:{inbound.conversation}", f"{record['name']} ({adapter.label})",
                                            record.get("model_endpoint_id"), others_could_write=shared)
        from core import chat_archive; chat_archive.person_wrote(session_id)   # an archived chat comes back, as when they write in Kairos
        return await chat_service.send_message(session_id, text, ids)

    @staticmethod
    def _stage(inbound: Inbound) -> list[str]:
        ids = []
        for filename, content in inbound.attachments:
            try:
                ids.append(attachments.stage_file(filename, content)["id"])
            except Exception:
                logger.exception("connector: could not stage attachment %s", filename)
        return ids

    async def send_reply(self, adapter: Connector, conversation: str, reply: str) -> None:
        """Text in the platform's size limit; files Kairos generated are
        uploaded where the platform allows it, else named. An error on the way carries `part_gone` and `rest`, the pieces after it."""
        gone = False
        from core.channels.discord_channel import _extract_generated_attachments
        text, paths = _extract_generated_attachments(reply)
        for path in paths:
            try:
                if await adapter.send_file(conversation, path):
                    gone = True
                    continue
            except Exception:
                logger.exception("connector %s could not upload %s", adapter.record["name"], path)
            import os
            text += f"\n(Saved in Kairos: {os.path.basename(path)})"
        pieces = chunk(text, adapter.message_limit)
        for at, piece in enumerate(pieces):
            try:
                await adapter.send(conversation, piece)
            except Exception as e:
                e.part_gone, e.rest = gone, "\n".join(pieces[at if not may_have_arrived(e) else at + 1:])
                raise
            gone = True

    async def deliver(self, connector_id: str, text: str) -> bool:
        """Task output and agent notifications to the connector's default
        destination. False, never an exception, on any failure. Only a send that got no answer raises (email_send.Unconfirmed):
        it may have arrived, so whoever asked must not send it again. PartSent, a kind of it, says which pieces surely did not."""
        from core.email_send import PartSent, Unconfirmed
        adapter = self.adapters.get(connector_id)
        from core.connectors import store as connector_store
        # Only this account's own connectors (Multi-Account group 6): the outbox sends as the row's account.
        if adapter is None or not adapter.default_target or not connector_store.mine(adapter.record):
            return False
        try:
            await self.send_reply(adapter, adapter.default_target, text)
            return True
        except Exception as e:
            gone, rest, unsure = getattr(e, "part_gone", False), getattr(e, "rest", ""), may_have_arrived(e)
            if gone or unsure:
                name = adapter.record["name"]
                logger.warning("connector %s: a message, or a part of it, may have arrived: %s", name, type(e).__name__)
                why = f"{name} gave no answer after it was given {'a part of ' if gone or rest else ''}the message, so it may have arrived."
                if rest:
                    raise PartSent(why if unsure else f"{name} took only the first part of the message: {e}", rest, unsure) from e
                if isinstance(e, Unconfirmed):
                    raise
                raise Unconfirmed(why) from e
            logger.warning("connector %s: delivery failed: %s", adapter.record["name"], e)
            events.emit("connector.delivery_failed", f"{adapter.record['name']}: delivery failed: {e}", level="error")
            return False

    def spawn(self, adapter: Connector, inbound: Inbound) -> None:
        """Handle a webhook's message after the webhook has been answered:
        platforms give up on a webhook within seconds, a model turn takes
        longer."""
        task = asyncio.get_running_loop().create_task(self.receive(adapter, inbound))
        self._background.add(task)
        task.add_done_callback(self._background.discard)

    async def webhook(self, connector_id: str, method: str, headers: dict, query: dict, body: bytes):
        adapter = self.adapters.get(connector_id)
        if adapter is None or not adapter.webhook:
            return 404, b"not found", "text/plain"
        return await adapter.handle_webhook(method, headers, query, body)
