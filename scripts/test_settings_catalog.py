"""The one catalogue of settings a chat may change (services/settings_catalog.py, host feature settings_from_chat): every entry
against the real app's routes, every Settings page against the catalogue, and every read and change through its own route in a
throwaway install. Nothing leaves this computer. Run: .venv\\Scripts\\python.exe -B -X utf8 scripts\\test_settings_catalog.py"""
import asyncio
import logging
import os
import re
import sys
import tempfile
import typing
import unittest
from unittest.mock import patch
from fnmatch import fnmatchcase
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(ROOT), str(ROOT / "scripts")]
from tab_test_support import TemporaryDirectory  # noqa: E402

DATA = TemporaryDirectory(prefix="kairos-settings-catalog-")
os.environ["JARVIS_DATA_DIR"], os.environ["JARVIS_VAULT_DIR"] = DATA.name, str(Path(DATA.name) / "vault")

import app as application  # noqa: E402
from core import host_features, phone_devices, route_access  # noqa: E402
from core.auth import SINGLE_USER  # noqa: E402
from core.middleware import require_admin  # noqa: E402
from core.phone_tab_routing import route_catalog  # noqa: E402
from services import settings_catalog as catalog  # noqa: E402
from services.settings_catalog import DEVICE, EVERYDAY, PAGE, SAFETY  # noqa: E402

JS = ROOT / "static" / "js"
CHANGES = {"POST", "PUT", "PATCH", "DELETE"}
# What a Settings page loads that holds no setting of its own, and why.
NOT_SETTINGS = {
    "api.js", "icons.js", "settingsKit.js", "settingsOpen.js", "mobileShared.js", "browserPane.js", "qrCode.js", "runTimeline.js", "modelStats.js",
    "remoteUpdate.js", "floatingProgress.js", "fieldFeatures.js", "hostCheck.js", "shortcuts.js", "fieldConnectionChips.js", "accountSwitcher.js",
    "appearance.js", "kairosParts.js", "undoToast.js"}
PATTERN = re.compile(r"(?:api|fetch|call|send|request|act|post|put|patch|save|guarded|write)\(\s*(?:[\w.]+,\s*)?([`'\"])(/api/.*?)\1([\s\S]{0,200})")
# The settings outside the Settings window: Kip's page, and a bot's Access page and profile.
OWN_PAGES = {"kipSettings.js", "kipSettingsGroups.js", "kipAccess.js", "kipPanel.js", "botsPageAccess.js", "botsProfileCard.js"}
NOT_A_SETTING = {("POST", "/api/bot-automation-changes/*/undo")}     # Undo on a line of Kip's activity
METHOD = re.compile(r"method:\s*['\"](\w+)|^\s*,\s*['\"](POST|PUT|PATCH|DELETE)")


def loads(name: str) -> set:
    text = (JS / name).read_text(encoding="utf-8")
    found = re.findall(r"(?:from\s*|import\(\s*|import\s+)['\"](\.[^'\"]+)['\"]", text)
    return {(JS / name).parent.joinpath(path).resolve().relative_to(JS.resolve()).as_posix() for path in found}


def settings_modules() -> set:
    """settings.js, each panel it opens, and the parts named for settings those panels load."""
    first = {m for m in loads("views/settings.js") if m not in NOT_SETTINGS} | {"botsSettingsPage.js"}   # Settings opened from Bots
    named = re.compile(r"(^|/)(settings|botsSettings|botsSection|connector|voiceEngines|callSettings|callNotch|chatCallSettings|botsChatCap|botsPrefs|botsCreate|"
                       r"botNotifications|knowHow|kairosAddress|twoStep|imageConnection|modelSetup)|Panel\.js$")
    found, queue = {"views/settings.js"}, list(first)
    while queue:
        name = queue.pop()
        if name in found or not (JS / name).exists():
            continue
        found.add(name)
        queue += [m for m in loads(name) if named.search(m) and m not in NOT_SETTINGS]
    return found


def requests_of(text: str) -> set:
    found = set()
    for match in PATTERN.finditer(text):
        after = re.split(r"\b(?:api|fetch|call|request|write)\(", match[3])[0]
        method = METHOD.search(after)
        name = (method[1] or method[2]) if method else None
        if name in CHANGES:
            found.add((name, re.sub(r"\$\{[^}]*\}+", "*", match[2]).split("?")[0]))
    return found


def route_table() -> list:
    rows = []
    for route in route_catalog(application.app):
        matcher = route.matcher
        endpoint = getattr(matcher, "endpoint", None) or getattr(getattr(matcher, "original_route", None), "endpoint", None)
        for method in route.methods or ():
            rows.append((method, route.path, endpoint, matcher))
    return rows


ROUTES = route_table()
ENTRIES = list(catalog.catalog().values())
SERVER = [e for e in ENTRIES if e.put]


def route_of(ref: str):
    fn = catalog.handler(ref)
    return next(((m, p, matcher) for m, p, endpoint, matcher in ROUTES if endpoint is fn), None)


def depends_on(matcher, wanted) -> bool:
    def walk(node):
        return node is not None and (node.call is wanted or any(walk(child) for child in node.dependencies))
    route = getattr(matcher, "original_route", None) or matcher
    return walk(getattr(route, "dependant", None)) or walk(getattr(matcher, "dependant", None))


def admin_only(ref: str) -> bool:
    fn = catalog.handler(ref)
    _method, _path, matcher = route_of(ref)
    module = sys.modules[fn.__module__]
    router = [d.dependency for d in getattr(module.router, "dependencies", [])]
    return depends_on(matcher, require_admin) or require_admin in router


def desktop_only(method: str, path: str) -> bool:
    sample = re.sub(r"\{[^}]*\}", "x", path)
    return (route_access.effective_class(sample, method) == "desktop_only"
            or any(rule.fullmatch(sample) for rule in phone_devices.DESKTOP_ONLY))


class Entries(unittest.TestCase):
    def test_each_entry_is_whole(self):
        pages = set(re.findall(r'\{ id: "([\w-]+)", label: "[^"]+"(?:, admin: true)?,', (JS / "views/settings.js").read_text(encoding="utf-8")))
        self.assertGreater(len(pages), 30)
        for e in ENTRIES:
            with self.subTest(e.id):
                self.assertIn(e.kind, catalog.KINDS)
                self.assertIn(e.page, pages, "a page the Settings window has")
                self.assertEqual(bool(e.put), e.kind in (EVERYDAY, SAFETY))
                self.assertEqual(bool(e.type), e.kind != PAGE)
                if e.type == "choice":
                    self.assertTrue(e.choices)
                if e.kind == PAGE:
                    self.assertTrue(e.help, "why a chat only opens the page")

    def test_a_change_goes_through_a_route_of_the_app_and_its_own_body(self):
        for e in SERVER:
            with self.subTest(e.id):
                self.assertIsNotNone(route_of(e.put), "the handler answers an address of the app")
                body = catalog.body_of(catalog.handler(e.put))
                self.assertLessEqual(e.body_fields, set(body.model_fields))

    def test_admin_and_this_computer_only_are_the_routes_own(self):
        # Checked in the handler itself instead of a dependency: the cap (an admin's) and "every account".
        inside = {"bots_made_per_hour", "kill_switch_all", "blocked_recipients_all"}
        for e in SERVER:
            with self.subTest(e.id):
                self.assertEqual(e.admin, admin_only(e.put) or e.id in inside)
                method, path, _ = route_of(e.put)
                self.assertEqual(e.here, desktop_only(method, path), f"{method} {path}")

    def test_what_always_asks(self):
        """Safety, spending, permissions, night hours, posting, and anything Undo could not bring back."""
        for ident in ("kill_switch", "kill_switch_all", "blocked_recipients", "reach_quiet", "reach_quiet_start", "reach_quiet_end", "send_quiet_start",
                      "send_quiet_end", "send_per_person", "send_per_bot", "send_prove", "bot_post_publicly", "bot_spend_money", "bot_delete_for_good",
                      "bot_picks_model", "bot_model_list", "bot_model_good_for", "bot_approvals", "bot_asks_before_sending", "bot_sends_a_day", "bot_runs_a_day",
                      "bot_keep_signed_in", "kip_full_access", "kip_asks_before_sending", "kip_never_spends", "kip_never_deletes", "kip_private_texts",
                      "kip_urgent_call", *(e.id for e in ENTRIES if e.id.startswith("kip_rule_")),
                      "bot_monthly_cap", "apps_that_cost_credits", "image_daily_limit", "computer_use", "disabled_tools", "extra_allowed_tools", "phone_enabled", "phone_others",
                      "forge_terminal_remote", "bots_made_per_hour", "bot_details_days", "computer_steps_days"):
            self.assertEqual(catalog.get(ident).kind, SAFETY, ident)
        for ident in ("bot_on", "bot_tells_me", "bot_learning", "reach_paused", "reach_message_order", "reach_call_order"):    # at once in the person's own chat, never in a routine
            self.assertTrue(catalog.get(ident).own_chat, ident)
        for e in ENTRIES:   # every entry on the pages that are all about safety
            if e.page in ("safety", "computer-use", "agent-tools", "permissions", "phone", "users"):
                self.assertIn(e.kind, (SAFETY, PAGE), e.id)

    def test_a_setting_nothing_uses_says_so_in_a_chat_too(self):
        self.assertIn("nothing uses it yet", catalog.get("bot_room_capture").help)

    def test_what_can_start_a_bill_is_marked(self):
        """A new choice that a service bills for has to be named here and in `paid`, so a chat asks before choosing it."""
        billed = {"gpt_live", "elevenlabs", "phone", "sms", "realtime"}
        for e in catalog.catalog().values():
            if e.kind == EVERYDAY:
                # A plain word, on many settings: named one by one.
                costs = {"bot_keep_warm": {"on"}, "bot_speaks_replies": {True}}.get(e.id, billed & {str(c) for c in e.choices})
                self.assertEqual(set(e.paid), costs, e.id)
                self.assertTrue(not e.paid or e.paid_note, e.id)
        order = catalog.get("reach_message_order")
        self.assertFalse(catalog.starts_cost(order, ["app", "telegram", "sms"], ["app", "sms"]), "texts moved back")
        self.assertTrue(catalog.starts_cost(order, ["sms", "app"], ["app", "sms"]), "texts moved ahead")
        helper = catalog.get("helper_endpoint_id")
        for kind, costs in (("api", True), ("local", False)):
            with patch("core.model_endpoints.get_endpoint", return_value={"kind": kind}):
                self.assertIs(catalog.starts_cost(helper, "e1", None), costs, kind)

    def test_keys_passwords_and_accounts_are_never_a_chats(self):
        secret = re.compile(r"password|token$|secret|api_key|auth_|account_sid|public_key|^pin$|^key$|username|recovery|totp")
        for e in SERVER:
            for name in e.body_fields:
                self.assertIsNone(secret.search(name), f"{e.id} sends {name}")
        for page in ("users", "add-models", "bot-logins"):
            self.assertEqual({e.kind for e in ENTRIES if e.page == page}, {PAGE})

    def test_a_value_is_said_in_the_words_its_page_uses(self):
        sources = "\n".join(path.read_text(encoding="utf-8") for path in [*JS.glob("*.js"), *(JS / "views").glob("*.js"), ROOT / "core" / "reach_me.py"])
        for e in ENTRIES:
            for value in e.choices:
                word = catalog.words_of(e, value)
                with self.subTest(e.id, value=value):
                    self.assertTrue(word[0].isupper() or word[0].isdigit() or word.startswith("iMessage"), word)
                    if value in catalog.names_of(e.id):
                        near = word.removeprefix("For ") if e.id == "computer_steps_days" else word
                        self.assertTrue(near in sources, f"no page says {word!r}")
            self.assertLessEqual(set(catalog.names_of(e.id)), {*e.choices, *e.page_only}, e.id)
        said = lambda ident, value: catalog.words_of(catalog.get(ident), value)  # noqa: E731
        self.assertEqual([said("auto_compact", True), said("auto_compact", False), said("auto_compact_tokens", None), said("reach_call_order", [])],
                         ["On", "Off", "None", "None"])
        self.assertEqual(said("reach_quiet_days", [5, 6]), "Sat, Sun")

    def test_values_are_checked_before_the_page_is_asked(self):
        for ident, bad in (("chat_reply_style", "loud"), ("auto_compact", "yes"), ("auto_compact_tokens", 5), ("reach_quiet_start", "25:00"),
                           ("reach_call_order", ["pigeon"]), ("reach_call_order", "phone"), ("auto_compact", None), ("vault_dir", 7), ("look.tint", 101)):
            with self.subTest(ident), self.assertRaises(catalog.Refused):
                catalog.check(catalog.get(ident), bad)
        self.assertIsNone(catalog.check(catalog.get("auto_compact_tokens"), None))


class KipsPage(unittest.TestCase):
    def test_every_control_of_kips_settings_has_an_entry(self):
        """The rows Kip's page draws from a list, by their keys: a new rule, source or switch there needs an entry."""
        from services import front_desk_watch, kip_settings
        ends = lambda head: {e.set.split(".")[-1] for e in SERVER if e.put.endswith(head)}  # noqa: E731
        self.assertEqual(ends(":patch_rules"), set(kip_settings.KINDS))
        self.assertEqual(ends(":patch_safety"), set(kip_settings.DEFAULT_SAFETY))
        self.assertEqual({e.set.split(".")[1] for e in SERVER if e.set.startswith("sources.")}, set(front_desk_watch.SOURCE_NAMES))
        self.assertEqual({e.kind for e in SERVER if e.put.endswith((":patch_rules", ":patch_safety"))}, {SAFETY})


class Coverage(unittest.TestCase):
    """Fails when a control appears in Settings that no entry covers."""

    @classmethod
    def setUpClass(cls):
        cls.pages = [(rule.split(" ")[0], rule.split(" ")[1], set(rule.split(" ")[2:])) for e in ENTRIES for rule in e.covers]
        cls.changed: dict = {}
        for e in SERVER:
            method, path, _ = route_of(e.put)
            cls.changed.setdefault((method, re.sub(r"\{[^}]*\}", "*", path)), set()).update(e.body_fields)

    def covered(self, method, path) -> bool:
        return (method, path) in self.changed or any(m in ("*", method) and fnmatchcase(path, p) for m, p, _ in self.pages)

    def test_every_change_a_settings_page_asks_for_has_an_entry(self):
        modules = settings_modules() | OWN_PAGES
        for needed in ("views/settingsReachMe.js", "views/settingsSafety.js", "views/settingsSendSafety.js", "views/speechPanel.js", "botsSettingsPage.js",
                       "views/phonePanel.js", "views/settingsChannels.js", "iphonePairing.js", "knowHowPage.js", "botsSectionKeys.js", "voiceEnginesSetup.js"):
            self.assertIn(needed, modules, "the walk still reaches every page")
        seen = {(name, *request) for name in modules for request in requests_of((JS / name).read_text(encoding="utf-8"))}
        self.assertGreater(len(seen), 110, "the reading still finds the requests")
        for name, method, path in (("kipSettingsGroups.js", "PATCH", "/api/front-desk/rules"), ("kipSettingsGroups.js", "PATCH", "/api/front-desk/safety"),
                                   ("botsPageAccess.js", "PATCH", "/api/agents/*")):
            self.assertIn((name, method, path), seen)
        missing = sorted(f"{name}: {method} {path}" for name, method, path in seen if (method, path) not in NOT_A_SETTING and not self.covered(method, path))
        self.assertEqual(missing, [], "add these to services/settings_catalog.py")

    def test_every_field_of_a_setting_s_request_has_an_entry(self):
        """A new switch on an old request (a new field of its body) is a new setting too."""
        missing = []
        for e in SERVER:
            method, path, _ = route_of(e.put)
            path = re.sub(r"\{[^}]*\}", "*", path)
            named = set(self.changed[(method, path)])
            for m, p, fields in self.pages:
                if m in ("*", method) and fields and fnmatchcase(path, p):
                    named |= fields
            missing += [f"{method} {path}: {name}" for name in catalog.body_of(catalog.handler(e.put)).model_fields if name not in named]
        self.assertEqual(sorted(set(missing)), [])

    def test_the_parts_of_quiet_hours(self):
        from routes.reach_me_routes import QuietBody
        named = {e.set.split(".")[1] for e in SERVER if e.set.startswith("quiet.")}
        self.assertEqual(named, set(QuietBody.model_fields))

    def test_every_setting_kept_on_the_device(self):
        text = (JS / "deviceSettings.js").read_text(encoding="utf-8")
        table = text[text.index("DEVICE_SETTINGS = {"):text.index("\n};")]
        self.assertEqual(sorted(re.findall(r"'([a-z]+\.\w+)':", table)), sorted(e.id for e in ENTRIES if e.kind == DEVICE))
        named = {e.id for e in ENTRIES if e.kind == DEVICE}

        def keys(name, pattern):
            found = set(re.findall(pattern, (JS / name).read_text(encoding="utf-8")))
            self.assertTrue(found, name)
            return found
        # On the page itself: which art, its pictures and the details of an effect.
        on_page = {"animatedPiece", "effectOptions"}
        looks = keys("views/appearancePanel.js", r"updateAppearance\(\{ (\w+)[:,} ]") | {"tint", "distortion", "swirl", "grainMixer", "grainOverlay",
                                                                                        "glassStrength", "glassDither", "glassWindow"}
        looks = {"kip" if k == "kip" else k for k in looks} - on_page - {"mode"}
        self.assertLessEqual({f"look.{k}" for k in looks}, named)
        self.assertLessEqual({f"bots.{k}" for k in keys("botsPrefs.js", r"\n  (\w+): \{ key: 'kairos:bots")}, named)
        self.assertLessEqual({f"call.{k}" for k in keys("callSettings.js", r"\{ name: '(\w+)', title:") | keys("callSettings.js", r"\n  (\w+): \{ key: 'kairos:call")}, named)
        self.assertLessEqual({f"notify.{k}" for k in keys("views/settingsNotifications.js", r"\n    \['(\w+)', '")}, named)

    def test_device_choices_are_the_windows_own(self):
        def words(name, pattern):
            return set(re.findall(r"'([^']*)'", re.search(pattern, (JS / name).read_text(encoding="utf-8"), re.S)[1]))
        look = "appearance.js"
        for ident, name, pattern in (
                ("look.mode", look, r"if \(\[([^\]]*)\]\.includes\(raw\.mode\)\)"), ("look.chatStyle", look, r"\[([^\]]*)\]\.includes\(raw\.chatStyle\)"),
                ("look.chatMessages", look, r"\[([^\]]*)\]\.includes\(raw\.chatMessages\)"), ("look.homeScene", look, r"HOME_SCENE_CHOICES = \[([^\]]*)\]"),
                ("look.kip", "kipStyle.js", r"KIP_STYLES = \[([^\]]*)\]"), ("bots.sendKey", "botsPrefs.js", r"sendKey: .*?values: \[([^\]]*)\]"),
                ("bots.width", "botsPrefs.js", r"width: .*?values: \[([^\]]*)\]"), ("bots.font", "botsPrefs.js", r"font: .*?values: \[([^\]]*)\]")):
            self.assertEqual(set(catalog.get(ident).choices), words(name, pattern), ident)
        effects = words("backgroundEffectPreferences.js", r"EFFECTS = Object\.freeze\(\[([^\]]*)\]") - {"animated"}
        self.assertEqual(set(catalog.get("look.backgroundEffect").choices), effects)
        self.assertEqual(set(catalog.get("layout.tabStyle").choices), set(re.findall(r'"(t\d)"', re.search(
            r"TAB_STYLES = \[([^\]]*)\]", (JS / "layout.js").read_text(encoding="utf-8"))[1])))


class Live(unittest.TestCase):
    """Every everyday and safety entry, read and changed through its own route in this throwaway install."""

    @classmethod
    def setUpClass(cls):
        cls.before = dict(host_features.FEATURES)
        for name in host_features.FEATURES:
            host_features.FEATURES[name] = True
        from services.agent_service import agent_service
        cls.bot = agent_service.create("Pia", role="Writer")["id"]

    @classmethod
    def tearDownClass(cls):
        host_features.FEATURES.update(cls.before)

    # Not changed here: each needs something this install does not have, or would act on the real computer.
    NOT_HERE = {"voice_choice": "needs a voice key", "voice_quality": "needs the HD voice installed", "kill_switch_all": "same route as kill_switch",
                "account_colour": "accounts are off", "vault_dir": "own test", "forge_root": "own test", "forge_terminal_remote": "own test",
                "phone_notices": "own test", "helper_endpoint_id": "own test", "phone_enabled": "no phone line", "phone_require_pin": "no phone line",
                "phone_others": "no phone line", "phone_caller_name": "no phone line",
                "apps_that_cost_credits": "no connected app; scripts/test_connector_use.py", "image_daily_limit": "no image connection", "bot_picks_model": "scripts/test_chat_settings.py", "bot_model_list": "scripts/test_chat_settings.py",
                "bot_model_good_for": "scripts/test_chat_settings.py", "bot_approvals": "raised again only in the desktop window; scripts/test_chat_settings.py",
                **{e.id: "Kip's own page: scripts/test_chat_settings.py" for e in SERVER if e.id.startswith("kip_")}}

    @staticmethod
    def another(e, now):
        if e.type == "bool":
            return not now
        if e.type == "choice":
            return next(c for c in e.choices if c != now)
        if e.type in ("int", "number"):
            base = now if now is not None else (e.low or 5)
            return int(base) + 1 if e.high is None or base + 1 <= e.high else int(base) - 1
        if e.type == "time":
            return "21:15" if now != "21:15" else "21:30"
        if e.type == "list":
            return list(e.choices[:2]) if e.choices else ["Bash"] if "tools" in e.id else ["person@example.com"]
        return {"watch_backup_email": "backup@example.com", "bot_timezone": "Europe/Paris"}.get(e.id, "Sam")

    def test_each_one_reads_changes_and_goes_back(self):
        async def run(e):
            bot = self.bot if e.per_bot else ""
            now = await catalog.read(e, SINGLE_USER, bot)
            others = {o.id: await catalog.read(o, SINGLE_USER, self.bot if o.per_bot else "") for o in SERVER if o.put == e.put and o is not e and o.id not in self.NOT_HERE}
            value = catalog.check(e, self.another(e, now))
            await catalog.write(e, SINGLE_USER, value, bot=bot)
            self.assertEqual(await catalog.read(e, SINGLE_USER, bot), value)
            for ident, held in others.items():
                same = catalog.get(ident)
                self.assertEqual(await catalog.read(same, SINGLE_USER, self.bot if same.per_bot else ""), held, f"{e.id} left {ident} alone")
            if now is not None or e.nullable:
                await catalog.write(e, SINGLE_USER, now, bot=bot)
                self.assertEqual(await catalog.read(e, SINGLE_USER, bot), now, "Undo's own way back")
        done = 0
        for e in SERVER:
            if e.id in self.NOT_HERE:
                continue
            with self.subTest(e.id):
                asyncio.run(run(e))
                done += 1
        self.assertEqual(done, len(SERVER) - len(self.NOT_HERE))

    def test_the_ones_that_name_something_real(self):
        folder = Path(DATA.name) / "another vault"
        outside = tempfile.TemporaryDirectory(prefix="kairos-settings-projects-")   # never inside Kairos's own folder
        self.addCleanup(outside.cleanup)
        projects = Path(outside.name).resolve()
        run = lambda ident, value: asyncio.run(catalog.write(catalog.get(ident), SINGLE_USER, value))  # noqa: E731
        run("vault_dir", str(folder))
        self.assertEqual(Path(asyncio.run(catalog.read(catalog.get("vault_dir"), SINGLE_USER))), folder)
        with self.assertRaisesRegex(catalog.Refused, "full folder path"):
            run("vault_dir", "notes")
        run("forge_root", str(projects))
        self.assertEqual(Path(asyncio.run(catalog.read(catalog.get("forge_root"), SINGLE_USER))), projects)
        with self.assertRaisesRegex(catalog.Refused, "local or API model"):
            run("helper_endpoint_id", "nobody")
        run("helper_endpoint_id", "off")
        for ident in ("forge_terminal_remote", "phone_notices", "account_colour"):   # these look at the press itself
            with self.assertRaisesRegex(catalog.Refused, "on your computer"):
                run(ident, {"account_colour": "teal", "phone_notices": "off"}.get(ident, True))

    def test_every_handler_types_its_body(self):
        for e in SERVER:
            self.assertTrue(typing.get_type_hints(catalog.handler(e.put)).get("body"), e.id)


def tearDownModule():
    logging.shutdown()   # the app's log file, so the folder can go
    for handler in list(logging.getLogger().handlers):
        handler.close()
        logging.getLogger().removeHandler(handler)


if __name__ == "__main__":
    unittest.main(verbosity=1)
