"""What a person had waiting to be sent, when their account is deleted.

Scheduled emails, drafts and texts in the morning queue, the record of what went out and changes that got no answer are
each one file for all accounts, told apart by their owner's name alone (services/email_batches.py, send_queue.py,
send_guard.py, core/unconfirmed.py). Left as they were, an approved email could still go out for a new account of the same
name, or for whoever is there once sign-in is turned off, and that person could read the drafts. So what waits is
cancelled, with the reason, and every row stays for the record under no owner: nobody is shown it and nothing sends it.
"""
from __future__ import annotations

import copy
import logging
import time

WHY = "cancelled: the account was deleted"


def cancel_sends(username: str, then) -> int:
    """Called before the account goes, while it is known which rows are this person's. `then` takes it out of the list of
    accounts, as the last step. How many were still to go. Raises when a file cannot be read or written, that list
    included: then nothing is changed, and the account stays with all it had waiting."""
    from core import accounts, unconfirmed
    from core.atomic_io import read_store, write_json_atomic
    from services import email_batches, send_guard, send_queue
    stopped = 0
    stores = [(send_queue, send_queue._save), (email_batches, email_batches._save),
              (send_guard, lambda rows: write_json_atomic(send_guard._file(), rows)),
              (unconfirmed, lambda rows: write_json_atomic(unconfirmed._file(), rows))]

    def rows_of(module) -> list:
        """Not the module's own reader: that one takes a file another program holds for an empty one."""
        rows = read_store(module._file(), [])
        return [row for row in rows if isinstance(row, dict)] if isinstance(rows, list) else []

    # All four are read and changed before the first is written. The queue's lock first, as send_queue.approve takes them.
    with send_queue._LOCK, email_batches._LOCK, send_guard._LOCK, unconfirmed._LOCK:
        read = [rows_of(module) for module, _ in stores]
        before = copy.deepcopy(read)
        theirs = []
        for rows in read:
            theirs.append([row for row in rows if accounts.same_person(row.get("owner"), username)])
            for row in theirs[-1]:
                row.update(owner=None, was_owner=row["owner"], closed_at=time.time())
        for row in theirs[0]:
            if row["status"] == "queued" or (row.get("kind") and row["status"] == "approved"):
                row.update(status="cancelled", result=WHY)
                stopped += 1
        for batch in theirs[1]:
            waiting = [m for m in batch["messages"] if m["status"] == "pending"]
            for message in waiting:
                message.update(status="cancelled", note=WHY)
            stopped += len(waiting)
            if batch["status"] == "approved":
                batch["status"] = "cancelled"
        written = []
        try:
            for at, (_, save) in enumerate(stores):
                if theirs[at]:
                    save(read[at])
                    written.append(at)
            then()
        except Exception:
            for at in written:
                try:
                    stores[at][1](before[at])
                except Exception:  # noqa: BLE001 - the first problem is the one to say
                    logging.getLogger(__name__).exception("what a deletion that failed had cancelled could not be put back")
            raise
    return stopped
