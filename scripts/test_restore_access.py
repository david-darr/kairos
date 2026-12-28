"""A restore gives nobody a right that was taken back after the backup was made (core/restore_access.py).

Each test makes a folder as it was, backs it up, changes it as a person would since, restores and reads the files. The people,
addresses and tokens are made up, and no app is started."""
import json
import os
import shutil
import sqlite3
import sys
import tempfile
import time
import unittest
from contextlib import closing
from pathlib import Path
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(ROOT), str(ROOT / "scripts")]
from test_data_support import TestDataDirectory

ENV = TestDataDirectory("kairos-restore-access-")
os.environ["JARVIS_DATA_DIR"] = ENV.name
from core import backup, restore_access

SEEDED = {"id": "seed", "tool": "web_search", "content": None, "behavior": "allow", "scope": "forever", "source": "built-in"}


def rule(ident, tool="Bash", content="git status", **more):
    return {"id": ident, "tool": tool, "content": content, "behavior": "allow", "scope": "forever", "source": "asked", **more}


def bot(**more):
    return {"id": "b", "name": "Ada", "approval_mode": "full", **more}


class Restored(unittest.TestCase):
    def folder(self) -> Path:
        path = Path(tempfile.mkdtemp(prefix="kairos-access-one-"))
        self.addCleanup(shutil.rmtree, path, True)
        return path

    def write(self, data: Path, files: dict) -> None:
        for name, value in files.items():
            (data / name).parent.mkdir(parents=True, exist_ok=True)
            (data / name).write_text(value if isinstance(value, str) else json.dumps(value), encoding="utf-8")

    def restore(self, was: dict, now: dict, *, same=True, sealed=False, make=None, change=None) -> tuple[Path, str]:
        """`was` in the backup, `now` in the folder it is restored into. Returns the folder and the words under Last restore."""
        data, copy = self.folder(), self.folder() / "backup.zip"
        mine = {"accounts/one/permissions.json": {"rules": [SEEDED]}} if same else {}
        self.write(data, {**mine, **was})
        if make:
            make(data)
        with patch("core.backup._data_dir", return_value=str(data)):
            if sealed:
                from services import bot_backup
                copy = copy.with_suffix(".kbackup")
                bot_backup.export("a-long-test-password", copy)
            else:
                backup.make_backup(str(copy))
        if not same:
            data = self.folder()
        self.write(data, now)
        if change:
            change(data)
        with patch("core.backup._data_dir", return_value=str(data)):
            if sealed:
                info = bot_backup.preview(copy, "a-long-test-password", owner_user="owner")
                with patch.object(bot_backup, "server_busy", return_value=False):
                    bot_backup.restore(info["upload_id"], "a-long-test-password", "REPLACE", owner_user="owner")
            else:
                backup.stage_restore(str(copy))
            last = backup.apply_pending_restore(str(data))
        self.assertTrue(last["ok"], last)
        return data, last["note"]

    def read(self, data: Path, name: str):
        return json.loads((data / name).read_text(encoding="utf-8"))

    def one(self, name: str, was, now, **more):
        """One store of one account, before and since."""
        place = f"accounts/one/{name}"
        data, said = self.restore({place: was}, {place: now}, **more)
        return self.read(data, place), said


class Together(Restored):
    """More than one restore of the same folder."""
    def put(self, data: Path, files: dict) -> None:
        """The folder as the person leaves it: just these stores."""
        for name in os.listdir(data):
            if name != ".restore":
                shutil.rmtree(data / name) if (data / name).is_dir() else os.remove(data / name)
        self.write(data, files)

    def back_up(self, data: Path, at: float) -> Path:
        path = self.folder() / "backup.zip"
        with patch("core.backup._data_dir", return_value=str(data)), patch("core.backup.time.time", return_value=at):
            backup.make_backup(str(path))
        return path

    def back(self, data: Path, copy: Path, ok=True) -> dict:
        with patch("core.backup._data_dir", return_value=str(data)):
            backup.stage_restore(str(copy))
            if not ok:
                with patch.object(restore_access, "hold", side_effect=OSError("refused")):
                    last = backup.apply_pending_restore(str(data))
            else:
                last = backup.apply_pending_restore(str(data))
        self.assertEqual(last["ok"], ok, last)
        return last

    A, P, R, S = (f"accounts/one/{name}" for name in ("agents.json", "permissions.json", "reach_me.json", "safety_controls.json"))

    def history(self):
        """An old backup, a new one, and the folder as it was after the new one: `gone` taken back, the rest still there."""
        data, hour = self.folder(), time.time() - 36000
        old = {self.A: {"b": bot(approval_mode="ask")}, self.P: {"rules": [SEEDED]}}
        self.put(data, old)
        older = self.back_up(data, hour)
        full = {self.A: {"b": bot(), "new": bot(name="Ben")}, self.P: {"rules": [SEEDED, rule("r"), rule("gone", content="ls")]}}
        self.put(data, full)
        newer = self.back_up(data, hour + 3600)
        self.write(data, {self.P: {"rules": [SEEDED, rule("r")]}})
        return data, older, newer

    def right(self, data: Path, last: dict) -> None:
        self.assertEqual({name: item["approval_mode"] for name, item in self.read(data, self.A).items()}, {"b": "full", "new": "full"})
        self.assertEqual([r["id"] for r in self.read(data, self.P)["rules"]], ["seed", "r"], "what was taken back before the wrong one stays so")
        self.assertIn("compared with what was here before the older backup", last["note"])

    def test_the_wrong_older_backup_first_then_the_right_one(self):
        data, older, newer = self.history()
        self.back(data, older)
        self.write(data, {self.S: {"blocked": ["a@example.com"]}, self.R: {"paused": {"at": 1}}})      # stopped in between
        self.right(data, self.back(data, newer))
        self.assertEqual(self.read(data, self.S)["blocked"], ["a@example.com"])
        self.assertEqual(self.read(data, self.R)["paused"], {"at": 1})

    def test_two_wrong_ones_and_a_failed_one_before_it(self):
        data, older, newer = self.history()
        self.back(data, older)
        self.back(data, older)
        self.back(data, newer, ok=False)
        self.right(data, self.back(data, newer))

    I, H, K, C = (f"accounts/one/{name}" for name in ("integrations.json", "hooks.json", "front_desk/state.json", "sessions.db"))

    def chats(self, data: Path, rows: dict) -> None:
        with closing(sqlite3.connect(data / self.C)) as db, db:
            db.execute("CREATE TABLE IF NOT EXISTS sessions (id TEXT PRIMARY KEY, doc TEXT NOT NULL)")
            db.execute("DELETE FROM sessions")
            db.executemany("INSERT INTO sessions VALUES (?,?)", [(ident, json.dumps(doc)) for ident, doc in rows.items()])

    def stopped_between(self, days=0.1, before=None):
        """An older backup restored, then the person stops a lot, then the right backup. `days`: how long ago the older one went
        in; `before`: something that happens before the right one. The folder and what Last restore says."""
        data, now = self.folder(), time.time()
        server, hook = {"id": "x", "name": "Garden", "kind": "mcp_server", "enabled": True}, {"enabled": True}
        first = {self.A: {"b": bot(enabled=True, outbound={"policy": "allow", "daily_cap": 9})}, self.P: {"rules": [SEEDED, rule("old", content="ls")]},
                 self.I: {"x": server}, self.H: {"hooks": {"h": hook}}, self.K: {"bot_id": "k"}, "settings.json": {"disabled_tools": []}}
        self.put(data, first)
        self.chats(data, {"c": {"permission_mode": "auto"}})
        Shares.shares(self, data, [("early", {}), ("removed", {})])
        older = self.back_up(data, now - 86400 * (days + 2))
        self.write(data, {self.A: {**first[self.A], "new": bot(id="new", name="Ben")}, self.I: {"x": server, "y": {**server, "name": "Post"}},
                          self.P: {"rules": [*first[self.P]["rules"], rule("late", content="pwd")]}, self.K: {"bot_id": "k", "full_access": True}})
        self.chats(data, {"c": {"permission_mode": "auto"}, "d": {"permission_mode": "auto"}})
        Shares.shares(self, data, [("early", {}), ("removed", {}), ("late", {})])
        newer = self.back_up(data, now - 86400 * (days + 1))
        self.back(data, older)
        path = data / ".restore/last.json"
        path.write_text(json.dumps({**json.loads(path.read_text(encoding="utf-8")), "at": now - 86400 * days}), encoding="utf-8")
        self.write(data, {self.A: {"b": bot(enabled=False, approval_mode="ask", outbound={"policy": "ask", "daily_cap": 9, "always_ask": True})},
                          self.P: {"rules": [SEEDED, rule("no", content="rm", behavior="deny")]}, self.I: {"x": {**server, "enabled": False}},
                          self.H: {"hooks": {"h": hook}, "paused": True}, self.K: {"bot_id": "k", "full_access": False}, "settings.json": {"disabled_tools": ["Bash"]}})
        self.chats(data, {"c": {"permission_mode": "base"}})
        Shares.shares(self, data, [("early", {"revoked": 7})])
        if before:
            before(data)
        return data, self.back(data, newer)["note"]

    def stops(self, data: Path) -> dict:
        ada, chats = self.read(data, self.A)["b"], sqlite3.connect(data / self.C)
        with closing(chats) as db:
            modes = {ident: json.loads(doc)["permission_mode"] for ident, doc in db.execute("SELECT id, doc FROM sessions")}
        return {"off": ada["enabled"] is False, "asks": ada["approval_mode"] == "ask" and ada["outbound"].get("always_ask") is True,
                "approval": "old" not in {r["id"] for r in self.read(data, self.P)["rules"]}, "server": self.read(data, self.I)["x"]["enabled"] is False,
                "hooks": self.read(data, self.H).get("paused") is True, "kip": self.read(data, self.K).get("full_access") is False,
                "tool": self.read(data, "settings.json")["disabled_tools"] == ["Bash"], "chat": modes["c"] == "base"}

    def final(self, data: Path) -> None:
        """What holds whatever else can be told: an ended link and a "never allow"."""
        self.assertFalse(Shares.read_shares(self, data)[0]["early"][0])
        self.assertIn("no", {r["id"] for r in self.read(data, self.P)["rules"]})

    def given_between(self, data: Path) -> dict:
        with closing(sqlite3.connect(data / self.C)) as db:
            chat = json.loads(db.execute("SELECT doc FROM sessions WHERE id='d'").fetchone()[0])["permission_mode"]
        return {"bot": self.read(data, self.A)["new"]["approval_mode"] == "full", "server": self.read(data, self.I)["y"]["enabled"] is True,
                "approval": "late" in {r["id"] for r in self.read(data, self.P)["rules"]}, "link": bool(Shares.read_shares(self, data)[0]["late"][0]), "chat": chat == "auto"}

    def test_what_was_stopped_after_the_wrong_one_stays_so_and_what_was_given_between_is_back(self):
        def gone(data):
            shutil.rmtree(json.loads((data / ".restore/last.json").read_text(encoding="utf-8"))["safety_copy"])
        for before in (None, gone):         # the second time without the copy from before the wrong one
            with self.subTest(gone=bool(before)):
                data, said = self.stopped_between(before=before)
                self.final(data)
                self.assertFalse(Shares.read_shares(self, data)[0]["removed"][0], "deleted since is ended")
                self.assertEqual({name for name, held in self.stops(data).items() if not held}, set())
                self.assertEqual({name for name, back in self.given_between(data).items() if not back}, set())
                self.assertEqual("had nothing here to compare with" in said, bool(before))
                self.assertNotIn("took back after that may work again", said)

    def test_without_the_record_of_that_restore_only_the_final_ones_hold_and_it_says_so(self):
        data, said = self.stopped_between(before=lambda d: [os.remove(p) for p in (d / ".restore").glob("*-rights.json")])
        self.final(data)
        self.assertEqual({name for name, back in self.given_between(data).items() if not back}, set())
        self.assertIn("What you took back after that may work again.", said)

    def test_an_older_one_that_went_in_long_ago_is_the_persons_own_data_now(self):
        data, said = self.stopped_between(days=199)
        self.final(data)
        self.assertEqual({name for name, held in self.stops(data).items() if not held}, set())
        self.assertEqual(self.read(data, self.A)["new"]["approval_mode"], "ask", "not here, so not given again, as after any restore")
        self.assertNotIn("before the older backup", said)
        self.assertIn("not given again", said)

    def test_a_link_ended_before_an_older_one_that_went_in_long_ago(self):
        def reopened(data):
            safety = Path(json.loads((data / ".restore/last.json").read_text(encoding="utf-8"))["safety_copy"])
            Shares.shares(self, safety, [("early", {}), ("removed", {}), ("late", {"revoked": 9})])
            Shares.shares(self, data, [("early", {}), ("late", {})])
        data, _said = self.stopped_between(days=199, before=reopened)
        self.assertEqual({name: row[0] for name, row in Shares.read_shares(self, data)[0].items()}, {"early": 1, "removed": 0, "late": 0})

    def test_a_kept_record_that_is_damaged_never_stops_a_restore(self):
        def spoil(text):
            return lambda data: [p.write_text(text, encoding="utf-8") for p in (data / ".restore").glob("*-rights.json")]
        for text in ("{", "[]", '{"accounts/one": 5}', '{"accounts/one": {"permissions.json": {"rules": [5, {"id": []}]}, "agents.json": 7, "sessions.db": []}}'):
            with self.subTest(text=text):
                data, said = self.stopped_between(before=spoil(text))
                self.final(data)
                self.assertIn("may work again", said)

    def test_a_field_the_app_filled_in_is_not_the_persons_choice(self):
        """An older record gets its missing fields at the start (services/bot_record.py `upgrade`)."""
        data, now = self.folder(), time.time()
        from services import bot_record
        record = {"id": "b", "name": "Ada"}
        self.put(data, {self.A: {"b": record}})
        older = self.back_up(data, now - 7200)
        full = bot(outbound={"policy": "allow", "daily_cap": 50}, integration_ids=["s"])
        self.put(data, {self.A: {"b": full}, "settings.json": {"remote_access_enabled": True}})
        newer = self.back_up(data, now - 3600)
        self.back(data, older)
        self.write(data, {self.A: {"b": {**record, **bot_record.new_defaults()}}, "settings.json": {"remote_access_enabled": False}})
        self.back(data, newer)
        self.assertEqual(self.read(data, self.A)["b"], full)
        self.assertIs(self.read(data, "settings.json")["remote_access_enabled"], True)

    def in_a_row(self, first: dict, second: dict) -> tuple[Path, str]:
        """The older backup and then the right one, with nothing touched in between."""
        data, now = self.folder(), time.time()
        self.put(data, first)
        older = self.back_up(data, now - 7200)
        self.put(data, second)
        newer = self.back_up(data, now - 3600)
        self.back(data, older)
        return data, self.back(data, newer)["note"]

    def test_two_in_a_row_with_nothing_touched_between_take_nothing(self):
        def stores(n: int) -> dict:
            """Every store a rule reads, with something given in each field; more of it in the second."""
            ids, on = [f"x{i}" for i in range(n)], n > 1
            mail = {i: {"email": i, "read_enabled": True, "write_enabled": on, "send_off": not on, "chosen": ids} for i in ids}
            return {f"accounts/one/{name}": value for name, value in {
                "agents.json": {i: bot(id=i, always_allow=ids, outbound={"policy": "allow" if on else "ask", "daily_cap": 9 * n}, outward_switches={"post": on},
                                       enabled=True, daily_run_cap=n, peers=ids, browser_enabled=on, place="auto", browser_profile="shared:a", integration_ids=ids,
                                       tool_scope={"allow": [f"native:{i}" for i in ids], "deny": []}, connector_scopes={i: "write" if on else "read" for i in ids},
                                       connector_tools={i: {"tools": ids, "accounts": ids} for i in ids}, grants_version=1) for i in ids},
                "permissions.json": {"rules": [SEEDED, *(rule(i, content=i) for i in ids)], "seeded": ids},
                "unattended_keys.json": ids,
                "bot_approval_state.json": {"commands": {"x0": [{"command": i, "cwd": "c", "provider": "p"} for i in ids]}, "committed": {i: "full" for i in ids}},
                "front_desk/state.json": {"bot_id": "k", "full_access": on, "kip_safety": {"spend": not on}, "kip_safety_chosen": ["spend"], "kip_rules": {i: "auto" for i in ids}},
                "mac_sources.json": {"bots": {"messages": ids}},
                "connectors.json": {i: {"allowed_senders": ids, "open": on, "enabled": True} for i in ids},
                "discord_bots.json": {i: {"voice_channel_id": n, "channels": [{"discord_channel_id": j, "mode": "open" if on else "silent"} for j in ids]} for i in ids},
                "integrations.json": {i: {"id": i, "name": i, "kind": "mcp_server", "enabled": on, "tool_modes": {j: "allow" for j in ids}} for i in ids},
                "connector_counts.json": {i: {"at": 1.0, "rule": 1, "costly": ids} for i in ids},
                "hooks.json": {"hooks": {i: {"enabled": on, "name": i} for i in ids}, "paused": not on},
                "email_accounts.json": mail, "google_accounts.json": {"accounts": mail}, "microsoft_accounts.json": {"accounts": mail},
                "phone_connection.json": {"others_enabled": on, "enabled": on, "require_pin": not on},
                "watch_backup.json": {"email": f"{n}@example.com"},
                "model_shares.json": {i: {"grantees": ids} for i in ids}}.items()} | {
                "settings.json": {"extra_allowed_tools": ids, "approved_custom_tab_fingerprints": {i: f"f{n}" for i in ids}, "disabled_tools": [] if on else ["Bash"],
                                  "remote_access_enabled": on, "computer_use": {"enabled": on}},
                "shared_library/index.json": {"items": {i: {"id": i} for i in ids}}}
        first, second = stores(1), stores(3)
        named = {name.removeprefix("accounts/one/") for name in second}
        self.assertEqual({name for name, kind, _rule, empty in restore_access.RULES if kind != restore_access.BLOCKS and empty is not None}, named, "every store is tried here")
        data, said = self.in_a_row(first, second)
        for name, value in second.items():
            with self.subTest(store=name):
                got = self.read(data, name)
                self.assertEqual({key: got.get(key) for key in value} if isinstance(got, dict) else got, value)
        self.assertNotIn("not given again", said)

    def test_no_restore_says_that_a_paid_request_did_not_go_through(self):
        def row(ident, **more):
            return {"id": ident, "digest": ident, "server": "Made up", "tool": "make", "state": "unanswered", "at": 1.0, **more}
        name = "accounts/one/connector_paid_calls.json"
        data, said = self.restore({name: [row("taken-back", answer="not"), row("still", answer="not"), row("open"), row("went", answer="went")]},
                                  {name: [row("taken-back"), row("still", answer="not"), row("open", answer="not"), row("went"), row("new", state="sent", record={"id": "r"}),
                                          row("new-not", answer="not")]})
        got = {one["id"]: (one.get("answer"), one["state"]) for one in self.read(data, name)}
        self.assertEqual(got, {"taken-back": (None, "unanswered"), "still": ("not", "unanswered"), "open": (None, "unanswered"), "went": (None, "unanswered"),
                               "new": (None, "unanswered")})
        self.assertNotIn("blocked", said)
        jobs = "accounts/one/creative-connections.json"
        data, _said = self.restore({jobs: {"accounts": {"a": 1}, "jobs": [{"id": "a", "state": "reviewed"}, {"id": "b", "state": "reviewed"}]}},
                                   {jobs: {"accounts": {}, "jobs": [{"id": "a", "state": "uncertain"}, {"id": "b", "state": "reviewed"}, {"id": "c", "state": "pending"}]}})
        self.assertEqual(self.read(data, jobs), {"accounts": {"a": 1}, "jobs": [{"id": "a", "state": "uncertain"}, {"id": "b", "state": "reviewed"}, {"id": "c", "state": "uncertain"}]})
        data, said = self.restore({name: [row("a", answer="not")]}, {})
        self.assertEqual((self.read(data, name)[0]["answer"], "blocked" in said), ("not", False), "a new computer: the person said so themself")

    def test_an_older_bot_record_nobody_filled_in_is_no_choice_either(self):
        full = bot(outbound={"policy": "allow", "daily_cap": 50}, always_allow=["Bash"])
        data, said = self.in_a_row({self.A: {"b": {"id": "b", "name": "Ada"}}}, {self.A: {"b": full}})
        self.assertEqual(self.read(data, self.A)["b"], full)
        self.assertNotIn("not given again", said)

    def test_the_kept_rights_hold_only_what_is_compared(self):
        data = self.folder()
        self.put(data, {self.A: {"b": bot(soul="PRIVATE words", instructions="PRIVATE", always_allow=["Bash"])}, self.P: {"rules": [rule("r", content="curl PRIVATE")]},
                        self.H: {"hooks": {"h": {"enabled": True, "command": "post PRIVATE", "url": "https://PRIVATE.example"}}},
                        self.I: {"x": {"kind": "mcp_server", "enabled": True, "command": "PRIVATE", "env": {"A": "PRIVATE"}}},
                        "accounts/one/bot_approval_state.json": {"commands": {"b": [{"command": "run PRIVATE", "cwd": "PRIVATE", "provider": "p"}]}},
                        "accounts/one/google_accounts.json": {"note": "PRIVATE", "accounts": {"g": {"read_enabled": True, "email": "PRIVATE@example.com"}}},
                        "settings.json": {"greeting": "PRIVATE", "computer_use": {"enabled": True, "note": "PRIVATE"}}})
        self.back(data, self.back_up(data, time.time() - 60))
        (kept,) = (data / ".restore").glob("*-rights.json")
        text = kept.read_text(encoding="utf-8")
        self.assertNotIn("PRIVATE", text)
        self.assertIn('"always_allow"', text)

    def test_an_approval_that_looks_like_a_kept_one_is_still_an_approval(self):
        """A rule with the field that kept rights use is read by what it allows: taken back, it stays so."""
        for mark in (restore_access._what(SEEDED), ["odd"]):
            with self.subTest(mark=mark):
                data, now = self.folder(), time.time()
                self.put(data, {self.P: {"rules": [SEEDED, {**rule("r", content="git push"), "is": mark}]}})
                older, newer = self.back_up(data, now - 7200), self.back_up(data, now - 3600)
                self.back(data, older)
                self.put(data, {self.P: {"rules": [SEEDED]}})
                self.back(data, newer)
                self.assertEqual([r["id"] for r in self.read(data, self.P)["rules"]], [SEEDED["id"]])

    def test_three_in_a_day_with_a_safety_copy_removed_by_hand(self):
        """The rights an earlier restore left are compared with what came after it, so they are needed without its safety copy too."""
        data, now, copies = self.folder(), time.time(), []
        for ago in (10800, 7200, 3600):
            self.put(data, {self.P: {"rules": [SEEDED, rule("r")]}, self.A: {"b": bot(name=f"Ada {ago}")}})
            copies.append(self.back_up(data, now - ago))
        gone = Path(self.back(data, copies[0])["safety_copy"])
        self.put(data, {self.P: {"rules": [SEEDED]}})
        shutil.rmtree(gone)
        for copy in copies[1:]:
            self.back(data, copy)
            self.assertEqual([r["id"] for r in self.read(data, self.P)["rules"]], [SEEDED["id"]])
        self.assertTrue(Path(f"{gone}-rights.json").is_file())

    def test_old_kept_rights_go_and_nothing_else_does(self):
        data, folder = self.folder(), None
        self.put(data, {self.P: {"rules": [SEEDED]}})
        copy, folder = self.back_up(data, time.time() - 60), data / ".restore"
        folder.mkdir()
        stamp = lambda ago: time.strftime("%Y%m%d-%H%M%S", time.localtime(time.time() - ago))
        old, lone, fresh = (f"before-restore-{stamp(ago)}-{'0a' * 4}" for ago in (2 * 86400, 60, 7200))
        for name in (old, fresh):
            (folder / name).mkdir()
        others = ["my-rights.json", "before-restore-notes-rights.json", f"{old}-rights.json.txt", f"{old}-RIGHTS.json.bak"]
        for name in (*(f"{n}-rights.json" for n in (old, lone, fresh)), *others):
            (folder / name).write_text("{}", encoding="utf-8")
        made = self.back(data, copy)["safety_copy"]
        left = {p.name for p in folder.iterdir()}
        self.assertEqual({n for n in left if n.endswith("-rights.json")}, {f"{fresh}-rights.json", f"{lone}-rights.json", Path(made).name + "-rights.json", *others[:2]})
        self.assertLessEqual({old, fresh, Path(made).name, *others}, left, "the copies themselves and the person's own files stay")

    def test_two_wrong_ones_with_a_stop_after_each(self):
        data, older, newer = self.history()
        self.back(data, older)
        self.write(data, {self.A: {"b": bot(approval_mode="ask", enabled=False)}})
        self.back(data, older)
        self.write(data, {self.P: {"rules": []}})
        self.back(data, newer)
        got = self.read(data, self.A)
        self.assertEqual((got["b"].get("enabled"), got["new"]["approval_mode"]), (False, "full"))
        self.assertEqual([r["id"] for r in self.read(data, self.P)["rules"]], ["r"], "the first one was in both and is gone, the other was never there")

    def test_when_the_copy_from_before_is_gone_nothing_is_taken(self):
        data, older, newer = self.history()
        shutil.rmtree(self.back(data, older)["safety_copy"])
        last = self.back(data, newer)
        self.assertEqual(self.read(data, self.A)["new"]["approval_mode"], "full")
        self.assertEqual(len(self.read(data, self.P)["rules"]), 3)
        self.assertNotIn("not given again", last["note"])
        self.assertIn("Check \"always allow\", your bots' levels and access and what you blocked, limited or stopped.", last["note"])

    def test_an_older_one_after_a_newer_one_is_compared_with_what_is_here(self):
        data, older, newer = self.history()
        self.back(data, newer)
        self.write(data, {self.A: {"b": bot(approval_mode="ask")}})
        last = self.back(data, newer)
        self.assertEqual({item["approval_mode"] for item in self.read(data, self.A).values()}, {"ask"})
        self.assertNotIn("before the older backup", last["note"])
        last = self.back(data, older)
        self.assertNotIn("before the older backup", last["note"])


class Shares(Restored):
    def shares(self, data: Path, rows: list, keys=()) -> None:
        from core import share_store
        with patch.object(share_store, "DB_PATH", str(data / "shares.db")), share_store._db() as db:
            share_store._ready.discard(str(data / "shares.db"))
            db.executescript("DELETE FROM grants; DELETE FROM keys; DELETE FROM codes;")
            for ident, more in rows:
                row = {"id": ident, "token_hash": "hash-" + ident, "kind": "make", "item_id": "m", "owner_account": "one", "scope": "person",
                       "email": "ana@example.com", "role": "editor", "created": 1, "expires": None, "revoked": None, **more}
                db.execute(f"INSERT INTO grants ({','.join(row)}) VALUES ({','.join('?' * len(row))})", tuple(row.values()))
            for ident, grant in keys:
                db.execute("INSERT INTO keys (id, grant_id, key_hash, install, created) VALUES (?,?,?,?,1)", (ident, grant, "key-" + ident, "i"))
        share_store._ready.discard(str(data / "shares.db"))

    def read_shares(self, data):
        with closing(sqlite3.connect(data / "shares.db")) as db:
            return ({row[0]: row[1:] for row in db.execute("SELECT id, revoked IS NULL, expires, role FROM grants")},
                    {row[0]: bool(row[1]) for row in db.execute("SELECT id, revoked IS NULL FROM keys")})

    def test_a_link_taken_back_since_stays_so_from_both_kinds_of_backup(self):
        soon, late = time.time() + 1000, time.time() + 9000
        was = [("open", {"expires": late}), ("ended", {}), ("deleted", {}), ("shorter", {"expires": late}), ("lower", {}), ("old", {"revoked": 5})]
        now = [("open", {"expires": late}), ("ended", {"revoked": 7}), ("shorter", {"expires": soon}), ("lower", {"role": "viewer"}),
               ("old", {}), ("new", {})]
        for sealed in (False, True):
            with self.subTest(sealed=sealed):
                data, said = self.restore({}, {}, sealed=sealed, make=lambda d: self.shares(d, was, [("k1", "open"), ("k2", "open"), ("k3", "ended")]),
                                          change=lambda d: self.shares(d, now, [("k1", "open")]))
                grants, keys = self.read_shares(data)
                self.assertEqual(grants, {"open": (1, late, "editor"), "ended": (0, None, "editor"), "deleted": (0, None, "editor"),
                                          "shorter": (1, soon, "editor"), "lower": (1, None, "viewer"), "old": (0, None, "editor")})
                self.assertEqual(keys, {"k1": True, "k2": False, "k3": False})
                self.assertIn("Not here when you restored, so not given again: 4 shares. A link that ended stays ended: make a new one to share again.", said)

    def test_on_a_new_computer_the_links_stay_and_last_restore_says_so(self):
        data, said = self.restore({"accounts/one/permissions.json": {"rules": [SEEDED, rule("r")]}}, {}, same=False,
                                  make=lambda d: self.shares(d, [("open", {})]))
        self.assertEqual(self.read_shares(data)[0], {"open": (1, None, "editor")})
        self.assertEqual(len(self.read(data, "accounts/one/permissions.json")["rules"]), 2)
        self.assertNotIn("not given again", said)
        self.assertIn("Kairos had nothing here to compare with, so what you took back after the backup may work again. "
                      "Check shares and \"always allow\".", said)

    def test_a_share_store_that_cannot_be_read_is_told_and_stops_nothing(self):
        data, said = self.restore({}, {}, make=lambda d: self.shares(d, [("open", {})]), change=lambda d: self.write(d, {"shares.db": "broken" * 900}))
        self.assertEqual(self.read_shares(data)[0]["open"][0], 1)
        self.assertIn("Kairos could not read what was here, so what you took back after the backup may work again. Check shares.", said)

    def test_what_was_shared_with_the_others_here(self):
        data, said = self.restore({"shared_library/index.json": {"items": {"a": {"n": 1}, "b": {}}},
                                   "model_shares.json": {"one:e": {"owner": "one", "endpoint_id": "e", "grantees": ["two", "six"]}, "one:f": {"grantees": ["two"]}}},
                                  {"shared_library/index.json": {"items": {"a": {}, "c": {}}}, "model_shares.json": {"one:e": {"grantees": ["two", "ten"]}}})
        self.assertEqual(self.read(data, "shared_library/index.json"), {"items": {"a": {"n": 1}}})
        self.assertEqual(self.read(data, "model_shares.json"), {"one:e": {"owner": "one", "endpoint_id": "e", "grantees": ["two"]}})
        self.assertIn("3 shares", said)


class Approvals(Restored):
    def test_always_allow_taken_back_since_stays_so_from_both_kinds_of_backup(self):
        was = {"rules": [SEEDED, rule("keep"), rule("gone", content="git push"), rule("again", content="npm test"), rule("ada", bot_id="b")],
               "seeded": ["web_search"], "audit": []}
        now = {"rules": [SEEDED, rule("keep"), rule("again-2", content="npm test"), rule("ada", bot_id="c"), rule("new", content="ls"),
                         rule("no", content="rm", behavior="deny")], "seeded": ["web_search", "Bash", "bot:k:post", "read_file"]}
        now["rules"].append({**SEEDED, "id": "s2", "tool": "read_file"})
        for sealed in (False, True):
            with self.subTest(sealed=sealed):
                got, said = self.one("permissions.json", was, now, sealed=sealed)
                self.assertEqual([r["id"] for r in got["rules"]], ["seed", "keep", "again", "no"])
                self.assertEqual(got["seeded"], ["web_search", "Bash", "bot:k:post"], "a built-in one taken back is not given again; a new one still is")
                self.assertIn("Not here when you restored, so not given again: 2 \"always allow\".", said)

    def test_a_store_damaged_since_the_backup_has_lost_its_rules_not_taken_them_back(self):
        was, now = {"rules": [SEEDED, rule("r")]}, {"rules": []}
        for stamp, kept in ((time.strftime("%Y%m%d-%H%M%S", time.localtime(time.time() + 60)), 2), ("20200101-000000", 0)):
            with self.subTest(stamp=stamp):
                place = "accounts/one/permissions.json"
                data, said = self.restore({place: was, "accounts/one/agents.json": {"b": bot()}},
                                          {place: now, f"{place}.corrupt-{stamp}": "{"})
                self.assertEqual(len(self.read(data, place)["rules"]), kept)
                self.assertEqual("Check \"always allow\"." in said, bool(kept))

    def test_a_store_that_is_simply_gone_was_not_taken_back(self):
        """Half of the folder is gone: that is why the person restores."""
        def server():
            return {"id": "x", "name": "Garden", "kind": "mcp_server", "enabled": True}
        was = {"accounts/one/agents.json": {"b": bot()}, "accounts/one/integrations.json": {"x": server()}, "accounts/one/hooks.json": {"hooks": {"h": {"enabled": True}}},
               "connectors.json": {"t": {"allowed_senders": ["1"], "enabled": True}}, "accounts/one/unattended_keys.json": ["e"]}
        data, said = self.restore(was, {}, change=lambda d: [os.remove(d / name) for name in was])
        self.assertEqual({name: self.read(data, name) for name in was}, was)
        self.assertNotIn("not given again", said)
        self.assertIn("Kairos had nothing here to compare with, so what you took back after the backup may work again. "
                      "Check \"always allow\", your bots' levels and access, who may write in your message channels and connectors and hooks.", said)

    def test_a_file_refused_for_a_moment_is_read_again_and_one_that_stays_refused_is_told(self):
        import builtins
        place, real = "accounts/one/permissions.json", builtins.open
        for times, kept in ((1, 1), (9999, 2)):
            with self.subTest(times=times):
                left = [times]

                def refuse(path, mode="r", *args, **more):
                    if "before-restore" in str(path) and str(path).endswith("permissions.json") and left[0]:
                        left[0] -= 1
                        raise PermissionError(13, "in use", str(path))
                    return real(path, mode, *args, **more)
                chat = {"accounts/one/agents.json": {"b": bot()}}
                with patch.object(builtins, "open", refuse), patch("core.atomic_io.os.name", "nt") if os.name == "nt" else patch.object(builtins, "open", refuse):
                    data, said = self.restore({place: {"rules": [SEEDED, rule("r")]}, **chat}, {place: {"rules": [SEEDED]}, **chat})
                self.assertEqual(len(self.read(data, place)["rules"]), kept)
                self.assertEqual("Kairos could not read what was here" in said, kept == 2, said)

    def test_two_approvals_without_an_id_do_not_make_it_the_same_kairos(self):
        def bare():
            return {k: v for k, v in rule("x").items() if k != "id"}
        data, said = self.restore({"accounts/one/permissions.json": {"rules": [bare(), rule("r", content="ls")]}},
                                  {"accounts/one/permissions.json": {"rules": [bare()]}}, same=False)
        self.assertEqual(len(self.read(data, "accounts/one/permissions.json")["rules"]), 2)
        self.assertIn("had nothing here to compare with", said)

    def test_what_was_forbidden_since_holds_when_the_backup_has_no_such_file(self):
        no = rule("no", content="rm", behavior="deny")
        data, _said = self.restore({"accounts/one/agents.json": {"b": bot()}},
                                   {"accounts/one/permissions.json": {"rules": [rule("new"), no], "seeded": ["Bash"]},
                                    "accounts/one/front_desk/state.json": {"bot_id": "k", "full_access": False},
                                    "settings.json": {"disabled_tools": ["x"], "extra_allowed_tools": ["y"]}},
                                   same=False, change=lambda d: self.write(d, {"accounts/one/agents.json": {"b": bot()}}))
        self.assertEqual(self.read(data, "accounts/one/permissions.json"), {"rules": [no], "seeded": ["Bash"]})
        self.assertEqual(self.read(data, "accounts/one/front_desk/state.json"), {"full_access": False})
        self.assertEqual(self.read(data, "settings.json")["disabled_tools"], ["x"])
        self.assertNotIn("extra_allowed_tools", self.read(data, "settings.json"))

    def test_each_account_is_compared_with_its_own(self):
        was = {f"accounts/{name}/permissions.json": {"rules": [{**SEEDED, "id": name}, rule("r")]} for name in ("one", "two")}
        now = {"accounts/one/permissions.json": was["accounts/one/permissions.json"], "accounts/two/permissions.json": {"rules": [{**SEEDED, "id": "two"}]}}
        data, _said = self.restore(was, now)
        self.assertEqual([len(self.read(data, name)["rules"]) for name in was], [2, 1])

    def test_a_backup_from_before_the_account_folders(self):
        data, _said = self.restore({"permissions.json": {"rules": [SEEDED, rule("r"), rule("k", content="ls")]}},
                                   {"accounts/local/permissions.json": {"rules": [SEEDED, rule("k", content="ls")]}},
                                   change=lambda d: (d / "permissions.json").unlink())
        self.assertEqual([r["id"] for r in self.read(data, "permissions.json")["rules"]], ["seed", "k"])
        self.assertFalse((data / "accounts/local/permissions.json").exists(), "never a second store beside the first")

    def test_commands_and_confirmed_levels(self):
        def command(text):
            return {"id": text, "command": text, "cwd": "c:/x", "provider": None}
        got, _said = self.one("bot_approval_state.json",
                              {"version": 1, "commands": {"b": [command("ls"), command("rm")], "gone": [command("ls")]}, "elevations": {"e": {}},
                               "committed": {"b": "full", "b:chat": "full", "k": "full"}},
                              {"version": 1, "commands": {"b": [command("ls")]}, "committed": {"b": "ask", "k": "full", "kip": "edits"}})
        self.assertEqual([r["id"] for r in got["commands"]["b"]], ["ls"])
        self.assertEqual((got["commands"]["gone"], got["elevations"]), ([], {}))
        self.assertEqual(got["committed"], {"b": "ask", "k": "full", "kip": "edits"})

    def test_keys_that_may_run_unattended(self):
        self.assertEqual(self.one("unattended_keys.json", ["e1", "e2"], ["e2", "e3"])[0], ["e2"])


class Bots(Restored):
    def bots(self, was: dict, now: dict) -> dict:
        got, said = self.one("agents.json", {"b": was}, {"b": now})
        self.said = said
        return got["b"]

    def test_the_lower_level_holds(self):
        for was, now, then in (("full", "ask", "ask"), ("full", "full", "full"), ("ask", "full", "ask"), (None, "edits", "edits"), ("custom", "full", "custom"),
                               ("custom", "ask", "ask"), ("auto", None, "auto")):
            with self.subTest(was=was, now=now):
                self.assertEqual(self.bots(bot(approval_mode=was), bot(approval_mode=now))["approval_mode"], then)
        self.assertNotIn("bot", self.said, "nothing was taken back")
        self.bots(bot(), bot(approval_mode="ask"))
        self.assertIn("not given again: the level or access of Ada.", self.said)

    def test_a_bot_told_to_ask_before_each_message_still_asks(self):
        from core import bot_policy
        asks = {"policy": "ask", "daily_cap": 50, "always_ask": True}
        for was in ({"policy": "ask", "daily_cap": 50}, {"policy": "allow", "daily_cap": 50}, asks):
            with self.subTest(was=was):
                got = self.bots(bot(outbound=was), bot(outbound=asks))
                self.assertEqual(got["outbound"], asks)
                with patch.object(bot_policy, "_agent", lambda ident: got):
                    self.assertTrue(bot_policy.asks_before_sends("b"))
        self.assertEqual(self.bots(bot(outbound={"policy": "ask"}), bot(outbound={"policy": "allow", "always_ask": True}))["outbound"], {"policy": "ask"})

    def test_what_was_stopped_or_limited_since_stays_so(self):
        got = self.bots(bot(enabled=True, daily_run_cap=40, peers=None), bot(enabled=False, daily_run_cap=5, peers=["c"]))
        self.assertEqual((got["enabled"], got["daily_run_cap"], got["peers"]), (False, 5, ["c"]))
        got = self.bots(bot(enabled=False, daily_run_cap=5, peers=["c", "d"]), bot(enabled=True, daily_run_cap=40, peers=["d", "e"]))
        self.assertEqual((got["enabled"], got["daily_run_cap"], got["peers"]), (False, 5, ["d"]))
        self.assertEqual(self.bots(bot(peers=["c"]), bot(peers=None))["peers"], ["c"])

    def test_last_restore_names_the_bots(self):
        def team(names, **more):
            return {str(n): bot(id=str(n), name=name, **more) for n, name in enumerate(names)}
        names = ["Ada", "Ben", "Cleo", "Dan", "Eve"]
        for some, words in ((names[:2], "Ada and Ben"), (names[:4], "Ada, Ben, Cleo and 1 more"), (names, "Ada, Ben, Cleo and 2 more"),
                            (["A\nb" + "c" * 90, None], "A b" + "c" * 37 + " and 1 more")):
            with self.subTest(some=len(some)):
                _got, said = self.one("agents.json", team(some), team(some, approval_mode="ask"))
                self.assertIn(f"not given again: the level or access of {words}.", said)

    def test_a_deleted_bot_comes_back_at_ask(self):
        got, _said = self.one("agents.json", {"b": bot(outbound={"policy": "allow", "daily_cap": 5}, always_allow=["x"], outward_switches={"post": True})}, {"c": bot()})
        self.assertEqual({k: got["b"].get(k) for k in ("name", "approval_mode", "outbound", "always_allow", "outward_switches")},
                         {"name": "Ada", "approval_mode": "ask", "outbound": {"policy": "ask", "daily_cap": 5}, "always_allow": [], "outward_switches": None})

    def test_sending_and_the_outward_switches(self):
        got = self.bots(bot(outbound={"policy": "allow", "daily_cap": 50}, outward_switches={"post": True, "spend": True}, always_allow=["x", "y"]),
                        bot(outbound={"policy": "allow", "daily_cap": 5}, outward_switches={"post": False, "delete": False}, always_allow=["y"]))
        self.assertEqual((got["outbound"]["daily_cap"], got["always_allow"]), (5, ["y"]))
        self.assertEqual(got["outward_switches"], {"post": False, "delete": False, "spend": True}, "Spend follows Full on both sides")
        self.assertEqual(self.bots(bot(outward_switches={"post": True}), bot(approval_mode="ask"))["outward_switches"], {})
        self.assertEqual(self.bots(bot(outbound={"policy": "allow"}), bot(outbound={"policy": "ask"}))["outbound"]["policy"], "ask")

    def test_connectors_and_tools(self):
        was = bot(integration_ids=["s1", "s2"], connector_scopes={"google": "write", "s1": "read", "s2": "write"}, tool_scope={"allow": ["native:a", "native:b"], "deny": ["mcp:s1:x"]},
                  connector_tools={"google": {"tools": "*", "accounts": ["g1"]}, "s1": {"tools": ["a", "b"]}, "s2": {"tools": "*"}, "m": {"tools": "*", "accounts": ["m1"]}})
        now = bot(integration_ids=["s1", "s3"], connector_scopes={"google": "read", "s1": "write", "s3": "write"}, tool_scope={"allow": ["native:*"], "deny": ["native:b"]},
                  connector_tools={"google": {"tools": ["mail"]}, "s1": {"tools": ["b", "c"]}, "s3": {"tools": "*"}, "m": {"tools": "*", "accounts": ["m2"]}})
        got = self.bots(was, now)
        self.assertEqual(got["integration_ids"], ["s1"])
        self.assertEqual(got["connector_scopes"], {"google": "read", "s1": "read"})
        self.assertEqual(got["connector_tools"], {"google": {"tools": ["mail"], "accounts": ["g1"]}, "s1": {"tools": ["b"]}}, "no account left is no app, not every account")
        self.assertEqual(got["tool_scope"], {"allow": ["native:a", "native:b"], "deny": ["mcp:s1:x", "native:b"]})

    def test_a_record_that_names_nothing_is_limited_by_the_one_that_does(self):
        now = {"integration_ids": ["s1"], "connector_scopes": {"s1": "read"}, "connector_tools": {"s1": {"tools": ["a"]}}, "grants_version": 1}
        got = self.bots(bot(integration_ids=None, connector_scopes={}, connector_tools=None, grants_version=0), bot(**now))
        self.assertEqual({k: got[k] for k in now}, now)
        self.assertEqual(self.bots(bot(**now), bot(integration_ids=None, connector_scopes={}, connector_tools=None)), bot(**now))

    def test_the_browser_stays_off(self):
        self.assertIs(self.bots(bot(browser_enabled=True), bot(browser_enabled=False))["browser_enabled"], False)
        self.assertNotIn("browser_enabled", self.bots(bot(), bot(browser_enabled=True)))
        self.assertEqual(self.bots(bot(place="computer"), bot(place="off"))["place"], "off")
        shared = "shared:0123456789ab"
        for now, then in ((shared, shared), ("own", "own"), ("guest", "own")):
            self.assertEqual(self.bots(bot(browser_profile=shared), bot(browser_profile=now))["browser_profile"], then)

    def test_two_selections_with_nothing_in_common_allow_nothing(self):
        """An empty selection means every tool."""
        got = self.bots(bot(tool_scope={"allow": ["native:a"], "deny": []}), bot(tool_scope={"allow": ["native:b"], "deny": []}))
        self.assertEqual(got["tool_scope"]["allow"], ["native:none-of-them"])
        from services import bot_record
        self.assertTrue(all(bot_record.SELECTOR.fullmatch(s) for s in ("native:none-of-them", "mcp:none:none-of-them")))

    def test_kip(self):
        got, said = self.one("front_desk/state.json",
                             {"bot_id": "k", "kip_safety": {"never_spend": False, "never_delete": False}, "kip_safety_chosen": ["never_spend", "never_delete"],
                              "kip_rules": {"send_messages": "auto", "use_computer": "ask"}},
                             {"bot_id": "k", "full_access": False, "kip_safety": {"never_spend": True, "never_delete": False}, "kip_safety_chosen": ["never_spend"],
                              "kip_rules": {"send_messages": "ask", "use_computer": "auto", "spend_money": "auto"}})
        self.assertIs(got["full_access"], False)
        self.assertEqual((got["kip_safety"], got["kip_safety_chosen"]), ({"never_spend": True}, ["never_spend"]))
        self.assertEqual(got["kip_rules"], {"send_messages": "ask", "use_computer": "ask"})
        self.assertIn("the level or access of Kip.", said)

    def test_the_ranks_are_the_apps_own(self):
        from core import bot_policy, connector_modes, discord_bots_store
        from services import bot_record, kip_settings
        self.assertEqual(restore_access.RANK, bot_policy.RANK)
        self.assertEqual({name: bot_record.new_defaults()[name] for name in restore_access.FILLED}, restore_access.FILLED)
        self.assertEqual(set(restore_access.SCOPE), set(bot_record.CONNECTOR_LEVELS))
        self.assertEqual(set(restore_access.TOOL), set(connector_modes.MODES))
        self.assertEqual(set(restore_access.KIP), set(kip_settings.CHOICES))
        self.assertEqual(set(restore_access.CHANNEL), discord_bots_store.CHANNEL_MODES)


class People(Restored):
    def test_who_may_write_in_a_channel(self):
        data, said = self.restore({"connectors.json": {"t": {"id": "t", "allowed_senders": ["1", "2"], "open": True, "enabled": True}, "gone": {"allowed_senders": ["1"], "enabled": True}}},
                                  {"connectors.json": {"t": {"id": "t", "allowed_senders": ["2", "3"], "open": False, "enabled": True}}})
        got = self.read(data, "connectors.json")
        self.assertEqual((got["t"]["allowed_senders"], got["t"]["open"], got["t"]["enabled"]), (["2"], False, True))
        self.assertEqual((got["gone"]["allowed_senders"], got["gone"]["enabled"]), ([], False))
        self.assertIn("who may write in 2 message channels", said)

    def test_a_discord_bot(self):
        def channel(name, mode):
            return {"id": name + mode, "discord_channel_id": name, "mode": mode}
        data, _said = self.restore({"discord_bots.json": {"d": {"allowed_user_id": None, "voice_channel_id": "9", "channels": [channel("1", "open"), channel("2", "open"), channel("4", "silent")]},
                                                          "e": {"allowed_user_id": "7"}}},
                                   {"discord_bots.json": {"d": {"allowed_user_id": "5", "voice_channel_id": None, "channels": [channel("1", "open"), channel("3", "silent"), channel("4", "open")]},
                                                          "e": {"allowed_user_id": None}}})
        got = self.read(data, "discord_bots.json")
        self.assertEqual((got["d"]["allowed_user_id"], got["d"]["voice_channel_id"], got["e"]["allowed_user_id"]), ("5", None, "7"))
        self.assertEqual({c["discord_channel_id"]: c["mode"] for c in got["d"]["channels"]}, {"1": "open", "2": "normal", "4": "silent", "3": "silent"})

    def test_blocks_and_the_kill_switch_hold_whoever_set_them(self):
        for name in ("accounts/one/safety_controls.json", "accounts/new/safety_controls.json", "safety_global.json"):
            for was in ({}, {name: {"blocked": ["a@example.com"], "halt": None}}):
                with self.subTest(name=name, was=bool(was)):
                    data, said = self.restore(was, {name: {"blocked": ["b@example.com"], "halt": {"on": True, "at": 1}}})
                    got = self.read(data, name)
                    self.assertEqual(got["blocked"], ["a@example.com", "b@example.com"][not was:])
                    self.assertTrue(got["halt"]["on"])
                    self.assertIn("What you blocked, limited or stopped since stays so.", said)
        self.assertEqual(self.one("outbound_calls.json", {"calls": [1], "blocked": ["+15550100"]}, {"calls": [], "blocked": ["+15550101"]})[0],
                         {"calls": [1], "blocked": ["+15550100", "+15550101"]})


    def test_the_one_stop_and_a_bot_set_to_never(self):
        stop = {"at": 5, "channel": "sms", "by": "person"}
        got, said = self.one("reach_me.json", {"message": ["app", "sms"], "call": ["app"], "bots": {"b": {"message": ["app"], "call": ["app"]}, "c": {"message": ["sms"]}}, "paused": None},
                             {"message": ["sms"], "call": [], "bots": {"b": {"call": []}, "d": {"message": []}, "c": {"message": ["app"]}}, "paused": stop})
        self.assertEqual(got, {"message": ["app", "sms"], "call": [], "paused": stop,
                               "bots": {"b": {"message": ["app"], "call": []}, "c": {"message": ["sms"]}, "d": {"message": []}}})
        self.assertIn("What you blocked, limited or stopped since stays so.", said)
        data, _said = self.restore({}, {"accounts/one/reach_me.json": {"paused": stop, "message": ["sms"]}})
        self.assertEqual(self.read(data, "accounts/one/reach_me.json"), {"paused": stop}, "also when the backup has no such file")
        same = {"message": ["app"], "bots": {}, "paused": None}
        self.assertEqual(self.one("reach_me.json", same, {**same, "message": ["sms"]})[0], same)

    def test_a_paused_team_and_the_months_spend(self):
        def team(ident, **more):
            return {"id": ident, "name": ident, "revision": 1, **more}
        got, said = self.one("bot_departments.json", {"version": 1, "departments": [team("a"), team("b", paused=True), team("c")]},
                             {"version": 1, "departments": [team("a", paused=True), team("b"), team("new", paused=True)]})
        self.assertEqual([d.get("paused") for d in got["departments"]], [True, True, None])
        self.assertIn("stopped since stays so", said)
        for was, now, then in ((None, 20, 20), (50, 20, 20), (20, 50, 20), (20, None, 20)):
            with self.subTest(was=was, now=now):
                got, _said = self.one("bot_usage/settings.json", {"budget": {"monthly_usd": was, "warn_percent": 80}}, {"budget": {"monthly_usd": now, "warn_percent": 50}})
                self.assertEqual(got["budget"], {"monthly_usd": then, "warn_percent": 80})
        data, _said = self.restore({}, {"accounts/one/bot_usage/settings.json": {"budget": {"monthly_usd": 20, "warn_percent": 50}}})
        from services import bot_usage
        self.assertEqual(bot_usage.settings(data / "accounts/one/bot_usage")["budget"], {"monthly_usd": 20, "warn_percent": 80})


class Connections(Restored):
    def test_what_asks_because_an_app_counts_credits_goes_on_asking(self):
        def server(**more):
            return {"id": "x", "kind": "mcp_server", "enabled": True, **more}
        got, said = self.one("integrations.json", {"on": server(paid_seen=["a"]), "plain": server()},
                              {"on": server(counts_credits=True, marked_credits=True, paid_seen=["b"]), "plain": server(counts_credits=False)})
        self.assertEqual((got["on"]["counts_credits"], got["on"]["marked_credits"], got["on"]["paid_seen"]), (True, True, ["a", "b"]))
        self.assertFalse({"counts_credits", "marked_credits", "paid_seen"} & set(got["plain"]))
        self.assertNotIn("connectors or hooks", said, "nothing was switched off")

    def test_what_an_app_said_costs_goes_on_asking(self):
        """Both sides together, for a connector of Kairos's own and for a claude.ai one; not what another address said."""
        def server(url="https://a.example/mcp", **more):
            return {"id": "x", "kind": "mcp_server", "enabled": True, "url": url, **more}
        got, said = self.one("integrations.json", {"lost": server(), "both": server(told_costly=["a"]), "older": server(told_costly=["a"]), "moved": server(told_costly=["a"]), "gone": server(told_costly=["a"])},
                             {"lost": server(told_costly=["b"]), "both": server(told_costly=["b"]), "older": server(), "moved": server("https://b.example/mcp", told_costly=["b"])})
        self.assertEqual({name: one.get("told_costly") for name, one in got.items()}, {"lost": ["b"], "both": ["a", "b"], "older": ["a"], "moved": ["a"], "gone": ["a"]})
        # The same app at the address Kairos moved it from, on either side; any other by its address, but for how that is written.
        old, now, far = "https://mcp.atlassian.com/v1/mcp/authv2", "https://mcp.atlassian.com/v2/mcp", "https://mcp.atlassian.com.example/v2/mcp"
        for there, here, taken in ((old, now, True), (now, old, True), ("https://a.example/mcp/", "https://A.example:443/mcp", True), (now, far, False), (far, now, False),
                                   ("https://a.example/mcp?team=1", "https://a.example/mcp?team=2", False), ("https://a.example/mcp", "https://a.example/other", False)):
            got, said = self.one("integrations.json", {"x": server(there)}, {"x": server(here, told_costly=["b"])})
            self.assertEqual((got["x"].get("told_costly"), got["x"]["url"]), (["b"] if taken else None, there), f"{there} {here}")
            got, said = self.one("integrations.json", {"x": server(there, told_costly=["a"])}, {"x": server(here, told_costly=["b"])})
            self.assertEqual(got["x"]["told_costly"], ["a", "b"] if taken else ["a"], f"{there} {here}")
        got, said = self.one("integrations.json", {"a": server(), "b": server(price_made_something=True), "c": server()}, {"a": server(price_made_something=True), "b": server(), "c": server()})
        self.assertEqual([got[name].get("price_made_something") for name in "abc"], [True, True, None])
        counts = "connector_counts.json"
        got, said = self.one(counts, {"claude.ai A": {"costly": ["a"]}, "claude.ai B": {"at": 1.0, "rule": 3}},
                             {"claude.ai A": {"costly": ["b"], "at": 2.0, "rule": 3}, "claude.ai C": {"costly": ["c"]}})
        self.assertEqual(got, {"claude.ai A": {"costly": ["a", "b"], "at": 2.0, "rule": 3}, "claude.ai B": {"at": 1.0, "rule": 3}, "claude.ai C": {"costly": ["c"]}})
        self.assertNotIn("not given again", said)
        # Seen by today's reading on this side, by an older one in the backup: that one counts for nothing any more.
        from core.app_spend import COUNTS_RULE
        got, said = self.one(counts, {"claude.ai D": {"at": 1.0, "rule": "older"}}, {"claude.ai D": {"at": 2.0, "rule": COUNTS_RULE}})
        self.assertEqual(got["claude.ai D"]["rule"], COUNTS_RULE)
        got, said = self.one("integrations.json", {"d": server(counts_credits=True, counts_rule="older")}, {"d": server(counts_credits=True, counts_rule=COUNTS_RULE)})
        self.assertEqual(got["d"]["counts_rule"], COUNTS_RULE)
        data, said = self.restore({}, {f"accounts/one/{counts}": {"claude.ai C": {"costly": ["c"]}}})
        self.assertEqual(self.read(data, f"accounts/one/{counts}"), {"claude.ai C": {"costly": ["c"]}}, "the backup has no such file yet")
        data, said = self.restore({f"accounts/one/{counts}": {"claude.ai C": {"costly": ["c"]}}}, {}, same=False)
        self.assertEqual(self.read(data, f"accounts/one/{counts}"), {"claude.ai C": {"costly": ["c"]}}, "a new computer")

    def test_tool_servers(self):
        def server(**more):
            return {"id": "x", "kind": "mcp_server", "enabled": True, **more}
        got, said = self.one("integrations.json", {"on": server(tool_modes={"a": "allow", "b": "allow", "c": "ask", "d": "off"}), "off": server(), "gone": server(), "feed": {"kind": "api_service"}},
                             {"on": server(tool_modes={"a": "ask", "c": "allow", "e": "off"}), "off": server(enabled=False)})
        self.assertEqual({name: item.get("enabled") for name, item in got.items()}, {"on": True, "off": False, "gone": False, "feed": None})
        self.assertEqual(got["on"]["tool_modes"], {"a": "ask", "c": "ask", "d": "off", "e": "off"})
        self.assertIn("not given again: 3 connectors or hooks.", said)
        named = {name: {**item, "name": name.title()} for name, item in {"on": server(), "off": server(), "gone": server()}.items()}
        _got, said = self.one("integrations.json", named, {"on": server()})
        self.assertIn("not given again: Off and Gone (connectors or hooks).", said)

    def test_hooks_mail_the_phone_and_the_mac(self):
        got, _said = self.one("hooks.json", {"hooks": {"a": {"enabled": True}, "b": {"enabled": True}, "c": {"enabled": True}}}, {"hooks": {"a": {"enabled": True}, "b": {"enabled": False}}})
        self.assertEqual([hook["enabled"] for hook in got["hooks"].values()], [True, False, False])
        got, _said = self.one("email_accounts.json", {"m": {"read_enabled": True, "write_enabled": True}}, {"m": {"read_enabled": True, "write_enabled": False, "send_off": True}})
        self.assertEqual(got["m"], {"read_enabled": True, "write_enabled": False, "send_off": True})
        got, _said = self.one("google_accounts.json", {"accounts": {"g": {"email": "ana@example.com"}}}, {"accounts": {"g": {"email_send_off": True}}})
        self.assertIs(got["accounts"]["g"]["email_send_off"], True)
        got, _said = self.one("microsoft_accounts.json", {"accounts": {"g": {"chosen": ["mail", "files"]}}}, {"accounts": {"g": {"chosen": ["mail"]}}})
        self.assertEqual(got["accounts"]["g"]["chosen"], ["mail"])
        got, _said = self.one("phone_connection.json", {"enabled": True, "others_enabled": True, "require_pin": False}, {"enabled": True, "others_enabled": False})
        self.assertEqual(got, {"enabled": True, "others_enabled": False, "require_pin": True})
        got, _said = self.one("mac_sources.json", {"bots": {"messages": ["b", "c"]}}, {"bots": {"messages": ["c"]}})
        self.assertEqual(got["bots"], {"messages": ["c"]})

    def test_settings(self):
        data, _said = self.restore({"settings.json": {"extra_allowed_tools": ["a", "b"], "remote_access_enabled": True, "disabled_tools": ["x"], "computer_use": {"enabled": True, "desktop": True},
                                                      "approved_folder_tab_fingerprints": {"t": "1", "u": "2"}, "image_daily_limit": 9}},
                                   {"settings.json": {"extra_allowed_tools": ["b"], "disabled_tools": ["y"], "computer_use": {"enabled": True}, "approved_folder_tab_fingerprints": {"t": "1"}}})
        got = self.read(data, "settings.json")
        self.assertEqual({k: got[k] for k in got if k != "auth_enabled"},
                         {"extra_allowed_tools": ["b"], "remote_access_enabled": False, "disabled_tools": ["x", "y"], "computer_use": {"enabled": True, "desktop": False},
                          "approved_folder_tab_fingerprints": {"t": "1"}, "image_daily_limit": 9})

    def test_send_rules_and_the_backup_contact(self):
        got, said = self.one("send_rules.json",
                             {"per_person": 9, "per_bot": 5, "ai_check": True, "only_these": {"b": {"on": True, "people": ["ana@example.com", "example.org", "+15550100"]}, "c": {"on": True, "people": ["x@example.com"]}}},
                             {"per_person": 3, "per_bot": 50, "money_check": True, "deferred": [{"id": "d"}],
                              "only_these": {"b": {"on": True, "people": ["example.com", "bo@example.org"]}, "d": {"on": True, "people": []}, "c": {"on": False, "people": []}}})
        self.assertEqual({k: got[k] for k in got if k != "only_these"},
                         {"per_person": 3, "per_bot": 5, "ai_check": True, "money_check": True, "deferred": [{"id": "d"}]})
        self.assertEqual(got["only_these"], {"b": {"on": True, "people": ["ana@example.com", "bo@example.org"]}, "c": {"on": True, "people": ["x@example.com"]},
                                             "d": {"on": True, "people": []}})
        self.assertIn("limited", said)
        self.assertEqual(self.one("send_rules.json", {}, {"per_person": 200})[0], {}, "a wider limit is not carried in")
        for now, then in (("ana@example.com", "ana@example.com"), ("bo@example.com", ""), ("", "")):
            got, _said = self.one("watch_backup.json", {"email": "ana@example.com", "after_minutes": 60}, {"email": now})
            self.assertEqual(got, {"email": then, "after_minutes": 60})

    def test_a_chats_approval_and_connectors(self):
        def chats(data, rows):
            (data / "accounts/one").mkdir(parents=True, exist_ok=True)
            with closing(sqlite3.connect(data / "accounts/one/sessions.db")) as db, db:
                db.execute("CREATE TABLE IF NOT EXISTS sessions (id TEXT PRIMARY KEY, doc TEXT NOT NULL)")
                db.execute("DELETE FROM sessions")
                db.executemany("INSERT INTO sessions VALUES (?,?)", [(ident, json.dumps(doc)) for ident, doc in rows.items()])
        data, said = self.restore({}, {}, make=lambda d: chats(d, {
            "a": {"permission_mode": "auto", "codex_thread_id": "t", "title": "A"}, "b": {"permission_mode": "auto"}, "c": {"thread": {"approval_mode": None, "place": "x"}},
            "d": {"enabled_integration_ids": None}, "e": {"enabled_integration_ids": ["1", "2"]}, "deleted": {"permission_mode": "auto"}, "f": {"permission_mode": "base"},
            "g": {"enabled_integration_ids": []}, "h": {"enabled_integration_ids": [], "integrations_set_at": 9}}),
            change=lambda d: chats(d, {"a": {"permission_mode": "base"}, "b": {"permission_mode": "auto"}, "c": {"thread": {"approval_mode": "ask"}},
                                       "d": {"enabled_integration_ids": ["1"]}, "e": {"enabled_integration_ids": ["2", "3"]}, "f": {"permission_mode": "auto"},
                                       "g": {"enabled_integration_ids": [], "integrations_set_at": 7}, "h": {"enabled_integration_ids": [], "integrations_set_at": 8}}))
        with closing(sqlite3.connect(data / "accounts/one/sessions.db")) as db:
            got = {ident: json.loads(doc) for ident, doc in db.execute("SELECT id, doc FROM sessions")}
        self.assertEqual(got["a"], {"permission_mode": "base", "codex_thread_id": None, "title": "A", "antigravity_conversation_id": None})
        self.assertEqual((got["b"]["permission_mode"], got["f"]["permission_mode"], got["deleted"]["permission_mode"]), ("auto", "base", "auto"), "one that is not here any more had nothing taken back")
        self.assertEqual(got["c"]["thread"], {"approval_mode": "ask", "place": "x"})
        self.assertEqual((got["d"]["enabled_integration_ids"], got["e"]["enabled_integration_ids"]), (["1"], ["2"]))
        # An app switched off in the chat again after one message had chosen it (core/app_views.py) stays off.
        self.assertEqual((got["g"]["integrations_set_at"], got["h"]["integrations_set_at"]), (7, 9))
        self.assertIn("5 chats", said)


class SignIns(Restored):
    def test_two_restores_in_a_row_take_nothing_more(self):
        was = {"rules": [SEEDED, rule("r"), rule("gone", content="ls")]}
        now = {"rules": [SEEDED, rule("r")]}
        first, _said = self.one("permissions.json", was, now)
        again, said = self.one("permissions.json", first, first)
        self.assertEqual((again, said), (first, "Scheduled work is off until you turn it on."))

    def test_no_backup_brings_a_phone_a_browser_or_an_address_back(self):
        was = {name: {"was": 1} for name in ("phone_devices.json", "sessions.json", "watchdog_tokens.json", "password_resets.json")}
        data, _said = self.restore({**was, "remote_address.json": {"address": "old"}, "auth.json": {"users": {}, "was": 1}},
                                   {"remote_address.json": {"address": "now"}, "auth.json": {"users": {}, "now": 1}})
        for name in was:
            self.assertFalse((data / name).exists(), name)
        self.assertEqual(self.read(data, "remote_address.json"), {"address": "now"})
        self.assertEqual(self.read(data, "auth.json"), {"users": {}, "now": 1})

    def test_settings_that_stay_refused_end_the_restore_whole(self):
        import builtins
        real, data = builtins.open, self.folder()
        self.write(data, {"settings.json": {"auth_enabled": True, "theme": "night"}})
        with patch("core.backup._data_dir", return_value=str(data)):
            copy = self.folder() / "backup.zip"
            backup.make_backup(str(copy))
            backup.stage_restore(str(copy))

            def refuse(path, mode="r", *args, **more):
                if "before-restore" in str(path) and str(path).endswith("settings.json") and mode == "r":
                    raise PermissionError(13, "in use", str(path))
                return real(path, mode, *args, **more)
            with patch.object(builtins, "open", refuse):
                last = backup.apply_pending_restore(str(data))
        self.assertFalse(last["ok"], last)
        self.assertEqual(self.read(data, "settings.json"), {"auth_enabled": True, "theme": "night"})

    def test_nothing_taken_back_is_nothing_said(self):
        same = {"rules": [SEEDED, rule("r")], "seeded": []}
        got, said = self.one("permissions.json", same, same)
        self.assertEqual(got, same)
        self.assertEqual(said, "Scheduled work is off until you turn it on.")


if __name__ == "__main__":
    unittest.main()
