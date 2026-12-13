"""Share (2026-12-13): the sharer's grants and the /s/ routes, through the public address.

What these prove, with no network, no browser and no real mail:

- the store: tokens and access keys are long and random and only their SHA-256 hash is on disk; expiry (1, 7, 30 days,
  permanent only for an editor), revoke, a role change and a re-invite; a deleted or trashed item, and a removed account,
  end every grant of it; the emailed code (six digits, ten minutes, locked after five wrong tries, three sends an hour)
  and the access key it makes (one per person and install);
- the /s/ routes through core/remote_tunnel.TunnelGate, the way the internet reaches them: a make's viewer page, frame
  and version, a design's boards, pictures and fonts, with the no-store, noindex, no-referrer and strict-policy headers;
  a bad, expired, revoked, deleted, link-as-key or wrong-kind token answers the same 404; a query string is refused
  (a token is never taken from one); path traversal in a board name or a picture name finds nothing; per-address and
  per-token limits; and no /api/ route answers to a token;
- an app shared read-only: its storage is the owner's saved data, every write refuses, and the policy blocks the network;
- core/route_access.py classes exactly these routes SHARED_VIEW, and no other route is in that class.

    .venv\\Scripts\\python.exe -B -X utf8 scripts\\test_share.py
"""
import asyncio
import os
import re
import sqlite3
import sys
import time
import unittest
from pathlib import Path
from unittest.mock import AsyncMock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from scripts.test_data_support import TestDataDirectory  # noqa: E402
_fixture = TestDataDirectory(prefix="jarvis-share-test-")
os.environ["JARVIS_DATA_DIR"] = str(Path(_fixture.name))
os.environ.pop("AUTH_ENABLED", None)

import logging  # noqa: E402

from fastapi.testclient import TestClient  # noqa: E402

from app import app  # noqa: E402
from core import chat_makes, design_store, remote_tunnel, route_access, share_limits, share_mail, share_store, share_view  # noqa: E402
from core.route_access import SHARED_VIEW  # noqa: E402

logging.getLogger("kairos.share.audit").setLevel(logging.WARNING)
HOST = "david-k7q2.kairos-agents.com"
ORIGIN = f"https://{HOST}"
DAY = share_store.DAY
APP_HTML = ('<!doctype html><html><body><h1 id="t">Counter</h1><script>window.kairos.storage.get("n").then(function(v){'
            'document.getElementById("t").textContent="n="+v;});</script></body></html>')
PNG = bytes.fromhex("89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415478da63f8cfc0f01f0005000201"
                    "a5f645a30000000049454e44ae426082")


def tunnel(browser=True):
    """The public address in front of the real app. A browser sends Sec-Fetch-Site and Origin on its changes; another
    Kairos (server to server) sends neither."""
    headers = {"CF-Connecting-IP": "203.0.113.7"}
    if browser:
        headers |= {"Sec-Fetch-Site": "same-origin", "Origin": ORIGIN}
    return TestClient(remote_tunnel.TunnelGate(app, hosts=[HOST]), base_url=ORIGIN, headers=headers)


class Base(unittest.TestCase):
    def setUp(self):
        self.home = Path(_fixture.name) / f"case-{self.id().rsplit('.', 1)[-1]}"
        for target, name, value in ((share_store, "DB_PATH", str(self.home / "shares.db")),
                                    (chat_makes, "MAKES_DIR", str(self.home / "makes")),
                                    (design_store, "DESIGNS_DIR", str(self.home / "designs"))):
            patcher = patch.object(target, name, value)
            patcher.start()
            self.addCleanup(patcher.stop)
        (self.home / "makes").mkdir(parents=True, exist_ok=True)
        (self.home / "designs").mkdir(parents=True, exist_ok=True)
        gate = patch.object(remote_tunnel, "accounts_ready", return_value=True)
        gate.start()
        self.addCleanup(gate.stop)
        self.sent = AsyncMock(return_value="sharer@example.com")
        mail = patch.object(share_mail, "send", self.sent)
        mail.start()
        self.addCleanup(mail.stop)
        share_limits.reset_all()
        self.web = tunnel()
        self.peer = tunnel(browser=False)

    # -- things to share ---------------------------------------------------------------------------------------------
    def make(self, kind="app", text=APP_HTML, title="Counter"):
        data, _ = chat_makes.create("chat1", "alice", kind, title, text, by="Model")
        return data

    def design(self, with_asset=False):
        data, _ = design_store.create("Pitch", owner="alice", chat_key_="chat1", by="Model",
                                      boards=[{"title": "Cover", "format": "app", "size": "phone", "orientation": "portrait"}])
        slug = next(iter(data["boards"]))
        if with_asset:
            ref = design_store.add_asset(data["id"], PNG, "png")
            html = f'<main><h1>Cover</h1><img src="{ref}" alt="pic"></main>'
            design_store.change(data["id"], lambda draft, files: (files.__setitem__(slug, html), ("x", "set"))[1], by="Model", tool="t")
        return data["id"], slug

    def grant(self, kind, item_id, scope="link", role="viewer", email=None, days=7, **more):
        grant, token = share_store.create_grant(kind=kind, item_id=item_id, owner_account="local", owner_user="alice", scope=scope,
                                                role=role, email=email, days=days, created_by="alice", **more)
        return grant, token


class StoreTests(Base):
    def test_a_token_is_long_random_and_only_its_hash_is_kept(self):
        made = self.make()
        grant, token = self.grant("make", made["id"])
        self.assertGreaterEqual(len(token), 32)
        self.assertGreaterEqual(share_store.TOKEN_SHAPE.fullmatch(token) and len(token) * 6, 192)
        self.assertNotEqual(token, self.grant("make", made["id"])[1])
        raw = Path(share_store.db_path()).read_bytes()
        self.assertNotIn(token.encode(), raw, "the token itself is never written")
        self.assertIn(share_store.hash_secret(token).encode(), raw)
        self.assertEqual(share_store.resolve(token)["id"], grant["id"])
        self.assertIsNone(share_store.resolve(token[:-1] + ("A" if token[-1] != "A" else "B")))
        self.assertIsNone(share_store.resolve("short"))

    def test_expiry_rules(self):
        made = self.make()
        for days in (1, 7, 30):
            self.assertIsNotNone(self.grant("make", made["id"], days=days)[0]["expires"])
        for bad in (2, 8, 365, True, "7"):
            with self.assertRaises(share_store.ShareError, msg=repr(bad)):
                self.grant("make", made["id"], days=bad)
        with self.assertRaises(share_store.ShareError):
            self.grant("make", made["id"], days=None)                       # a link is never permanent
        with self.assertRaises(share_store.ShareError):
            self.grant("make", made["id"], scope="person", email="a@b.co", role="viewer", days=None)
        forever, _ = self.grant("make", made["id"], scope="person", email="a@b.co", role="editor", days=None)
        self.assertIsNone(forever["expires"])
        link, _ = self.grant("make", made["id"], role="editor")             # asking a link for editor still gives view-only
        self.assertEqual(link["role"], "viewer")

    def test_expired_and_revoked_grants_do_not_resolve(self):
        made = self.make()
        old, token = self.grant("make", made["id"], now=time.time() - 8 * DAY)
        self.assertIsNone(share_store.resolve(token), "7 days up")
        live, token2 = self.grant("make", made["id"])
        self.assertIsNotNone(share_store.resolve(token2))
        self.assertTrue(share_store.revoke(live["id"], "alice"))
        self.assertIsNone(share_store.resolve(token2))
        self.assertFalse(share_store.revoke(live["id"], "alice"), "already revoked")

    def test_a_reinvite_replaces_the_earlier_invite_and_its_keys(self):
        made = self.make()
        first, t1 = self.grant("make", made["id"], scope="person", email="Bob@Example.com")
        key = self.accept(first, t1)
        second, t2 = self.grant("make", made["id"], scope="person", email="bob@example.com")
        self.assertIsNone(share_store.resolve(t1))
        self.assertIsNone(share_store.resolve_key(key))
        self.assertIsNotNone(share_store.resolve(t2))
        self.assertEqual(share_store.get(second["id"])["email"], "bob@example.com")

    def accept(self, grant, token, install="i" * 20):
        code = share_store.issue_code(grant, install)
        return share_store.check_code(grant, install, code)["key"]

    def test_removing_an_item_or_an_account_ends_its_grants(self):
        made, other = self.make(), self.make(title="Other")
        _, kept = self.grant("make", other["id"])
        _, gone = self.grant("make", made["id"])
        person, ptoken = self.grant("make", made["id"], scope="person", email="bob@example.com")
        key = self.accept(person, ptoken)
        chat_makes.delete(made["id"])                    # deleting hooks the grants
        self.assertIsNone(share_store.resolve(gone))
        self.assertIsNone(share_store.resolve_key(key))
        self.assertIsNotNone(share_store.resolve(kept))
        self.assertEqual(share_store.revoke_account("local"), 1)
        self.assertIsNone(share_store.resolve(kept))

    def test_a_trashed_item_ends_its_grants_for_good_even_when_restored(self):
        made = self.make()
        _, token = self.grant("make", made["id"])
        with patch.object(share_store, "item_alive", lambda *a: False):
            self.assertIsNone(share_store.resolve(token))     # gone: revoked on the spot
        self.assertIsNone(share_store.resolve(token), "back in the folder, the old link stays dead")

    def test_a_removed_account_is_a_dead_grant_without_any_hook(self):
        made = self.make()
        _, token = self.grant("make", made["id"])
        with patch.object(share_store, "owner_alive", lambda account: False):
            self.assertIsNone(share_store.resolve(token))

    def test_role_change_takes_effect_at_once(self):
        made = self.make()
        person, token = self.grant("make", made["id"], scope="person", email="bob@example.com", role="editor", days=None)
        key = self.accept(person, token)
        self.assertEqual(share_store.resolve_key(key)[0]["role"], "editor")
        changed = share_store.set_role(person["id"], "viewer", "alice")
        self.assertEqual(share_store.resolve_key(key)[0]["role"], "viewer")
        self.assertIsNotNone(changed["expires"], "a viewer is never permanent")
        with self.assertRaises(share_store.ShareError):
            share_store.set_role(self.grant("make", made["id"])[0]["id"], "editor")      # a link stays view-only

    def test_list_shows_status_and_never_a_secret(self):
        made = self.make()
        p1, t1 = self.grant("make", made["id"], scope="person", email="bob@example.com")
        p2, t2 = self.grant("make", made["id"], scope="person", email="eve@example.com", now=time.time() - 9 * DAY)
        self.accept(p1, t1)
        rows = {r["email"]: r for r in share_store.list_for_item("make", made["id"], "local")}
        self.assertEqual(rows["bob@example.com"]["status"], "accepted")
        self.assertEqual(rows["eve@example.com"]["status"], "expired")
        self.assertNotIn("token_hash", rows["bob@example.com"])
        self.assertNotIn("key", str(rows).replace("keys", ""))

    def test_the_code_flow_and_its_lockout(self):
        made = self.make()
        person, token = self.grant("make", made["id"], scope="person", email="bob@example.com")
        install = "install-aaaaaaaaaaaa"
        code = share_store.issue_code(person, install)
        self.assertRegex(code, r"^\d{6}$")
        raw = Path(share_store.db_path()).read_bytes()
        self.assertNotIn(code.encode(), raw, "the code is only a salted hash on disk")
        wrong = "000000" if code != "000000" else "111111"
        for left in (4, 3, 2, 1):
            with self.assertRaises(share_store.ShareError) as caught:
                share_store.check_code(person, install, wrong)
            self.assertEqual(caught.exception.status, 403)
            self.assertIn(f"{left} tries left", str(caught.exception))
        with self.assertRaises(share_store.ShareError) as caught:
            share_store.check_code(person, install, wrong)
        self.assertEqual(caught.exception.status, 423, "the fifth wrong code locks it")
        with self.assertRaises(share_store.ShareError) as caught:
            share_store.check_code(person, install, code)             # even the right one, now
        self.assertEqual(caught.exception.status, 423)
        with self.assertRaises(share_store.ShareError) as caught:
            share_store.issue_code(person, install)                   # and no new code while locked
        self.assertEqual(caught.exception.status, 423)
        later = time.time() + share_store.CODE_LOCK_SECONDS + 5
        fresh = share_store.issue_code(person, install, now=later)
        self.assertEqual(len(share_store.check_code(person, install, fresh, now=later)["key"]), 43)
        with self.assertRaises(share_store.ShareError):
            share_store.check_code(person, install, fresh, now=later)   # a code works once

    def test_a_code_expires_is_for_one_install_and_sends_are_limited(self):
        made = self.make()
        person, _ = self.grant("make", made["id"], scope="person", email="bob@example.com")
        code = share_store.issue_code(person, "install-aaaaaaaaaaaa")
        with self.assertRaises(share_store.ShareError) as caught:
            share_store.check_code(person, "install-bbbbbbbbbbbb", code)
        self.assertEqual(caught.exception.status, 400)
        with self.assertRaises(share_store.ShareError) as caught:
            share_store.check_code(person, "install-aaaaaaaaaaaa", code, now=time.time() + 700)
        self.assertEqual(caught.exception.status, 410)
        share_store.issue_code(person, "install-aaaaaaaaaaaa")
        share_store.issue_code(person, "install-aaaaaaaaaaaa")
        with self.assertRaises(share_store.ShareError) as caught:
            share_store.issue_code(person, "install-aaaaaaaaaaaa")
        self.assertEqual(caught.exception.status, 429)
        with self.assertRaises(share_store.ShareError):
            share_store.issue_code(self.grant("make", made["id"])[0], "install-aaaaaaaaaaaa")   # a link has no address

    def test_one_key_per_person_and_install_and_only_the_hash_is_kept(self):
        made = self.make()
        person, token = self.grant("make", made["id"], scope="person", email="bob@example.com")
        first = self.accept(person, token, "install-aaaaaaaaaaaa")
        other = self.accept(person, token, "install-bbbbbbbbbbbb")
        self.assertIsNotNone(share_store.resolve_key(first))
        again = self.accept(person, token, "install-aaaaaaaaaaaa")
        self.assertIsNone(share_store.resolve_key(first), "a second accept from the same install replaces the key")
        self.assertIsNotNone(share_store.resolve_key(again))
        self.assertIsNotNone(share_store.resolve_key(other))
        raw = Path(share_store.db_path()).read_bytes()
        for key in (first, other, again):
            self.assertNotIn(key.encode(), raw)
        self.assertIsNone(share_store.resolve_key(token), "an invite token is not an access key")
        share_store.revoke(person["id"], "alice")
        self.assertIsNone(share_store.resolve_key(again))

    def test_the_audit_log_names_what_happened_and_holds_no_secret(self):
        made = self.make()
        person, token = self.grant("make", made["id"], scope="person", email="bob@example.com")
        key = self.accept(person, token)
        share_store.touch(person)
        share_store.revoke(person["id"], "alice")
        events = [r["event"] for r in share_store.audit_rows(person["id"])]
        for wanted in ("create", "code_sent", "accept", "first_open", "revoke"):
            self.assertIn(wanted, events)
        dump = str(share_store.audit_rows())
        self.assertNotIn(token, dump)
        self.assertNotIn(key, dump)


class RouteTests(Base):
    def assertShareHeaders(self, reply, where=""):
        h = reply.headers
        self.assertEqual(h.get("cache-control"), "no-store", where)
        self.assertEqual(h.get("x-robots-tag"), "noindex, nofollow", where)
        self.assertEqual(h.get("referrer-policy"), "no-referrer", where)
        self.assertEqual(h.get("x-content-type-options"), "nosniff", where)

    def test_a_make_s_viewer_page_is_read_only_and_has_none_of_kairos(self):
        made = self.make()
        grant, token = self.grant("make", made["id"])
        page = self.web.get(f"/s/{token}")
        self.assertEqual(page.status_code, 200, page.text[:200])
        self.assertShareHeaders(page, "page")
        csp = page.headers["content-security-policy"]
        self.assertIn("default-src 'none'", csp)
        self.assertRegex(csp, r"script-src 'nonce-[A-Za-z0-9_-]+'")
        self.assertIn("frame-ancestors 'none'", csp)
        self.assertNotIn("unsafe-inline'; frame", csp.split("style-src")[0])
        self.assertIn(f'src="/s/{token}/frame"', page.text)
        self.assertIn('sandbox="allow-scripts allow-forms"', page.text)
        for shell in ("Ask Kairos", "composer", "/api/", "/static/", "chat"):
            self.assertNotIn(shell, page.text.replace("noindex", ""), shell)
        self.assertEqual(share_store.list_for_item("make", made["id"], "local")[0]["views"], 1)
        self.assertEqual(self.web.get(f"/s/{token}/version").json(), {"version": 1})
        chat_makes.update(made["id"], "chat1", text=APP_HTML.replace("Counter", "Counter 2"), by="Model")
        self.assertEqual(self.web.get(f"/s/{token}/version").json(), {"version": 2}, "viewers see the latest")

    def test_an_app_runs_with_read_only_storage_and_no_network(self):
        made = self.make()
        chat_makes.storage(made["id"], "set", "n", {"a": 1})
        _, token = self.grant("make", made["id"])
        frame = self.web.get(f"/s/{token}/frame")
        self.assertEqual(frame.status_code, 200)
        self.assertShareHeaders(frame, "frame")
        policy = frame.headers["content-security-policy"]
        for part in ("connect-src 'none'", "frame-src 'none'", "form-action 'none'", "default-src 'none'", "sandbox allow-scripts allow-forms"):
            self.assertIn(part, policy)
        self.assertNotIn("allow-same-origin", policy)
        self.assertIn('{"n": {"a": 1}}', frame.text, "the owner's saved data, read only")
        self.assertIn("This app is shared read-only", frame.text)
        self.assertNotIn("storage/set", frame.text, "the writing bridge is not there")
        self.assertNotIn("postMessage", frame.text)
        self.assertIn("window.kairos.storage.get", frame.text, "the app's own code is kept")
        self.assertEqual(share_view.make_storage(made["id"]), {"n": {"a": 1}})

    def test_a_script_in_saved_data_cannot_break_out_of_the_page(self):
        made = self.make()
        chat_makes.storage(made["id"], "set", "x", "</script><script>alert(1)</script><!--")
        _, token = self.grant("make", made["id"])
        text = self.web.get(f"/s/{token}/frame").text
        self.assertNotIn("</script><script>alert(1)", text)
        self.assertIn("\\u003c/script>", text)

    def test_a_document_is_the_static_export_with_scripts_off(self):
        made = self.make("document", "# Hello\n\n<script>alert(1)</script>", title="Notes")
        _, token = self.grant("make", made["id"])
        frame = self.web.get(f"/s/{token}/frame")
        self.assertEqual(frame.status_code, 200)
        self.assertIn("script-src 'none'", frame.headers["content-security-policy"])
        self.assertIn("<h1>Hello</h1>", frame.text)
        self.assertNotIn("<script>alert", frame.text)

    def test_a_design_is_its_boards_with_pictures_and_fonts_from_this_share_only(self):
        design_id, slug = self.design(with_asset=True)
        _, token = self.grant("design", design_id)
        page = self.web.get(f"/s/{token}")
        self.assertEqual(page.status_code, 200)
        self.assertIn(f'src="/s/{token}/board/{slug}"', page.text)
        self.assertIn('sandbox="allow-scripts"', page.text)
        board = self.web.get(f"/s/{token}/board/{slug}")
        self.assertEqual(board.status_code, 200)
        self.assertShareHeaders(board, "board")
        self.assertIn(f"/s/{token}/asset/", board.headers["content-security-policy"])
        self.assertIn("sandbox allow-scripts", board.headers["content-security-policy"])
        self.assertIn("connect-src 'none'", board.headers["content-security-policy"])
        self.assertNotIn("/api/designs", board.headers["content-security-policy"])
        name = re.search(rf"/s/{token}/asset/([0-9a-f]{{64}}\.png)", board.text).group(1)
        self.assertNotIn('src="assets/', board.text)
        pic = self.web.get(f"/s/{token}/asset/{name}")
        self.assertEqual((pic.status_code, pic.headers["content-type"], pic.content), (200, "image/png", PNG))
        self.assertShareHeaders(pic, "asset")
        self.assertEqual(pic.headers["content-security-policy"], "default-src 'none'; sandbox", "the sandbox survives the app headers")
        fonts = re.findall(rf'/s/{token}/font/(kairos)/([A-Za-z0-9_.-]+\.(?:woff2?|ttf))', board.text)
        self.assertTrue(fonts, "the board names its fonts on this share's font route")
        got = self.web.get(f"/s/{token}/font/{fonts[0][0]}/{fonts[0][1]}")
        self.assertEqual(got.status_code, 200)
        self.assertEqual(got.headers["content-security-policy"], "default-src 'none'; sandbox")
        self.assertEqual(got.headers["access-control-allow-origin"], "*")
        self.assertEqual(self.web.get(f"/s/{token}/font/other-look/x.woff2").status_code, 404)

    def test_every_bad_token_gets_the_same_answer(self):
        made = self.make()
        _, live = self.grant("make", made["id"])
        _, old = self.grant("make", made["id"], now=time.time() - 8 * DAY)
        gone, revoked = self.grant("make", made["id"])
        share_store.revoke(gone["id"], "alice")
        other = self.make(title="Other")
        _, deleted = self.grant("make", other["id"])
        chat_makes.delete(other["id"])
        person, _ = self.grant("make", made["id"], scope="person", email="bob@example.com")
        key = share_store.check_code(person, "install-aaaaaaaaaaaa", share_store.issue_code(person, "install-aaaaaaaaaaaa"))["key"]
        answers = set()
        for token in (share_store.new_token(), old, revoked, deleted, key, "a" * 32, "short", "x" * 80):
            for tail in ("", "/frame", "/version"):
                reply = self.web.get(f"/s/{token}{tail}")
                self.assertEqual(reply.status_code, 404, f"{token[:8]}{tail}")
                self.assertShareHeaders(reply, "404")
                answers.add(reply.text)
        self.assertEqual(self.web.get(f"/s/{live[:-2]}!!").status_code, 403, "not even a token's alphabet: the gate refuses it")
        self.assertEqual(len(answers), 1, "expired, revoked, deleted, wrong: one answer, nothing to tell them apart")
        self.assertEqual(self.web.get(f"/s/{live}").status_code, 200)

    def test_the_wrong_kind_of_token_opens_nothing(self):
        made, (design_id, slug) = self.make(), self.design()
        _, make_token = self.grant("make", made["id"])
        _, design_token = self.grant("design", design_id)
        self.assertEqual(self.web.get(f"/s/{make_token}/board/{slug}").status_code, 404)
        self.assertEqual(self.web.get(f"/s/{design_token}/frame").status_code, 404)
        self.assertEqual(self.web.get(f"/s/{make_token}/asset/{'0' * 64}.png").status_code, 404)
        self.assertEqual(self.web.get(f"/s/{design_token}/board/{slug}").status_code, 200)

    def test_path_traversal_finds_nothing(self):
        design_id, slug = self.design(with_asset=True)
        _, token = self.grant("design", design_id)
        paths = [f"/s/{token}/board/%2e%2e", f"/s/{token}/board/..%2f..%2fdesign", f"/s/{token}/board/{slug}%00",
                 f"/s/{token}/board/{slug}/../x", f"/s/{token}/board/%2e%2e%2f%2e%2e%2fdesigns", f"/s/{token}/board/Cover",
                 f"/s/{token}/asset/%2e%2e", f"/s/{token}/asset/..%2f..%2fdesign.json", f"/s/{token}/asset/{'0' * 64}.html",
                 f"/s/{token}/asset/{'0' * 64}.png", f"/s/{token}/font/kairos/..%2f..%2fx", f"/s/{token}/font/%2e%2e/x.woff2",
                 f"/s/{token}/font/kairos/x.exe", f"/s/{token}/%2e%2e/%2e%2e/api/health", f"/s/{token}/%2e%2e%2fapi%2fhealth",
                 f"/s/{token}/board/", f"/s/{token}//board/{slug}"]
        for path in paths:
            for client in (self.web, TestClient(app, base_url="http://127.0.0.1:8421", client=("127.0.0.1", 50001))):
                reply = client.get(path)
                self.assertIn(reply.status_code, (400, 403, 404, 405), f"{path} -> {reply.status_code}")
                self.assertNotIn("owner", reply.text.lower().replace("no-store", ""), path)
        self.assertEqual(self.web.get(f"/s/{token}/board/{slug}").status_code, 200)

    def test_a_token_in_a_query_string_is_refused_and_never_used(self):
        made = self.make()
        _, token = self.grant("make", made["id"])
        for path in (f"/s/{token}?x=1", f"/s/{token}/frame?v=1", f"/s/{token}/version?cb=1", "/s/a/item?key=" + token,
                     f"/s/abc?token={token}", f"/s/?token={token}", f"/s?t={token}"):
            reply = self.web.get(path)
            self.assertIn(reply.status_code, (400, 403, 404, 405), path)
            self.assertNotEqual(reply.status_code, 200, path)
        self.assertEqual(self.web.get(f"/s/{token}?x=1").status_code, 400)
        self.assertEqual(self.web.get(f"/s/{token}/frame?x=1").status_code, 400)
        keyed = self.peer.get(f"/s/a/item?key={token}")
        self.assertEqual(keyed.status_code, 400)
        self.assertEqual(self.web.get(f"/s/{token}").status_code, 200)

    def test_tokens_never_reach_the_access_log(self):
        made = self.make()
        _, token = self.grant("make", made["id"])
        with self.assertLogs("kairos.tunnel.access", level="INFO") as logs:
            self.web.get(f"/s/{token}")
            self.web.get(f"/s/{token}/frame")
            self.web.get(f"/s/{share_store.new_token()}/frame")
        text = "\n".join(logs.output)
        self.assertNotIn(token, text)
        self.assertIn("/s/{token}/frame", text, "the route's shape is logged, not its token")

    def test_no_api_route_answers_to_a_token_or_a_key(self):
        made = self.make()
        _, token = self.grant("make", made["id"])
        person, ptoken = self.grant("make", made["id"], scope="person", email="bob@example.com")
        key = share_store.check_code(person, "install-aaaaaaaaaaaa", share_store.issue_code(person, "install-aaaaaaaaaaaa"))["key"]
        self.assertTrue(share_store.token_shaped(key))
        # accounts are on at the public address: nobody is signed in, so every /api/ route says so
        with patch("core.auth.auth_enabled", return_value=True), patch("core.middleware.auth_enabled", return_value=True):
            for header in ({"Authorization": f"Bearer {key}"}, {"Authorization": f"Bearer {token}"}, {"X-Share-Token": token}):
                for path in (f"/api/makes/{made['id']}", f"/api/makes/{made['id']}/versions/1", "/api/designs", f"/api/shares/make/{made['id']}",
                             f"/api/makes/{made['id']}/frame?channel=abcd1234"):
                    reply = self.web.get(path, headers=header)
                    self.assertIn(reply.status_code, (401, 403), f"{path} {list(header)[0]} -> {reply.status_code}")

    def test_per_token_per_address_and_guessing_limits(self):
        made = self.make()
        _, token = self.grant("make", made["id"])
        with patch.object(share_limits, "PER_TOKEN", share_limits.Window(3, 60)):
            codes = [self.web.get(f"/s/{token}/version").status_code for _ in range(5)]
        self.assertEqual(codes, [200, 200, 200, 429, 429])
        share_limits.reset_all()
        with patch.object(share_limits, "PER_ADDRESS", share_limits.Window(4, 60)):
            codes = [self.web.get(f"/s/{share_store.new_token()}/version").status_code for _ in range(6)]
        self.assertEqual(codes[-1], 429)
        share_limits.reset_all()
        with patch.object(share_limits, "FAILURES", share_limits.Window(5, 600)):
            for _ in range(5):
                self.assertEqual(self.web.get(f"/s/{share_store.new_token()}").status_code, 404)
            shut = self.web.get(f"/s/{token}")
            self.assertEqual(shut.status_code, 429, "an address that keeps guessing is shut out, even for a good token")
            self.assertShareHeaders(shut, "429")

    def test_an_invite_in_a_browser_needs_the_emailed_code_even_to_view(self):
        """David, 2026-12-13: an invitation link opens a code page, never the item; the right code gives this browser its
        own key and the item opens at /s/<key>. A forwarded invite alone shows nothing."""
        made = self.make()
        grant, editor = self.grant("make", made["id"], scope="person", role="editor", email="bob@example.com", days=None)
        _, viewer = self.grant("make", made["id"], scope="person", role="viewer", email="eve@example.com")
        page = self.web.get(f"/s/{editor}")
        self.assertEqual(page.status_code, 200)
        self.assertIn("Confirm it is you", page.text)
        self.assertIn("b***@example.com", page.text)
        self.assertNotIn("bob@example.com", page.text)
        self.assertNotIn("/frame", page.text, "the item is not on the code page")
        self.assertNotIn("<iframe", page.text)
        self.assertIn("Editing happens in Kairos", page.text)
        self.assertIn('id="copy-invite"', page.text)
        self.assertNotIn("Editing happens in Kairos", self.web.get(f"/s/{viewer}").text)
        for tail in ("/frame", "/version"):
            self.assertEqual(self.web.get(f"/s/{editor}{tail}").status_code, 404, f"an invite token alone opens nothing: {tail}")
        install = "web-" + "ab" * 16
        sent = self.web.post("/s/a/request-code", json={"token": editor, "install": install})
        self.assertEqual(sent.status_code, 200, sent.text)
        code = re.search(r"code is ([0-9]{6})", self.sent.await_args.args[3]).group(1)
        got = self.web.post("/s/a/verify-code", json={"token": editor, "install": install, "code": code, "label": "Browser"})
        self.assertEqual(got.status_code, 200, got.text)
        key = got.json()["key"]
        opened = self.web.get(f"/s/{key}")
        self.assertEqual(opened.status_code, 200)
        self.assertIn(f'src="/s/{key}/frame"', opened.text)
        self.assertIn("Can edit in Kairos", opened.text)
        self.assertNotIn('id="copy-invite"', opened.text, "this browser's own address is never offered to copy")
        self.assertEqual(self.web.get(f"/s/{key}/frame").status_code, 200)
        self.assertEqual(self.web.get(f"/s/{key}/version").status_code, 200)
        for method in ("post", "put", "delete", "patch"):
            self.assertIn(getattr(self.web, method)(f"/s/{key}/frame").status_code, (403, 404, 405))
        # Security re-check 2026-12-13: the browser's key only views. It never fetches, edits or leaves through /s/a/.
        content = APP_HTML.replace("Counter", "Hacked")
        for method, path, body in (("get", "/s/a/item", None), ("post", "/s/a/edit", {"base_version": 1, "content": content}), ("post", "/s/a/leave", {})):
            reply = getattr(self.peer, method)(path, headers={"Authorization": f"Bearer {key}"}, **({"json": body} if body is not None else {}))
            self.assertEqual(reply.status_code, 404, path)
        self.assertNotIn("Hacked", chat_makes.content(made["id"]))
        log = share_store.audit_for_item("make", made["id"], "local")
        self.assertIn(("first_open", "browser"), [(r["event"], r["detail"]) for r in log])
        # After 12 hours the browser enters the code again.
        with patch("routes.share_routes.time.time", return_value=time.time() + 13 * 3600):
            self.assertEqual(self.web.get(f"/s/{key}").status_code, 404, "a browser's key lasts 12 hours")
        self.assertEqual(self.web.get(f"/s/{key}").status_code, 404, "and an expired one is revoked, not just hidden")
        sent = self.web.post("/s/a/request-code", json={"token": editor, "install": install})
        code = re.search(r"code is ([0-9]{6})", self.sent.await_args.args[3]).group(1)
        key = self.web.post("/s/a/verify-code", json={"token": editor, "install": install, "code": code}).json()["key"]
        self.assertEqual(self.web.get(f"/s/{key}").status_code, 200)
        share_store.revoke(grant["id"], "alice")
        self.assertEqual(self.web.get(f"/s/{key}").status_code, 404, "removing the person ends the browser's view too")
        _, link = self.grant("make", made["id"])
        self.assertNotIn('id="copy-invite"', self.web.get(f"/s/{link}").text, "a link has no Kairos invite")
        for path in (f"/s/{editor}", f"/s/{editor}/frame"):
            for method in ("post", "put", "delete", "patch"):
                self.assertIn(getattr(self.web, method)(path).status_code, (403, 404, 405), f"{method} {path}")


class ManageTests(Base):
    """The Share sheet's People and Link (routes/share_manage_routes.py), on the desktop."""

    def setUp(self):
        super().setUp()
        self.local = TestClient(app)
        self.where = {"configured": True, "origin": ORIGIN, "live": True, "message": None, "where": "Settings > Remote access"}
        address = patch("core.share_service.address", side_effect=lambda scope=None: dict(self.where))
        address.start()
        self.addCleanup(address.stop)
        self.mail = {"can_send": True, "from": "sharer@example.com", "accounts": ["gmail"]}
        status = patch.object(share_mail, "status", side_effect=lambda user: dict(self.mail))
        status.start()
        self.addCleanup(status.stop)

    def test_with_no_address_nothing_can_be_shared_and_the_sheet_says_where(self):
        made = self.make()
        self.where = {"configured": False, "origin": None, "live": False, "message": "Set up your Kairos address first.", "where": "x"}
        listed = self.local.get(f"/api/shares/make/{made['id']}").json()
        self.assertEqual((listed["people"], listed["links"], listed["address"]["configured"]), ([], [], False))
        self.assertEqual(self.local.post(f"/api/shares/make/{made['id']}/people", json={"email": "bob@example.com"}).status_code, 409)
        self.assertEqual(self.local.post(f"/api/shares/make/{made['id']}/link", json={}).status_code, 409)
        self.sent.assert_not_awaited()

    def test_invite_by_email_change_resend_and_remove(self):
        made = self.make()
        base = f"/api/shares/make/{made['id']}"
        invited = self.local.post(f"{base}/people", json={"email": "Bob@Example.com", "role": "editor", "permanent": True})
        self.assertEqual(invited.status_code, 200, invited.text)
        invite = invited.json()["invite"]
        self.assertTrue(invite["emailed"])
        self.assertIsNone(invite["link"], "an emailed invite's link is never shown")
        to, subject, body = self.sent.await_args.args[1:4]
        self.assertEqual(to, "bob@example.com")
        self.assertIn("Counter", subject)
        first = re.search(r"https://[^\s]+/s/([A-Za-z0-9_-]{32})", body).group(1)
        person = invited.json()["people"][0]
        self.assertEqual((person["email"], person["role"], person["permanent"], person["status"]), ("bob@example.com", "editor", True, "invited"))
        self.assertNotIn(first, invited.text)
        self.assertEqual(self.web.get(f"/s/{first}").status_code, 200)
        changed = self.local.patch(f"/api/shares/grants/{person['id']}", json={"role": "viewer"}).json()
        self.assertEqual((changed["role"], changed["permanent"]), ("viewer", False), "a permanent editor made a viewer gets 7 days")
        self.assertEqual(self.local.patch(f"/api/shares/grants/{person['id']}", json={"permanent": True}).status_code, 422, "only an editor is permanent")
        self.assertEqual(self.local.patch(f"/api/shares/grants/{person['id']}", json={"days": 30}).status_code, 200)
        again = self.local.post(f"/api/shares/grants/{person['id']}/resend")
        self.assertEqual(again.status_code, 200, again.text)
        self.assertEqual(self.web.get(f"/s/{first}").status_code, 404, "a resend ends the earlier invite link")
        newest = re.search(r"/s/([A-Za-z0-9_-]{32})", self.sent.await_args.args[3]).group(1)
        self.assertEqual(self.web.get(f"/s/{newest}").status_code, 200)
        rows = self.local.get(base).json()["people"]
        self.assertEqual(len(rows), 1, "the resent invite replaces the first")
        self.assertEqual(self.local.delete(f"/api/shares/grants/{rows[0]['id']}").status_code, 200)
        self.assertEqual(self.web.get(f"/s/{newest}").status_code, 404)
        self.assertEqual(self.local.get(base).json()["people"], [])
        log = self.local.get(f"{base}/log").json()
        self.assertTrue(log)
        self.assertNotIn(first, str(log))
        self.assertNotIn(newest, str(log))

    def test_no_mail_account_gives_the_link_to_copy(self):
        made = self.make()
        self.mail = {"can_send": False, "from": None, "accounts": []}
        invite = self.local.post(f"/api/shares/make/{made['id']}/people", json={"email": "eve@example.com"}).json()["invite"]
        self.assertFalse(invite["emailed"])
        self.assertIn("copy the invite link", invite["mail_error"])
        self.assertTrue(invite["link"].startswith(f"{ORIGIN}/s/"))
        self.assertEqual(self.web.get(invite["link"][len(ORIGIN):]).status_code, 200)
        self.sent.assert_not_awaited()
        self.assertEqual(self.local.post(f"/api/shares/make/{made['id']}/people", json={"email": "x@example.com", "role": "viewer", "permanent": True}).status_code, 422,
                         "only an editor can be permanent")

    def test_a_link_is_view_only_shown_once_and_revocable(self):
        made = self.make()
        made_link = self.local.post(f"/api/shares/make/{made['id']}/link", json={"days": 1})
        self.assertEqual(made_link.status_code, 200, made_link.text)
        url = made_link.json()["link"]["url"]
        self.assertTrue(url.startswith(f"{ORIGIN}/s/"))
        listed = self.local.get(f"/api/shares/make/{made['id']}").json()
        self.assertEqual(len(listed["links"]), 1)
        self.assertNotIn(url.rsplit("/", 1)[1], str(listed), "the listing never shows the link again")
        self.assertEqual(self.web.get(url[len(ORIGIN):]).status_code, 200)
        self.assertEqual(self.local.post(f"/api/shares/grants/{listed['links'][0]['id']}/resend").status_code, 400)
        self.assertEqual(self.local.delete(f"/api/shares/grants/{listed['links'][0]['id']}").status_code, 200)
        self.assertEqual(self.web.get(url[len(ORIGIN):]).status_code, 404)

    def test_someone_elses_item_or_grant_answers_not_found(self):
        made = self.make()
        grant, _ = self.grant("make", made["id"], scope="person", email="bob@example.com")
        with patch.object(share_routes_auth(), "is_admin", return_value=False):
            self.assertEqual(self.local.get(f"/api/shares/make/{made['id']}").status_code, 404)
            self.assertEqual(self.local.delete(f"/api/shares/grants/{grant['id']}").status_code, 404)
            self.assertEqual(self.local.patch(f"/api/shares/grants/{grant['id']}", json={"days": 1}).status_code, 404)
        self.assertEqual(self.local.get("/api/shares/widget/x").status_code, 404)
        self.assertEqual(self.local.delete("/api/shares/grants/nope").status_code, 404)


    def test_review_fixes_ports_private_addresses_devices_and_disk(self):
        """Security review 2026-12-13: a link's port, a name that resolves privately, Windows device names, SVG pictures,
        and a sharer that would fill the disk."""
        from core import shared_with_me as swm
        self.swm = swm
        for link in (f"https://{HOST}:8443/s/{'a' * 32}", f"https://{HOST}:99999/s/{'a' * 32}"):
            with self.assertRaises(self.swm.SharedError, msg=link):
                self.swm.parse_link(link)
        async def resolve(addresses):
            loop = asyncio.get_running_loop()
            with patch.object(self.swm, "CHECK_DNS", True), \
                    patch.object(loop, "getaddrinfo", AsyncMock(return_value=[(2, 1, 6, "", (a, 443)) for a in addresses])):
                await self.swm._public_host(f"https://{HOST}/s/a/item")
        for private in (["127.0.0.1"], ["10.0.0.5"], ["104.16.1.1", "192.168.1.2"], ["::1"], ["169.254.169.254"], ["fe80::1%3"]):
            with self.assertRaises(self.swm.SharedError, msg=private):
                asyncio.run(resolve(private))
        asyncio.run(resolve(["104.16.1.1", "2606:4700::1"]))
        for folder, file in (("inter", "COM1"), ("con", "a.woff2"), ("inter", "x.woff2."), ("inter", "evil.html"), ("a/b", "x.ttf"), ("inter", "..woff2")):
            self.assertFalse(self.swm._font_ok(folder, file), (folder, file))
        self.assertTrue(self.swm._font_ok("inter", "Inter-Regular.woff2"))
        self.assertIsNone(self.swm.ASSET_NAME.fullmatch("a" * 64 + ".svg"))
        folder = Path(_fixture.name) / "disk-case"
        (folder / "assets").mkdir(parents=True)
        (folder / "assets" / ("0" * 64 + ".png")).write_bytes(b"old")
        names = [f"{i:064x}.png" for i in range(1, 6)]
        calls = []

        async def fake_call(method, url, *, key=None, limit=0, **_):
            calls.append(limit)
            return 200, b"x" * min(limit, 40), {}
        with patch.object(self.swm, "_call", fake_call), patch.object(self.swm, "MAX_ITEM_FILE_BYTES", 100):
            asyncio.run(self.swm._fetch_files({"origin": ORIGIN}, "k", {"assets": names, "fonts": []}, folder))
        self.assertFalse((folder / "assets" / ("0" * 64 + ".png")).exists(), "a picture no longer used is deleted")
        kept = sum(p.stat().st_size for p in (folder / "assets").iterdir())
        self.assertLessEqual(kept, 100, "one item's files stay under the cap")
        self.assertEqual(len(calls), 3, "fetching stops when the cap is reached")

def share_routes_auth():
    from routes import share_manage_routes
    return share_manage_routes.auth_manager


class _Peer(__import__("httpx").AsyncBaseTransport):
    """The sharer's Kairos as another install reaches it: the real app behind the public address, server to server."""

    def __init__(self, fail=False):
        import httpx
        self.inner = httpx.ASGITransport(app=remote_tunnel.TunnelGate(app, hosts=[HOST]))
        self.fail = fail
        self.calls = []

    async def handle_async_request(self, request):
        import httpx
        self.calls.append((request.method, request.url.path))
        if self.fail:
            raise httpx.ConnectError("their computer is off")
        request.headers["CF-Connecting-IP"] = "198.51.100.9"
        return await self.inner.handle_async_request(request)


class RecipientTests(Base):
    """Library > Makes > Shared with you: another Kairos adds an invite with the emailed code, fetches it, shows it
    sandboxed, edits it as an editor, sees it end, and removes it (core/shared_with_me.py, the real /s/ routes)."""

    def setUp(self):
        super().setUp()
        from core import shared_with_me
        self.swm = shared_with_me
        self.transport = _Peer()
        for name, value in (("_transport", self.transport), ("CHECK_DNS", False)):
            patcher = patch.object(shared_with_me, name, value)
            patcher.start()
            self.addCleanup(patcher.stop)
        account = Path(_fixture.name) / "accounts-swm" / self.id().rsplit(".", 1)[-1]
        folder = patch.object(shared_with_me.accounts, "account_dir", lambda *a, **k: str(account.mkdir(parents=True, exist_ok=True) or account))
        folder.start()
        self.addCleanup(folder.stop)
        self.local = TestClient(app)

    def add(self, token, code=None):
        started = self.local.post("/api/shared-with-me/add", json={"link": f"{ORIGIN}/s/{token}"})
        self.assertEqual(started.status_code, 200, started.text)
        sent = self.sent.await_args.args
        found = re.search(r"code is ([0-9]{6})", sent[3]).group(1)
        return started.json(), self.local.post("/api/shared-with-me/confirm", json={"pending": started.json()["pending"], "code": code or found})

    def test_an_editor_adds_views_edits_and_the_share_ends(self):
        made = self.make()
        grant, token = self.grant("make", made["id"], scope="person", role="editor", email="bob@example.com", days=None)
        started, confirmed = self.add(token)
        self.assertEqual(self.sent.await_args.args[1], "bob@example.com", "the code goes to the invited address")
        self.assertIn("***@example.com", started["sent_to"])
        self.assertEqual(confirmed.status_code, 200, confirmed.text)
        item = confirmed.json()
        self.assertEqual((item["kind"], item["role"], item["title"], item["from"]), ("make", "editor", "Counter", HOST))
        self.assertNotIn("key", item)
        raw = Path(self.swm._path()).read_text(encoding="utf-8")
        self.assertNotIn(token, raw, "the invite token is not kept in clear")
        self.assertEqual([r["id"] for r in self.local.get("/api/shared-with-me").json()], [item["id"]])
        shown = self.local.get(f"/api/shared-with-me/{item['id']}").json()
        self.assertEqual(shown["content"], APP_HTML)
        frame = self.local.get(f"/api/shared-with-me/{item['id']}/frame")
        self.assertEqual(frame.status_code, 200)
        policy = frame.headers["content-security-policy"]
        self.assertIn("sandbox", policy)
        self.assertIn("connect-src 'none'", policy)
        self.assertIn("This app is shared read-only", frame.text)
        edited = self.local.post(f"/api/shared-with-me/{item['id']}/edit", json={"base_version": shown["version"], "content": APP_HTML.replace("Counter", "Tally")})
        self.assertEqual(edited.status_code, 200, edited.text)
        now = chat_makes.get(made["id"])
        self.assertEqual(now["latest"], shown["version"] + 1)
        self.assertIn("Tally", chat_makes.content(made["id"]))
        self.assertEqual(self.local.get(f"/api/shared-with-me/{item['id']}").json()["content"].count("Tally"), 1, "the edit came back")
        stale = self.local.post(f"/api/shared-with-me/{item['id']}/edit", json={"base_version": shown["version"], "content": "x"})
        self.assertEqual(stale.status_code, 409, "an edit on an old version is refused, not merged")
        share_store.revoke(grant["id"], "alice")
        ended = self.local.post(f"/api/shared-with-me/{item['id']}/sync").json()
        self.assertTrue(ended["ended"])
        self.assertIn("Tally", ended["content"], "the last copy stays, read only")
        self.assertEqual(self.local.post(f"/api/shared-with-me/{item['id']}/edit", json={"base_version": 9, "content": "x"}).status_code, 410)
        self.assertEqual(self.local.delete(f"/api/shared-with-me/{item['id']}").status_code, 200)
        self.assertEqual(self.local.get("/api/shared-with-me").json(), [])

    def test_a_wrong_code_is_refused_and_a_viewer_cannot_edit(self):
        made = self.make(kind="document", text="# Plan", title="Plan")
        _, token = self.grant("make", made["id"], scope="person", role="viewer", email="eve@example.com")
        _, wrong = self.add(token, code="000000" if True else None)
        if wrong.status_code == 200:   # one in a million: the random code was 000000
            return
        self.assertEqual(wrong.status_code, 403)
        self.assertIn("tries left", wrong.json()["detail"])
        _, right = self.add(token)
        item = right.json()
        self.assertEqual(item["role"], "viewer")
        frame = self.local.get(f"/api/shared-with-me/{item['id']}/frame")
        self.assertIn("script-src 'none'", frame.headers["content-security-policy"])
        self.assertIn("<h1>Plan</h1>", frame.text)
        self.assertEqual(self.local.post(f"/api/shared-with-me/{item['id']}/edit", json={"base_version": 1, "content": "x"}).status_code, 403)
        self.assertEqual(chat_makes.content(made["id"]), "# Plan")

    def test_a_design_comes_with_its_pictures_and_shows_with_no_script(self):
        design_id, slug = self.design(with_asset=True)
        _, token = self.grant("design", design_id, scope="person", role="viewer", email="bob@example.com")
        _, confirmed = self.add(token)
        item = self.local.get(f"/api/shared-with-me/{confirmed.json()['id']}").json()
        self.assertEqual([b["slug"] for b in item["boards"]], [slug])
        page = self.local.get(f"/api/shared-with-me/{item['id']}/board/{slug}")
        self.assertEqual(page.status_code, 200)
        policy = page.headers["content-security-policy"]
        self.assertIn("script-src 'none'", policy)
        self.assertIn("sandbox", policy)
        pictures = re.findall(r"/api/shared-with-me/[0-9a-f]{16}/asset/([0-9a-f]{64}\.png)", page.text)
        self.assertTrue(pictures, "the picture points at this item's own copy")
        picture = self.local.get(f"/api/shared-with-me/{item['id']}/asset/{pictures[0]}")
        self.assertEqual((picture.status_code, picture.content), (200, PNG))
        self.assertEqual(picture.headers["content-security-policy"], "default-src 'none'; sandbox", "a picture keeps its sandbox (review 2026-12-13)")
        self.assertEqual(picture.headers["x-frame-options"], "SAMEORIGIN")
        self.assertNotIn("x-kairos-design-render", picture.headers)
        for bad in ("../item.json", "x.png", "%2e%2e%2fitem.json"):
            self.assertEqual(self.local.get(f"/api/shared-with-me/{item['id']}/asset/{bad}").status_code, 404, bad)

    def test_the_sharer_offline_keeps_the_last_copy(self):
        made = self.make()
        _, token = self.grant("make", made["id"], scope="person", role="viewer", email="bob@example.com")
        _, confirmed = self.add(token)
        item_id = confirmed.json()["id"]
        self.transport.fail = True
        shown = self.local.post(f"/api/shared-with-me/{item_id}/sync").json()
        self.assertTrue(shown["offline"])
        self.assertEqual(shown["content"], APP_HTML)
        self.transport.fail = False
        self.assertFalse(self.local.post(f"/api/shared-with-me/{item_id}/sync").json()["offline"])

    def test_only_a_kairos_share_link_is_followed(self):
        for link in ("http://david.kairos-agents.com/s/" + "a" * 32, "https://127.0.0.1/s/" + "a" * 32, "https://[::1]/s/" + "a" * 32,
                     "https://localhost/s/" + "a" * 32, "https://box.local/s/" + "a" * 32, f"{ORIGIN}/s/short",
                     f"{ORIGIN}/s/{'a' * 32}?x=1", f"{ORIGIN}/api/makes", f"https://u:p@{HOST}/s/{'a' * 32}", "not a link"):
            with self.assertRaises(self.swm.SharedError, msg=link):
                self.swm.parse_link(link)
        self.assertEqual(self.swm.parse_link(f" {ORIGIN}/s/{'a' * 32} "), (ORIGIN, "a" * 32))
        self.assertEqual(self.transport.calls, [], "nothing was fetched for a refused link")
        bad = self.local.post("/api/shared-with-me/add", json={"link": "https://127.0.0.1/s/" + "a" * 32})
        self.assertEqual(bad.status_code, 422)


class SharedRouteClass(unittest.TestCase):
    def served(self):
        from fastapi import routing
        found = set()

        def walk(items):
            for item in items:
                if isinstance(item, routing._IncludedRouter):
                    walk(item.effective_candidates())
                    continue
                route = item if getattr(item, "path", None) else getattr(item, "starlette_route", item)
                if hasattr(route, "routes") and not hasattr(route, "methods"):
                    walk(route.routes)
                    continue
                path = getattr(route, "path", "")
                if path:
                    for method in (getattr(route, "methods", None) or {"WS"}) - {"HEAD"}:
                        found.add((method, path))
        walk(app.routes)
        return found

    def test_only_the_s_routes_are_shared_view_and_every_s_route_is(self):
        sample = lambda t: re.sub(r"\{[^}/]+\}", "x", t)    # noqa: E731
        routes = self.served()
        shared = {(m, p) for m, p in routes if route_access.classify(sample(p), m) == SHARED_VIEW}
        self.assertEqual({p for _, p in shared}, {p for _, p in routes if p.startswith("/s/")})
        self.assertEqual(sorted(shared), sorted([
            ("GET", "/s/a/asset/{name}"), ("GET", "/s/a/font/{folder}/{file}"), ("GET", "/s/a/item"),
            ("POST", "/s/a/edit"), ("POST", "/s/a/leave"), ("POST", "/s/a/request-code"), ("POST", "/s/a/verify-code"),
            ("GET", "/s/{token}"), ("GET", "/s/{token}/asset/{name}"), ("GET", "/s/{token}/board/{slug}"),
            ("GET", "/s/{token}/font/{folder}/{file}"), ("GET", "/s/{token}/frame"), ("GET", "/s/{token}/version")]))
        self.assertFalse([p for _, p in shared if p.startswith("/api")], "no /api route is SHARED_VIEW")

    def test_no_api_path_or_write_by_token_is_classified_shared_view(self):
        for method, path in (("GET", "/api/makes/x"), ("POST", "/s/x"), ("PUT", "/s/x/frame"), ("DELETE", "/s/x"),
                             ("POST", "/s/x/edit"), ("GET", "/s/x/y/z"), ("GET", "/s/a/other"), ("GET", "/s"), ("GET", "/s/"),
                             ("POST", "/s/x/board/y"), ("GET", "/api/s/x"), ("GET", "/s/x/frame/extra")):
            self.assertNotEqual(route_access.classify(path, method), SHARED_VIEW, f"{method} {path}")
        for method, path in (("GET", "/s/" + "x" * 32), ("GET", "/s/x/frame"), ("POST", "/s/a/edit"), ("GET", "/s/a/item")):
            self.assertTrue(route_access.allowed_on_tunnel(path, method), f"{method} {path}")
        self.assertFalse(route_access.is_page_address("/s/" + "x" * 32), "/s is reserved: it is never the app page")
        self.assertFalse(remote_tunnel.refused_path("/s/" + "x" * 32))
        self.assertEqual(route_access.effective_class("/s/a/other", "GET"), route_access.DESKTOP_ONLY)


class LimitTests(unittest.TestCase):
    def test_a_window_counts_and_forgets(self):
        window = share_limits.Window(3, 10)
        self.assertTrue(all(window.allow("a", now=t) for t in (0, 1, 2)))
        self.assertFalse(window.allow("a", now=3))
        self.assertTrue(window.allow("b", now=3))
        self.assertTrue(window.allow("a", now=11), "the first hit is out of the window")
        self.assertTrue(window.allow("a", now=11.5, count=False))


if __name__ == "__main__":
    unittest.main()
