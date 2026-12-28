"""What a run nobody started by hand is told, and says, when all it finds is an account from before sign-in was turned on.

Such an account is its person's again, but a run of its own uses it only after they signed in to it again once
(core/accounts.py own_accounts, by_itself). "No connected account" would send them looking for a fault, so the refusal
the model gets names the account, the reason and the one thing to do, and the person reads it beside the run's result.
Only there: the result and every refusal go to channels, other bots, hooks, the feed and the next run, and the note has the
person's address in it. So it is a field of its own on the run's record (`accounts_note`), once in a task's history, and only the pages where the
person reads their runs put it with the result (`shown`).

So the sentence itself has no address, for whoever asks why an account is missing. The one exception is a turn in a
conversation, which has no such record: with its person alone (`others_read`) it is told which account.
"""
from __future__ import annotations

from typing import Callable, Optional

from core import accounts

_notes: dict[str, list[str]] = {}       # task id -> what its run going on now was told


HOW = " To let "       # between why and what to do, for a page that shows them apart


def left_out(user: Optional[str], find: Callable[[], list], named: Optional[str] = None) -> str:
    """The sentence for it, or "" when this is not the reason. The one with the addresses goes to `accounts.alone_notes()`; what
    is returned has none, but for a turn with its person alone. `find` gives the rows this work could use (`email`, `id`, and
    `via` when they are of several kinds); `named` is the account it asked for."""
    if not accounts.alone():
        return ""
    now = {row.get("id") for row in find()}
    if now and not named:
        return ""
    with accounts.afresh(False):
        rows = [row for row in find() if row.get("id") not in now and row.get("email")]
    wanted = str(named or "").strip().lower()
    rows = [row for row in rows if not wanted or wanted in (str(row["email"]).lower(), str(row.get("id")).lower())]
    if not rows:
        return ""
    from core.auth import SINGLE_USER
    names = list(dict.fromkeys(row["email"] for row in rows))
    them = "it" if len(names) == 1 else "them"
    typed = [row for row in rows if row.get("via") == "Email tab"]
    how = (f"add {them} again once in the Email tab" if len(typed) == len(rows) else f"sign in to {them} again once in Library"
           + (f" ({', '.join(row['email'] for row in typed)}: add it again in the Email tab)" if typed else ""))
    text = (f"{' and '.join(filter(None, (', '.join(names[:-1]), names[-1])))} {'was' if len(names) == 1 else 'were'} connected "
            f"{'while sign-in was on' if user == SINGLE_USER else 'before sign-in was turned on'}, so work that runs by itself "
            f"does not use {them} yet.{HOW}scheduled work use {them}, {how}.")
    notes = accounts.alone_notes()
    notes.append(text)
    if notes.others():
        return (f"An account that was connected {'while sign-in was on' if user == SINGLE_USER else 'before sign-in was turned on'} is "
                f"not used by work that runs by itself yet.{HOW}scheduled work use it, sign in to it again once in Library, or add it "
                "again in the Email tab.")
    return text


def others_read(ctx) -> bool:
    """Whether somebody but its person may read what this call's turn answers, or has written in it: a channel's chat and what
    was made from it, a room, a guest, a turn that read outside text. A conversation that is not known counts as one."""
    if ctx.turn_taint is not None and (ctx.turn_taint.tainted or ctx.turn_taint.looked_outside):
        return True
    from core.session_manager import session_manager
    from core.session_manager_store import outside_mark
    chat = session_manager.get_session(ctx.session_id) if ctx.session_id else None
    if not chat or outside_mark(chat):
        return True
    top = session_manager.get_session(chat["root_id"]) if chat.get("root_id") not in (None, chat["id"]) else chat
    return not top or any((one.get("thread") or {}).get("opened_by") == "room" for one in (chat, top))


def keep(task_id: Optional[str], notes: list) -> None:
    """This task's run was told so: its record says it as well (`once`)."""
    if task_id and notes:
        held = _notes.setdefault(task_id, [])
        held.extend(note for note in notes if note not in held)


def forget(task_id: Optional[str]) -> None:
    _notes.pop(task_id, None)


def once(task_id: str, runs: list[dict]) -> str:
    """What this task's run was told and none of its kept runs says, for its record. So a busy task says it again once the
    run that did has dropped out of the history."""
    said = {line for run in runs for line in str(run.get("accounts_note") or "").split("\n")}
    return "\n".join(note for note in _notes.pop(task_id, []) if note not in said)


def reads(task: Optional[dict], user: Optional[str]) -> bool:
    """Whether this user is the person whose accounts the task's work uses. An admin may open anybody's, and is not."""
    from core import accounts, task_scope
    return bool(task) and accounts.same_person(task_scope.owner_for(task), user)


def shown_to(user: Optional[str], task: Optional[dict], run: dict) -> dict:
    """A run's record for a page: with the note for its person, without it for anybody else."""
    return shown(run) if reads(task, user) else {key: value for key, value in run.items() if key != "accounts_note"}


def shown(run: dict) -> dict:
    """A run's record as its person reads it. The note stands first: a long result would push it out of sight."""
    note = run.get("accounts_note")
    where = "error" if run.get("error") else "output"
    return {**run, where: "\n\n".join(filter(None, (note, run.get(where))))} if note else run
