"""Where a bot's model choice meets a turn (2.4.0; the rules are services/bot_model_choice.py, the waiting jobs
services/bot_model_holds.py). Every way a bot runs passes one of these two:

- a chat turn: `before_chat` picks, and writes the pick on the conversation's own model fields, so everything that
  reads them (the connection, compaction, the context meter) follows. services/chat_service.py calls it first.
- a background run (a routine, a card, a goal): `TaskBrain`, what core/task_scheduler.py's _task_brain returns for
  such a bot. It picks when it connects and offers the ordinary brain's interface.

Both try the list's other usable models only while nothing has started, and both raise ModelsUnavailable when none is
left. With the choice off neither changes anything.
"""
from __future__ import annotations

import contextlib
import logging
from typing import Optional

from services import bot_model_choice as choice
from services.bot_model_holds import ModelsUnavailable

logger = logging.getLogger(__name__)

_next_run: dict[str, str] = {}   # task id -> the model key a person asked its next run to use


class Refused(RuntimeError):
    """A provider's refusal (signed out, at a limit) before anything came back: the turn did not start."""
    recoverable = True


def not_started(error) -> bool:
    """A failure before the first event that another model may take over: a transport refusal, or the provider saying
    it is signed out or at its limit. The caller has seen that nothing came back."""
    from core import runs
    from core.atomic_io import busy_store
    from services import bot_fallback
    if busy_store(error):
        return False        # a file of Kairos's own, whichever model is asked
    if bot_fallback.recoverable(error) or isinstance(error, (Refused, bot_fallback.NotStarted)):
        return True
    return runs.error_class(f"{type(error).__name__}: {error}") in ("auth", "rate_limit")


def _bot(agent_id: Optional[str]) -> Optional[dict]:
    from services.agent_service import agent_service
    return agent_service.get(agent_id) if agent_id else None


THREAD_KEYS = ("model_pin", "model_pick", "model_once")   # what a choosing bot keeps on a conversation's `thread`


def can_start(agent_id: Optional[str]) -> bool:
    """False while a bot that picks its models has none it can use."""
    bot = _bot(agent_id)
    return not choice.on(bot) or bool(choice.usable(bot))


def may_use(agent_id: Optional[str], endpoint_id: Optional[str], model: Optional[str] = None) -> bool:
    """Whether a bot may run on this model at all (a call, a helper). Always true while its choice is off."""
    bot = _bot(agent_id)
    if not choice.on(bot):
        return True
    return bool(endpoint_id) and any(choice.key(e) == choice.key({"endpoint_id": endpoint_id, "model": model})
                                     for e in choice.allowed(bot))


class CallRefused(RuntimeError):
    """A call that may not start on the model asked for, or on any; the words are for the person."""


def _names(bots: list[dict], end: str = "") -> str:
    said = [bot["name"] + end for bot in bots]
    return said[0] if len(said) == 1 else f"{', '.join(said[:-1])} and {said[-1]}"


def call_models(bot_ids: list[str]) -> tuple[list[dict], list[dict]]:
    """(the bots of a call that keep to their own list, the models on all of their lists). A bot whose choice is off
    allows any model. Raises CallRefused when several have none in common."""
    bots = [bot for bot in map(_bot, bot_ids) if choice.on(bot)]
    entries = choice.shared(bots) if bots else []
    if len(bots) > 1 and not entries:
        raise CallRefused(f"{_names(bots)} have no model in common, so they cannot be in one call. "
                          "Put the same model on each one's list in Access.")
    return bots, entries


def for_call(bot_ids: list[str], endpoint_id: str, model: Optional[str], session: Optional[dict] = None):
    """(connection, model, exact, why) a call runs on; the bot it opens with first. Nobody with a list of their own: as asked.
    Else the model must be on every such list, and exactly it runs. None named: what the person set on this
    conversation, else the bot's last pick there, else its default. `why` is empty when
    the person set it. Raises CallRefused."""
    bots, entries = call_models(bot_ids)
    if not bots:
        return endpoint_id, model, False, ""
    if endpoint_id:
        lacking = [bot for bot in bots if not may_use(bot["id"], endpoint_id, model)]
        if lacking:
            whose = "this bot's list. Its owner" if len(bot_ids) == 1 else \
                f"{_names(lacking, chr(39) + 's')} list{'s' if len(lacking) > 1 else ''}. The owner"
            raise CallRefused(f"That model is not on {whose} can add it in Access.")
        return endpoint_id, exact(endpoint_id, model), True, ""
    bot, session = bots[0], session or {}
    entry, states, why = choice.without_asking(bot, entries=entries, wanted=picked_by_person(session, bot),
                                               before=(session.get("thread") or {}).get("model_pick"))
    if entry is None:
        raise CallRefused(str(ModelsUnavailable(bot, states)) if len(bots) == 1 else
                          f"None of the models that {_names(bots)} share can be used right now.")
    if why == "default" and choice.key(entry) != choice.key(choice.allowed(bot)[0]):
        why = "on every bot's list"   # its own default is not on the others' lists
    return entry["endpoint_id"], exact(entry["endpoint_id"], entry.get("model")), True, why


def exact(endpoint_id: str, model: Optional[str]) -> Optional[str]:
    """The model a list entry runs, by name; None: the connection's own default."""
    return choice.selection({"endpoint_id": endpoint_id, "model": model})["model_override"] or None


# -- chats ---------------------------------------------------------------------------------------------------

def _session_key(session: dict, bot: dict) -> Optional[str]:
    """The model the conversation is on, as a list key."""
    endpoint_id = session.get("model_endpoint_id")
    if not endpoint_id:
        return None
    override = session.get("model_override")
    if override is None and endpoint_id == bot.get("endpoint_id"):
        override = bot.get("model_override")
    return choice.key({"endpoint_id": endpoint_id, "model": override or None})


def picked_by_person(session: dict, bot: dict) -> Optional[str]:
    """The key of the model the person set on this conversation, when it is on the list; else None."""
    key = (session.get("thread") or {}).get("model_pin")
    return key if key and any(choice.key(e) == key for e in choice.allowed(bot)) else None


def pin(session_id: str, bot: dict, endpoint_id: str, model: Optional[str]) -> None:
    """The person picked this conversation's model (services/chat_controls.py)."""
    from core.session_manager import session_manager
    key = choice.key({"endpoint_id": endpoint_id, "model": model or None})
    session_manager.update_thread(session_id, lambda t: (t.pop("model_pick", None), t.update(model_pin=key)))


def keep_picks(bot: dict) -> None:
    """The choice was just turned on: a conversation the person had switched to another model stays on it, an ordinary
    chat the bot answers in too."""
    from core import session_manager_store as store
    from core.session_manager import session_manager
    from services import bot_threads, chat_bot_service
    own = [header["id"] for header in session_manager.list_sessions(agent_id=bot["id"])]
    for session_id in own + store.attached_session_ids(bot["id"]):
        session = session_manager.get_session(session_id)
        if session and not (session.get("thread") or {}).get("model_pin") and session.get("model_endpoint_id") \
                and not (bot_threads.follows_bot_model(session, bot) if session.get("agent_id")
                         else chat_bot_service.untouched(session)):
            key = _session_key(session, bot)
            session_manager.update_thread(session["id"], lambda t, key=key: t.update(model_pin=key))


def unpin(session_id: str) -> None:
    from core.session_manager import session_manager
    session_manager.update_thread(session_id, lambda t: (t.pop("model_pin", None), t.pop("model_pick", None)))


def once(session_id: str, key: Optional[str]) -> None:
    """The next answer in this conversation uses this model ("Run again with…")."""
    from core.session_manager import session_manager
    session_manager.update_thread(session_id, lambda t: t.update(model_once=key) if key else t.pop("model_once", None))


def not_used(session_id: str, key: str) -> None:
    """The turn `once` was for has ended. What it left behind is not for the next message."""
    from core.session_manager import session_manager
    if ((session_manager.get_session(session_id) or {}).get("thread") or {}).get("model_once") == key:
        once(session_id, None)


class NoPictures(ValueError):
    """No model that may answer takes a picture; the words are for the person."""


def _sees_none(bot: dict, now: bool = False) -> str:
    return (f"None of {bot['name']}'s models{' that can be used right now' if now else ''} accept pictures. Enable image input for "
            "one in Settings > Models and voice > Models and connections, or add a vision model in the bot's Access.")


def picture_problem(session: dict, model_key: Optional[str] = None, *, now: bool = False) -> Optional[str]:
    """Why a picture cannot go to the bot that picks its model here, "" when it can; None when no such bot answers.
    The model asked for, or the one the person set here, is the one that counts; else any on the list. now: only those
    that can be used at the moment (reads files, so off the event loop)."""
    from core import chat_bot
    bot = _bot(chat_bot.answering(session))
    if not choice.on(bot):
        return None
    wanted = model_key or (session.get("thread") or {}).get("model_once") or picked_by_person(session, bot)
    entries = choice.allowed(bot)
    chosen = next((e for e in entries if choice.key(e) == wanted), None)
    if chosen is not None:
        entries = [chosen]
    elif now:
        entries = choice.usable(bot)
    if any(choice.takes_images(e) for e in entries):
        return ""
    if chosen is not None:
        return f"{choice.describe(chosen)['name']} does not accept pictures. Choose another model, or leave the choice to {bot['name']}."
    return _sees_none(bot, now)


async def before_chat(session_id: str, text: str, *, images: bool = False) -> Optional[dict]:
    """Pick this turn's model and put the conversation on it. The pick, or None with the choice off. Raises
    ModelsUnavailable when the job must wait; then nothing about the conversation has changed."""
    from core.session_manager import session_manager
    from core import chat_bot
    session = session_manager.get_session(session_id) or {}
    bot = _bot(chat_bot.answering(session))   # the bot whose turn this is; none for Kairos ("Ask Kairos" too)
    thread = session.get("thread") or {}
    if bot is None:
        return None
    if not choice.on(bot):
        if any(thread.get(k) for k in THREAD_KEYS):
            await _switched_off(session_id, bot, session)
        return None
    pinned = picked_by_person(session, bot)
    asked = thread.get("model_once")
    made, states = await choice.pick(bot, text, wanted=asked or pinned, before=thread.get("model_pick"), images=images)
    if made is None:
        raise ModelsUnavailable(bot, states)
    if images and not choice.takes_images(made):   # those that can are not usable now; the chat is left as it is
        raise NoPictures(_sees_none(bot, now=True))
    if made["by"] == "you" and not asked and _session_key(session, bot) == made["key"]:
        made["effort"] = session.get("model_effort") or made["effort"]   # the level the person set goes with their model
    await _put_on(session_id, session, made)

    def remember(t):
        t.pop("model_once", None)
        if made["by"] != "you":
            t["model_pick"] = {k: made[k] for k in ("key", "by", "reason", "detail", "work")}
    session_manager.update_thread(session_id, remember)
    return {**made, "_images": images}


async def _put_on(session_id: str, session: dict, made: dict) -> None:
    from core.session_manager import session_manager
    from services import chat_service
    wanted = (made["endpoint_id"], made["model"] or "", made["effort"])
    if (session.get("model_endpoint_id"), session.get("model_override"), session.get("model_effort")) != wanted:
        await chat_service.close_session_brain(session_id)
        session_manager.set_model_endpoint(session_id, *wanted)


def persons_model(session: dict, bot: dict) -> bool:
    """Whether the conversation is on the model the person set there, and not on one the bot picked since."""
    pinned = (session.get("thread") or {}).get("model_pin")
    return bool(pinned) and pinned == _session_key(session, bot)


async def _switched_off(session_id: str, bot: dict, session: dict) -> None:
    """The owner turned the choice off: a conversation it had put on some model follows the bot again."""
    from core.session_manager import session_manager
    if not persons_model(session, bot):
        await follow_bot(session_id, bot)
    session_manager.update_thread(session_id, lambda t: [t.pop(k, None) for k in THREAD_KEYS])


async def follow_bot(session_id: str, bot: dict) -> None:
    """Put the conversation back on the bot's own model."""
    from core import session_manager_store as store
    from core.session_manager import session_manager
    from services import chat_service
    from services.agent_service import agent_service
    endpoint = agent_service.chat_endpoint(bot)
    await chat_service.close_session_brain(session_id)
    session_manager.set_model_endpoint(session_id, endpoint, None, None, by_default=not bot.get("endpoint_id"))
    if (session_manager.get_session(session_id) or {}).get("attached_agent_id"):   # what "the bot's own" is compared with
        store.update_document(session_id, lambda doc: doc.update(attached_endpoint=endpoint))


def fallen_back(bot: dict, entry: dict, states: dict, why: str) -> dict:
    """The record of a turn that another model on the list took over before it started."""
    entries = choice.allowed(bot)
    return choice.make_pick(entry, "fallback", why, entries=entries, states=states)


# -- background runs --------------------------------------------------------------------------------------------

def next_run_with(task_id: str, key: Optional[str]) -> None:
    if key:
        _next_run[task_id] = key
    else:
        _next_run.pop(task_id, None)


class TaskBrain:
    """A background run's model, picked when the run connects. `build(selection, endpoint)` makes the ordinary brain."""
    _OWN = ("task", "bot", "session_id", "build", "actual", "pick", "states", "context", "_left", "_started", "_tried")

    def __init__(self, task: dict, bot: dict, session_id: Optional[str], build):
        self.task, self.bot, self.session_id, self.build = task, bot, session_id, build
        self.actual = self.pick = self.context = None
        self.states, self._left, self._started, self._tried = {}, [], False, False

    def __getattr__(self, name):
        actual = self.__dict__.get("actual")
        if actual is None or name.startswith("__"):
            raise AttributeError(name)
        return getattr(actual, name)

    def __setattr__(self, name, value):
        if name in self._OWN or self.__dict__.get("actual") is None:
            object.__setattr__(self, name, value)
        else:
            setattr(self.actual, name, value)

    @property
    def picked_endpoint_id(self) -> Optional[str]:
        return self.pick["endpoint_id"] if self.pick else None

    def _words(self) -> str:
        return " ".join(str(self.task.get(k) or "") for k in ("name", "prompt", "description")).strip()

    async def connect(self) -> None:
        from services import bot_routines
        task_id = self.task.get("id")
        routine = bot_routines.config_of(self.task).get("model") if self.task.get("routine") else None
        made, self.states = await choice.pick(self.bot, self._words(), wanted=_next_run.pop(task_id, None), routine=routine)
        if made is None:
            raise ModelsUnavailable(self.bot, self.states)
        self.pick = made
        self._left = choice.backups(self.bot, made, self.states)
        entry = next(e for e in choice.allowed(self.bot) if choice.key(e) == made["key"])
        await self._open(entry)

    async def _open(self, entry: Optional[dict]) -> None:
        """Connect this model, else the next usable one on the list."""
        import asyncio
        from core import model_endpoints
        while entry is not None:
            endpoint = model_endpoints.get_endpoint(entry["endpoint_id"])
            brain = None
            try:
                if endpoint is None:
                    raise Refused("the connection was removed")
                brain = self.build(choice.selection(entry), endpoint)
                await brain.connect()
            except Exception as error:
                if brain is not None:
                    with contextlib.suppress(Exception):
                        await brain.disconnect()
                if not not_started(error):
                    raise
                entry = self._next(error, endpoint)
                continue
            self.actual = brain
            self._note()
            return
        self.states = await asyncio.to_thread(choice.statuses, choice.allowed(self.bot))
        raise ModelsUnavailable(self.bot, self.states)

    def _next(self, error, endpoint: Optional[dict]) -> Optional[dict]:
        lost = self.pick["endpoint_id"]
        why = choice.note_down(lost, error)
        for key, state in self.states.items():
            if key.split("|", 1)[0] == lost:
                self.states[key] = {**state, "ok": False, "why": why}
        if not self._left:
            return None
        entry = self._left.pop(0)
        first = {"endpoint_id": lost, "model": self.pick["model"]}
        self.pick = fallen_back(self.bot, entry, self.states, choice._why_not(choice.allowed(self.bot), self.states, first)
                                if choice.key(first) in self.states else "the first choice did not answer")
        return entry

    def _note(self) -> None:
        from services.task_service import task_service
        if self.task.get("id"):
            task_service.update_active_run(self.task["id"], model_pick=self.pick)
        if self.context is not None:
            self.context.counters["model_pick"] = self.pick
            self.context.actual_model.update(endpoint_id=self.pick["endpoint_id"], kind=self.pick["kind"],
                                             model=self.pick["model"])

    def bind(self, context) -> None:
        """The run about to use this brain (core/task_scheduler.py complete): its record names the model that ran."""
        self.context = context
        if self.pick:
            self._note()

    async def events(self, prompt, stream=True):
        while True:
            seen = False
            taint = getattr(self.actual, "pending_reference_taint", None)   # before the attempt takes it
            try:
                async with contextlib.aclosing(self.actual.events(prompt, stream=stream)) as items:
                    async for item in items:
                        seen = self._started = True
                        yield item
                return
            except Exception as error:
                if seen or self._started or not not_started(error):
                    raise
                old = self.actual
                entry = self._next(error, None)
                with contextlib.suppress(Exception):
                    await old.disconnect()
                await self._open(entry)
                if taint and hasattr(self.actual, "pending_reference_taint"):
                    self.actual.pending_reference_taint = taint

    async def cancel(self):
        from core import runs
        return await self.actual.cancel() if self.actual else runs.StopResult(True, "No model started")

    async def disconnect(self) -> None:
        if self.actual is not None:
            await self.actual.disconnect()
