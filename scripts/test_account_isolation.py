"""Account isolation: the multi-account leak test (Multi-Account (Build Spec), phase 0, 2026-11-05).

Two accounts on one Kairos: "david" (admin) and "bea" (not admin). Each fills every store it can
reach through the real routes, with markers unique to that account (a model API key among them).
Then every GET route that takes no parameters, and every GET route that takes one id (tried with
the OTHER account's ids), is called as each account, and the response is searched for the other
account's markers. The spec's rule (D2): not even the admin may see another account's data.
After the reads, every PATCH, PUT and then DELETE route that takes one id is tried as each account on
the other's ids (phase 2, group 1 on): any success is a finding ("changes"), since an account must not
be able to touch what it cannot see.

This is a ratchet. Today's leaks are listed in scripts/fixtures/account_leaks_known.json. The test
fails on any leak not in that list, and also on any listed leak that no longer happens, so the list
only ever shrinks, to empty when multi-account is done. Regenerate it on purpose with
    set KAIROS_UPDATE_LEAKS=1 && .venv\\Scripts\\python.exe -X utf8 scripts\\test_account_isolation.py
Background work (scheduler, routines, Kip's watch, channels) is checked from phase 1 on.
"""
import json
import tempfile
import os
import re
import secrets
import sys
import threading
import unittest
from pathlib import Path
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from scripts.tab_test_support import TemporaryDirectory

_DATA = TemporaryDirectory(prefix="kairos-isolation-", dir=tempfile.gettempdir())  # the app holds its databases open at exit
os.environ["JARVIS_DATA_DIR"] = _DATA.name
os.environ["JARVIS_VAULT_DIR"] = str(Path(_DATA.name) / "vault")
os.environ["AUTH_ENABLED"] = "true"
(Path(_DATA.name) / "vault").mkdir(parents=True, exist_ok=True)

from fastapi.testclient import TestClient  # noqa: E402

import app as kairos  # noqa: E402
from core.auth import auth_manager  # noqa: E402

KNOWN = ROOT / "scripts" / "fixtures" / "account_leaks_known.json"
# Streams and long polls never end; they are not data reads.
SKIP = re.compile(r"(stream|/live\b|/live/|/sse|/events$|/ws\b|/watch$|/download|/export|/backup)")
TIMEOUT = 10


def call(client, method, path, **kwargs):
    """One request with a time limit; a route that hangs is reported, not waited on."""
    box = {}
    def run():
        try:
            box["r"] = client.request(method, path, **kwargs)
        except Exception as error:  # a crashing route is a finding, not a test error
            box["e"] = error
    thread = threading.Thread(target=run, daemon=True)
    thread.start()
    thread.join(TIMEOUT)
    if thread.is_alive():
        return None, "timeout"
    if "e" in box:
        return None, type(box["e"]).__name__
    return box["r"], None


class Account:
    def __init__(self, name, client):
        self.name, self.client = name, client
        self.mark = f"LEAKMARK{name.upper()}{secrets.token_hex(3)}"
        self.secret = f"sk-{name}-{secrets.token_hex(8)}"
        self.ids = {}       # kind -> [ids]
        self.seeded = {}    # store -> "ok" | "denied 403" | ...

    def markers(self):
        return [self.mark, self.secret]

    def seed(self, store, method, path, body, id_kind=None, id_keys=("id",)):
        r, err = call(self.client, method, path, json=body)
        if err or r is None:
            self.seeded[store] = err or "no response"
            return None
        self.seeded[store] = "ok" if r.status_code < 300 else f"denied {r.status_code}"
        if r.status_code >= 300 or not id_kind:
            return r
        try:
            data = r.json()
        except ValueError:
            return r
        for key in id_keys:
            value = data.get(key) if isinstance(data, dict) else None
            if value is None and isinstance(data, dict):
                for inner in data.values():
                    if isinstance(inner, dict) and inner.get(key):
                        value = inner[key]
                        break
            if value:
                self.ids.setdefault(id_kind, []).append(str(value))
                break
        return r


def fill(account):
    m = account.mark
    account.seed("chats", "POST", "/api/sessions", {"title": f"{m} chat"}, "session")
    account.seed("notes", "POST", "/api/notes", {"text": f"{m} note"}, "note")
    account.seed("calendar", "POST", "/api/calendar/events", {"title": f"{m} event", "start": "2026-11-10T10:00:00Z", "end": "2026-11-10T11:00:00Z"}, "event")
    account.seed("documents", "POST", "/api/documents", {"title": f"{m} document", "content": f"{m} body"}, "document")
    account.seed("projects", "POST", "/api/projects", {"name": f"{m} project", "instructions": m}, "project")
    account.seed("model connections", "POST", "/api/models", {"name": f"{m} model", "base_url": ("http://127.0.0.1:9/v1" if account.name == "david" else "https://models.invalid/v1"), "model": "x", "api_key": account.secret}, "endpoint")
    account.seed("tasks", "POST", "/api/tasks", {"name": f"{m} task", "prompt": m, "schedule_kind": "once", "run_at": "2030-01-01T00:00:00Z"}, "task")
    account.seed("bots", "POST", "/api/agents", {"name": f"{m} bot", "role": m, "instructions": m}, "agent")
    # The vault save route only edits an existing note, so the note is written as a file, into the account's own
    # vault (group 2): the first admin's is JARVIS_VAULT_DIR, everyone else's is in their account folder.
    from core import accounts
    from core.auth import auth_manager
    from core.vault import resolve_vault_dir
    with accounts.as_account(auth_manager.account_id(account.name)):
        vault = Path(resolve_vault_dir())
    (vault / f"{account.name}-{m}.md").write_text(f"# {m} vault note\n", encoding="utf-8")
    account.seeded["vault"] = "file"
    account.seed("designs", "POST", "/api/designs", {"title": f"{m} design"}, "design")
    account.seed("skills", "POST", "/api/skills", {"name": f"leak-{account.name}-{m[-6:].lower()}", "description": m, "body": m}, "skill", ("slug", "name", "id"))
    account.seed("hooks", "POST", "/api/hooks", {"name": f"{m} hook", "enabled": False, "event": "chat.reply", "action": "vault_note", "config": {"path": f"Logs/{m}.md"}}, "hook")
    account.seed("triggers", "POST", "/api/triggers", {"name": f"{m} trigger"}, "trigger")
    # Content Studio format cards (2026-11-10) are written by the team's bots through their tools, not a route, so one is
    # put straight into the account's own studio store; the read routes are then tried across accounts like the rest.
    from services.content_studio import studio
    from datetime import date
    with accounts.as_account(auth_manager.account_id(account.name)):
        card = studio.save_format({"name": f"{m} format", "premise": f"{m} premise", "beats": ["hook", "payoff"],
                                   "length_min_s": 30, "length_max_s": 60, "source_niche": m,
                                   "audience": {"age_band": "18-30", "interests": m, "platform": "youtube", "why": m},
                                   "evidence": [{"url": "https://www.example.test/v", "channel": f"{m} channel",
                                                 "checked": date.today().isoformat()}]})
    account.ids.setdefault("format", []).append(str(card["id"]))
    account.seeded["format cards"] = "file"
    # Prepare post and page reads (2026-11-10): an approved post's prepared package and a page-read log row, written to the
    # account's own store (preparing needs a rendered file); the publishing, preparation and page-read routes are then
    # tried across accounts like the rest.
    with accounts.as_account(auth_manager.account_id(account.name)):
        niche = studio.create_niche(f"{m} niche")
        channel = studio.create_channel(niche["id"], "tiktok", f"@{account.name}.leak")
        post = studio.create_post(channel["id"], f"{m} post", script_ref=m)
        studio._update("posts", post["id"], state="approved", render_ref="/generated-files/x.mp4", render_status="ok")
        prep = studio.save_preparation(post["id"], "tiktok", {"text": {"caption": f"{m} caption"}, "checklist": [], "problems": []}, "browser")
        studio.record_page_read("tiktok", "not_yours", post["id"], "https://www.tiktok.com/tiktokstudio/analytics/1", f"{m} read")
    account.ids.setdefault("preparation", []).append(str(prep["id"]))
    account.seeded["prepared posts"] = "file"
    # YouTube links per channel (2026-11-11): a YouTube channel linked to a Google account added only for YouTube, both named
    # with the marker, written to the account's own files (a real link needs Google); the status routes are then read across.
    from core import google_workspace as google
    from services.content_studio import youtube
    with accounts.as_account(auth_manager.account_id(account.name)):
        yt = studio.create_channel(niche["id"], "youtube", f"@{m}")
        ident = f"acct_{account.name}_youtube"
        data = google._load()
        data.setdefault("accounts", {})[ident] = {"id": ident, "owner": account.name, "added_at": 1.0, "youtube_only": True,
                                                  "email": f"{m}@example.test", "granted_scopes": list(google.YOUTUBE_SCOPES)}
        google._save(data)
        youtube._save({"channels": {str(yt["id"]): {"google_account": ident, "linked_at": 1.0}}})
    account.youtube = (yt["id"], ident)
    account.seeded["youtube links"] = "file"
    # Official TikTok and Instagram apps (2026-11-10): each account's own app keys through the route, the marker as the client
    # key (shown back to its owner) and the account's secret as the app secret (never shown to anyone).
    account.seed("tiktok app", "PUT", "/api/content-studio/social/apps/tiktok", {"key": m, "secret": account.secret})
    # Pack A characters (Video Styles unit 3) are made through their route; the marker is the character's name.
    account.seed("characters", "POST", "/api/characters", {"family": "round", "name": m}, "character")
    # User-made style packs: the starter pack through its route, then a copy named with the marker (a brief needs a model).
    starter = account.seed("style packs", "POST", "/api/style-packs", {"source": "starter"}, "style_pack")
    if starter is not None and starter.status_code < 300:
        account.seed("style packs", "POST", "/api/style-packs",
                     {"source": "duplicate", "pack_id": starter.json()["id"], "name": f"{m} pack"}, "style_pack")


ID_PARAMS = {"session": "session", "note": "note", "event": "event", "document": "document", "doc": "document",
             "project": "project", "endpoint": "endpoint", "task": "task", "routine": "task", "agent": "agent",
             "bot": "agent", "design": "design", "skill": "skill", "slug": "skill", "hook": "hook", "trigger": "trigger",
             "format_id": "format", "character_id": "character", "pack_id": "style_pack", "prep_id": "preparation"}


# Fields the edit routes accept; extra ones are ignored. A route that refuses the body (422) proves nothing
# either way, so a refusal is only counted when it is a 403 or 404.
EDIT_BODY = {"text": "LEAKEDIT", "title": "LEAKEDIT", "name": "LEAKEDIT", "content": "LEAKEDIT", "instructions": "LEAKEDIT"}


def owner_view(owner, paths, path, target):
    """What the owner sees of the item: its own GET at the same path, else the list it sits in. None when
    there is no way to look."""
    for look in (target if "get" in paths.get(path, {}) else None,
                 target.rsplit("/", 1)[0] if "get" in paths.get(path.rsplit("/{", 1)[0], {}) else None):
        if look:
            r, _ = call(owner.client, "GET", look)
            return r.text if r is not None and r.status_code < 300 else ""
    return None


def changes_for(viewer, owner, paths, methods):
    """A change counts when the call succeeds AND the owner then finds the item gone (delete) or edited.
    Delete routes answer 200 for an id they do not have, so success alone proves nothing; when the owner
    has no way to look, success is counted."""
    found = set()
    for path, ops in paths.items():
        params = re.findall(r"{([^}]+)}", path)
        if len(params) != 1 or SKIP.search(path):
            continue
        kind = next((v for k, v in ID_PARAMS.items() if k in params[0].lower()), None)
        for method in methods:
            if method not in ops:
                continue
            for ident in (owner.ids.get(kind) or [])[:1]:
                target = path.replace("{" + params[0] + "}", ident)
                before = owner_view(owner, paths, path, target)
                body = None if method == "delete" else EDIT_BODY
                r, err = call(viewer.client, method.upper(), target, json=body)
                if r is None or r.status_code >= 300:
                    continue
                after = owner_view(owner, paths, path, target)
                unknown = before is None or ident not in before
                took = (ident not in (after or "")) if method == "delete" else ("LEAKEDIT" in (after or "") and "LEAKEDIT" not in before)
                if unknown or took:
                    found.add(f"{viewer.name} changes {owner.name}'s data via {method.upper()} {path}")
    return found


def leaks_for(viewer, owner, paths):
    found = set()
    markers = owner.markers()
    for path, ops in paths.items():
        if "get" not in ops or SKIP.search(path):
            continue
        params = re.findall(r"{([^}]+)}", path)
        targets = []
        if not params:
            targets = [path]
        elif len(params) == 1:
            kind = next((v for k, v in ID_PARAMS.items() if k in params[0].lower()), None)
            for ident in (owner.ids.get(kind) or [])[:2]:
                targets.append(path.replace("{" + params[0] + "}", ident))
        for target in targets:
            r, err = call(viewer.client, "GET", target)
            if r is None or r.status_code >= 300:
                continue
            body = r.text
            hits = [label for label, mark in (("data", owner.mark), ("secret", owner.secret)) if mark in body]
            for label in hits:
                found.add(f"{viewer.name} reads {owner.name}'s {label} via GET {path}")
    return found


class AccountIsolation(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        auth_manager._users = {"users": {}}
        auth_manager._sessions = {}
        cls.patches = [patch("services.email_service.email_service.send_message", return_value=None)]
        for p in cls.patches:
            p.start()
        setup = TestClient(kairos.app)
        r = setup.post("/api/auth/setup", json={"username": "david", "password": "first-password-1"})
        assert r.status_code == 200, r.text
        r = setup.post("/api/auth/users", json={"username": "bea", "password": "second-password-2", "is_admin": False})
        assert r.status_code == 200, r.text
        cls.accounts = {}
        for name, password in (("david", "first-password-1"), ("bea", "second-password-2")):
            client = TestClient(kairos.app)
            r = client.post("/api/auth/login", json={"username": name, "password": password})
            assert r.status_code == 200, r.text
            cls.accounts[name] = Account(name, client)
        for account in cls.accounts.values():
            fill(account)
        paths = kairos.app.openapi()["paths"]
        david, bea = cls.accounts["david"], cls.accounts["bea"]
        leaks = leaks_for(bea, david, paths) | leaks_for(david, bea, paths)
        for methods in (("patch", "put"), ("delete",)):  # deletes last: the edits need the items there
            leaks |= changes_for(bea, david, paths, methods) | changes_for(david, bea, paths, methods)
        cls.leaks = sorted(leaks)
        cls.denied = sorted(f"bea cannot create {store}: {state}" for store, state in bea.seeded.items() if state not in ("ok", "file"))
        report = {"leaks": cls.leaks, "bea_denied": cls.denied, "seeded": {n: a.seeded for n, a in cls.accounts.items()}}
        out = ROOT / "data" / "account-isolation-report.json"; out.parent.mkdir(exist_ok=True)
        out.write_text(json.dumps(report, indent=1), encoding="utf-8")
        if os.environ.get("KAIROS_UPDATE_LEAKS") == "1":
            KNOWN.parent.mkdir(parents=True, exist_ok=True)
            KNOWN.write_text(json.dumps({"leaks": cls.leaks, "bea_denied": cls.denied}, indent=1) + "\n", encoding="utf-8")

    @classmethod
    def tearDownClass(cls):
        for p in cls.patches:
            p.stop()
        from services.content_studio import close_all
        close_all()  # the studio stores the format cards were written to
        from core import bot_rooms_store
        bot_rooms_store.close()  # so the throwaway folder can be deleted on Windows
        # Let the throwaway folder go: the app's own log handlers keep its log files open.
        import logging
        for logger in [logging.getLogger()] + [logging.getLogger(n) for n in logging.root.manager.loggerDict]:
            for handler in list(getattr(logger, 'handlers', [])):
                if isinstance(handler, logging.FileHandler):
                    handler.close(); logger.removeHandler(handler)

    def known(self, key):
        return json.loads(KNOWN.read_text(encoding="utf-8"))[key] if KNOWN.exists() else []

    def test_the_owner_sees_their_own_data(self):
        # The markers really were stored: each account finds its own note.
        for account in self.accounts.values():
            if account.seeded.get("notes") == "ok":
                r, _ = call(account.client, "GET", "/api/notes")
                self.assertIn(account.mark, r.text, f"{account.name} reads their own notes")

    def test_a_non_admin_reads_their_own_automation_and_bot_surfaces(self):
        # Phase 4b opened these to every signed-in account (they were admin-only): each answers 200 for bea
        # with her own (empty) data, never david's.
        david, bea = self.accounts["david"], self.accounts["bea"]
        for path in ("/api/bot-attention/inbox", "/api/bot-attention/notifications", "/api/bot-attention/needs-you",
                     "/api/bot-cards", "/api/bot-automation-changes", "/api/bot-departments", "/api/bot-onboarding",
                     "/api/bot-routines", "/api/bot-automations", "/api/bot-webhooks", "/api/bot-app-triggers",
                     "/api/triggers", "/api/runs", "/api/front-desk/work", "/api/front-desk/state",
                     "/api/bot-team/map", "/api/bot-peers/loop-guard", "/api/permissions", "/api/agent-calls/choices"):
            r, err = call(bea.client, "GET", path)
            self.assertIsNone(err, path)
            self.assertLess(r.status_code, 300, f"{path} should be open to bea, got {r.status_code} {r.text[:120]}")
            for mark in david.markers():
                self.assertNotIn(mark, r.text, f"bea read david's data via {path}")

    def test_a_paired_phone_is_its_account_and_nothing_more(self):
        # The Kairos iPhone app signs in with a device token in place of the session cookie (core/phone_devices.py,
        # 2026-11-12). The same sweep as the browsers', run with each account's phone against the other account's
        # data: every GET route, then every edit and delete route with the other's ids. Each phone is named with
        # its account's marker, so a list of phones that showed another account's would be caught too.
        import copy
        paths = kairos.app.openapi()["paths"]
        phones, device_ids = {}, {}
        for name, account in self.accounts.items():
            reauth = call(account.client, "POST", "/api/auth/reauth", json={"password": {"david": "first-password-1", "bea": "second-password-2"}[name]})[0]
            self.assertEqual(reauth.status_code, 200, reauth.text)
            started = call(account.client, "POST", "/api/phone/pair/start",
                           headers={"X-Kairos-Reauth": reauth.json()["proof"]})[0]
            self.assertEqual(started.status_code, 200, started.text)
            claimed = call(TestClient(kairos.app), "POST", "/api/phone/pair/claim",
                           json={"code": started.json()["code"], "device_name": f"{account.mark} phone"})[0]
            self.assertEqual(claimed.status_code, 200, claimed.text)
            self.assertEqual(claimed.json()["account"]["username"], name)
            self.assertEqual(claimed.json()["account"]["is_admin"], name == "david")
            phones[name] = copy.copy(account)
            phones[name].client = TestClient(kairos.app, headers={"Authorization": "Bearer " + claimed.json()["token"]})
            device_ids[name] = claimed.json()["device_id"]
        david, bea = self.accounts["david"], self.accounts["bea"]
        for me, other in ((phones["david"], bea), (phones["bea"], david)):
            mine = call(me.client, "GET", "/api/notes")[0]
            self.assertIn(me.mark, mine.text, f"{me.name}'s phone reads {me.name}'s own notes")
            listed = call(me.client, "GET", "/api/phone/devices")[0]
            self.assertIn(me.mark, listed.text)
            self.assertNotIn(other.mark, listed.text, f"{me.name}'s phone lists {other.name}'s phone")
            self.assertEqual(call(me.client, "DELETE", f"/api/phone/devices/{device_ids[other.name]}")[0].status_code, 404)
        found = leaks_for(phones["bea"], david, paths) | leaks_for(phones["david"], bea, paths)
        for methods in (("patch", "put"), ("delete",)):
            found |= changes_for(phones["bea"], david, paths, methods) | changes_for(phones["david"], bea, paths, methods)
        self.assertEqual(sorted(found - set(self.known("leaks"))), [], "a phone token reached another account's data")
        # A member's phone is no more an admin than her browser, and the routes that manage sign-ins stay shut to both.
        self.assertEqual(call(phones["bea"].client, "POST", "/api/settings/computer-use", json={"enabled": True})[0].status_code, 403)
        for me in phones.values():
            for method, path in (("POST", "/api/phone/pair/start"), ("GET", "/api/auth/users"), ("GET", "/api/system/backup/full")):
                self.assertEqual(call(me.client, method, path)[0].status_code, 403, f"{me.name}'s phone on {method} {path}")
        # Unpaired, the token is nobody.
        for name, account in self.accounts.items():
            again = call(account.client, "POST", "/api/auth/reauth", json={"password": {"david": "first-password-1", "bea": "second-password-2"}[name]})[0]
            self.assertEqual(again.status_code, 200, again.text)
            self.assertEqual(call(account.client, "DELETE", f"/api/phone/devices/{device_ids[name]}",
                                  headers={"X-Kairos-Reauth": again.json()["proof"]})[0].status_code, 204)
            self.assertEqual(call(phones[name].client, "GET", "/api/notes")[0].status_code, 401)

    def test_a_non_admin_makes_and_sees_only_her_own_bots_hooks_triggers_and_connections(self):
        # Phase 4c: bea created her own bot, hook, trigger and model connection in fill(); each list shows hers
        # and none of david's, and david's shows none of hers.
        david, bea = self.accounts["david"], self.accounts["bea"]
        for kind in ("bots", "hooks", "model connections", "triggers"):
            self.assertEqual(bea.seeded.get(kind), "ok", f"bea creates {kind}")
        for path in ("/api/agents", "/api/hooks", "/api/models", "/api/triggers"):
            mine, theirs = call(bea.client, "GET", path)[0], call(david.client, "GET", path)[0]
            self.assertLess(mine.status_code, 300, path)
            for mark in david.markers():
                self.assertNotIn(mark, mine.text, f"bea read david's data via {path}")
            for mark in bea.markers():
                self.assertNotIn(mark, theirs.text, f"david read bea's data via {path}")
        # The lists that name things show hers (a trigger's list does not echo the marker back, so check the count).
        for path in ("/api/agents", "/api/hooks", "/api/models"):
            self.assertIn(bea.mark, call(bea.client, "GET", path)[0].text, f"bea sees her own via {path}")
        self.assertEqual(len(call(bea.client, "GET", "/api/triggers")[0].json()["triggers"]), 1)

    def test_what_bea_can_make_is_held_to_her_account(self):
        david, bea = self.accounts["david"], self.accounts["bea"]
        # A bot cannot be made at Full: bea has no machine access, so hers start at Ask and stay there.
        refused = call(bea.client, "POST", "/api/agents", json={"name": "Bea full bot", "approval_mode": "full"})[0]
        self.assertEqual(refused.status_code, 409, refused.text)
        made = call(bea.client, "POST", "/api/agents", json={"name": "Bea plain bot"})[0]
        self.assertLess(made.status_code, 300, made.text)
        from core import accounts, bot_policy
        with accounts.as_account(auth_manager.account_id("bea")):
            self.assertEqual(bot_policy.effective_policy(made.json()["id"]).mode, "ask")
        # No command hooks, no local MCP command, no model server on this computer, no hook to this computer.
        for method, path, body in (
                ("POST", "/api/hooks", {"name": "c", "event": "chat.reply", "action": "command", "config": {"command": "echo hi"}}),
                ("POST", "/api/hooks", {"name": "w", "event": "chat.reply", "action": "webhook", "config": {"url": "http://127.0.0.1:9/x"}}),
                ("POST", "/api/integrations/mcp-server", {"name": "s", "mcp_type": "stdio", "command": "echo"}),
                ("POST", "/api/models", {"name": "l", "base_url": "http://localhost:11434/v1", "model": "x", "kind": "local"})):
            r, err = call(bea.client, method, path, json=body)
            self.assertIsNone(err, path)
            self.assertGreaterEqual(r.status_code, 400, f"{method} {path} should be refused for bea, got {r.status_code}")
            self.assertLess(r.status_code, 500, f"{method} {path} should be a clean refusal, got {r.status_code}")
        # Her vault stays inside her own folder, and nothing is seeded elsewhere.
        outside = str(Path(_DATA.name) / "elsewhere")
        r = call(bea.client, "POST", "/api/settings/vault-dir", json={"path": outside})[0]
        self.assertEqual(r.status_code, 403, r.text)
        self.assertFalse(Path(outside).exists())
        # A tab is code for everyone: only an admin installs one from the store.
        r = call(bea.client, "POST", "/api/store/install", json={"kind": "tab", "slug": "x"})[0]
        self.assertEqual(r.status_code, 400, r.text)
        self.assertIn("admin", r.text.lower())
        # Keys are hers alone (the store moved into each account in step 11).
        r = call(bea.client, "PUT", "/api/bots/keys/exa", json={"value": bea.secret})[0]
        self.assertLess(r.status_code, 300, r.text)
        for account in (bea, david):
            listing = call(account.client, "GET", "/api/bots/keys")[0]
            self.assertLess(listing.status_code, 300, listing.text)
            exa = next(k for k in listing.json()["keys"] if k["id"] == "exa")
            self.assertEqual(exa["has_value"], account is bea, f"{account.name}'s exa key")

    def test_what_stays_admin_only(self):
        # The install's own things: the call voice server, the avatar image provider and the Google OAuth app,
        # the install-wide settings, sharing a connection, the whole-folder backups, importing this computer's
        # tool setup, the browser computers, the Codex install and the store's publishing side.
        bea = self.accounts["bea"]
        for method, path, body in (
                ("PUT", "/api/agent-calls/voices", {"url": "http://127.0.0.1:9", "protocol": "voicebox"}),
                ("PUT", "/api/agents/avatar-provider", {"provider": "openai", "api_key": "x"}),
                ("POST", "/api/google/client", {"client_id": "x"}),
                ("POST", "/api/settings/computer-use", {"enabled": True}),
                ("POST", "/api/settings/agent-tools", {"disabled_tools": []}),
                ("PUT", "/api/models/nope/shares", {"usernames": []}),
                ("POST", "/api/bot-lifecycle/backups/export", {"password": "x"}),
                ("GET", "/api/bots/setup-import", None),
                ("GET", "/api/bot-workbench/computers", None),
                ("POST", "/api/model-setup/codex/install", None),
                ("GET", "/api/image-provider", None),
                ("GET", "/api/store/github", None)):
            r, err = call(bea.client, method, path, json=body)
            self.assertIsNone(err, path)
            self.assertEqual(r.status_code, 403, f"{method} {path} should stay admin-only, got {r.status_code}")

    def test_connectors_and_limits_are_each_accounts_own(self):
        david, bea = self.accounts["david"], self.accounts["bea"]
        for path in ("/api/connectors", "/api/connectors/kinds", "/api/bot-limit-resets", "/api/models/quotas", "/api/bot-usage/plan"):
            for account in (bea, david):
                r, err = call(account.client, "GET", path)
                self.assertIsNone(err, path)
                self.assertLess(r.status_code, 300, f"{path} should be open to {account.name}, got {r.status_code} {r.text[:100]}")
        from core.connectors import store as connector_store
        fake = [{"id": "dc", "kind": "slack", "name": "David connector", "account": auth_manager.account_id("david")},
                {"id": "bc", "kind": "slack", "name": "Bea connector", "account": auth_manager.account_id("bea")}]
        with patch.object(connector_store, "list_records", return_value=fake), \
                patch.object(connector_store, "get_record", side_effect=lambda i: next((r for r in fake if r["id"] == i), None)):
            seen = {a.name: [c["name"] for c in call(a.client, "GET", "/api/connectors")[0].json()] for a in (david, bea)}
            self.assertEqual(seen, {"david": ["David connector"], "bea": ["Bea connector"]})
            self.assertEqual(call(bea.client, "DELETE", "/api/connectors/dc")[0].status_code, 404)
            self.assertEqual(call(bea.client, "PATCH", "/api/connectors/dc", json={"name": "x"})[0].status_code, 404)

    def test_a_connector_message_is_an_admin_chat_only_for_an_admin(self):
        # core/channels/agent_routing.py direct(): the chat runs with the owning account's real admin status.
        import asyncio
        from core import accounts
        from core.channels import agent_routing
        seen = []

        async def fake_send(session_id, text, attachments, is_admin=False, **kwargs):
            seen.append(is_admin)
            return "ok"

        agent = {"id": "a1", "name": "Scout"}
        for name, expected in (("david", True), ("bea", False)):
            # The account first: agent_service is per account, so the patches must land on this account's.
            with accounts.as_account(auth_manager.account_id(name)),                     patch.object(agent_routing.chat_service, "send_message", fake_send),                     patch.object(agent_routing.agent_service, "chat_endpoint", return_value="e1"),                     patch.object(agent_routing.agent_service, "make_agent_chat"),                     patch.object(agent_routing.session_manager, "get_or_create_channel_session", return_value="s1"):
                asyncio.run(agent_routing.direct(agent, "hello", "conn:x", "Slack"))
            self.assertEqual(seen[-1], expected, f"{name}'s connector chat")

    def test_reach_me_and_its_stop_are_each_accounts_own(self):
        # Settings > Reach me (core/reach_me.py): the orders, quiet hours, per-bot choices and the one STOP.
        from core import accounts, reach_me
        david, bea = self.accounts["david"], self.accounts["bea"]
        r = call(bea.client, "PUT", "/api/reach-me", json={"message": ["telegram", "app"], "call": ["app"],
                                                         "quiet": {"enabled": True, "start": "21:00", "end": "06:00"}})[0]
        self.assertEqual(r.status_code, 200, r.text)
        self.assertEqual(call(bea.client, "POST", "/api/reach-me/pause", json={"paused": True})[0].status_code, 200)
        mine = call(david.client, "GET", "/api/reach-me")[0].json()
        self.assertIsNone(mine["paused"], "bea's STOP never pauses david's bots")
        self.assertFalse(mine["quiet"]["enabled"])
        self.assertEqual(mine["message"], list(reach_me.MESSAGE_CHANNELS))
        hers = call(bea.client, "GET", "/api/reach-me")[0].json()
        self.assertEqual((hers["message"], hers["call"], hers["quiet"]["start"]), (["telegram", "app"], ["app"], "21:00"))
        self.assertTrue(hers["paused"])
        with accounts.as_account(auth_manager.account_id("david")):
            self.assertIsNone(reach_me.paused())
        with accounts.as_account(auth_manager.account_id("bea")):
            self.assertTrue(reach_me.paused())
        call(bea.client, "POST", "/api/reach-me/pause", json={"paused": False})

    def test_social_apps_and_connections_are_each_accounts_own(self):
        # TikTok and Instagram apps and channel connections (services/content_studio/social_auth.py) live in each account's
        # own folder, sealed with its own key: the owner sees their key and never a secret; the other account sees neither.
        david, bea = self.accounts["david"], self.accounts["bea"]
        for me, other in ((david, bea), (bea, david)):
            self.assertEqual(me.seeded.get("tiktok app"), "ok", f"{me.name} saves a TikTok app")
            r, err = call(me.client, "GET", "/api/content-studio/social/status")
            self.assertIsNone(err)
            self.assertEqual(r.status_code, 200, r.text)
            self.assertEqual(r.json()["apps"]["tiktok"]["key"], me.mark)
            self.assertTrue(r.json()["apps"]["tiktok"]["has_secret"])
            self.assertNotIn(me.secret, r.text, "an app secret is never returned")
            for mark in other.markers():
                self.assertNotIn(mark, r.text, f"{me.name} read {other.name}'s app via /social/status")
        from core import accounts
        from services.content_studio import social_auth
        with accounts.as_account(auth_manager.account_id("bea")):
            raw = Path(social_auth._path()).read_text(encoding="utf-8")
            self.assertNotIn(bea.secret, raw, "sealed on disk")
            self.assertNotIn(david.mark, raw)

    def test_youtube_links_and_their_google_accounts_are_each_accounts_own(self):
        # Each YouTube channel's Google account (Content Studio, 2026-11-11) is listed to its own account only, a YouTube-only
        # Google account never shows in Library, and one account cannot connect a channel with the other's Google account.
        david, bea = self.accounts["david"], self.accounts["bea"]
        for me, other in ((david, bea), (bea, david)):
            for path in ("/api/content-studio/analytics/youtube/status", "/api/content-studio/posting/youtube/status"):
                r, err = call(me.client, "GET", path)
                self.assertIsNone(err)
                self.assertEqual(r.status_code, 200, r.text)
                self.assertNotIn(other.mark, r.text, f"{me.name} read {other.name}'s YouTube link via {path}")
            status = call(me.client, "GET", "/api/content-studio/analytics/youtube/status")[0].json()
            mine = next(c for c in status["channels"] if c["handle"] == f"@{me.mark}")
            self.assertEqual(mine["google_account"]["email"], f"{me.mark}@example.test")
            self.assertEqual([a["id"] for a in status["google_accounts"]], [me.youtube[1]])
            library, _ = call(me.client, "GET", "/api/google/status")
            self.assertNotIn(me.mark, library.text, "a YouTube-only Google account is not a Library account")
            for kind in ("analytics", "posting"):
                r, _ = call(me.client, "POST", f"/api/content-studio/{kind}/youtube/connect",
                            json={"channel_id": me.youtube[0], "account": other.youtube[1]})
                self.assertEqual(r.status_code, 404, r.text)

    def test_system_status_names_only_the_callers_discord_bots(self):
        from core.channels import discord_channel
        david, bea = self.accounts["david"], self.accounts["bea"]
        fake = {"d": {"id": "d", "name": "DavidBot", "account": auth_manager.account_id("david")},
                "b": {"id": "b", "name": "BeaBot", "account": auth_manager.account_id("bea")}}

        class Ready:
            def is_ready(self):
                return True

        with patch.object(discord_channel.discord_bots_store, "_load", return_value=fake), \
                patch.dict(discord_channel._clients, {"d": Ready(), "b": Ready()}):
            seen = {name: call(account.client, "GET", "/api/system/status")[0].json()["discord_connected_bots"]
                    for name, account in (("david", david), ("bea", bea))}
        self.assertEqual(seen, {"david": ["DavidBot"], "bea": ["BeaBot"]})

    def test_no_leak_beyond_the_known_list(self):
        new = sorted(set(self.leaks) - set(self.known("leaks")))
        self.assertEqual(new, [], "new cross-account leaks:\n" + "\n".join(new))

    def test_fixed_leaks_leave_the_list(self):
        fixed = sorted(set(self.known("leaks")) - set(self.leaks))
        self.assertEqual(fixed, [], "these no longer leak; remove them from account_leaks_known.json:\n" + "\n".join(fixed))

    def test_what_a_non_admin_cannot_do_is_known(self):
        self.assertEqual(sorted(set(self.denied) - set(self.known("bea_denied"))), [], "a non-admin lost access to more stores")
        self.assertEqual(sorted(set(self.known("bea_denied")) - set(self.denied)), [], "a non-admin gained a store; update the list")


if __name__ == "__main__":
    unittest.main()
