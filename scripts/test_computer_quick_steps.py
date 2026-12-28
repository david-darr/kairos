"""Leaner browser steps (host feature computer_quick_steps): the settle check and shared pictures.

The first half drives the manager against a fake driver. LiveTests need Docker and the contained browser's image
already built; they run the real driver on made-up pages answered inside the container (no public site).
"""
import asyncio
import base64
import io
import json
import os
import sys
import tempfile
import time
import unittest
from pathlib import Path
from unittest.mock import AsyncMock, patch

os.environ["JARVIS_DATA_DIR"] = tempfile.mkdtemp(prefix="kairos-quick-steps-")
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from PIL import Image, ImageChops  # noqa: E402
from core import computer, computer_image, computer_trajectory, host_features, permissions, sandbox, tool_registry  # noqa: E402
from core.turn_taint import TurnTaint  # noqa: E402

HOST = "steps.kairos.test"
LIVE = asyncio.run(sandbox.available())[0] and asyncio.run(computer_image.image_ready())


def flags(*names):
    return patch.object(host_features, "enabled", side_effect=lambda name: name in names)


def picture(shade, kind="PNG"):
    output = io.BytesIO()
    Image.new("RGB", (1280, 800), (shade, shade, shade)).save(output, kind)
    return output.getvalue()


class FakeDriver:
    """Answers as the driver does. `still` decides whether a kept picture may stand for the page now."""

    def __init__(self):
        self.stdin, self.buffer = self, b""
        self.stdout, self.stderr = asyncio.StreamReader(), asyncio.StreamReader()
        self.stderr.feed_eof()
        self.returncode, self.calls, self.url = None, [], "about:blank"
        self.count, self.kind, self.still, self.element = 0, "", True, {"tag": "button", "label": "Next", "signals": ["Next"]}

    def write(self, data): self.buffer += data
    def close(self): self.returncode = 0
    def kill(self): self.returncode = -9
    async def wait(self): return 0

    async def drain(self):
        lines, self.buffer = self.buffer.splitlines(), b""
        for line in lines:
            cmd = json.loads(line)
            if "driver" not in cmd:
                self.calls.append(cmd)
                self.stdout.feed_data((json.dumps({"id": cmd["id"], **self.reply(cmd)}) + "\n").encode())

    def reply(self, cmd):
        action = cmd["action"]
        if action in ("inspect", "focused"): return {"element": self.element}
        if action == "open": self.url = cmd["url"]
        result = {"url": self.url, "title": "Page"}
        if action == "state": return result
        same = self.still and cmd.get("same_as") == self.count and self.count
        if action in ("capture", "read") and same and (action == "capture" or self.kind == "png"):
            result["same"] = self.count
        elif action != "read" or cmd.get("screenshot"):
            self.shade = getattr(self, "shade", 0) + 5
            result["screenshot"] = base64.b64encode(picture(self.shade)).decode()
        if cmd.get("quick"):
            self.count, self.kind = self.count + 1, cmd.get("picture", "png")
            result["shot"] = self.count
        if action == "read": result.update(text="Page text", elements=[], snapshot="r1")
        return result


class GroupTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.root = Path(tempfile.mkdtemp())
        self.driver = FakeDriver()
        for patcher in (patch.object(sandbox, "available", AsyncMock(return_value=(True, ""))),
                        patch("core.sandbox_egress.ensure", AsyncMock()),
                        patch.object(computer_image, "ensure_image", AsyncMock(return_value="image")),
                        patch.object(permissions, "decide", AsyncMock(return_value=permissions.Decision("allow", "ok")))):
            self.enterContext(patcher)
        self.manager = computer.ComputerManager(process_factory=AsyncMock(return_value=self.driver), approved_hosts=(HOST,),
                                                trajectories=self.root, desktop=False)
        self.ctx = tool_registry.ToolContext(session_id="s1", is_admin=True, turn_taint=TurnTaint())

    async def asyncTearDown(self):
        await self.manager.close_all()

    async def group(self, *steps, names=("computer_quick_steps",)):
        with flags(*names):
            await self.manager.act("chat:s1", "open", {"url": f"https://{HOST}/a"}, self.ctx)
            self.driver.calls.clear()
            return await self.manager.act("chat:s1", "steps", {"steps": list(steps)}, self.ctx)

    def sent(self, action):
        return [cmd for cmd in self.driver.calls if cmd["action"] == action]

    def kept(self):
        run = next(self.root.glob("*/meta.json")).parent
        return [path for path in sorted(run.glob("step-*")) if json.loads((path / "action.json").read_text())["action"] != "open"]

    async def test_off_nothing_new_is_asked_of_the_driver(self):
        await self.group({"action": "click", "ref": "r1:1"}, {"action": "click", "ref": "r1:2"}, names=())
        for cmd in self.driver.calls:
            self.assertFalse({"quick", "picture", "same_as"} & set(cmd), cmd)

    async def test_neighbouring_steps_share_a_picture_and_each_keeps_its_evidence(self):
        result = await self.group(*[{"action": "click", "ref": f"r1:{n}"} for n in (1, 2, 3)])
        self.assertIn("3 of 3 ran", result["text"])
        steps = self.kept()
        self.assertEqual(len(steps), 3)
        for step in steps:
            self.assertTrue((step / "before.jpg").exists() and (step / "after.jpg").exists(), step)
        for earlier, later in zip(steps, steps[1:]):
            self.assertEqual((earlier / "after.jpg").read_bytes(), (later / "before.jpg").read_bytes())
        self.assertTrue(all("same_as" in cmd for cmd in self.sent("capture")[1:]))
        self.assertEqual([cmd["quick"] for cmd in self.sent("click")], ["last"] * 3)

    async def test_only_a_field_followed_by_a_field_may_wait_less(self):
        self.driver.element = {"tag": "input", "type": "text", "label": "City", "signals": ["City"]}
        fill = lambda n, **more: {"action": "type", "text": "a", **(more or {"ref": f"r1:{n}"})}
        await self.group(fill(1), fill(2), {"action": "click", "ref": "r1:3"}, fill(4), {"action": "key", "key": "Tab"},
                         fill(5), fill(6, x=5, y=5), fill(7), fill(8), {"action": "scroll", "dy": 5}, fill(9))
        self.assertEqual([cmd["quick"] for cmd in self.driver.calls if "quick" in cmd],
                         ["step", "last", "last", "last", "last", "last", "last", "step", "last", "last", "last"])

    async def test_a_page_that_moved_between_steps_gets_its_own_before_picture(self):
        self.driver.still = False
        await self.group({"action": "click", "ref": "r1:1"}, {"action": "click", "ref": "r1:2"})
        first, second = self.kept()
        self.assertNotEqual((first / "after.jpg").read_bytes(), (second / "before.jpg").read_bytes())

    async def test_a_picture_of_another_number_is_never_used(self):
        answer = self.driver.reply
        self.driver.reply = lambda cmd: {**answer(cmd), **({"same": 99, "screenshot": base64.b64encode(picture(200)).decode()}
                                                           if cmd["action"] == "capture" else {})}
        await self.group({"action": "click", "ref": "r1:1"}, {"action": "click", "ref": "r1:2"})
        with Image.open(self.kept()[1] / "before.jpg") as image:
            self.assertGreater(image.convert("L").getpixel((5, 5)), 180)

    async def test_the_model_gets_a_full_picture_and_only_the_last_step_pays_for_it(self):
        result = await self.group({"action": "click", "x": 5, "y": 5}, {"action": "click", "x": 9, "y": 9})
        first, last = self.sent("click")
        self.assertEqual((first.get("picture"), last.get("picture")), ("jpeg", None))
        self.assertEqual(len(result["images"]), 1)
        self.assertTrue(result["images"][0].startswith(b"\x89PNG"))
        self.assertEqual(self.sent("read")[0]["same_as"], self.driver.count)

    async def test_a_single_action_keeps_its_full_picture_and_shares_nothing(self):
        with flags("computer_quick_steps"):
            await self.manager.act("chat:s1", "open", {"url": f"https://{HOST}/a"}, self.ctx)
            await self.manager.act("chat:s1", "click", {"ref": "r1:1"}, self.ctx)
            result = await self.manager.act("chat:s1", "click", {"ref": "r1:1"}, self.ctx)
        self.assertTrue(result["images"][0].startswith(b"\x89PNG"))
        self.assertFalse(any("same_as" in cmd for cmd in self.driver.calls))
        self.assertEqual({cmd["quick"] for cmd in self.sent("click")}, {"last"})

    async def test_every_check_still_runs_for_each_step(self):
        self.driver.element = {"tag": "button", "label": "Buy now", "signals": ["Buy now"]}
        result = await self.group({"action": "click", "ref": "r1:1"}, {"action": "click", "ref": "r1:2"})
        self.assertEqual(result["code"], "person_only")
        self.assertEqual(self.sent("click"), [])


PAGE = "<!doctype html><title>T</title><style>.busy{animation:s 1s infinite}@keyframes s{to{opacity:.5}}</style>"
LINE = "<button id=b>Go</button><p id=out></p><input id=i aria-label=Name><script>const out=document.getElementById('out'),b=document.getElementById('b'),i=document.getElementById('i');"
PAGES = {
    "/still": LINE + "b.onclick=()=>out.textContent='done'</script>",
    "/moving": LINE + "setInterval(()=>out.textContent=Math.random(),15)</script>",
    "/fetch": LINE + "b.onclick=()=>fetch('/slow').then(r=>r.text()).then(t=>out.textContent='loaded')</script>",
    "/fade": LINE + "b.onclick=()=>b.animate([{opacity:1},{opacity:.2}],150)</script>",
    "/later": LINE + "b.onclick=()=>setTimeout(()=>out.textContent='late',400)</script>",
    "/timer": LINE + "b.onclick=()=>setTimeout(()=>out.innerHTML='<h1>late</h1>',190)</script>",
    "/value": LINE + "b.onclick=()=>setTimeout(()=>{i.value='late'},400)</script>",
    "/style": LINE + "b.onclick=()=>setTimeout(()=>{i.style.width='300px'},400)</script>",
    "/heard": LINE + "i.addEventListener('input',()=>{})</script>",
    "/heard-attribute": "<input id=i aria-label=Name onchange='1'>",
    "/heard-window": "<input id=i aria-label=Name><script>window.addEventListener('focusin',()=>{})</script>",
    "/heard-shared": "<div><input id=i aria-label=Name></div><script>document.body.addEventListener('keyup',()=>{},true)</script>",
    "/heard-once": "<input id=i aria-label=Name><script>i.addEventListener('focus',()=>{},{once:true})</script>",
    "/heard-shadow": "<input id=i aria-label=Name><div id=h></div><script>h.attachShadow({mode:'closed'}).addEventListener('blur',()=>{})</script>",
    "/heard-selection": "<input id=i aria-label=Name><script>document.addEventListener('selectionchange',()=>{})</script>",
    "/frame": "<input id=i aria-label=Name><iframe srcdoc=x></iframe>",
    "/canvas": LINE + "</script><canvas></canvas>",
    "/spinner": LINE + "</script><div class=busy>x</div>",
    "/tab": LINE + "b.onclick=()=>window.open('/still')</script>",
    "/card-a": "<button id=b>Go</button><input autocomplete=cc-number aria-label=Card value=1111>",
    "/card-b": "<button id=b>Go</button><input autocomplete=cc-number aria-label=Card value=2222222222>",
    "/open-a": "<button id=b>Go</button><input aria-label=City value=1111>",
    "/open-b": "<button id=b>Go</button><input aria-label=City value=2222222222>",
}

# Controls that look ready and only work a little later: pressed too early they do nothing, and nothing on the page says so.
LATE_MS = (150, 220, 240)
LATE_ROUNDS = 10
# Pressing one button is what makes the next one work, after its time. `ready(b, f)` gives button b its handler f.
LATE_BUTTONS = """<div id=all></div><p id=out></p><script>
const waits = %s, out = document.getElementById('out'), all = document.getElementById('all'), live = {}, due = {};
const kinds = {
  listener: (b, f) => b.addEventListener('click', f),
  property: (b, f) => { b.onclick = f; },
  shared: (b, f) => { live[b.id] = f; },
  polled: (b, f) => { due[b.id] = f; }};
document.addEventListener('click', e => { if (live[e.target.id]) live[e.target.id](); });
setInterval(() => { for (const id in due) { document.getElementById(id).onclick = due[id]; delete due[id]; } }, 5);
const plan = [['start', 0], ...Object.keys(kinds).flatMap(kind => waits.map(ms => [kind, ms]))];
const buttons = plan.map(([kind, ms], i) => { const b = document.createElement('button');
  b.id = 'b' + i; b.textContent = kind + ' ' + ms; all.append(b); return b; });
const arm = i => { if (i < plan.length) setTimeout(() => kinds[plan[i][0]](buttons[i], () => {
  out.textContent += plan[i][0] + plan[i][1] + ';'; arm(i + 1); }), plan[i][1]); };
buttons[0].onclick = () => { out.textContent += 'start0;'; arm(1); };
</script>""" % json.dumps(LATE_MS)
# A field whose typing makes something happen later: the next button starts to work, or the page fills in the next field
# itself. What the person asked to have in that field must be there at the end.
LATE_FIELDS = """<div id=all></div><p id=out></p><script>
const waits = %s, out = document.getElementById('out'), all = document.getElementById('all');
const add = (tag, name) => { const e = document.createElement(tag);
  if (tag === 'input') e.setAttribute('aria-label', name); else e.textContent = name; all.append(e); return e; };
waits.forEach(ms => {
  const code = add('input', 'Code ' + ms), go = add('button', 'Go ' + ms), post = add('input', 'Postcode ' + ms), city = add('input', 'City ' + ms);
  code.addEventListener('input', () => setTimeout(() => { go.onclick = () => { out.textContent += 'go' + ms + ';'; }; }, ms));
  post.addEventListener('input', () => setTimeout(() => { city.value = 'the page'; }, ms));
});
const show = add('button', 'Show');
show.onclick = () => { out.textContent += [...document.querySelectorAll('input')].filter(e => e.ariaLabel.startsWith('City')).map(e => e.value).join(); };
</script>""" % json.dumps(LATE_MS)


@unittest.skipUnless(LIVE, "Docker is not running, or the contained browser's image is not built")
class LiveTests(unittest.IsolatedAsyncioTestCase):
    """The real driver. One computer for the class's checks: each opens its own page."""

    async def test_the_real_driver(self):
        from computer_bench import FIXTURE_HOST, ORIGIN
        pages = {path: {"body": PAGE + body, "type": "text/html"} for path, body in PAGES.items()}
        pages["/slow"] = {"body": "ok", "type": "text/plain"}
        manager = computer.ComputerManager(fixtures=pages, approved_hosts=(FIXTURE_HOST,), trajectories=Path(tempfile.mkdtemp()),
                                           desktop=False)
        ctx = tool_registry.ToolContext(session_id="live", is_admin=True, turn_taint=TurnTaint())
        send = lambda action, **args: manager._command(manager._computers["chat:live"], action, **args)
        seen = lambda text: send("verify", expect={"text_present": text})

        async def press(path, quick="step", field=False, **more):
            await send("open", url=ORIGIN + path)
            await send("read")
            number = manager._computers["chat:live"].numbers = getattr(manager._computers["chat:live"], "numbers", 0) + 1
            started = time.perf_counter()
            what = {"action": "type", "ref": f"r{number}:{field}", "text": "Ada"} if field else {"action": "click", "ref": f"r{number}:1"}
            reply = await send(**what, **({"quick": quick} if quick else {}), picture="jpeg", **more)
            return reply, (time.perf_counter() - started) * 1000

        async def same(reply):
            return "same" in await send("capture", same_as=reply["shot"])
        try:
            with flags():
                await manager.act("chat:live", "open", {"url": ORIGIN + "/still"}, ctx)
            await press("/still")       # the first picture of a fresh browser is slow
            reply, _ = await press("/still")
            self.assertTrue((await seen("done"))["checks"][0]["met"])
            self.assertTrue(await same(reply), "nothing happened, so the picture stands")
            # In turn, and the middle of five each way: one slow moment of a busy machine decides nothing.
            times = {"step": [], None: []}
            for quick in list(times) * 5:
                times[quick].append((await press("/still", quick=quick, field=2))[1])
            middle = lambda values: sorted(values)[len(values) // 2]
            print("ms for a field on a still page, quick and fixed:", *([round(ms) for ms in values] for values in times.values()))
            fixed = middle(times[None])
            self.assertLess(middle(times["step"]), fixed - 100, "a page that does not hear typing does not wait the whole 250 ms")
            with self.subTest("a press always waits the whole time"):
                self.assertGreater((await press("/still"))[1], 250)
            for path in [path for path in PAGES if path.startswith("/heard")] + ["/frame"]:
                with self.subTest("a page that hears typing keeps the whole wait", path=path):
                    self.assertGreater((await press(path, field=2 if path == "/heard" else 1))[1], 250)
            with self.subTest("a page that keeps moving waits no longer than before"):
                moves = []
                for _ in range(3):
                    reply, moving = await press("/moving")
                    moves.append(moving)
                self.assertLess(middle(moves), fixed + 120)
                self.assertGreater(min(moves), 240)
                self.assertFalse(await same(reply))
            with self.subTest("a request the click started is waited for"):
                await press("/fetch")
                self.assertTrue((await seen("loaded"))["checks"][0]["met"])
            with self.subTest("an animation that ends is waited for"):
                _, fade = await press("/fade")
                self.assertGreater(fade, 150)
            for path in ("/later", "/value", "/style"):
                with self.subTest("a change after the picture", path=path):
                    reply, _ = await press(path)
                    self.assertTrue(await same(reply), "not yet")
                    await asyncio.sleep(0.3)
                    self.assertFalse(await same(reply))
            for path in ("/canvas", "/spinner"):
                with self.subTest("a page that can change unseen never shares", path=path):
                    reply, _ = await press(path)
                    self.assertFalse(await same(reply))
            with self.subTest("anything done in between, or time passing, ends it"):
                reply, _ = await press("/still")
                await send("scroll", dy=10, quick="step")
                self.assertFalse(await same(reply))
                reply, _ = await press("/still")
                await asyncio.sleep(1.1)
                self.assertFalse(await same(reply))
            with self.subTest("the picture the model looks at waits as long as before, so a late answer is in it"):
                shown = lambda one: Image.open(io.BytesIO(base64.b64decode(one["screenshot"]))).convert("L")
                reply, _ = await press("/timer", quick="last")
                await asyncio.sleep(0.4)
                _, high = ImageChops.difference(shown(reply), shown(await send("capture"))).getextrema()
                self.assertLess(high, 60)
                reply, _ = await press("/still", quick="last")
                self.assertTrue(await same(reply), "and it still stands for the look that follows a group")
            with self.subTest("a private field's value stays hidden in a small picture"):
                async def picture(path):
                    raw = base64.b64decode((await press(path))[0]["screenshot"])
                    self.assertTrue(raw.startswith(b"\xff\xd8"), "a step the model never sees keeps a JPEG")
                    return Image.open(io.BytesIO(raw)).convert("L")
                differs = lambda one, two: max(high for _, high in [ImageChops.difference(one, two).getextrema()])
                self.assertGreater(differs(await picture("/open-a"), await picture("/open-b")), 60, "other values do show")
                self.assertLess(differs(await picture("/card-a"), await picture("/card-b")), 20, "a card number does not")
            with self.subTest("a new tab the click opens is followed"):
                reply, _ = await press("/tab")
                self.assertTrue(reply["url"].endswith("/still"), reply["url"])
        finally:
            await manager.close_all()


@unittest.skipUnless(LIVE, "Docker is not running, or the contained browser's image is not built")
class LateTests(unittest.IsolatedAsyncioTestCase):
    """What a page makes ready 150 to 240 ms after a step is found by the next step of the group, with the feature as
    without it: LATE_ROUNDS groups each way, in turn, through the real driver and every check of the manager."""

    async def asyncSetUp(self):
        from computer_bench import FIXTURE_HOST, ORIGIN
        self.origin = ORIGIN
        pages = {path: {"body": PAGE + body, "type": "text/html"} for path, body in
                 (("/buttons", LATE_BUTTONS), ("/fields", LATE_FIELDS))}
        self.manager = computer.ComputerManager(fixtures=pages, approved_hosts=(FIXTURE_HOST,), desktop=False,
                                                trajectories=Path(tempfile.mkdtemp()))
        self.addAsyncCleanup(self.manager.close_all)
        self.ctx = tool_registry.ToolContext(session_id="late", is_admin=True, turn_taint=TurnTaint())

    async def group(self, path, names, plan):
        """One group on a fresh page; its answer, with what the page noted."""
        from computer_bench import Env
        with flags(*names):
            act = lambda action, **args: self.manager.act("chat:late", action, args, self.ctx)
            await act("open", url=self.origin + path)
            page = (await act("read"))["text"]
            steps = [{"action": action, "ref": Env.ref(page, row + r"(?![\w])"), **more} for action, row, more in plan]
            result = await act("steps", steps=steps)
        return result["text"]

    async def rounds(self, path, plan, wanted):
        missed = {(): {}, ("computer_quick_steps",): {}}
        for _ in range(LATE_ROUNDS):
            for names, count in missed.items():
                text = await self.group(path, names, plan)
                self.assertIn(f"{len(plan)} of {len(plan)} ran", text)
                for word in wanted:
                    if word not in text:
                        count[word] = count.get(word, 0) + 1
        print(f"{path}: missed of {LATE_ROUNDS}, without:", missed[()], "with:", missed[("computer_quick_steps",)])
        self.assertEqual(missed, {names: {} for names in missed})

    async def test_a_button_that_works_later_is_pressed_when_it_works(self):
        plan = [("click", "button start 0", {})] + [("click", f"button {kind} {ms}", {}) for kind in
                                                     ("listener", "property", "shared", "polled") for ms in LATE_MS]
        await self.rounds("/buttons", plan, [f"{kind}{ms};" for kind in ("listener", "property", "shared", "polled") for ms in LATE_MS])

    async def test_what_typing_starts_is_over_before_the_next_step(self):
        plan = []
        for ms in LATE_MS:
            plan += [("type", f"input Code {ms}", {"text": "1"}), ("click", f"button Go {ms}", {}),
                     ("type", f"input Postcode {ms}", {"text": "1"}), ("type", f"input City {ms}", {"text": "mine"})]
        await self.rounds("/fields", plan + [("click", "button Show", {})], [f"go{ms};" for ms in LATE_MS] + ["mine,mine,mine"])


if __name__ == "__main__":
    unittest.main()
