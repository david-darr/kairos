"""Deleting a chat: Recently deleted for chats (Chat Trash build spec, 2026-12-06; core/chat_trash.py,
routes/chat_trash_routes.py, routes/session_routes.py DELETE, core/session_manager_store.py).

A deleted chat moves into the account's trash for 30 days: gone from every reader of chats, whole in its row, restorable
with its family links, removed for good only by Delete forever (the person's own act, the same ask, code and desktop
prompt as a make's) or by the daily sweep after 30 days. Only the owner (or an admin by chat_family.can_delete's rule)
may restore or delete forever; another account never sees it.

Two real accounts on a throwaway data folder, through the store and the real routes.
Run: .venv/Scripts/python.exe -B -X utf8 scripts/test_chat_trash.py
"""
import atexit
import os
import sqlite3
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from scripts.tab_test_support import TemporaryDirectory

_DATA = TemporaryDirectory(prefix="kairos-chat-trash-", dir=tempfile.gettempdir())
os.environ["JARVIS_DATA_DIR"] = _DATA.name
os.environ["JARVIS_VAULT_DIR"] = str(Path(_DATA.name) / "vault")
os.environ["AUTH_ENABLED"] = "true"
(Path(_DATA.name) / "vault").mkdir(parents=True, exist_ok=True)

from fastapi.testclient import TestClient  # noqa: E402

import app as kairos  # noqa: E402
from core import accounts, chat_makes, chat_trash, cli_access, content_trash, memory_tools  # noqa: E402
from core import session_manager_store as store  # noqa: E402
from core.auth import SINGLE_USER, auth_manager  # noqa: E402
from core.session_manager import session_manager  # noqa: E402
from routes import bot_approval_routes  # noqa: E402
from services import chat_family  # noqa: E402


def _let_go():
    import logging
    from core import bot_rooms_store
    from services.content_studio import close_all
    close_all()
    bot_rooms_store.close()
    store.close()
    for logger in [logging.getLogger()] + [logging.getLogger(n) for n in logging.root.manager.loggerDict]:
        for handler in list(getattr(logger, "handlers", [])):
            if isinstance(handler, logging.FileHandler):
                handler.close()
                logger.removeHandler(handler)


atexit.register(_let_go)
DAY = 86400.0
SECRET = "desktop-secret-for-chat-trash"
WORD = "zebracrossing"


APP = {"content-type": "application/json"}      # what the app's own fetch sends


class Base(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        auth_manager._users = {"users": {}}
        auth_manager._sessions = {}
        auth_manager.create_user("david", "first-password-1", is_admin=True)
        auth_manager.create_user("bea", "second-password-2")
        cls.david, cls.bea = auth_manager.account_id("david"), auth_manager.account_id("bea")
        cls.clients = {}
        for name, password in (("david", "first-password-1"), ("bea", "second-password-2")):
            client = TestClient(kairos.app)
            r = client.post("/api/auth/login", json={"username": name, "password": password})
            assert r.status_code == 200, r.text
            cls.clients[name] = client

    def setUp(self):
        for account in (self.david, self.bea):          # each test starts from empty chats and an empty trash
            with accounts.as_account(account):
                store.delete_all_sessions()
        self._scope = accounts.as_account(self.david)
        self._scope.__enter__()
        patcher = patch.object(bot_approval_routes, "DESKTOP_SECRET", SECRET)
        patcher.start()
        self.addCleanup(patcher.stop)

    def tearDown(self):
        self._scope.__exit__(None, None, None)

    # -- helpers ---------------------------------------------------------------------------------------------------

    def chat(self, title="A chat", owner="david", messages=2, parent=None, root=None):
        session = session_manager.create_session(title, owner_user=owner)
        for n in range(messages):
            session_manager.append_message(session["id"], "user" if n % 2 == 0 else "assistant", f"{WORD} line {n} of {title}")
        if parent:
            store.set_family(session["id"], parent, root or parent)
        return session["id"]

    def trashed(self, sid):
        return store.get_session(sid, include_trashed=True)

    def delete(self, sid, who="david", children=None):
        suffix = f"?children={children}" if children else ""
        return self.clients[who].delete(f"/api/sessions/{sid}{suffix}")

    def restore(self, sid, who="david"):
        return self.clients[who].post("/api/chat-trash/restore", json={"id": sid})

    def listed(self, who="david"):
        return self.clients[who].get("/api/chat-trash", headers=APP).json()["items"]

    def shell(self, path, nonce, headers=None, host="127.0.0.1"):
        return TestClient(kairos.app, client=(host, 5)).post(f"/api/content-trash/internal/{path}", json={"nonce": nonce},
                                                              headers={"X-Kairos-Desktop": SECRET} if headers is None else headers)

    def forever(self, sid, who="david"):
        """The desktop way, end to end: the page asks for a code, the shell reads it and acts with its secret."""
        asked = self.clients[who].post("/api/chat-trash/forever/ask", json={"id": sid})
        self.assertEqual(asked.status_code, 200, asked.text)
        nonce = asked.json()["nonce"]
        described = self.shell("describe", nonce)
        self.assertEqual(described.status_code, 200, described.text)
        self.assertEqual((described.json()["action"], described.json()["kind"], described.json()["id"]), ("forever", "chat", sid))
        return self.shell("act", nonce)

    def family_of_three(self, owner="david"):
        root = self.chat("Root", owner)
        child = self.chat("Child", owner, parent=root)
        grandchild = self.chat("Grandchild", owner, parent=child, root=root)
        return root, child, grandchild


class Readers(Base):
    def seen_by(self, sid, root=None, parent=None):
        """Every reader of chats that still finds the chat; empty when it is hidden everywhere."""
        found = []

        def check(name, condition):
            if condition:
                found.append(name)

        check("store.get_session", store.get_session(sid))
        check("session_manager.get_session", session_manager.get_session(sid))
        check("store.get_session_header", store.get_session_header(sid))
        check("store.session_exists", store.session_exists(sid))
        check("store.get_message", store.get_message(sid, 0))
        for label, kwargs in (("default", {}), ("agents", {"include_agents": True}), ("owner", {"owner_user": "david"})):
            check(f"store.list_sessions({label})", any(h["id"] == sid for h in store.list_sessions(**kwargs)))
            check(f"session_manager.list_sessions({label})", any(h["id"] == sid for h in session_manager.list_sessions(**kwargs)))
        check("store.search_messages", store.search_messages(WORD, max_results=50) and
              any(r["session_id"] == sid for r in store.search_messages(WORD, max_results=50)))
        check("memory_tools.search_sessions", any(r["session_id"] == sid for r in memory_tools.search_sessions(WORD, max_results=50)))
        check("store.search_archive", store.search_archive(sid, WORD, 10))
        check("store.session_docs", any(d.get("id") == sid for d in store.session_docs()))
        check("store.family_rows", any(r["id"] == sid for r in store.family_rows(root or sid)))
        if parent:
            check("store.children_of", sid in store.children_of(parent))
        check("store.find_runs", store.find_runs(session_id=sid))
        check("store.list_runs", store.list_runs(sid))
        check("store.session_runs", store.session_runs(sid))
        check("store.get_run", store.get_run("run-of-" + sid))
        check("session_manager.get_channel_session_id", session_manager.get_channel_session_id("test:" + sid))
        try:
            chat_family.family(sid)
            found.append("chat_family.family")
        except KeyError:
            pass
        try:
            session_manager.append_message(sid, "user", "sent to a trashed chat")
            found.append("session_manager.append_message")
        except KeyError:
            pass
        return found

    def test_a_deleted_chat_is_hidden_from_every_reader_and_kept_whole(self):
        parent = self.chat("Parent")
        sid = self.chat("Plan", parent=parent)
        store.update_document(sid, lambda d: d.update(workspace_dir="C:/Work/Plan", artifact_urls=["/a/1"]))
        make, _ = chat_makes.create(sid, "david", "document", "Notes", "# hello", by="You")
        store.record_run({"id": "run-of-" + sid, "surface": "chat", "session_id": sid, "outcome": "finished",
                          "started_at": 5.0, "ended_at": 6.0})
        store.set_channel_session("test:" + sid, sid)
        count = store.session_count()
        self.assertTrue(self.seen_by(sid, root=parent, parent=parent), "sanity: a live chat is found everywhere")
        before = self.trashed(sid)

        r = self.delete(sid)
        self.assertEqual(r.status_code, 200, r.text)
        self.assertEqual((r.json()["ok"], r.json()["trashed"], r.json()["retention_days"]), (True, [sid], 30))
        self.assertEqual(self.seen_by(sid, root=parent, parent=parent), [])
        self.assertEqual(store.session_count(), count - 1, "the usage counts do not list it")
        # Through the routes the person and the app use.
        client = self.clients["david"]
        self.assertNotIn(sid, [s["id"] for s in client.get("/api/sessions").json()])
        for method, path, body in (("get", f"/api/sessions/{sid}", None), ("get", f"/api/sessions/{sid}/family", None),
                                   ("get", f"/api/sessions/{sid}/rail", None), ("get", f"/api/sessions/{sid}/usage", None),
                                   ("get", f"/api/sessions/{sid}/context", None), ("patch", f"/api/sessions/{sid}", {"title": "x"}),
                                   ("post", f"/api/sessions/{sid}/messages", {"role": "user", "content": "hello"}),
                                   ("post", f"/api/sessions/{sid}/star", {"starred": True}),
                                   ("post", f"/api/sessions/{sid}/fork", {"through_index": 0}),
                                   ("get", f"/api/makes?chat={sid}", None)):
            with self.subTest(path=path):
                r = getattr(client, method)(path, **({"json": body} if body is not None else {}))
                self.assertEqual(r.status_code, 404, f"{method} {path}: {r.status_code} {r.text[:100]}")
        self.assertEqual(client.get(f"/api/runs?session_id={sid}").json(), [])
        self.assertEqual(client.delete(f"/api/sessions/{sid}").status_code, 404, "it is not there to delete again")
        # Nothing was taken from it: the same document and messages, the pinned workspace, the make and the run.
        held = self.trashed(sid)
        self.assertEqual(held["messages"], before["messages"])
        self.assertEqual((held["workspace_dir"], held["artifact_urls"], held["parent_id"], held["root_id"]),
                         ("C:/Work/Plan", ["/a/1"], parent, parent))
        self.assertEqual(chat_makes.get(make["id"])["session_id"], sid)
        self.assertTrue(store.find_runs.__doc__ and any(r["id"] == "run-of-" + sid for r in store.runs_since(0)),
                        "what the run cost is still in the spend totals")
        # Its parent no longer lists it as a child.
        self.assertEqual(store.children_of(parent), [])
        self.assertEqual([r["id"] for r in store.family_rows(parent)], [parent])

    def test_a_write_from_an_old_copy_never_reaches_a_trashed_chat(self):
        sid, other = self.chat("Stale"), self.chat("Other")
        stale = session_manager.get_session(sid)
        self.assertEqual(self.delete(sid).status_code, 200)
        stale["title"] = "Saved from an old copy"
        with self.assertRaises(KeyError):
            store.save_session(stale)
        with self.assertRaises(KeyError):
            store.update_message_fields(sid, 0, {"note": "late"})
        with self.assertRaises(KeyError):
            session_manager.append_message(sid, "user", "late")
        self.assertIsNone(store.update_document(sid, lambda d: d.update(title="late")))
        kept = self.trashed(sid)
        self.assertEqual(kept["title"], "Stale")
        self.assertEqual(len(kept["messages"]), 2)
        self.assertNotIn("note", kept["messages"][0])
        # A live chat still saves, and the ones that must reach a trashed chat say so.
        live = session_manager.get_session(other)
        live["title"] = "Renamed"
        store.save_session(live)
        store.update_message_fields(other, 0, {"note": "fine"})
        self.assertEqual(session_manager.get_session(other)["title"], "Renamed")
        store.save_session(kept, rebuild_messages_from=store.MESSAGES_UNCHANGED, include_trashed=True)
        self.assertIsNotNone(store.trash_info(sid), "an explicit write does not bring it back")

    def test_the_saved_results_of_a_trashed_chat_are_kept_by_the_sweep(self):
        sid = self.chat("Results")
        store.update_document(sid, lambda d: d.update(chat_files=[{"root": "r", "path": "kept.txt", "created_at": 9e9}]))
        self.assertEqual(self.delete(sid).status_code, 200)
        self.assertTrue(any(d["id"] == sid for d in store.session_docs(include_trashed=True)))
        self.assertFalse(any(d["id"] == sid for d in store.session_docs()))


class Restore(Base):
    def test_restore_puts_the_chat_back_with_everything_it_had(self):
        sid = self.chat("Round trip", messages=4)
        store.update_document(sid, lambda d: d.update(workspace_dir="C:/Work/Trip", starred=True))
        make, _ = chat_makes.create(sid, "david", "app", "Calc", "<p>1</p>", by="You")
        before = self.trashed(sid)
        self.assertEqual(self.delete(sid).status_code, 200)
        item = next(i for i in self.listed() if i["id"] == sid)
        self.assertEqual((item["title"], item["days_left"], item["message_count"], item["group_head"], item["restores_with"]),
                         ("Round trip", 30, 4, True, []))
        self.assertEqual(self.clients["david"].get("/api/chat-trash", headers=APP).json()["retention_days"], 30)

        r = self.restore(sid)
        self.assertEqual(r.status_code, 200, r.text)
        self.assertEqual((r.json()["id"], r.json()["top_level"], [c["id"] for c in r.json()["restored"]]), (sid, False, [sid]))
        after = session_manager.get_session(sid)
        for key in ("messages", "title", "workspace_dir", "starred", "owner_user", "created_at"):
            self.assertEqual(after[key], before[key], key)
        self.assertEqual([m["content"] for m in after["messages"]], [m["content"] for m in before["messages"]])
        self.assertEqual(chat_makes.for_session(sid)[0]["id"], make["id"])
        self.assertTrue(any(h["id"] == sid for h in store.list_sessions()))
        self.assertTrue(any(r["session_id"] == sid for r in store.search_messages(WORD, max_results=50)), "searchable again")
        self.assertEqual([i["id"] for i in self.listed()], [i["id"] for i in self.listed() if i["id"] != sid])
        self.assertEqual(self.clients["david"].get(f"/api/sessions/{sid}").status_code, 200)
        session_manager.append_message(sid, "user", "and it takes a new message")
        self.assertEqual(self.restore(sid).status_code, 404, "restoring a live chat finds nothing")
        # Deleted again, it starts a fresh 30 days.
        self.assertEqual(self.delete(sid).status_code, 200)
        self.assertEqual(next(i for i in self.listed() if i["id"] == sid)["days_left"], 30)

    def test_days_left_counts_down_and_never_goes_below_zero(self):
        sid = self.chat("Counting")
        self.assertEqual(self.delete(sid).status_code, 200)
        at = store.trash_info(sid)["trashed_at"]
        days = {n: next(i for i in chat_trash.list_trash("david", now=at + n * DAY) if i["id"] == sid)["days_left"]
                for n in (0, 1, 29, 30, 45)}
        self.assertEqual(days, {0: 30, 1: 29, 29: 1, 30: 0, 45: 0})

    def test_a_family_deleted_together_comes_back_together(self):
        root, child, grandchild = self.family_of_three()
        asked = self.delete(root)
        self.assertEqual(asked.status_code, 409, "the existing question about the chats it started")
        self.assertEqual((asked.json()["detail"]["children"], asked.json()["detail"]["below"]), (1, 2))
        self.assertEqual(self.delete(root, children="delete").status_code, 200)
        for sid in (root, child, grandchild):
            self.assertIsNone(session_manager.get_session(sid))
        items = self.listed()
        heads = [i for i in items if i["group_head"]]
        self.assertEqual([h["id"] for h in heads], [root], "the family is listed as one item")
        self.assertEqual({c["id"] for c in heads[0]["restores_with"]}, {child, grandchild})
        self.assertEqual({i["group"] for i in items if i["id"] in (root, child, grandchild)}.__len__(), 1)

        r = self.restore(root)
        self.assertEqual(r.status_code, 200, r.text)
        self.assertEqual({c["id"] for c in r.json()["restored"]}, {root, child, grandchild})
        links = {sid: (session_manager.get_session(sid).get("parent_id"), session_manager.get_session(sid).get("root_id"))
                 for sid in (root, child, grandchild)}
        self.assertEqual(links, {root: (None, None), child: (root, root), grandchild: (child, root)})
        self.assertEqual(store.children_of(root), [child])
        self.assertEqual([r["id"] for r in store.family_rows(root)], [root, child, grandchild])
        self.assertEqual(self.listed(), [])

    def test_a_child_kept_as_a_top_level_chat_stays_as_it_is(self):
        root, child, grandchild = self.family_of_three()
        self.assertEqual(self.delete(root, children="keep").status_code, 200)
        self.assertIsNone(session_manager.get_session(root))
        kept = session_manager.get_session(child)
        self.assertEqual((kept["parent_id"], kept["root_id"]), (None, None))
        self.assertEqual(session_manager.get_session(grandchild)["root_id"], child)
        self.assertEqual([i["id"] for i in self.listed()], [root], "only the parent is in Recently deleted")
        self.assertEqual(self.restore(root).json()["restored"], [{"id": root, "title": "Root"}])
        self.assertEqual(session_manager.get_session(child)["parent_id"], None, "restoring the parent does not take it back")
        self.assertEqual(store.children_of(root), [])

    def channel_family(self, key="conn:t1:55"):
        root, child, grandchild = self.family_of_three()     # made before nested chats were marked: none is
        store.set_channel_session(key, root)
        return root, child, grandchild

    def marks(self, *ids):
        return [store.get_session(i, include_trashed=True).get("untrusted_context") for i in ids]

    def test_chats_kept_when_a_channels_chat_is_deleted_still_say_a_channel_wrote_there(self):
        """2026-12-23: only the chat at the top said it, so a chat moved out from under it no longer did."""
        for key, mark in (("conn:t1:55", store.OUTSIDERS), ("school:c1", None)):
            root, child, grandchild = self.channel_family(key)
            self.assertEqual(self.delete(root, children="keep").status_code, 200)
            self.assertEqual(self.marks(root, child, grandchild), [None, mark, mark], key)

    def test_a_child_restored_alone_says_it_too_also_after_the_channel_has_a_new_chat(self):
        for replaced in (False, True):
            root, child, grandchild = self.channel_family(f"discord:b{replaced}")
            self.assertEqual(self.delete(root, children="delete").status_code, 200)
            if replaced:
                store.set_channel_session(f"discord:b{replaced}", self.chat("Its new chat"))
            self.assertEqual(self.restore(child).status_code, 200)
            self.assertIsNone(session_manager.get_session(child)["parent_id"])
            self.assertEqual(self.marks(child, grandchild), [store.OUTSIDERS] * 2)
            store.delete_all_sessions()

    def test_older_chats_of_a_channel_are_marked_once_and_nothing_else_in_them_changes(self):
        old, old_child, _ = self.family_of_three()
        new, child, grandchild = self.family_of_three()
        other, tab, tab_child = self.chat("Root"), self.chat("School"), None
        tab_child = self.chat("Below the tab's", parent=tab)
        for i, sid in enumerate((old, new, other)):                # `other` is newer than the channel's chat: not one it had before
            with store._LOCK, store._connect() as conn:
                conn.execute("UPDATE sessions SET created_at = ? WHERE id = ?", (100 + i, sid))
        apart = self.chat("Something else")
        with store._LOCK, store._connect() as conn:                # as an older Kairos left it: no mark anywhere
            conn.execute("INSERT INTO channel_sessions (channel_key, session_id) VALUES ('conn:t1:9', ?), ('school:c9', ?)", (new, tab))
        self.assertEqual(self.delete(old, children="delete").status_code, 200)
        everything = (old, old_child, new, child, grandchild, other, tab, tab_child, apart)
        before = {i: store.get_session(i, include_trashed=True) for i in everything}
        with store._LOCK, store._connect() as conn:
            conn.execute("DELETE FROM meta WHERE key = ?", (store.CHANNEL_MARKER,))
            store._mark_channel_families(conn)
        self.assertEqual(self.marks(*everything), [store.OUTSIDERS, store.OUTSIDERS, None, store.OUTSIDERS, store.OUTSIDERS, None, None, None, None])
        for i in everything:
            now = store.get_session(i, include_trashed=True); now.pop("untrusted_context", None); before[i].pop("untrusted_context", None)
            self.assertEqual(now, before[i])
        store.update_document(child, lambda doc: doc.pop("untrusted_context"))
        with store._LOCK, store._connect() as conn:
            store._mark_channel_families(conn)
        self.assertEqual(self.marks(child), [None], "done once: it is not looked for again")
        with store._LOCK, store._connect() as conn:                # an older Kairos gave the channel another chat, and marked nothing
            conn.execute("UPDATE channel_sessions SET session_id = ? WHERE channel_key = 'conn:t1:9'", (apart,))
            store._mark_channel_families(conn)
            conn.execute("UPDATE channel_sessions SET session_id = ? WHERE channel_key = 'conn:t1:9'", (new,))
            store._mark_channel_families(conn)
        self.assertEqual(self.marks(child), [store.OUTSIDERS], "looked for again once a channel's chat is another one")

    def as_an_older_kairos_left_it(self, *unmarked):
        """No mark on these chats and the one pass not done: what the first start of this version finds."""
        for sid in unmarked:
            store.update_document(sid, lambda doc: doc.pop("untrusted_context", None), include_trashed=True)
        with store._LOCK, store._connect() as conn:
            conn.execute("DELETE FROM meta WHERE key = ?", (store.CHANNEL_MARKER,))

    def start_again(self):
        """The store's first use in a new process: a new connection, with everything it does when it opens."""
        with store._LOCK:
            store.close()
            store._connect()

    def test_older_copies_and_continued_chats_of_a_channels_chat_are_marked_too(self):
        root, child, _ = self.channel_family()
        for sid in (root, child):
            session_manager.append_message(sid, "user", "hello")
        plain = self.chat("Plain")
        session_manager.append_message(plain, "user", "hello")
        def copy(of):
            sid = session_manager.fork_session(of, 0)["id"]
            session_manager.append_message(sid, "user", "more")
            return sid
        copied, of_child = copy(root), copy(child)
        again, below = copy(copied), self.chat("Below the copy", parent=copied)
        continued, after = self.chat("Continued"), self.chat("Continued again")
        session_manager.set_thread(continued, continued_from=root)
        session_manager.set_thread(after, continued_from=continued)
        apart = copy(plain)
        self.as_an_older_kairos_left_it(copied, of_child, again, below, continued, after)
        self.start_again()
        for name, sid in dict(copied=copied, of_child=of_child, again=again, below=below, continued=continued, after=after).items():
            self.assertEqual(self.marks(sid), [store.OUTSIDERS], name)
        self.assertEqual(self.marks(root, plain, apart), [None] * 3)

    def test_a_copy_of_a_chat_the_channel_had_before_is_marked_too(self):
        old, new = self.chat("Home"), self.chat("Home")
        session_manager.append_message(old, "user", "hello")
        copied = session_manager.fork_session(old, 0)["id"]
        with store._LOCK, store._connect() as conn:
            conn.execute("UPDATE sessions SET created_at = 100 WHERE id = ?", (old,))
            conn.execute("INSERT INTO channel_sessions (channel_key, session_id) VALUES ('discord:b1', ?)", (new,))
        self.as_an_older_kairos_left_it()
        self.start_again()
        self.assertEqual(self.marks(old, copied, new), [store.OUTSIDERS, store.OUTSIDERS, None])

    def test_one_damaged_chat_does_not_stop_the_marking_or_the_start(self):
        for bad in ("{not json", "", "[1]"):
            root, child, grandchild = self.channel_family()
            broken = self.chat("Broken", parent=root)
            with store._LOCK, store._connect() as conn:
                conn.execute("UPDATE sessions SET doc = ? WHERE id = ?", (bad, broken))
            self.as_an_older_kairos_left_it()
            self.start_again()
            self.assertEqual(self.marks(child, grandchild), [store.OUTSIDERS] * 2, bad)
            with store._LOCK, store._connect() as conn:
                self.assertTrue(conn.execute("SELECT 1 FROM meta WHERE key = ?", (store.CHANNEL_MARKER,)).fetchone(), "done")
                self.assertEqual(conn.execute("SELECT doc FROM sessions WHERE id = ?", (broken,)).fetchone()["doc"], bad, "left as it is")
                conn.execute("DELETE FROM sessions")
                conn.execute("DELETE FROM channel_sessions")

    def test_a_failure_in_the_marking_does_not_stop_the_start_and_is_tried_again(self):
        _, child, _ = self.channel_family()
        self.as_an_older_kairos_left_it()
        with patch.object(store, "_channel_descendants", side_effect=store.sqlite3.OperationalError("disk I/O error")), \
                self.assertLogs(store.logger, "ERROR"):
            self.start_again()
        self.assertEqual(self.marks(child), [None])
        self.start_again()
        self.assertEqual(self.marks(child), [store.OUTSIDERS])

    def test_restoring_a_child_whose_parent_is_still_in_the_trash_makes_it_top_level(self):
        root, child, grandchild = self.family_of_three()
        self.assertEqual(self.delete(root, children="delete").status_code, 200)
        item = next(i for i in self.listed() if i["id"] == child)
        self.assertTrue(item["restores_as_top_level"])
        r = self.restore(child)
        self.assertEqual(r.status_code, 200, r.text)
        self.assertTrue(r.json()["top_level"])
        self.assertEqual({c["id"] for c in r.json()["restored"]}, {child, grandchild}, "what is below it comes too")
        self.assertIsNone(session_manager.get_session(root), "the parent stays in the trash")
        up, down = session_manager.get_session(child), session_manager.get_session(grandchild)
        self.assertEqual((up["parent_id"], up["root_id"]), (None, None))
        self.assertEqual((down["parent_id"], down["root_id"]), (child, child), "re-rooted to the chat that is now the top")
        self.assertEqual([r["id"] for r in store.family_rows(child)], [child, grandchild])
        # The parent restores alone now: it no longer has them as children.
        self.assertEqual([c["id"] for c in self.restore(root).json()["restored"]], [root])
        self.assertEqual(store.children_of(root), [])

    def test_a_child_whose_parent_was_removed_for_good_comes_back_as_a_top_level_chat(self):
        root = self.chat("Root")
        child = self.chat("Child", parent=root)
        grandchild = self.chat("Grandchild", parent=child, root=root)
        self.assertEqual(self.delete(child, children="delete").status_code, 200)       # trashed alone, root live
        self.assertEqual(self.delete(root).status_code, 200)
        self.assertTrue(next(i for i in self.listed() if i["id"] == child)["restores_as_top_level"])
        self.assertEqual(self.forever(root).status_code, 200)
        self.assertFalse(store.session_exists(root, include_trashed=True))
        r = self.restore(child)
        self.assertEqual((r.status_code, r.json()["top_level"]), (200, True), r.text)
        self.assertEqual((session_manager.get_session(child)["parent_id"], session_manager.get_session(grandchild)["root_id"]),
                         (None, child))

    def test_a_child_deleted_alone_comes_back_under_its_live_parent(self):
        root = self.chat("Root")
        child = self.chat("Child", parent=root)
        self.assertEqual(self.delete(child).status_code, 200)
        self.assertEqual(store.children_of(root), [])
        self.assertFalse(next(i for i in self.listed() if i["id"] == child)["restores_as_top_level"])
        r = self.restore(child)
        self.assertEqual((r.status_code, r.json()["top_level"]), (200, False))
        self.assertEqual(store.children_of(root), [child])

    def test_a_crash_in_the_middle_of_a_move_leaves_the_chats_wholly_live_or_wholly_trashed(self):
        one, two = self.chat("One"), self.chat("Two")
        with self.assertRaises(Exception):
            store.trash_sessions([one, object()], 1.0, "david", "g")          # the second cannot be written
        self.assertIsNotNone(session_manager.get_session(one), "the first was not left trashed alone")
        self.assertEqual(store.trash_sessions([one, two], 1.0, "david", "g"), [one, two])
        with self.assertRaises(Exception):
            store.restore_sessions([one, object()])
        self.assertIsNone(session_manager.get_session(one), "and a failed restore brought nothing back")
        self.assertEqual(store.restore_sessions([one, two]), [one, two])
        # The removal checks and deletes in one step: a chat restored a moment earlier is never removed.
        self.assertFalse(store.purge_trashed(one))
        self.assertFalse(session_manager.purge_trashed(one, cutoff=1e12))
        self.assertIsNotNone(session_manager.get_session(one))


class Permissions(Base):
    def test_the_owner_may_and_an_admin_may_for_any_chat_they_can_open_and_no_member_for_anothers(self):
        sid = self.chat("Amy's", owner="amy")
        ownerless = self.chat("Nobody's", owner=None)
        for chat in (sid, ownerless):
            store.trash_sessions([chat], 1.0, "someone", "g" + chat)
        admins = {"root"}
        with patch.object(auth_manager, "is_admin", side_effect=lambda user: user in admins):
            self.assertEqual([i["id"] for i in chat_trash.list_trash("amy")], [sid])
            self.assertEqual([i["id"] for i in chat_trash.list_trash("bea")], [])
            self.assertEqual({i["id"] for i in chat_trash.list_trash("root")}, {sid, ownerless}, "an admin may restore any")
            self.assertEqual([i["id"] for i in chat_trash.list_trash(SINGLE_USER)], [ownerless])
            for who in ("bea", None):
                with self.assertRaises(LookupError, msg=who):
                    chat_trash.restore(sid, who)
                with self.assertRaises(LookupError, msg=who):
                    chat_trash.purge_item(sid, who, "desktop")
            self.assertEqual(chat_trash.restore(sid, "amy")["id"], sid)
            chat_trash.restore(ownerless, "root")
            self.assertIsNotNone(session_manager.get_session(ownerless))
        store.trash_sessions([sid], 2.0, "amy", "again")
        with self.assertRaises(PermissionError):
            chat_trash.purge_item(sid, "amy", "bot")
        with self.assertRaises(PermissionError):
            chat_trash.purge_item(sid, "amy", "cli")
        self.assertIsNotNone(store.trash_info(sid))

    def test_a_forge_chat_is_an_admins_in_the_trash_too(self):
        sid = self.chat("Forge job", owner="amy")
        store.update_document(sid, lambda d: d.update(forge={"project": "p"}))
        store.trash_sessions([sid], 1.0, "amy", "g")
        with patch.object(auth_manager, "is_admin", return_value=False):
            self.assertEqual(chat_trash.list_trash("amy"), [])
            with self.assertRaises(LookupError):
                chat_trash.restore(sid, "amy")
        with patch.object(auth_manager, "is_admin", return_value=True):
            self.assertEqual([i["id"] for i in chat_trash.list_trash("amy")], [sid])
            self.assertEqual([i["id"] for i in chat_trash.list_trash("another-admin")], [sid], "any admin's, as to open it")

    def test_the_asks_and_delete_forever_come_only_from_the_persons_own_act_in_the_app(self):
        sid = self.chat("Careful")
        self.assertEqual(self.delete(sid).status_code, 200)
        asked = self.clients["david"].post("/api/chat-trash/forever/ask", json={"id": sid})
        self.assertEqual(asked.status_code, 200, asked.text)
        nonce = asked.json()["nonce"]
        self.assertEqual(asked.json()["name"], "Careful")
        self.assertEqual(TestClient(kairos.app).post("/api/chat-trash/forever/ask", json={"id": sid}).status_code, 401)
        self.assertEqual(self.clients["david"].post("/api/chat-trash/forever/ask", json={"id": sid},
                                                    headers={"X-JARVIS-Tool-Token": "x"}).status_code, 403, "a model's tool")
        self.assertEqual(self.clients["david"].post("/api/chat-trash/forever/ask", content=b'{"id":"%s"}' % sid.encode(),
                                                    headers={"content-type": "text/plain"}).status_code, 403)
        self.assertEqual(self.clients["david"].post("/api/chat-trash/restore", json={"id": sid},
                                                    headers={"X-JARVIS-Tool-Token": "x"}).status_code, 403)
        self.assertTrue(any(p.fullmatch("/api/chat-trash/forever/ask") for p in cli_access.COOKIE_ONLY), "a terminal's token")
        # A code alone does nothing: the shell's secret, from this machine, is needed to carry it out.
        for refused in (self.shell("act", nonce, headers={}), self.shell("act", nonce, headers={"X-Kairos-Desktop": "wrong"}),
                        self.shell("act", nonce, host="10.0.0.9")):
            self.assertIn(refused.status_code, (403, 404), refused.text)
        self.assertEqual(self.clients["david"].post("/api/content-trash/act", json={"nonce": nonce}).status_code, 403, "not a phone")
        self.assertIsNotNone(store.trash_info(sid), "nothing was removed by any of those")
        # The code is for that person and that account and that chat only; it is used once.
        self.assertEqual(self.shell("act", nonce).status_code, 200)
        self.assertFalse(store.session_exists(sid, include_trashed=True))
        self.assertEqual(self.shell("act", nonce).status_code, 409, "used")

    def test_delete_forever_is_only_for_a_chat_already_in_recently_deleted(self):
        live = self.chat("Live")
        self.assertEqual(self.clients["david"].post("/api/chat-trash/forever/ask", json={"id": live}).status_code, 404)
        self.assertEqual(self.clients["david"].post("/api/chat-trash/forever/ask", json={"id": "nosuchchat"}).status_code, 404)
        self.assertEqual(self.clients["david"].post("/api/chat-trash/forever/ask", json={"id": "../x"}).status_code, 422)
        with self.assertRaises(LookupError):
            chat_trash.purge_item(live, "david", "desktop")
        self.assertIsNotNone(session_manager.get_session(live))

    def test_delete_forever_removes_exactly_what_a_delete_removed_and_what_went_with_it(self):
        root, child, grandchild = self.family_of_three()
        kept = self.chat("Top level beside it")
        store.record_run({"id": "gone-run", "surface": "chat", "session_id": child, "outcome": "finished", "started_at": 1.0})
        self.assertEqual(self.delete(root, children="delete").status_code, 200)
        r = self.forever(root)
        self.assertEqual(r.status_code, 200, r.text)
        self.assertEqual(set(r.json()["removed"]), {root, child, grandchild})
        for sid in (root, child, grandchild):
            self.assertFalse(store.session_exists(sid, include_trashed=True), sid)
        self.assertIsNone(store.get_run("gone-run"))
        self.assertFalse(store.runs_since(0) and any(x["id"] == "gone-run" for x in store.runs_since(0)))
        self.assertIsNotNone(session_manager.get_session(kept))
        self.assertEqual(self.listed(), [])

    def test_delete_forever_of_a_child_leaves_the_parent_in_the_trash(self):
        root, child, grandchild = self.family_of_three()
        self.assertEqual(self.delete(root, children="delete").status_code, 200)
        self.assertEqual(set(self.forever(child).json()["removed"]), {child, grandchild})
        self.assertIsNotNone(store.trash_info(root))
        self.assertEqual([i["id"] for i in self.listed()], [root])


class Expiry(Base):
    def test_a_chat_is_removed_after_30_days_and_never_before(self):
        sid = self.chat("Old")
        live = self.chat("Never deleted")
        store.record_run({"id": "old-run", "surface": "chat", "session_id": sid, "outcome": "finished", "started_at": 1.0})
        self.assertEqual(self.delete(sid).status_code, 200)
        at = store.trash_info(sid)["trashed_at"]
        self.assertEqual(chat_trash.purge_expired(now=at + 29.99 * DAY), [])
        self.assertIsNotNone(self.trashed(sid))
        self.assertEqual(chat_trash.purge_expired(now=at + 30 * DAY), [sid])
        self.assertIsNone(self.trashed(sid))
        self.assertIsNone(store.get_run("old-run"))
        self.assertIsNotNone(session_manager.get_session(live), "a live chat is never touched, however old")
        self.assertEqual(chat_trash.purge_expired(now=at + 400 * DAY), [])

    def test_a_chat_that_was_restored_is_never_removed_and_a_new_delete_starts_a_new_30_days(self):
        sid = self.chat("Back and forth")
        self.assertEqual(self.delete(sid).status_code, 200)
        first = store.trash_info(sid)["trashed_at"]
        self.assertEqual(self.restore(sid).status_code, 200)
        self.assertEqual(chat_trash.purge_expired(now=first + 90 * DAY), [])
        self.assertIsNotNone(session_manager.get_session(sid))
        store.trash_sessions([sid], first + 80 * DAY, "david", "again")
        self.assertEqual(chat_trash.purge_expired(now=first + 100 * DAY), [], "its 30 days run from the second delete")
        self.assertEqual(chat_trash.purge_expired(now=first + 110 * DAY), [sid])

    def test_the_daily_sweep_goes_through_every_account_and_the_startup_pass_is_wired(self):
        mine = self.chat("Mine, old")
        with accounts.as_account(self.bea):
            hers = self.chat("Hers, old", owner="bea")
            fresh = self.chat("Hers, fresh", owner="bea")
            store.trash_sessions([hers], 100.0, "bea", "g1")
            store.trash_sessions([fresh], 100.0 + 20 * DAY, "bea", "g2")
        store.trash_sessions([mine], 100.0, "david", "g3")
        self.assertEqual(content_trash.sweep_all_accounts(now=100.0 + 31 * DAY), 2)
        self.assertIsNone(self.trashed(mine))
        with accounts.as_account(self.bea):
            self.assertIsNone(self.trashed(hers))
            self.assertIsNotNone(self.trashed(fresh), "20 days old: still inside its 30")
        src = (ROOT / "app.py").read_text(encoding="utf-8")
        self.assertIn("chat_trash.purge_expired()", src, "startup runs it for every account")
        self.assertIn("chat_trash_routes", src)


class Accounts(Base):
    def test_a_chat_in_one_account_is_never_listable_or_restorable_from_another(self):
        sid = self.chat("David's private")
        self.assertEqual(self.delete(sid).status_code, 200)
        self.assertEqual([i["id"] for i in self.listed("bea")], [])
        self.assertEqual(self.restore(sid, "bea").status_code, 404)
        self.assertEqual(self.clients["bea"].post("/api/chat-trash/forever/ask", json={"id": sid}).status_code, 404)
        self.assertEqual(self.delete(sid, who="bea").status_code, 404)
        with accounts.as_account(self.bea):
            self.assertIsNone(store.get_session(sid, include_trashed=True), "another account's database does not hold it")
            self.assertIsNone(store.trash_info(sid))
            theirs = self.chat("Bea's", owner="bea")
        self.assertEqual(self.delete(theirs, who="bea").status_code, 200)
        self.assertEqual([i["id"] for i in self.listed("bea")], [theirs])
        self.assertNotIn(theirs, [i["id"] for i in self.listed("david")])
        self.assertEqual(self.restore(theirs).status_code, 404, "and the other way round")
        # A code issued in one account never works for a chat of the same id in another.
        asked = self.clients["bea"].post("/api/chat-trash/forever/ask", json={"id": theirs}).json()["nonce"]
        self.assertEqual(self.shell("act", asked).status_code, 200)
        with accounts.as_account(self.bea):
            self.assertFalse(store.session_exists(theirs, include_trashed=True))
        self.assertIsNotNone(store.trash_info(sid))


class Storage(Base):
    def test_a_backup_carries_trashed_chats_like_any_chat(self):
        from core import backup
        sid = self.chat("In the backup")
        self.assertEqual(self.delete(sid).status_code, 200)
        db = store.db_file()
        store.connection().commit()
        copy = str(Path(_DATA.name) / "backup-copy.db")
        backup._sqlite_copy(db, copy)
        conn = sqlite3.connect(copy)
        try:
            row = conn.execute("SELECT trashed_at, trash_group FROM sessions WHERE id = ?", (sid,)).fetchone()
            self.assertIsNotNone(row[0])
            self.assertEqual(conn.execute("SELECT COUNT(*) FROM messages WHERE session_id = ?", (sid,)).fetchone()[0], 2)
        finally:
            conn.close()
        self.assertEqual(self.restore(sid).status_code, 200)

    def test_an_older_database_without_the_columns_gets_them_and_keeps_its_chats(self):
        path = str(Path(_DATA.name) / "older-sessions.db")
        old = sqlite3.connect(path)
        old.executescript("""
            CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
            INSERT INTO meta VALUES ('schema_version', '12');
            CREATE TABLE sessions (id TEXT PRIMARY KEY, doc TEXT NOT NULL, title TEXT, starred INTEGER NOT NULL DEFAULT 0,
                created_at REAL, updated_at REAL, message_count INTEGER NOT NULL DEFAULT 0, model_endpoint_id TEXT,
                project_id TEXT, open_mic INTEGER NOT NULL DEFAULT 0, agent_id TEXT, parent_id TEXT, root_id TEXT);
            INSERT INTO sessions (id, doc, title, updated_at) VALUES ('older1', '{"id": "older1", "title": "Before trash"}', 'Before trash', 1.0);
        """)
        old.commit()
        old.close()
        saved, store.DB_FILE = store.DB_FILE, path
        try:
            self.assertEqual([h["id"] for h in store.list_sessions()], ["older1"])
            columns = {r[1] for r in store.connection().execute("PRAGMA table_info(sessions)")}
            self.assertTrue({"trashed_at", "trashed_by", "trash_group"} <= columns)
            self.assertEqual(store.trash_sessions(["older1"], 1.0, "david", "g"), ["older1"])
            self.assertEqual(store.list_sessions(), [])
            self.assertEqual(store.restore_sessions(["older1"]), ["older1"])
        finally:
            conn = store._conns.pop(path, None)
            if conn is not None:
                conn.close()
            store.DB_FILE = saved


class ReviewFixes(Base):
    """The Opus review's findings, one regression test each (.kairos-notes/review.md)."""

    def bot_chat(self, title="Bot thread", agent="bot1", owner="david", text=None):
        sid = self.chat(title, owner)
        session_manager.set_agent(sid, agent, "frozen prompt")
        if text:
            session_manager.append_message(sid, "user", text)
        return sid

    def test_1_bot_search_never_finds_a_trashed_conversation(self):
        from services import bot_chat_service
        needle = "zebra-needle-" + WORD
        sid = self.bot_chat(text=needle)
        find = lambda: bot_chat_service._search_worker("david", needle, None, None, 10)
        self.assertEqual([h["session_id"] for h in find()], [sid])
        self.assertEqual(self.delete(sid).status_code, 200)
        self.assertEqual(find(), [])
        self.assertEqual(self.restore(sid).status_code, 200)
        self.assertEqual([h["session_id"] for h in find()], [sid])

    def test_2_a_child_restored_after_its_grandparent_was_deleted_takes_the_new_root(self):
        q = self.chat("Q")
        p = self.chat("P", parent=q)
        c = self.chat("C", parent=p, root=q)
        self.assertEqual(self.delete(c).status_code, 200)
        self.assertEqual(self.delete(q, children="keep").status_code, 200)
        self.assertIsNone(session_manager.get_session(q))
        self.assertEqual(self.restore(c).status_code, 200)
        child = session_manager.get_session(c)
        parent = session_manager.get_session(p)
        self.assertEqual(child["parent_id"], p)
        self.assertEqual(child.get("root_id") or p, parent.get("root_id") or p, "the same family as its parent")
        self.assertEqual([r["id"] for r in store.family_rows(parent.get("root_id") or p)].count(c), 1)

    def test_3a_deleting_a_bot_releases_its_trashed_conversations_too(self):
        sid = self.bot_chat(agent="bot-gone")
        self.assertEqual(self.delete(sid).status_code, 200)
        session_manager.release_agent_chats("bot-gone")
        self.assertEqual(self.restore(sid).status_code, 200)
        back = session_manager.get_session(sid)
        self.assertIsNone(back.get("agent_id"))
        self.assertIsNone(back.get("thread"))

    def test_3b_a_level_reset_reaches_a_trashed_thread_so_a_restored_one_keeps_no_elevated_override(self):
        from core import bot_policy
        sid = self.bot_chat(agent="bot-pol")
        store.update_document(sid, lambda d: d.update(thread={"approval_mode": "full"}))
        self.assertEqual(self.delete(sid).status_code, 200)
        self.assertIn(sid, bot_policy._threads_of("bot-pol"))
        bot_policy._set_thread_mode(sid, None, include_trashed=True)
        self.assertIsNone((self.trashed(sid).get("thread") or {}).get("approval_mode"))
        self.assertIsNotNone(store.trash_info(sid), "still in the trash")

    def test_4_a_run_trace_of_a_trashed_conversation_is_hidden(self):
        from services import bot_trace, bot_usage
        sid = self.bot_chat(agent="bot-trace")
        store.record_run({"id": "run-trashed", "session_id": sid, "agent_id": "bot-trace", "started_at": 1.0, "ended_at": 2.0, "outcome": "done",
                          "surface": "chat"}, [{"at": 1.5, "kind": "tool_finished", "name": "secret_step", "ok": True}])
        row = {"run_id": "run-trashed", "at": 1.0, "bot_id": "bot-trace", "thread_id": sid, "model": "m"}
        with patch.object(bot_usage, "rows", return_value=[row]):
            self.assertEqual(bot_trace.detail("run-trashed", "david")["id"], "run-trashed")
            self.assertEqual(self.delete(sid).status_code, 200)
            with self.assertRaises(KeyError):
                bot_trace.detail("run-trashed", "david")
            self.assertEqual(self.restore(sid).status_code, 200)
            self.assertEqual(bot_trace.detail("run-trashed", "david")["id"], "run-trashed")

    def test_5_who_may_delete_is_who_may_restore_for_every_chat(self):
        theirs = self.chat("Bea's", owner="bea")
        local = self.chat("Local's", owner=None)
        mine = self.chat("David's", owner="david")
        # david is an admin: he may trash and restore any chat he can open, as before.
        for sid in (theirs, local, mine):
            self.assertEqual(self.delete(sid).status_code, 200, sid)
        self.assertEqual({i["id"] for i in self.listed()}, {theirs, local, mine})
        self.assertEqual(self.restore(theirs).status_code, 200)
        # a member reaches only their own chats (patched: david as a member of this account).
        with patch.object(auth_manager, "is_admin", return_value=False):
            other = self.chat("Not david's", owner="bea")
            self.assertEqual(self.delete(other).status_code, 404)
            self.assertIsNotNone(session_manager.get_session(other))
            own = self.chat("His own", owner="david")
            self.assertEqual(self.delete(own).status_code, 200)
            self.assertEqual({i["id"] for i in self.listed()}, {own, mine}, "his list shows exactly what he may restore (not the local chat)")
            self.assertEqual(self.restore(own).status_code, 200)
        # a forge chat is an admin's, whoever owns it.
        forge = self.chat("Forge", owner="david")
        store.update_document(forge, lambda d: d.update(forge={"project": "p"}))
        with patch.object(auth_manager, "is_admin", return_value=False):
            self.assertIn(self.delete(forge).status_code, (403, 404))
        self.assertIsNotNone(session_manager.get_session(forge))

    def test_6_the_week_view_does_not_count_a_trashed_chat(self):
        from services import home_week
        sid = self.chat("This week")
        def counted():
            return home_week.home_week("david")["totals"]["chats"]
        before = counted()
        self.assertGreaterEqual(before, 1)
        self.assertEqual(self.delete(sid).status_code, 200)
        self.assertEqual(counted(), before - 1)

    def test_7_deleting_bot_threads_goes_to_recently_deleted(self):
        import asyncio
        from services import bot_threads
        keep, gone = self.bot_chat("Keep", agent="bot-del"), self.bot_chat("Gone", agent="bot-del")
        result = asyncio.run(bot_threads.delete_threads({"id": "bot-del"}, [gone], "david"))
        self.assertEqual(result["deleted"], [gone])
        self.assertIsNone(session_manager.get_session(gone))
        self.assertIsNotNone(store.trash_info(gone))
        self.assertEqual([i["id"] for i in self.listed()], [gone])
        self.assertEqual(self.restore(gone).status_code, 200)
        self.assertEqual(session_manager.get_session(gone)["agent_id"], "bot-del")
        self.assertIsNotNone(session_manager.get_session(keep))

    def test_8_the_list_and_restore_are_the_apps_own_too(self):
        for path in ("/api/chat-trash", "/api/chat-trash/restore", "/api/chat-trash/forever/ask"):
            self.assertTrue(any(p.fullmatch(path) for p in cli_access.COOKIE_ONLY), path)

    def test_11_a_report_to_a_parent_in_the_trash_is_saved_there_not_lost(self):
        import asyncio
        parent, child = self.chat("Parent"), self.chat("Child")
        self.assertEqual(self.delete(parent).status_code, 200)
        report = {"id": child, "title": "Child", "status": "done", "line": "ok", "at": 1.0, "key": "k1",
                  "text": "answer", "clipped": False}
        with patch("services.chat_service.is_busy", return_value=False):
            asyncio.run(chat_family._deliver(parent, report, poll=0.01))
        self.assertEqual(self.restore(parent).status_code, 200)
        messages = session_manager.get_session(parent)["messages"]
        self.assertTrue(any("Report from" in m["content"] and m.get("child_report", {}).get("id") == child for m in messages))

    def test_12_a_family_is_never_trashed_without_its_head(self):
        import asyncio
        root, child, _ = self.family_of_three()
        with self.assertRaises(KeyError):
            store.trash_sessions(["no-such-chat", child], 1.0, "david", "g")
        self.assertIsNone(store.trash_info(child), "the chats below it were not trashed without it")
        with self.assertRaises(KeyError):
            asyncio.run(chat_trash.trash("no-such-chat", "david", "delete"))
        self.assertEqual(self.delete(root, children="delete").status_code, 200)
        self.assertEqual(len(self.listed()), 3)

    def test_13_children_of_a_deleted_chat_are_claimed_and_refused_writes(self):
        root, child, _ = self.family_of_three()
        from services import chat_service
        chat_service.claim_session(child)                  # a turn running in a child
        try:
            self.assertEqual(self.delete(root, children="delete").status_code, 409)
        finally:
            chat_service.release_session(child)
        self.assertEqual(self.delete(root, children="delete").status_code, 200)
        with self.assertRaises(KeyError):
            store.update_message_fields(child, 0, {"x": 1})

    def test_14_the_ask_says_how_many_chats_go_and_the_shell_is_told(self):
        root, child, _ = self.family_of_three()
        self.assertEqual(self.delete(root, children="delete").status_code, 200)
        asked = self.clients["david"].post("/api/chat-trash/forever/ask", json={"id": root}).json()
        self.assertEqual(asked["count"], 3)
        self.assertEqual(self.shell("describe", asked["nonce"]).json()["count"], 3)
        alone = self.chat("Alone")
        self.delete(alone)
        one = self.clients["david"].post("/api/chat-trash/forever/ask", json={"id": alone}).json()
        self.assertEqual(one["count"], 1)


    def test_s2_deleting_bot_threads_checks_each_thread(self):
        import asyncio
        from services import bot_threads
        mine = self.bot_chat("Mine", agent="bot-perm", owner="bea")
        theirs = self.bot_chat("Theirs", agent="bot-perm", owner="david")
        self.bot_chat("Spare", agent="bot-perm", owner="bea")
        with patch.object(auth_manager, "is_admin", return_value=False):
            result = asyncio.run(bot_threads.delete_threads({"id": "bot-perm"}, [mine, theirs], "bea"))
        self.assertEqual(result["deleted"], [mine])
        self.assertIn(theirs, result["missing"])
        self.assertIsNotNone(session_manager.get_session(theirs))

    def test_s3_a_raise_never_lands_on_a_trashed_thread_but_a_reset_does(self):
        from core import bot_policy
        sid = self.bot_chat(agent="bot-raise")
        store.update_document(sid, lambda d: d.update(thread={"approval_mode": "ask"}))
        self.assertEqual(self.delete(sid).status_code, 200)
        with self.assertRaises(KeyError):
            bot_policy._set_thread_mode(sid, "full")
        self.assertEqual(self.trashed(sid)["thread"]["approval_mode"], "ask")
        bot_policy._set_thread_mode(sid, None, include_trashed=True)
        self.assertIsNone(self.trashed(sid)["thread"]["approval_mode"])

    def test_s4_the_bots_delete_dialog_says_where_the_threads_go(self):
        text = (Path(__file__).resolve().parent.parent / "static" / "js" / "botsPanel.js").read_text(encoding="utf-8")
        self.assertNotIn("They are removed for good", text)
        self.assertIn("Recently deleted for 30 days", text)

    def test_n1_a_helper_run_of_a_trashed_chat_is_hidden_too(self):
        sid = self.bot_chat(agent="bot-helper")
        for run in ({"id": "parent-run", "session_id": sid}, {"id": "helper-run", "session_id": None, "parent_id": "parent-run"}):
            store.record_run({**run, "agent_id": "bot-helper", "started_at": 1.0, "ended_at": 2.0, "outcome": "done",
                              "surface": "chat"})
        self.assertFalse(store.run_of_trashed_chat("helper-run"))
        self.assertEqual(self.delete(sid).status_code, 200)
        self.assertTrue(store.run_of_trashed_chat("parent-run"))
        self.assertTrue(store.run_of_trashed_chat("helper-run"))

    def test_n1_the_runs_page_neither_lists_nor_opens_it_and_a_restore_brings_it_back(self):
        sid, other = self.bot_chat(agent="bot-helper"), self.bot_chat("Still here", agent="bot-helper")
        rows = ({"id": "chat-run", "session_id": sid}, {"id": "its-helper", "session_id": None, "parent_id": "chat-run"},
                {"id": "handed-on", "session_id": other, "parent_id": "chat-run"},      # work done in a chat that stays
                {"id": "handed-helper", "session_id": None, "parent_id": "handed-on"})
        for run in rows:
            store.record_run({**run, "agent_id": "bot-helper", "started_at": 1.0, "ended_at": 2.0, "outcome": "finished",
                              "surface": "chat"})
        client = self.clients["david"]

        def seen():
            listed = {r["id"] for r in client.get("/api/runs?agent_id=bot-helper&limit=500").json()}
            return {r["id"] for r in rows if r["id"] in listed}, {r["id"] for r in rows
                                                                 if client.get(f"/api/runs/{r['id']}").status_code == 200}
        everything = {r["id"] for r in rows}
        self.assertEqual(seen(), (everything, everything))
        self.assertEqual(self.delete(sid).status_code, 200)
        self.assertEqual(seen(), ({"handed-on", "handed-helper"},) * 2)
        self.assertEqual(self.restore(sid).status_code, 200)
        self.assertEqual(seen(), (everything, everything))

    def test_n4_a_due_timer_does_not_rewrite_a_forgotten_chats_task_file(self):
        from core import chat_tasks
        calls = []
        chat_tasks.set_listener(calls.append)
        self.addCleanup(chat_tasks.set_listener, None)
        chat_tasks._emit("never-known-chat")
        self.assertEqual(calls, [])

    def test_n5_a_restored_main_thread_yields_to_the_live_main(self):
        old = self.bot_chat("Old main", agent="bot-main")
        store.update_document(old, lambda d: d.update(thread={"main": True}))
        self.assertEqual(self.delete(old).status_code, 200)
        new = self.bot_chat("New main", agent="bot-main")
        store.update_document(new, lambda d: d.update(thread={"main": True}))
        self.assertEqual(self.restore(old).status_code, 200)
        mains = [h["id"] for h in session_manager.list_sessions(agent_id="bot-main") if (h.get("thread") or {}).get("main")]
        self.assertEqual(mains, [new])

    def test_n6_a_trashed_seat_is_dropped_with_its_room(self):
        from services import bot_rooms
        seat = self.bot_chat(agent="bot-seat")
        self.assertEqual(self.delete(seat).status_code, 200)
        bot_rooms._drop_seat("room1", "bot-seat", seat)
        self.assertIsNone(self.trashed(seat))
        self.assertIsNone(store.trash_info(seat))

    def test_n8_the_list_is_the_apps_own_act(self):
        r = self.clients["david"].get("/api/chat-trash")          # no JSON content type: not the app's fetch
        self.assertEqual(r.status_code, 403)
        self.assertEqual(self.clients["david"].get("/api/chat-trash", headers=APP).status_code, 200)

    def test_n3_the_prompt_count_is_recomputed_when_the_shell_asks(self):
        root, child, grandchild = self.family_of_three()
        self.assertEqual(self.delete(root, children="delete").status_code, 200)
        nonce = self.clients["david"].post("/api/chat-trash/forever/ask", json={"id": root}).json()["nonce"]
        self.assertEqual(self.shell("describe", nonce).json()["count"], 3)
        store.purge_trashed(grandchild)                             # changed after the ask
        self.assertEqual(self.shell("describe", nonce).json()["count"], 2)


    # -- round 2 (2026-12-06) -----------------------------------------------------------------------------------

    def test_r1_a_chat_with_no_messages_is_removed_for_good_not_trashed(self):
        empty = self.chat("Draft", messages=0)
        r = self.delete(empty)
        self.assertEqual(r.status_code, 200, r.text)
        self.assertEqual((r.json()["trashed"], r.json()["removed"]), ([], [empty]))
        self.assertIsNone(store.get_session(empty, include_trashed=True), "gone for good")
        self.assertEqual(self.listed(), [], "and never in Recently deleted")

    def test_r1_a_whole_empty_family_goes_for_good_but_one_message_anywhere_keeps_it_all(self):
        root = self.chat("Empty root", messages=0)
        child = self.chat("Empty child", messages=0, parent=root)
        r = self.delete(root, children="delete")
        self.assertEqual(r.status_code, 200, r.text)
        self.assertEqual(set(r.json()["removed"]), {root, child})
        self.assertEqual(self.listed(), [])
        root = self.chat("Empty root", messages=0)
        child = self.chat("Child with words", messages=2, parent=root)
        r = self.delete(root, children="delete")
        self.assertEqual(set(r.json()["trashed"]), {root, child})
        self.assertEqual(r.json()["removed"], [])
        self.assertEqual({i["id"] for i in self.listed()}, {root, child})

    def test_r2_a_child_kept_when_its_empty_parent_goes_is_not_touched(self):
        root = self.chat("Empty root", messages=0)
        child = self.chat("Child with words", messages=2, parent=root)
        self.assertEqual(self.delete(root, children="keep").json()["removed"], [root])
        self.assertIsNotNone(session_manager.get_session(child))

    def test_r3_a_restore_under_a_parent_already_at_its_cap_comes_back_top_level_and_says_so(self):
        parent = self.chat("Parent")
        gone = self.chat("Odd one out", parent=parent)
        self.assertEqual(self.delete(gone).status_code, 200)
        for n in range(chat_family.MAX_CHILDREN):
            self.chat(f"Sibling {n}", parent=parent)
        r = self.restore(gone)
        self.assertEqual(r.status_code, 200, r.text)
        self.assertEqual((r.json()["top_level"], r.json()["reason"]), (True, "parent_full"))
        self.assertIn("already started", r.json()["message"])
        back = session_manager.get_session(gone)
        self.assertEqual((back.get("parent_id"), back.get("root_id")), (None, None))
        self.assertEqual(len(store.children_of(parent)), chat_family.MAX_CHILDREN, "the parent kept exactly its cap")

    def test_r3_a_restore_under_a_parent_with_room_still_goes_back_under_it(self):
        parent = self.chat("Parent")
        gone = self.chat("Child", parent=parent)
        self.delete(gone)
        r = self.restore(gone)
        self.assertEqual((r.json()["top_level"], r.json()["reason"]), (False, None))
        self.assertEqual(session_manager.get_session(gone)["parent_id"], parent)


if __name__ == "__main__":
    unittest.main()
