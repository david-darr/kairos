"""Kip's scripted first run (Kip companion update K6, 2026-12-05): a few front-desk cards in Kip's own thread, no model call.

The steps: a greeting (a new Kip only), the name, the look, the access card (K7: "Let Kip look, not touch"), then a closing line.
The access card only points at the access sheet; nothing here grants a permission, and skipping it never blocks the chat.
State lives in the account's front_desk/state.json under `onboarding`:
    step      start | name | look | access | done      (front_desk.SETUP_STEPS: where the setup stands)
    done_at   when it finished, or None
    mode      new | existing | None                    (an account whose Kip was already named only gets the questions)
    answered  {"name": named|kept|skipped, "look": chosen|kept|skipped, "access": chosen|skipped}
Every step is one card keyed `front-desk:onboarding:<step>`, so it posts once however often this runs; a restart resumes at the
same step because ensure() calls resume(). Nothing here grants a permission, and nothing blocks the chat.
"""
import logging
import time

from services import front_desk

QUESTIONS = ("name", "look", "access")
CARD_STEPS = ("greeting", "name", "look", "access", "closing")
LOG = logging.getLogger(__name__)
_NO_FIRST_NAME = {"", "local", "default", "owner", "admin", "user"}


def access_ready() -> bool:
    """K7 (the access sheet) exists: the setup asks for it after the look."""
    return True


def _key(step: str) -> str:
    return f"front-desk:onboarding:{step}"


def first_name(owner) -> str:
    """A friendly first name from the account name ("david-darr" is "David"), or "" when there is nothing to use."""
    word = "".join(c if c.isalpha() else " " for c in str(owner or "")).split()
    word = word[0] if word else ""
    return "" if word.lower() in _NO_FIRST_NAME or len(word) < 2 else word[:20].capitalize()


def _state():
    return front_desk.read_state()["onboarding"]


def _write(**changes):
    with front_desk._LOCK:
        current = _state()
        front_desk.update_state({"onboarding": {**current, **changes}})
        return {**current, **changes}


def missing(onboarding=None) -> list:
    """The questions still open: never answered, or skipped. The panel offers these, and Continue brings them back."""
    answered = (onboarding or _state()).get("answered") or {}
    return [step for step in QUESTIONS if answered.get(step) in (None, "skipped")]


def view() -> dict:
    ob = _state()
    return {"step": ob["step"], "done_at": ob.get("done_at"), "mode": ob.get("mode"), "answered": dict(ob.get("answered") or {}),
            "missing": missing(ob)}


# -- the cards ----------------------------------------------------------------------------------------------------------

def _name_now() -> str:
    from services.agent_service import agent_service
    agent = agent_service.get(front_desk.bot_id()) or {}
    return agent.get("name") or "Kip"


def _post(sid: str, step: str, **data):
    from services.front_desk_cards import post_card
    return post_card(sid, "onboarding", {"step": step, **data}, key=_key(step), status="done" if step == "closing" else "open")


def _closing(ob, sid=None) -> dict:
    skipped = bool(missing(ob))
    if skipped:
        return {"title": "That is enough for now.", "text": "You can finish setting me up any time from Details. I am here when you want me.", "skipped": True}
    morning = front_desk.read_state()["morning"]
    when = f" at {morning['time']}" if morning.get("on") and morning.get("time") else ""
    from core import full_autonomy
    asks = ("and I will get on with things and tell you what I did. I only ask about things like money, deleting for good or sign-ins."
            if full_autonomy.on_for(front_desk.bot_id(), sid) else "and I will always ask before I send or change anything.")
    return {"title": "All set.", "text": f"I will leave you a note about your day each morning{when}, {asks}",
            "skipped": False}


def _post_current(sid: str, ob: dict) -> None:
    step = ob["step"]
    answered = ob.get("answered") or {}
    if step == "start":
        who = first_name(front_desk.account_owner())
        _post(sid, "greeting", title=f"Hi {who}." if who else "Hi.",
              text="I am your Kip. I keep an eye on your day and take on tasks for you. Two quick questions first, so I feel like yours.")
    elif step == "name":
        current = _name_now()
        asked = ob.get("mode") == "existing"
        _post(sid, "name", title="Want to give me a name?", current_name=current,
              text=f"I am called {current} right now. Type a new name, or keep it." if asked else f"Type a name, or keep {current}.")
    elif step == "look":
        said = f"{_name_now()} it is. " if answered.get("name") == "named" else ""
        _post(sid, "look", title="How should I look?", text=f"{said}Choose a look for me, or keep this one.")
    elif step == "access":
        who = _name_now()
        _post(sid, "access", title=f"Let {who} look, not touch",
              text="I can read your mail, calendar and files to spot what needs you. I never send, change or delete anything without asking. Choose what I may see, or skip this for now.")
    elif step == "done":
        _post(sid, "closing", **_closing(ob, sid))


def _answer_card(sid: str, step: str, outcome: str, line: str) -> None:
    """Close a step's card: it stays in the thread, answered, with no buttons."""
    from services import front_desk_cards
    try:
        found = front_desk_cards.card(sid, _key(step)) if sid else None
        if found:
            data = {**found["fd_data"], "answer": line, "outcome": outcome}
            front_desk_cards.update_card(sid, _key(step), {"fd_data": data, "fd_status": "dismissed" if outcome == "skipped" else "done"})
    except Exception:
        LOG.exception("could not update the %s setup card", step)


def _next(step: str) -> str:
    return {"start": "name", "name": "look", "look": "access" if access_ready() else "done", "access": "done"}[step]


def _advance(sid: str, to: str) -> dict:
    """Move to a step, past any question that is already answered (a name saved in the panel before its card came up)."""
    answered = _state().get("answered") or {}
    while to in QUESTIONS and answered.get(to) in ("named", "chosen", "kept"):
        to = _next(to)
    changes = {"step": to}
    if to == "done":
        changes["done_at"] = time.time()
    ob = _write(**changes)
    if sid:
        _post_current(sid, ob)
    return ob


# -- running it ---------------------------------------------------------------------------------------------------------

def resume(sid: str = "") -> dict:
    """Bring the setup to where it should be and post the card for the step it is on, if that card is not there yet. Safe to call
    on every start: a step's card posts once. An account whose Kip is already named only gets the questions, not the greeting."""
    with front_desk._LOCK:
        state = front_desk.read_state()
        ob = state["onboarding"]
        if ob["step"] == "done":
            return view()
        sid = sid or front_desk.main_thread_id()
        if not ob.get("mode"):
            existing = bool(state["named"])
            ob = _write(mode="existing" if existing else "new", **({"step": "name"} if existing and ob["step"] == "start" else {}))
        if sid:
            _post_current(sid, ob)
        return view()


def _complete(sid: str, step: str, outcome: str, line: str) -> dict:
    """Record the answer to a question, close its card and, when it was the step the setup was on, go on to the next."""
    with front_desk._LOCK:
        ob = _state()
        answered = {**(ob.get("answered") or {}), step: outcome}
        _write(answered=answered)
        if sid:
            _answer_card(sid, step, outcome, line)
        if ob["step"] == step:
            return _advance(sid, _next(step))
        return _state()


def act(action: str, *, name=None, user=None) -> dict:
    """What a card's button asks for. Raises ValueError (nothing changed) for a bad name or an action that does not fit."""
    with front_desk._LOCK:
        if front_desk.bot_id() is None:
            raise LookupError("Front desk not found")
        resume()
        sid = front_desk.main_thread_id()
        ob = _state()
        step = ob["step"]
        if action == "resume":
            return _reopen(sid)
        if action == "begin":
            if step == "start":
                _answer_card(sid, "greeting", "done", "Let's go")
                _advance(sid, "name")
        elif action == "name":
            if step != "name":
                raise ValueError("The name question is not open")
            saved = front_desk.save_companion(name=name, user=user)  # cleans the name; the save itself closes this step
            if (_state().get("answered") or {}).get("name") != "named":
                _complete(sid, "name", "named", f"Named: {saved['name']}")
        elif action == "keep":
            if step not in ("name", "look"):
                raise ValueError("There is nothing to keep here")
            if step == "name":
                front_desk.update_state({"named": True})
            _complete(sid, step, "kept", f"Kept: {_name_now()}" if step == "name" else "Kept this look")
        elif action == "done":
            if step != "access":
                raise ValueError("The access question is not open")
            _complete(sid, "access", "chosen", "Connected")
        elif action == "skip":
            if step not in QUESTIONS:
                raise ValueError("There is nothing to skip here")
            _complete(sid, step, "skipped", "Skipped")
        elif action == "skip_all":
            if step != "done":
                for question in QUESTIONS:
                    if (_state().get("answered") or {}).get(question) is None:
                        _write(answered={**(_state().get("answered") or {}), question: "skipped"})
                        _answer_card(sid, question, "skipped", "Skipped")
                _answer_card(sid, "greeting", "skipped", "Skipped")
                _advance(sid, "done")
        else:
            raise ValueError("Unknown setup action")
        return view()


def _reopen(sid: str) -> dict:
    """Continue after a skip: the first open question comes back as its card, answered no longer."""
    todo = missing()
    if not todo:
        return view()
    step = todo[0]
    from services import front_desk_cards
    answered = {k: v for k, v in (_state().get("answered") or {}).items() if k != step}
    _write(answered=answered, step=step, done_at=None)
    try:
        found = front_desk_cards.card(sid, _key(step)) if sid else None
        if found:
            data = {k: v for k, v in found["fd_data"].items() if k not in ("answer", "outcome")}
            front_desk_cards.update_card(sid, _key(step), {"fd_data": data, "fd_status": "open"})
        elif sid:
            _post_current(sid, _state())
    except Exception:
        LOG.exception("could not bring the %s setup card back", step)
    return view()


def note_saved(*, name: bool = False, look: bool = False) -> None:
    """The person saved a name or a look somewhere else (the panel, the picker): that answers the question, wherever it was asked.
    Never raises: a failure here must not undo the save."""
    try:
        with front_desk._LOCK:
            sid = front_desk.main_thread_id()
            ob = _state()
            for step, saved, line in (("name", name, f"Named: {_name_now()}"), ("look", look, "Chose a look")):
                if saved and (ob.get("answered") or {}).get(step) not in ("named", "chosen"):
                    _complete(sid, step, "named" if step == "name" else "chosen", line)
                    ob = _state()
    except Exception:
        LOG.exception("could not record the setup answer")
