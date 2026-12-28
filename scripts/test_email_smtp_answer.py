"""What the plain mail server says after it was given an email (services/email_service.py, 2.4.0-beta.2, AH1).

A small server on this computer takes the whole message and then refuses, stays silent, hangs up, or takes it and hangs up
at QUIT. Only an answer that refuses is "Not sent"; silence is Unconfirmed; a line that drops after the yes changes nothing.
Nothing leaves this computer. Run: python scripts/test_email_smtp_answer.py
"""
import asyncio
import os
import socket
import socketserver
import struct
import sys
import tempfile
import threading
import unittest
from pathlib import Path
from unittest.mock import patch

_DATA = tempfile.TemporaryDirectory(prefix="kairos-smtp-answer-", ignore_cleanup_errors=True)
os.environ["JARVIS_DATA_DIR"] = _DATA.name
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from core.email_send import Unconfirmed  # noqa: E402
from services import email_service as module  # noqa: E402


class Server(socketserver.StreamRequestHandler):
    how, got, waited = "takes", [], None

    def say(self, line):
        self.wfile.write(line.encode() + b"\r\n")

    def handle(self):
        cls = type(self)
        self.say("220 here")
        while True:
            word = self.rfile.readline().decode("latin1").strip()
            if not word:
                return
            verb = word.split()[0].upper()
            if cls.how == f"hangs up at {verb}":
                return
            if verb == "EHLO":
                self.wfile.write(b"250-here\r\n250 AUTH PLAIN\r\n")
            elif verb == "AUTH":
                self.say("235 ok")
            elif verb == "RCPT" and cls.how == "refuses the address":
                self.say("550 nobody here")
            elif verb == "DATA":
                if cls.how == "hangs up before":
                    return
                self.say("354 go on")
                if cls.how == "hangs up midway":
                    self.rfile.readline()
                    self.connection.setsockopt(socket.SOL_SOCKET, socket.SO_LINGER, struct.pack("hh", 1, 0))     # drop it at once
                    self.connection.close()
                    return
                lines = []
                while (line := self.rfile.readline()) not in (b".\r\n", b""):
                    lines.append(line)
                cls.got.append(b"".join(lines))
                if cls.how == "refuses":
                    self.say("554 looks like spam")
                elif cls.how == "hangs up":
                    return
                elif cls.how == "silent":
                    cls.waited.wait(5)
                    return
                else:
                    self.say("250 taken")
            elif verb == "QUIT":
                if cls.how == "hangs up at the end":
                    return
                self.say("221 bye")
                return
            else:
                self.say("250 ok")


class Answer(unittest.TestCase):
    def setUp(self):
        Server.got, Server.waited = [], threading.Event()
        self.server = socketserver.ThreadingTCPServer(("127.0.0.1", 0), Server)
        self.server.daemon_threads = True
        threading.Thread(target=self.server.serve_forever, daemon=True).start()
        self.addCleanup(self.server.server_close)
        self.addCleanup(self.server.shutdown)
        self.addCleanup(Server.waited.set)

    def send(self, how, body="Hello"):
        Server.how = how
        account = {"email": "me@x.example", "password_encrypted": "x", "smtp_security": "none", "smtp_host": "127.0.0.1",
                   "smtp_port": self.server.server_address[1]}
        with patch.object(module.email_service, "get_account", return_value=account), patch.object(module, "decrypt", return_value="pw"), \
                patch.object(module, "ANSWER_SECONDS", 0.5):
            module.email_service.send_message("a", "bo@x.example", "Plan", body)

    def test_a_yes_is_a_yes_even_when_the_server_hangs_up_after_it(self):
        for how in ("takes", "hangs up at the end"):
            self.send(how)
        self.assertEqual(len(Server.got), 2)
        self.assertIn(b"Hello", Server.got[0])

    def test_an_answer_that_refuses_is_not_sent(self):
        for how in ("refuses", "refuses the address", "hangs up before"):
            with self.assertRaises(Exception) as caught:
                self.send(how)
            self.assertNotIsInstance(caught.exception, Unconfirmed, how)

    def test_a_line_that_drops_while_the_message_goes_out_is_not_sent(self):
        """AK5: the server never got its end, so there is nothing it could have mailed: a plain failure, tried again."""
        with self.assertRaises(Exception) as caught:
            self.send("hangs up midway", "A line of a long email.\n" * 800000)
        self.assertNotIsInstance(caught.exception, Unconfirmed)
        self.assertEqual(Server.got, [])

    def test_every_point_where_the_line_can_drop(self):
        """AK5: up to the end of the message nothing can have been mailed; after it, nobody knows; after the yes, it is sent.
        The same through an account and through an email connector, whose False is tried again by the outbox. Not midway there:
        a connector's mails are under 50,000 characters, which the system takes at once, so nobody can see that drop."""
        long = "A line of a long email.\n" * 800000
        for how, body in (("hangs up at EHLO", "Hello"), ("hangs up at AUTH", "Hello"), ("hangs up at MAIL", "Hello"),
                          ("hangs up at RCPT", "Hello"), ("hangs up at DATA", "Hello"), ("hangs up midway", long)):
            with self.subTest(how=how), self.assertRaises(Exception) as caught:
                self.send(how, body)
            self.assertNotIsInstance(caught.exception, Unconfirmed, how)
            if how != "hangs up midway":
                with self.subTest(how=how, through="connector"):
                    self.assertFalse(self.connector(how))
        self.assertEqual(Server.got, [], "the server never had a whole message")
        with self.assertRaises(Unconfirmed):
            self.send("hangs up")
        with self.assertRaises(Unconfirmed):
            self.connector("hangs up")
        self.send("hangs up at QUIT")
        self.assertTrue(self.connector("hangs up at QUIT"))

    def test_no_answer_after_the_whole_message_may_have_been_sent(self):
        for how in ("silent", "hangs up"):
            with self.assertRaises(Unconfirmed) as caught:
                self.send(how)
            self.assertIn("may have been sent", str(caught.exception))

    def connector(self, how):
        """The same server behind an email connector, sent as the outbox does (AJ1). No TLS here, so STARTTLS is left out."""
        from core.connectors import hub, store
        from core.connectors.platforms import email_imap
        Server.how = how
        values = {"address": "me@x.example", "password": "pw", "smtp_host": "127.0.0.1", "smtp_port": str(self.server.server_address[1]), "default_to": "bo@x.example"}
        adapter = email_imap.Email({"id": "c1", "name": "Mail", "kind": "email", "settings": {}}, values, hub)
        with patch.dict(hub.adapters, {"c1": adapter}), patch.object(store, "mine", return_value=True), \
                patch.object(module.smtplib.SMTP, "starttls"), patch.object(module, "ANSWER_SECONDS", 0.5):
            return asyncio.run(hub.deliver("c1", "Your brief: café"))

    def test_an_email_connector_tells_silence_from_a_refusal(self):
        for how in ("takes", "hangs up at the end"):
            self.assertTrue(self.connector(how), how)
        self.assertEqual(len(Server.got), 2)
        for how in ("refuses", "refuses the address", "hangs up before"):
            self.assertFalse(self.connector(how), how)
        for how in ("silent", "hangs up"):
            with self.assertRaises(Unconfirmed):
                self.connector(how)

    def test_the_wait_after_the_message_is_longer(self):
        self.assertGreaterEqual(module.ANSWER_SECONDS, 60)


if __name__ == "__main__":
    unittest.main()
