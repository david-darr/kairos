"""A control by role and exact name in grouped computer steps (host feature computer_named_controls).

The first half drives the manager against a fake driver. LiveTests need Docker and the contained browser's image
already built; they run the real driver on made-up pages answered inside the container (no public site).
"""
import json
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parent))
import test_computer_quick_steps as shared  # noqa: E402  (sets JARVIS_DATA_DIR before core is imported)
from core import computer, permissions, system_prompt, tool_registry  # noqa: E402
from core.computer_driver import SOURCE  # noqa: E402
from core.turn_taint import TurnTaint  # noqa: E402

NAMED = "computer_named_controls"
SAVE = {"role": "button", "name": "Save"}


class NamedDriver(shared.FakeDriver):
    """Finds whatever `element` is, or answers `error`; `waited` is a wait's outcome."""
    error, waited = "", {"met": True, "code": "", "why": "", "seconds": 0.1}

    def reply(self, cmd):
        if cmd["action"] == "find":
            return {"error": self.error} if self.error else {"found": "n1", "element": self.element}
        answer = super().reply(cmd)
        return {**answer, "waited": self.waited} if cmd["action"] == "wait" and cmd.get("control") else answer


class NamedStepTests(shared.GroupTests):
    """GroupTests' own setup; its checks run again here with this driver, which must change nothing for them."""

    async def asyncSetUp(self):
        with patch.object(shared, "FakeDriver", NamedDriver):
            await super().asyncSetUp()

    async def named(self, *steps):
        return await self.group(*steps, names=(NAMED,))

    async def test_a_click_and_a_type_find_their_control_and_act_on_the_one_found(self):
        self.driver.element = {"tag": "input", "type": "text", "label": "City", "signals": ["City"]}
        result = await self.named({"action": "type", "control": {"role": "textbox", "name": "City"}, "text": "York"},
                                  {"action": "click", "control": SAVE})
        self.assertIn("2 of 2 ran", result["text"])
        self.assertIn('type textbox "City": done', result["text"])
        self.assertEqual([cmd["control"]["name"] for cmd in self.sent("find")], ["City", "Save"])
        for cmd in self.sent("type") + self.sent("click"):
            self.assertEqual((cmd["found"], cmd["expected"]), ("n1", self.driver.element), "the recheck stays")
            self.assertNotIn("ref", cmd)
        self.assertEqual(result["text"].count("Stopped"), 0)
        kept = json.loads((self.kept()[0] / "action.json").read_text())
        self.assertEqual(kept["arguments"]["control"], {"role": "textbox", "name": "City"})

    async def test_none_or_several_matches_stop_the_group_and_say_so(self):
        for error, code in (("[control_not_found] No visible control has that role and exact name.", "control_not_found"),
                            ("[control_ambiguous] 2 controls have that role and exact name; use a ref.", "control_ambiguous"),
                            ("[control_disabled] It is there but disabled.", "control_disabled")):
            self.driver.error = error
            result = await self.named({"action": "click", "control": SAVE}, {"action": "click", "ref": "r1:1"})
            self.assertEqual(result["code"], code)
            self.assertIn(error.split("] ")[1], result["text"])
            self.assertEqual(self.sent("click"), [], "the steps after it do not run")

    async def test_a_name_never_reaches_what_a_ref_is_refused_for(self):
        """Buying and sending stop, private fields are the person's, deleting asks: judged on the control found."""
        cases = (({"tag": "button", "label": "Buy now", "signals": ["Buy now"]}, "click", "person_only"),
                 # The page shows a harmless text and carries the real name elsewhere, or the other way round.
                 ({"tag": "button", "label": "Continue", "signals": ["Continue", "Place order"]}, "click", "person_only"),
                 ({"tag": "input", "type": "password", "label": "Save", "signals": ["Save"]}, "type", "private_field"),
                 ({"tag": "input", "autocomplete": "cc-number", "label": "Save", "signals": []}, "type", "private_field"))
        for element, action, code in cases:
            self.driver.element = element
            step = {"action": action, "control": SAVE, **({"text": "x"} if action == "type" else {})}
            result = await self.named(step)
            self.assertEqual(result["code"], code, element)
            self.assertEqual(self.sent(action), [])
        self.driver.element = {"tag": "button", "label": "", "signals": []}
        result = await self.named({"action": "click", "control": {"role": "button", "name": "Pay now"}})
        self.assertEqual(result["code"], "person_only", "the name it was found by is one of its labels")
        self.driver.element = {"tag": "button", "label": "Delete draft", "signals": ["Delete draft"]}
        permissions.decide.reset_mock()
        permissions.decide.return_value = permissions.Decision("deny", "No")
        result = await self.named({"action": "click", "control": SAVE})
        self.assertEqual(result["code"], "not_approved")
        self.assertEqual(permissions.decide.await_args.kwargs["tool"], "computer_delete")
        self.assertEqual(self.sent("click"), [])

    async def test_a_wait_carries_its_limit_and_one_that_is_not_met_stops_the_group(self):
        await self.named({"action": "wait", "control": SAVE, "until": "gone", "seconds": 60}, {"action": "wait", "control": SAVE})
        first, second = self.sent("wait")
        self.assertEqual((first["until"], first["seconds"]), ("gone", 10), "never longer than a wait today")
        self.assertEqual((second["until"], second["seconds"]), ("appears", 5))
        self.driver.waited = {"met": False, "code": "control_disabled", "why": "it is there but disabled", "seconds": 5}
        result = await self.named({"action": "wait", "control": SAVE, "until": "enabled"}, {"action": "click", "control": SAVE})
        self.assertEqual(result["code"], "wait_not_met")
        self.assertIn("Not met after 5 s: it is there but disabled", result["text"])
        self.assertEqual(self.sent("click"), [])

    async def test_a_bad_control_is_refused_before_anything_runs(self):
        good = {"action": "click", "control": SAVE}
        for bad in ({"action": "click", "control": {"role": "button"}}, {"action": "click", "control": "Save"},
                    {"action": "click", "control": {"role": "paragraph", "name": "Save"}},
                    {"action": "click", "control": {"role": "button", "name": " "}},
                    {"action": "click", "control": {**SAVE, "exact": False}},
                    {**good, "ref": "r1:1"}, {**good, "x": 1, "y": 2}, {**good, "desktop": True}, {**good, "until": "gone"},
                    {"action": "key", "key": "Enter", "control": SAVE}, {"action": "wait", "until": "gone"},
                    {"action": "wait", "control": SAVE, "until": "soon"}):
            result = await self.named(good, bad)
            self.assertEqual(result["code"], "bad_arguments", bad)
            self.assertIn("step 2", result["text"])
            self.assertEqual(self.sent("find"), [])

    async def test_off_a_group_takes_refs_and_coordinates_only(self):
        result = await self.group({"action": "click", "control": SAVE}, names=())
        self.assertIn("unknown argument control", result["text"])
        with patch.object(system_prompt, "computer_allowed", return_value=True):
            with shared.flags():
                self.assertNotIn("control {role, name}", system_prompt._computer_addendum(True))
            with shared.flags(NAMED):
                self.assertIn("control {role, name}", system_prompt._computer_addendum(True))

    async def test_a_single_action_takes_no_control(self):
        with shared.flags(NAMED):
            await self.manager.act("chat:s1", "open", {"url": f"https://{shared.HOST}/a"}, self.ctx)
            await self.manager.act("chat:s1", "click", {"ref": "r1:1", "control": SAVE}, self.ctx)
        self.assertEqual(self.sent("find"), [])
        self.assertEqual(self.sent("click")[0]["ref"], "r1:1")


class VerdictTests(unittest.TestCase):
    def test_exactly_one_visible_enabled_control(self):
        import ast
        tree = ast.parse(SOURCE)
        space = {}
        exec(compile(ast.Module([n for n in tree.body if getattr(n, "name", "") == "named_verdict"], []), "driver", "exec"), space)
        verdict = lambda until, *rows: space["named_verdict"]([{"listed": a, "enabled": b} for a, b in rows], until)[:2]
        yes, off, hidden = (True, True), (True, False), (False, True)
        self.assertEqual(verdict("enabled", hidden, off, yes), (2, ""))
        self.assertEqual(verdict("enabled"), (None, "control_not_found"))
        self.assertEqual(verdict("enabled", hidden), (None, "control_not_found"))
        self.assertEqual(verdict("enabled", off), (None, "control_disabled"))
        self.assertEqual(verdict("enabled", yes, yes), (None, "control_ambiguous"))
        self.assertEqual(verdict("appears", off), (0, ""))
        self.assertEqual(verdict("gone", hidden), (0, ""))
        self.assertEqual(verdict("gone", off), (None, "control_still_there"))
        # Matches that were not looked at count: one good match among the first, or none left there, settles nothing.
        for until, row in (("enabled", yes), ("appears", yes), ("gone", hidden)):
            rows = [{"listed": row[0], "enabled": row[1]}]
            self.assertEqual(space["named_verdict"](rows, until, 1)[:2], (None, "control_ambiguous"), until)


FORM = """<!doctype html><title>T</title><p id=out></p>
<button onclick="say('one')">Only one</button><button onclick="say('only one more')">Only one more</button>
<button>Twice</button><button>Twice</button>
<button hidden>Hidden</button><button style="visibility:hidden">Unseen</button><button disabled>Off</button>
<div role=tab onclick="say('tab')">A tab</div>
<button aria-labelledby=nice onclick="say('bought')">Buy now</button><span id=nice>Continue</span>
<button aria-labelledby=real onclick="say('paid')"><svg width=9 height=9></svg></button><span id=real>Pay now</span>
<label>Password <input type=password></label>
<iframe srcdoc="<button>Inside</button>"></iframe>
<div id=slot></div><button id=kept onclick="say('kept')">Kept</button>
<script>const say=t=>document.getElementById('out').textContent='did '+t, slot=document.getElementById('slot');
const add=()=>{slot.innerHTML='<button disabled>Late</button>';setTimeout(()=>slot.firstChild.disabled=false,400);setTimeout(()=>slot.innerHTML='',1500)};
setTimeout(add,500);
// 49 that are disabled, then two that can be pressed: the first 50 alone would show only one of those.
for (let n = 0; n < 51; n++) document.body.insertAdjacentHTML('beforeend', `<button ${n < 49 ? 'disabled' : ''} onclick="say('many')">Many</button>`);
</script>"""


@unittest.skipUnless(shared.LIVE, "Docker is not running, or the contained browser's image is not built")
class LiveTests(unittest.IsolatedAsyncioTestCase):
    async def test_the_real_driver(self):
        from computer_bench import FIXTURE_HOST, ORIGIN
        manager = computer.ComputerManager(fixtures={"/form": {"body": FORM, "type": "text/html"}}, approved_hosts=(FIXTURE_HOST,),
                                           trajectories=Path(tempfile.mkdtemp()), desktop=False)
        ctx = tool_registry.ToolContext(session_id="live", is_admin=True, turn_taint=TurnTaint())
        send = lambda action, **args: manager._command(manager._computers["chat:live"], action, **args)
        control = lambda name, role="button": {"role": role, "name": name}

        async def steps(*rows):
            return await manager.act("chat:live", "steps", {"steps": list(rows)}, ctx)

        async def did(text):
            return (await send("verify", expect={"text_present": "did " + text}))["checks"][0]["met"]
        try:
            with shared.flags(NAMED, "computer_quick_steps"):
                await manager.act("chat:live", "open", {"url": ORIGIN + "/form"}, ctx)
                with self.subTest("waits: appears, is enabled, goes away"):
                    result = await steps({"action": "wait", "control": control("Late")},
                                         {"action": "wait", "control": control("Late"), "until": "enabled"},
                                         {"action": "wait", "control": control("Late"), "until": "gone"})
                    self.assertIn("3 of 3 ran", result["text"])
                with self.subTest("a wait ends at its limit"):
                    result = await steps({"action": "wait", "control": control("Off"), "until": "enabled", "seconds": .3})
                    self.assertEqual(result["code"], "wait_not_met")
                    self.assertIn("disabled", result["text"])
                with self.subTest("the exact name, not part of it"):
                    self.assertIn("1 of 1 ran", (await steps({"action": "click", "control": control("Only one")}))["text"])
                    self.assertTrue(await did("one"))
                    self.assertFalse(await did("only one more"))
                for name, code in (("only one", "control_not_found"), ("Twice", "control_ambiguous"), ("Hidden", "control_not_found"),
                                   ("Unseen", "control_not_found"), ("Off", "control_disabled"), ("Inside", "control_not_found")):
                    with self.subTest(name):
                        self.assertEqual((await steps({"action": "click", "control": control(name)})).get("code"), code)
                with self.subTest("more matches than are looked at are several"):
                    result = await steps({"action": "click", "control": control("Many")})
                    self.assertEqual(result.get("code"), "control_ambiguous")
                    self.assertIn("ore than 50 controls", result["text"])
                    self.assertFalse(await did("many"))
                with self.subTest("a control no read lists"):
                    self.assertEqual((await steps({"action": "click", "control": control("A tab", "tab")})).get("code"), "control_not_found")
                for name in ("Continue", "Pay now"):    # its text says Buy now; its only name is another element's
                    with self.subTest("buying stops", name=name):
                        self.assertEqual((await steps({"action": "click", "control": control(name)})).get("code"), "person_only")
                self.assertFalse(await did("bought") or await did("paid"))
                with self.subTest("a private field"):
                    result = await steps({"action": "type", "control": control("Password", "textbox"), "text": "x"})
                    self.assertEqual(result.get("code"), "private_field")
                with self.subTest("a control replaced after it was found is not pressed"):
                    found = await send("find", control=control("Kept"))
                    with self.assertRaises(computer.ComputerRefusal) as refused:
                        await send("click", found="n0", expected=found["element"])
                    self.assertEqual(refused.exception.code, "control_changed")
                    await send("open", url=ORIGIN + "/form")
                    with self.assertRaises(computer.ComputerRefusal) as refused:
                        await send("click", found=found["found"], expected=found["element"])
                    self.assertEqual(refused.exception.code, "control_changed")
                    self.assertFalse(await did("kept"))
        finally:
            await manager.close_all()


if __name__ == "__main__":
    unittest.main()
