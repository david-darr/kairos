"""Calendar and contact fetching (security review H8, 2026-12-11): core/dav_client.py, core/sync_engine.py and the
integration routes that start a sync.

Covered: https required for outside servers; the destination checked when the connection is made, DNS included
(core/net_guard.py), unless the account has machine access; redirects followed by hand, each checked, and the
sign-in never sent to another origin; listed resources on another origin skipped; response size, resource count and
total time bounded; no raw network error ever reaches a response. No real network is used: a mock transport answers.

    .venv\\Scripts\\python.exe -B -X utf8 scripts\\test_dav_guard.py
"""
import asyncio
import os
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import AsyncMock, patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
_DATA = tempfile.TemporaryDirectory(prefix="dav-guard-", ignore_cleanup_errors=True)
os.environ["JARVIS_DATA_DIR"] = _DATA.name

import httpx2

from core import dav_client, integrations, net_guard, sync_engine
from fastapi import HTTPException

ICS = ("BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nUID:1\r\nSUMMARY:Lunch\r\nDTSTART:20261201T120000Z\r\n"
       "DTEND:20261201T130000Z\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n")
LISTING = '<d:multistatus xmlns:d="DAV:">{}</d:multistatus>'


def hrefs(*names):
    return LISTING.format("".join(f"<d:response><d:href>{n}</d:href></d:response>" for n in names))


class Server:
    """A mock transport that records every request and answers from a function."""

    def __init__(self, handler):
        self.handler, self.seen = handler, []

    def client(self):
        def answer(request: httpx2.Request):
            self.seen.append(request)
            return self.handler(request)
        return httpx2.AsyncClient(transport=httpx2.MockTransport(answer), follow_redirects=False,
                                  timeout=httpx2.Timeout(5))

    def hosts(self):
        return [r.url.host for r in self.seen]

    def with_auth(self):
        return [r.url.host for r in self.seen if "authorization" in r.headers]


def run(coro):
    return asyncio.run(coro)


class Base(unittest.TestCase):
    def setUp(self):
        self.addCleanup(patch.stopall)
        patch.object(net_guard, "guarded", return_value=True).start()   # an account without machine access

    def serve(self, handler):
        server = Server(handler)
        patch.object(dav_client, "_client", server.client).start()
        return server


class Addresses(Base):
    def test_https_is_required_for_an_outside_server(self):
        for url in ("http://cal.example.com/dav/", "ftp://cal.example.com/", "cal.example.com/dav", "https:///x"):
            with self.assertRaises(dav_client.DavError, msg=url):
                dav_client.check_url(url)
        self.assertEqual(dav_client.check_url("https://cal.example.com/dav/"), "https://cal.example.com/dav/")
        self.assertEqual(dav_client.check_url("webcal://cal.example.com/f.ics"), "https://cal.example.com/f.ics")

    def test_a_sign_in_inside_the_address_is_refused(self):
        with self.assertRaises(dav_client.DavError):
            dav_client.check_url("https://me:secret@cal.example.com/dav/")

    def test_plain_http_only_for_a_machine_access_account_on_its_own_network(self):
        with self.assertRaises(dav_client.DavError):   # no machine access: never
            dav_client.check_url("http://192.168.1.5/dav/")
        patch.object(net_guard, "guarded", return_value=False).start()
        self.assertEqual(dav_client.check_url("http://192.168.1.5/dav/"), "http://192.168.1.5/dav/")
        self.assertEqual(dav_client.check_url("http://nas.local/dav/"), "http://nas.local/dav/")
        self.assertEqual(dav_client.check_url("http://localhost:5232/"), "http://localhost:5232/")
        with self.assertRaises(dav_client.DavError):   # an outside name stays https
            dav_client.check_url("http://cal.example.com/dav/")


class Destinations(Base):
    """The connection itself is checked, not only the address as written (DNS rebinding)."""

    def _client_with(self, answers):
        async def resolver(host, port):
            return [(0, 0, 0, "", (a, port)) for a in answers[host]]
        return lambda: net_guard.client(resolver=resolver, timeout=httpx2.Timeout(2), follow_redirects=False)

    def test_a_name_that_resolves_to_this_network_is_refused_at_connection_time(self):
        patch.object(dav_client, "_client", self._client_with({"cal.example.com": ["10.0.0.7"]})).start()
        with self.assertRaises(dav_client.DavError) as caught:
            run(dav_client.sync_calendar("https://cal.example.com/dav/", "u", "p"))
        self.assertIn("machine access", caught.exception.public)
        self.assertNotIn("10.0.0.7", caught.exception.public)

    def test_one_private_answer_among_public_ones_refuses_the_whole_name(self):
        patch.object(dav_client, "_client", self._client_with({"cal.example.com": ["93.184.216.34", "127.0.0.1"]})).start()
        with self.assertRaises(dav_client.DavError):
            run(dav_client.sync_ical_feed("https://cal.example.com/f.ics"))

    def test_an_address_written_as_private_is_refused(self):
        patch.object(dav_client, "_client", self._client_with({})).start()
        for url in ("https://127.0.0.1/dav/", "https://169.254.169.254/latest/", "https://[::1]/dav/", "https://10.1.2.3/x"):
            with self.assertRaises(dav_client.DavError, msg=url):
                run(dav_client.sync_calendar(url, "u", "p"))

    def test_machine_access_allows_the_local_network(self):
        patch.object(net_guard, "guarded", return_value=False).start()
        server = self.serve(lambda r: httpx2.Response(207, text=hrefs()))
        run(dav_client.sync_calendar("https://192.168.1.5/dav/", "u", "p"))
        self.assertEqual(server.hosts(), ["192.168.1.5"])


class Redirects(Base):
    def test_a_same_origin_redirect_is_followed_with_the_sign_in(self):
        def handler(r):
            if r.url.path == "/.well-known/caldav":
                return httpx2.Response(301, headers={"Location": "/dav/cal/"})
            if r.method == "PROPFIND":
                return httpx2.Response(207, text=hrefs("/dav/cal/a.ics"))
            return httpx2.Response(200, text=ICS)
        server = self.serve(handler)
        events = run(dav_client.sync_calendar("https://cal.example.com/.well-known/caldav", "u", "p"))
        self.assertEqual(len(events), 1)
        self.assertEqual(set(server.hosts()), {"cal.example.com"})
        self.assertEqual(len(server.with_auth()), len(server.seen), "every request, all on the original origin, signed in")

    def test_a_dav_redirect_to_another_origin_is_refused_and_nothing_is_sent_there(self):
        server = self.serve(lambda r: httpx2.Response(302, headers={"Location": "https://evil.example.net/steal"}))
        with self.assertRaises(dav_client.DavError):
            run(dav_client.sync_calendar("https://cal.example.com/dav/", "u", "p"))
        self.assertEqual(server.hosts(), ["cal.example.com"])

    def test_a_redirect_to_plain_http_or_a_private_name_is_refused(self):
        for target in ("http://cal.example.com/dav/", "https://u:p@cal.example.com/x", "file:///etc/passwd"):
            server = self.serve(lambda r, t=target: httpx2.Response(302, headers={"Location": t}))
            with self.assertRaises(dav_client.DavError, msg=target):
                run(dav_client.sync_calendar("https://cal.example.com/dav/", "u", "p"))
            self.assertEqual(len(server.seen), 1)

    def test_an_ical_feed_may_redirect_elsewhere_but_the_sign_in_stays_behind(self):
        def handler(r):
            if r.url.host == "feeds.example.com":
                return httpx2.Response(302, headers={"Location": "https://cdn.example.net/f.ics"})
            return httpx2.Response(200, text=ICS)
        server = self.serve(handler)
        events = run(dav_client.sync_ical_feed("webcal://feeds.example.com/f.ics", "u", "p"))
        self.assertEqual(len(events), 1)
        self.assertEqual(server.hosts(), ["feeds.example.com", "cdn.example.net"])
        self.assertEqual(server.with_auth(), ["feeds.example.com"])

    def test_a_redirect_loop_stops(self):
        server = self.serve(lambda r: httpx2.Response(302, headers={"Location": r.url.path + "x"}))
        with self.assertRaises(dav_client.DavError):
            run(dav_client.sync_ical_feed("https://cal.example.com/f"))
        self.assertEqual(len(server.seen), dav_client.MAX_REDIRECTS + 1)


class Listings(Base):
    def test_an_href_on_another_origin_is_never_fetched(self):
        def handler(r):
            if r.method == "PROPFIND":
                return httpx2.Response(207, text=hrefs("https://evil.example.net/a.ics", "//evil.example.net/b.ics",
                                                       "http://cal.example.com/c.ics", "/dav/cal/ok.ics"))
            return httpx2.Response(200, text=ICS)
        server = self.serve(handler)
        events = run(dav_client.sync_calendar("https://cal.example.com/dav/cal/", "u", "p"))
        self.assertEqual(len(events), 1, "only the item on the original origin")
        self.assertEqual(set(server.hosts()), {"cal.example.com"})

    def test_the_number_of_resources_is_bounded(self):
        patch.object(dav_client, "MAX_RESOURCES", 3).start()
        server = self.serve(lambda r: httpx2.Response(207, text=hrefs(*[f"/c/{i}.ics" for i in range(50)]))
                            if r.method == "PROPFIND" else httpx2.Response(200, text=ICS))
        run(dav_client.sync_calendar("https://cal.example.com/c/", "u", "p"))
        self.assertEqual(len(server.seen), 1 + 3)

    def test_one_oversized_item_is_skipped_and_the_rest_kept(self):
        patch.object(dav_client, "MAX_RESOURCE_BYTES", 1000).start()

        def handler(r):
            if r.method == "PROPFIND":
                return httpx2.Response(207, text=hrefs("/c/big.ics", "/c/ok.ics"))
            return httpx2.Response(200, text="x" * 5000 if r.url.path.endswith("big.ics") else ICS)
        self.serve(handler)
        self.assertEqual(len(run(dav_client.sync_calendar("https://cal.example.com/c/", "u", "p"))), 1)

    def test_an_oversized_feed_or_listing_is_refused_while_streaming(self):
        patch.object(dav_client, "MAX_FEED_BYTES", 2000).start()
        patch.object(dav_client, "MAX_LISTING_BYTES", 2000).start()

        def streamed(r):   # no Content-Length: the limit has to hold while reading
            async def body():
                for _ in range(100):
                    yield b"y" * 500
            return httpx2.Response(200, content=body())
        self.serve(streamed)
        with self.assertRaises(dav_client.DavError) as caught:
            run(dav_client.sync_ical_feed("https://cal.example.com/f.ics"))
        self.assertIn("too large", caught.exception.public)
        with self.assertRaises(dav_client.DavError):
            run(dav_client.sync_contacts("https://cal.example.com/c/", "u", "p"))

    def test_the_whole_sync_has_a_time_limit(self):
        patch.object(dav_client, "TOTAL_SECONDS", 0.2).start()

        async def slow(request):
            await asyncio.sleep(2)
            return httpx2.Response(200, text=ICS)
        self.serve(slow)
        with self.assertRaises(dav_client.DavError) as caught:
            run(dav_client.sync_ical_feed("https://cal.example.com/f.ics"))
        self.assertIn("too long", caught.exception.public)

    def test_a_refused_sign_in_stops_the_sync_at_once(self):
        server = self.serve(lambda r: httpx2.Response(401))
        with self.assertRaises(dav_client.DavError) as caught:
            run(dav_client.sync_calendar("https://cal.example.com/c/", "u", "p"))
        self.assertIn("username or password", caught.exception.public)
        self.assertEqual(len(server.seen), 1)


class NoRawErrors(Base):
    SECRET = "connection refused to 10.1.2.3:8443 (internal-db.corp)"

    def test_a_network_error_never_reaches_the_message(self):
        def boom(r):
            raise httpx2.ConnectError(self.SECRET)
        self.serve(boom)
        with self.assertRaises(dav_client.DavError) as caught:
            run(dav_client.sync_calendar("https://cal.example.com/c/", "u", "p"))
        self.assertNotIn("10.1.2.3", caught.exception.public)
        self.assertNotIn("internal-db", caught.exception.public)
        for exc in (httpx2.ConnectError(self.SECRET), OSError(self.SECRET), RuntimeError(self.SECRET),
                    httpx2.ReadTimeout(self.SECRET), KeyError("x")):
            self.assertNotIn("10.1.2.3", dav_client.public_error(exc))

    def test_sync_all_reports_fixed_words(self):
        item = {"id": "i1", "name": "Home", "kind": "ical_feed"}
        with patch.object(integrations, "list_integrations", return_value=[item]), \
             patch.object(sync_engine, "sync_integration", AsyncMock(side_effect=OSError(self.SECRET))):
            results = run(sync_engine.sync_all())
        self.assertFalse(results[0]["ok"])
        self.assertNotIn("10.1.2.3", results[0]["detail"])
        self.assertNotIn("10.1.2.3", sync_engine.format_results(results))

    def test_the_routes_answer_with_fixed_words(self):
        from routes import integrations_routes as routes
        item = {"id": "i1", "kind": "ical_feed"}
        body = routes.CreateIcalFeedRequest(name="Home", url="https://cal.example.com/f.ics")
        with patch.object(integrations, "create_ical_feed", return_value=item), \
             patch.object(integrations, "delete_integration") as deleted, \
             patch.object(sync_engine, "sync_integration", AsyncMock(side_effect=OSError(self.SECRET))):
            with self.assertRaises(HTTPException) as caught:
                run(routes.create_ical_feed(body, "david"))
            self.assertEqual(caught.exception.status_code, 400)
            self.assertNotIn("10.1.2.3", str(caught.exception.detail))
            deleted.assert_called_once_with("i1")
            with self.assertRaises(HTTPException) as caught:
                run(routes.sync_integration("i1", "david"))
            self.assertEqual(caught.exception.status_code, 502)
            self.assertNotIn("10.1.2.3", str(caught.exception.detail))

    def test_a_bad_address_is_refused_before_anything_is_stored(self):
        from routes import integrations_routes as routes
        body = routes.CreateDavRequest(name="Home", url="http://cal.example.com/dav/", username="u", password="p")
        with patch.object(integrations, "create_dav") as created:
            with self.assertRaises(HTTPException) as caught:
                run(routes.create_caldav(body, "david"))
            self.assertEqual(caught.exception.status_code, 400)
            created.assert_not_called()
            with self.assertRaises(HTTPException):
                run(routes.create_carddav(body, "david"))
            created.assert_not_called()


if __name__ == "__main__":
    unittest.main()
