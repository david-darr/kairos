"""Discord comms channel — Phase 4's first adapter (David's onboarding
decision, 2026-08-31: Discord is the prompted default, but the core stays
channel-agnostic so Telegram/others are one more adapter, not a rewrite).

Unlike the v1 starter kit's channels/discord/bot.py (a separate standalone
process with its own bare Brain and no persistence), this runs inside the
same FastAPI process as an asyncio task and routes every message through the
real services/chat_service.py — so a Discord conversation gets the same
session persistence, vault-backed memory, and skills as any other chat, and
shows up in the normal Chats sidebar (one shared session per channel, via
session_manager.get_or_create_channel_session()) rather than being a
second, disconnected conversation store.

Multiple bots added 2026-09-01 (David's ask: "you should be able to see all
the bots you have connected to" — the original design only ever supported
one). Each configured bot (core/discord_bots_store.py) gets its own real
discord.Client, its own channel-session key (so two bots' conversations
don't collide into one shared session), and its own default model endpoint
— set explicitly in Settings, since a channel session otherwise has no
model chosen at all and chat_service.py's NO_MODEL_MESSAGE is exactly what
David hit messaging a connected bot with nothing configured.

Degrades gracefully: with no bots configured, start() is a no-op — matches
the "only wire what's configured" principle from the v1 wizard.

File attachments (added 2026-09-08, David's ask, porting voice-line's
discord_bot.py capability): any file type dropped into an allowed channel
gets staged via core/attachments.py's stage_file()/resolve_for_turn() —
the same pipeline the web Chat composer's own upload button uses — so a
Discord upload lands the model in the exact same place a browser upload
does: copied into the session's cwd, read with its normal file tools.
Unlike voice-line's version, this doesn't keep a separate
discord_attachments/ folder or write its own path-listing message — it
reuses chat_service.py's existing attachment handling instead of a second
implementation of the same idea.

Outbound file sending added 2026-09-10 (David's ask: image generation, then
Office/PDF file generation, for both Discord and chat) — see
_extract_generated_attachments(). Still scoped narrowly: only the app's own
save_generated_image/save_generated_file tool output gets attached back;
nothing else about outbound sending changed.

Agents (2026-10-05, core/channels/agent_routing.py): the bot's own allowed
user can address an agent by name ("Scout, ..."), give it a job ("Scout,
job: ..."), or reply to one of its notifications to answer it. Nobody else
can, and never in an "open" channel: agents run in Auto, so directing one
approves what it then does. Every other message of theirs is handled as before.

Everybody else is a guest, whatever the channel's mode, and so is everybody on a
bot with no allowed user: they get plain answers in a chat of their own
(core/channels/guest_chat.py).
"""
import asyncio
import logging
import os
import re

from core import attachments, discord_bots_store, events, image_gen
from core.channels import agent_routing, guest_chat
from services import chat_service

logger = logging.getLogger(__name__)

DISCORD_MESSAGE_LIMIT = 2000
# Same cap the web Chat composer's upload button enforces
# (routes/chat_routes.py's _MAX_ATTACHMENT_BYTES) — one shared limit for
# both entry points into core/attachments.py's staging pipeline.
MAX_ATTACHMENT_BYTES = 25 * 1024 * 1024
# Found live 2026-09-01: a bare fire-and-forget client.start() task has
# nowhere to send an exception, so one bad turn or a transient Discord
# hiccup killed the bot for good with zero visibility. Backing off between
# restart attempts keeps a persistently bad token from spin-looping.
RESTART_BACKOFF_SECONDS = 30

# Same patterns chat.js parses client-side (David's ask 2026-09-10: image
# generation, then Office/PDF file generation, for chat and Discord). Both
# tools always emit one of these two exact markdown shapes. Discord has no
# way to fetch a /generated-images/ or /generated-files/ path itself (they
# aren't public URLs), so this bot has to pull the real bytes off disk and
# attach them as genuine files.
GENERATED_IMAGE_RE = re.compile(r"!\[([^\]]*)\]\((/generated-images/[^\s)]+)\)")
GENERATED_FILE_RE = re.compile(r"(?<!!)\[([^\]]*)\]\((/generated-files/[^\s)]+)\)")


def _extract_generated_attachments(text: str) -> tuple[str, list[str]]:
    """Returns (text with the markdown stripped out, [local file paths]) for
    both generated images and generated files. Missing files are skipped
    rather than raising — a file that somehow isn't on disk shouldn't break
    the rest of the reply."""
    paths = []

    def _strip(base_dir: str):
        def _inner(match: "re.Match") -> str:
            from urllib.parse import unquote
            filename = os.path.basename(unquote(match.group(2)))
            candidate = os.path.join(base_dir, filename)
            if os.path.isfile(candidate):
                paths.append(candidate)
            return ""
        return _inner

    cleaned = GENERATED_IMAGE_RE.sub(_strip(image_gen.generated_dir()), text)
    cleaned = GENERATED_FILE_RE.sub(_strip(image_gen.generated_files_dir()), cleaned)
    # Collapse the whitespace a stripped-out inline link leaves behind
    # ("Two:  and" from "Two: ![x](...) and") into something that reads
    # naturally, without touching intentional paragraph breaks.
    cleaned = re.sub(r"[ \t]+", " ", cleaned).strip()
    return cleaned, paths

_clients: dict[str, object] = {}  # bot_id -> discord.Client
_tasks: dict[str, "asyncio.Task"] = {}  # bot_id -> supervisor task


def _chunk_message(text: str, limit: int = DISCORD_MESSAGE_LIMIT) -> list[str]:
    """Line-boundary-first chunking, matching voice-line's own discord_bot.py
    convention — Discord rejects any single message over 2000 characters."""
    if len(text) <= limit:
        return [text]
    chunks = []
    remaining = text
    while remaining:
        if len(remaining) <= limit:
            chunks.append(remaining)
            break
        split_at = remaining.rfind("\n", 0, limit)
        if split_at <= 0:
            split_at = limit
        chunks.append(remaining[:split_at])
        remaining = remaining[split_at:].lstrip("\n")
    return chunks


async def start() -> None:
    bots = discord_bots_store.list_bots()
    if not bots:
        logger.info("discord_channel: no bots configured, skipping (no-op by design)")
        return

    try:
        import discord
    except ImportError:
        logger.warning("discord_channel: bot(s) configured but the 'discord.py' package isn't installed")
        return

    for bot in bots:
        await _start_one(discord, bot)


def _should_respond(channel_id: str, author_id: str, channel_modes: dict, allowed_user_id) -> bool:
    """Pure so it's testable without a real discord.Client. channel_modes is
    {discord_channel_id: mode}, mode one of discord_bots_store.CHANNEL_MODES.
    A channel not in the dict (including every DM) keeps the original
    behavior: gated by allowed_user_id if one is set, open to anyone
    otherwise. "silent" always wins over "open" if a channel were ever
    misconfigured as both — checked first, unconditionally."""
    mode = channel_modes.get(channel_id, "normal")
    if mode == "silent":
        return False
    if mode == "open":
        return True
    return not allowed_user_id or author_id == allowed_user_id


def _is_the_person(message, allowed_user_id) -> bool:
    """Pure. Whether this bot's own allowed user wrote the message: Discord's
    own id of the author, never a name or anything in the text. With none set
    nobody is known, so nobody is, and a webhook or a bot never is. The
    channel's mode never decides it."""
    author = message.author
    if not allowed_user_id or getattr(message, "webhook_id", None) or getattr(author, "bot", False):
        return False
    return str(author.id) == str(allowed_user_id)


def _build_client(discord, bot: dict):
    channel_key = f"discord:{bot['id']}"
    allowed_user_id = bot.get("allowed_user_id")
    model_endpoint_id = bot.get("model_endpoint_id")
    channel_modes = {c["discord_channel_id"]: c["mode"] for c in bot.get("channels", [])}

    intents = discord.Intents.default()
    intents.message_content = True
    client = discord.Client(intents=intents)

    @client.event
    async def on_ready():
        logger.info("discord_channel: %s logged in as %s", bot["name"], client.user)
        events.emit("channel.connected", f"Discord bot {bot['name']} connected", bot_id=bot["id"])

    @client.event
    async def on_voice_state_update(member, before, after):
        # Voice calls (services/discord_voice.py): the linked person joining or leaving the bot's channel.
        try:
            from services import discord_voice
            discord_voice.notify_voice_state(bot["id"], str(member.id), getattr(before.channel, "id", None),
                                             getattr(after.channel, "id", None))
        except Exception:
            logger.exception("discord_channel: voice state dispatch failed")

    @client.event
    async def on_message(message):
        # Everything a message starts runs as the account that set this bot up (Multi-Account group 6).
        from core import accounts
        with accounts.as_account(discord_bots_store.account_of(bot)):
            await _on_message(message)

    async def _on_message(message):
        if message.author == client.user:
            return
        # Never a webhook or another bot: nobody is behind it, and two bots would answer each other for ever.
        if getattr(message, "webhook_id", None) or getattr(message.author, "bot", False):
            return
        if not _should_respond(str(message.channel.id), str(message.author.id), channel_modes, allowed_user_id):
            return
        # A message can be attachments with no text — Discord allows that.
        # Without this, an empty message.content still reached
        # chat_service.send_message() as a blank turn.
        if not message.content.strip() and not message.attachments:
            return
        # The one STOP (core/reach_me.py): the bot's own allowed user replying STOP or START, anywhere it is heard.
        if _is_the_person(message, allowed_user_id) and not message.attachments:
            from core import reach_me
            answer = reach_me.handle_reply(message.content, "discord")
            if answer is not None:
                await _send_reply(discord, message, answer, bot)
                return

        try:
            from core import tab_hooks
            from dataclasses import asdict
            from core.connectors.base import Inbound
            reference = getattr(message, "reference", None)
            parent = getattr(reference, "resolved", None)
            tab_hooks.emit_message({"kind": "discord", "connection_id": bot["id"]}, asdict(Inbound(
                conversation=str(message.channel.id), sender=str(message.author.id),
                sender_name=str(message.author), text=message.content,
                message_id=str(message.id), thread_id=str(getattr(reference, "message_id", None) or message.id),
                sent_at=message.created_at.isoformat(), source_url=message.jump_url,
                replying_to=getattr(parent, "content", "") or "")))
        except Exception:
            logger.exception("discord_channel: tab message dispatch failed")

        # Anyone but this bot's own allowed user gets plain words back, and nothing else
        # happens: no tools, no staged files, none of the person's chat.
        if not _is_the_person(message, allowed_user_id):
            async with message.channel.typing():
                try:
                    reply = await guest_chat.answer(channel_key, str(message.channel.id), bot["name"], message.content,
                                                    had_files=bool(message.attachments), model_endpoint_id=model_endpoint_id)
                except Exception:
                    logger.exception("discord_channel: %s failed to answer a guest", bot["name"])
                    reply = "Something went wrong on my end. Please try again later."
            await _send_words(message, reply, bot)
            return

        # Agents: only this bot's own allowed user, never in an open channel.
        trusted = _may_direct_agents(str(message.channel.id), str(message.author.id), channel_modes, allowed_user_id)
        if trusted and message.reference and message.content.strip():
            answered = await _answer_agent_reply(client, message)
            if answered is not None:
                await _send_reply(discord, message, answered, bot)
                return
        # "call me" / "/kairos call" from the bot's own allowed user (never in an open channel): join its voice channel.
        if trusted and not message.attachments:
            from services import discord_voice
            fresh = discord_bots_store.get_bot(bot["id"]) if discord_voice.is_call_request(message.content) else None
            if fresh and fresh.get("voice_channel_id"):
                refusal = await discord_voice.handle_call_request(discord_bots_store.account_of(fresh), fresh)
                if refusal:
                    await _send_reply(discord, message, refusal, bot)
                return
            # In a voice call with this bot right now: what they type is answered in the call.
            if message.content.strip() and discord_voice.typed_into_call(bot["id"], message.content):
                await _send_reply(discord, message, "Reading that into our call.", bot)
                return
        addressed = agent_routing.match_agent(message.content) if trusted else None
        if addressed:
            agent, rest = addressed
            attachment_ids = await _stage_attachments(message, bot)
            async with message.channel.typing():
                try:
                    # In a direct message nobody else reads or writes: there it is the owner's own word.
                    reply = await agent_routing.direct(agent, rest, channel_key, "Discord", attachment_ids,
                                                       theirs=str(getattr(message.channel, "type", "")) == "private")
                except Exception:
                    logger.exception("discord_channel: %s failed to reach agent %s", bot["name"], agent["name"])
                    reply = f"Something went wrong reaching {agent['name']} — check the app logs."
            await _send_reply(discord, message, reply, bot)
            return

        attachment_ids = await _stage_attachments(message, bot)
        try:
            shared = (discord_bots_store.get_bot(bot["id"]) or {}).get("was_open", True)
        except Exception:
            shared = True   # not known: a new chat of their own, never one others may have written in
        session_id = guest_chat.person_chat(channel_key, bot["name"], model_endpoint_id, others_could_write=bool(shared))
        from core import chat_archive; chat_archive.person_wrote(session_id)   # an archived chat comes back, as when they write in Kairos
        async with message.channel.typing():
            try:
                reply = await chat_service.send_message(session_id, message.content, attachment_ids)
            except Exception:
                logger.exception("discord_channel: %s failed to process message", bot["name"])
                reply = "Something went wrong on my end handling that — check the app logs."
        await _send_reply(discord, message, reply, bot)

    return client


async def _run_supervised(discord, bot: dict, token: str) -> None:
    while True:
        client = _build_client(discord, bot)
        _clients[bot["id"]] = client
        try:
            await client.start(token)
            logger.warning("discord_channel: %s's connection ended, restarting in %ss",
                            bot["name"], RESTART_BACKOFF_SECONDS)
        except asyncio.CancelledError:
            await client.close()
            raise
        except Exception:
            logger.exception("discord_channel: %s crashed, restarting in %ss",
                              bot["name"], RESTART_BACKOFF_SECONDS)
            events.emit("channel.crashed", f"Discord bot {bot['name']} crashed, restarting", level="warn", bot_id=bot["id"])
        finally:
            _clients.pop(bot["id"], None)
        await asyncio.sleep(RESTART_BACKOFF_SECONDS)


async def _start_one(discord, bot: dict) -> None:
    token = discord_bots_store.resolve_token(bot["id"])
    if not token:
        return

    _tasks[bot["id"]] = asyncio.create_task(_run_supervised(discord, bot, token))
    logger.info("discord_channel: starting %s (allowlist=%s, model=%s)",
                bot["name"], "on" if bot.get("allowed_user_id") else "off",
                "set" if bot.get("model_endpoint_id") else "none")


def _may_direct_agents(channel_id: str, author_id: str, channel_modes: dict, allowed_user_id) -> bool:
    """Pure, like _should_respond. Agents act without asking, so only the
    bot's explicitly allowed user may address them, and never in a channel
    set to answer anyone."""
    return bool(allowed_user_id) and author_id == str(allowed_user_id) and channel_modes.get(channel_id) != "open"


async def _answer_agent_reply(client, message) -> "str | None":
    """A reply to one of this bot's agent notifications answers it. None
    when the replied-to message is not ours or carries no reply code."""
    reference = message.reference
    replied = reference.resolved if getattr(reference.resolved, "content", None) is not None else None
    if replied is None and reference.message_id:
        try:
            replied = await message.channel.fetch_message(reference.message_id)
        except Exception:
            return None
    if replied is None or replied.author != client.user:
        return None
    return agent_routing.answer_reply(replied.content, message.content)


async def _stage_attachments(message, bot: dict) -> list[str]:
    """Any file type, matching The Bridge's discord_bot.py convention —
    this bot's job is only to get the bytes staged, not to parse them.
    stage_file()/resolve_for_turn() is the same pipeline the web Chat
    composer's own attach-files button uses (see core/attachments.py), so a
    Discord upload and a browser upload land the model in the exact same
    place: copied into the session's cwd, read with its normal file tools."""
    attachment_ids: list[str] = []
    for att in message.attachments:
        if att.size > MAX_ATTACHMENT_BYTES:
            await message.channel.send(f"Couldn't attach {att.filename}: file too large (25MB max)")
            continue
        try:
            content = await att.read()
            staged = attachments.stage_file(att.filename, content)
            attachment_ids.append(staged["id"])
        except Exception as e:
            logger.exception("discord_channel: %s failed to download an attachment", bot["name"])
            await message.channel.send(f"Couldn't download {att.filename}: {e}")
    return attachment_ids


async def _send_words(message, reply: str, bot: dict) -> None:
    """A guest's reply is sent exactly as written: a file link in it is words,
    never a file of the person's to attach (_send_reply does that)."""
    try:
        for chunk in _chunk_message(reply):
            await message.channel.send(chunk)
    except Exception:
        logger.exception("discord_channel: %s failed to send its reply", bot["name"])


async def _send_reply(discord, message, reply: str, bot: dict) -> None:
    # Found live 2026-09-01: this send was unguarded, so a failure here
    # (a network blip, a stale channel reference, a transient Discord
    # API error) after a long-running turn silently dropped the reply
    # with no trace anywhere.
    try:
        text, attachment_paths = _extract_generated_attachments(reply)
        # A reply that's nothing but the generated-image/file markdown
        # leaves text empty after stripping it - Discord rejects a
        # genuinely empty message (no content, no embed, no attachment
        # yet at this point), so only send if there's real text left.
        if text:
            for chunk in _chunk_message(text):
                await message.channel.send(chunk)
        # Real attachments, not a link to a local path Discord could
        # never fetch itself (see GENERATED_IMAGE_RE/GENERATED_FILE_RE's
        # comment) - each sent as its own message so multiple
        # images/files in one reply don't get silently dropped by
        # Discord's per-message attachment cap.
        for path in attachment_paths:
            await message.channel.send(file=discord.File(path))
    except Exception:
        logger.exception("discord_channel: %s failed to send its reply", bot["name"])


async def _send_all(target, text: str) -> None:
    """Every piece of a message nobody asked for in Discord. When one of them may have arrived although it failed, or an
    earlier one is there, email_send.Unconfirmed: sending it all again would repeat what they have. PartSent, a kind of it,
    says which pieces surely did not go out."""
    import aiohttp
    from core.email_send import PartSent, Unconfirmed
    chunks = _chunk_message(text)
    for at, chunk in enumerate(chunks):
        try:
            await target.send(chunk)
        except Exception as error:
            status = getattr(error, "status", None)
            silent = status in (502, 504, 524) if isinstance(status, int) else (
                isinstance(error, (aiohttp.ClientError, asyncio.TimeoutError, OSError)) and not isinstance(error, aiohttp.ClientConnectorError))
            rest = "\n".join(chunks[at + 1 if silent else at:])
            why = f"Discord gave no answer after it was given {'a part of ' if len(chunks) > 1 else ''}the message, so it may have arrived."
            if rest and (at or silent):
                raise PartSent(why if silent else "Discord took only the first part of the message.", rest, silent) from error
            if silent:
                raise Unconfirmed(why) from error
            raise


async def send_direct_message(text: str) -> bool:
    """Proactive send (David's ask 2026-08-31: task output delivered to a
    comms channel) — DMs whichever configured bot has an allowed_user_id
    set (the one Discord identity that bot already trusts), first match.
    Returns False (not an exception) on any failure — a delivery miss
    shouldn't take down whatever called it (e.g. the task scheduler). Only a send that may have arrived raises
    (email_send.Unconfirmed)."""
    from core.email_send import Unconfirmed
    for bot in discord_bots_store.list_bots():
        client = _clients.get(bot["id"])
        allowed_user_id = bot.get("allowed_user_id")
        # Only this account's own bots (Multi-Account group 6): one account's task never DMs through another's.
        if not client or not allowed_user_id or not discord_bots_store.mine(bot):
            continue
        try:
            user = await client.fetch_user(int(allowed_user_id))
            await _send_all(user, text)
            return True
        except Unconfirmed:
            raise
        except Exception:
            logger.exception("discord_channel: send_direct_message failed for %s", bot["name"])
    return False


async def send_to_named_channel(bot_id: str, entry_id: str, text: str) -> bool:
    """Proactive send to one of a bot's configured named channels (David's
    ask 2026-09-10: always post the daily brief to a specific channel, not
    just DM the allowed user). Returns False on any failure or unknown
    bot/channel/client, same "delivery miss shouldn't take the caller down"
    contract as send_direct_message."""
    from core.email_send import Unconfirmed
    client = _clients.get(bot_id)
    if not client:
        return False
    bot = discord_bots_store.get_bot(bot_id)
    if not bot or not discord_bots_store.mine(bot):  # another account's bot (Multi-Account group 6)
        return False
    entry = next((c for c in bot.get("channels", []) if c["id"] == entry_id), None)
    if not entry:
        return False
    try:
        channel_id = int(entry["discord_channel_id"])
        channel = client.get_channel(channel_id) or await client.fetch_channel(channel_id)
        await _send_all(channel, text)
        return True
    except Unconfirmed:
        raise
    except Exception:
        logger.exception("discord_channel: send_to_named_channel failed for bot %s channel entry %s", bot_id, entry_id)
        return False


def connected_bots(mine_only: bool = False) -> list[str]:
    """Names of bots with a live client whose gateway connection is actually
    up (not just a supervisor task that exists) — /api/system/status's live
    Discord health, distinct from diagnostics' static "configured" bool.
    `mine_only` keeps the bots of the account this work runs as: a signed-in
    person never sees another account's bot names."""
    live = []
    for bot in discord_bots_store.list_bots():
        if mine_only and not discord_bots_store.mine(bot):
            continue
        client = _clients.get(bot["id"])
        # is_ready(), not is_closed() — is_closed() is False from construction
        # onward, so it would report "connected" while still logging in or
        # mid-reconnect; is_ready() only flips true once the gateway session
        # is actually established.
        if client is not None and getattr(client, "is_ready", lambda: False)():
            live.append(bot["name"])
    return live


async def stop() -> None:
    try:
        from services import discord_voice
        await discord_voice.leave_all()
    except Exception:
        logger.exception("discord_channel: leaving voice channels failed")
    # Cancel the supervisor tasks first — otherwise a deliberate stop just
    # looks like a crash to _run_supervised and it restarts the bot right
    # back up.
    for bot_id, task in list(_tasks.items()):
        task.cancel()
    for task in list(_tasks.values()):
        try:
            await task
        except asyncio.CancelledError:
            pass
        except Exception:
            logger.exception("discord_channel: error stopping a bot")
    _tasks.clear()
    _clients.clear()


async def restart() -> None:
    """Called by the Settings routes after adding/editing/removing a bot, so
    a config change takes effect immediately rather than needing a full app
    restart."""
    await stop()
    await start()
