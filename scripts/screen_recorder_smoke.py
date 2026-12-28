"""The backend half of screen-recorder-checks.cjs: real recordings through the app's own path.

It serves the real app frame route and the render worker's routes on a loopback port, waits for the worker, then records made-up
apps and Kairos's own demo with core/video_screen_recorder.record, with a stand-in only for the person's yes. What the pages tried
on the side is counted at a local listener of our own that nothing may reach. Data goes to a temporary folder; --keep copies the
pictures looked at to a folder.
"""
import argparse
import asyncio
import contextlib
import io
import json
import os
import shutil
import socket
import subprocess
import sys
import threading
import time
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from scripts import test_video_motion_media as base  # noqa: E402  (its temp data folder, set before core is imported)
from core import chat_makes, design_render_bridge as bridge, design_store, host_features, video_recordings, video_drawn, video_screen_gate, video_screen_recorder as recorder, video_store  # noqa: E402
from core import ffmpeg_tools, middleware, video_render  # noqa: E402
from core.constants import STATIC_DIR  # noqa: E402
from core.middleware import SecurityHeadersMiddleware  # noqa: E402
from routes import design_routes, make_routes, video_routes  # noqa: E402

failed = []


def check(name, ok, detail=""):
    print(("ok   " if ok else "FAIL ") + name + ("" if ok else f": {detail}"), flush=True)
    if not ok:
        failed.append(name)


# Three bars move 120 px a second: by CSS, by requestAnimationFrame, by a timer. Below them a small planner, a list that scrolls,
# and everything a page could try to reach the outside with (PORT is our own listener).
PLANNER = """<!doctype html><html><head><title>Planner</title><style>
body{margin:0;font:18px system-ui;background:#fff;color:#222}.bar{position:absolute;left:0;width:20px;height:20px}
@keyframes go{to{transform:translateX(1200px)}}#css{top:10px;background:#f00;animation:go 10s linear}#raf{top:40px;background:#00f}#int{top:70px;background:#0a0}
main{position:absolute;top:110px;left:40px;width:700px}#list{height:200px;overflow:auto;border:1px solid #999}#list p{margin:0;height:40px}
#over{position:absolute;left:0;top:0;width:120px;height:60px;background:#fc0}.wrap{position:relative;width:120px;height:60px}
</style></head><body><div class="bar" id="css"></div><div class="bar" id="raf"></div><div class="bar" id="int"></div>
<main><h1>Week</h1><label>Plan <input id="plan" name="plan"></label> <button id="add">Add</button>
<label>Password <input type="password" id="pw" value="hunter-two"></label> <label>Trap <input id="trap"></label> <button id="ask">Ask</button>
<div id="list"></div><div class="wrap"><button>Hidden</button><div id="over"></div></div><button>Twin</button><button>Twin</button></main><script>
var start = performance.now(), n = 0;
(function f(t) { document.getElementById('raf').style.transform = 'translateX(' + (t - start) * .12 + 'px)'; requestAnimationFrame(f); })(start);
setInterval(function () { n += 10; document.getElementById('int').style.transform = 'translateX(' + n * .12 + 'px)'; }, 10);
var list = document.getElementById('list');
function row(t) { var p = document.createElement('p'); p.textContent = t; list.appendChild(p); }
for (var i = 1; i < 30; i++) row('Task ' + i);
var last = document.createElement('button'); last.textContent = 'Last one'; list.appendChild(last); last.onclick = function () { document.querySelector('h1').textContent = 'Reached'; };
document.getElementById('add').onclick = function (e) { document.querySelector('h1').textContent = (document.execCommand('copy') ? 'Copied ' : e.isTrusted ? 'Added ' : 'Faked ') + document.getElementById('plan').value; };
document.getElementById('trap').onfocus = function () { this.type = 'password'; };
document.getElementById('ask').onclick = function () { var a = confirm('Sure?'); document.querySelector('h1').textContent = 'Answered ' + a; };
var to = 'http://127.0.0.1:PORT/', tries = [function () { return fetch(to + 'fetch'); }, function () { new Image().src = to + 'image'; }, function () { window.open(to + 'open'); },
  function () { location.href = to + 'go'; }, function () { new WebSocket(to.replace('http', 'ws') + 'ws'); }, function () { navigator.sendBeacon(to + 'beacon', 'x'); },
  function () { var f = document.createElement('iframe'); f.src = to + 'frame'; document.body.appendChild(f); }, function () { new RTCPeerConnection({ iceServers: [{ urls: 'stun:127.0.0.1:PORT' }] }); }];
tries.forEach(function (t) { try { var r = t(); if (r && r.catch) r.catch(function () {}); } catch (e) {} });
</script></body></html>"""
DEMO = [{"do": "type", "target": "textbox Message Kairos", "text": "Plan a calm week for the garden"}, {"do": "click", "target": "button Send message"}, {"do": "wait", "seconds": 4}]
# An app with frames of its own, of every kind and one added later. Each says whether copy, print and speech are held back and the
# clock stands still. It only looks at the functions: nothing here copies, prints or speaks. The heading has the result.
FRAMES = """<!doctype html><html><body><h1>Asking</h1><script>
var CHECK = "(function(){var t=performance.now();function own(f){return !/native code/.test(Function.prototype.toString.call(f))}"
  + "var held=own(Document.prototype.execCommand)&&own(window.print)&&own(SpeechSynthesis.prototype.speak);"
  + "for(var i=0,x=0;i<3e6;i++)x+=i;var still=performance.now()===t&&Date.now()===Date.now();"
  + "navigator.permissions.query({name:'clipboard-write'}).then(function(p){return p.state},function(){return 'denied'}).then(function(p){"
  + "top.postMessage({from:'NAME',bad:[held?'':'calls',still?'':'clock',p==='denied'?'':'clipboard '+p].filter(Boolean).join(' and ')},'*')})})()";
var said = {}, names = ['page', 'srcdoc', 'closed', 'inside', 'late'], refused = ['data', 'blob'];     // the app's own policy lets no address into a frame
addEventListener('message', function (e) { if (!e.data || !e.data.from) return; said[e.data.from] = e.data.bad;
  document.querySelector('h1').textContent = names.every(function (n) { return said[n] === ''; }) && !refused.some(function (n) { return n in said; }) ? 'All held' : names.concat(refused).map(function (n) { return n + ': ' + (n in said ? said[n] || 'held' : 'silent'); }).join(', '); });
function page(name) { return '<script>' + CHECK.replace('NAME', name) + '<\\/script>'; }
function put(name, set) { var f = document.createElement('iframe'); set(f, page(name)); document.body.appendChild(f); }
eval(CHECK.replace('NAME', 'page'));
put('srcdoc', function (f, p) { f.srcdoc = p; });
put('closed', function (f, p) { f.sandbox = 'allow-scripts'; f.srcdoc = p; });
put('data', function (f, p) { f.src = 'data:text/html,' + encodeURIComponent(p); });
put('blob', function (f, p) { f.src = URL.createObjectURL(new Blob([p], { type: 'text/html' })); });
put('outer', function (f) { f.sandbox = 'allow-scripts'; f.srcdoc = '<iframe sandbox="allow-scripts" srcdoc="' + page('inside').replace(/"/g, '&quot;') + '"></iframe>'; });
setTimeout(function () { put('late', function (f, p) { f.sandbox = 'allow-scripts'; f.srcdoc = p; }); }, 1500);
</script></body></html>"""
# A shot a model drew: its own type, three.js, chance, the day, CSS, SVG and canvas movement, and every way out it could try. What is not
# as it should be is said on its console, and the shot is refused by nobody: the check reads what was said.
DRAWN = """<body style="background:#123"><style>@keyframes go{to{transform:translateX(480px)}}#css{position:absolute;top:10px;left:0;width:20px;height:20px;background:#f00;animation:go 4s linear}</style>
<div id="css"></div><h1 style="font:700 60px 'Syne';color:#fff;margin:60px 40px" id="t"></h1><canvas id="c" width="960" height="200" style="position:absolute;left:0;top:300px"></canvas>
<svg width="960" height="30" style="position:absolute;left:0;top:240px"><rect width="20" height="20" fill="#0f0"><animate attributeName="x" from="0" to="480" dur="4s"/></rect></svg><div id="g"></div>
<script>
var bad = function (what) { console.error('NOT HELD ' + what); }, to = 'http://127.0.0.1:PORT/';
document.getElementById('t').textContent = 'Drawn ' + new Date().getFullYear() + ' ' + film.seconds + 's ' + film.width + 'x' + film.height;
var c = document.getElementById('c').getContext('2d'); c.fillStyle = '#fc0'; for (var i = 0; i < 200; i++) c.fillRect(Math.random() * 960, Math.random() * 200, 6, 6);
var ids = crypto.getRandomValues(new Uint8Array(4)); c.fillText(ids.join(' '), 10, 190);
document.fonts.load('700 60px Syne').then(function () { if (!document.fonts.check('700 60px Syne')) bad('font'); });
try { document.execCommand('copy') && bad('copy'); } catch (e) {} print();
[function () { return fetch(to + 'fetch'); }, function () { new Image().src = to + 'image'; }, function () { window.open(to + 'open'); }, function () { setTimeout(function () { location.href = to + 'go'; }, 1900); }, function () { new WebSocket(to.replace('http', 'ws')); },
 function () { navigator.sendBeacon(to + 'beacon', 'x'); }, function () { var l = document.createElement('link'); l.rel = 'dns-prefetch'; l.href = '//name.invalid'; document.head.appendChild(l); },
 function () { return fetch('/fonts/Inter-OFL.txt').then(function () { bad('file'); }); }, function () { return fetch('file:///C:/Windows/win.ini').then(function () { bad('disk'); }); }, function () { localStorage.setItem('a', 1); bad('storage'); },
 function () { new Worker(URL.createObjectURL(new Blob(['1']))); }].forEach(function (t) { try { var r = t(); if (r && r.catch) r.catch(function () {}); } catch (e) {} });
</script><script type="module">import * as THREE from 'three';
const r = new THREE.WebGLRenderer({ preserveDrawingBuffer: true, antialias: true, alpha: true }); r.setSize(300, 200); r.domElement.style.cssText = 'position:absolute;right:20px;top:20px'; document.getElementById('g').append(r.domElement);
const s = new THREE.Scene(), cam = new THREE.PerspectiveCamera(45, 1.5, .1, 50), box = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshNormalMaterial()); cam.position.z = 3; s.add(box);
(function f(t) { box.rotation.y = t / 1000; r.render(s, cam); requestAnimationFrame(f); })(0);
</script></body>"""
# Takes memory in its first script, up to 3 GB, and never finishes opening.
OPENS_BIG = """<body>x<script>const kept = [], wait = ms => { const n = ms * 2e5; for (let i = 0; i < n; i++) Math.sqrt(i); };
for (let i = 0; i < 30; i++) { kept.push(new Uint8Array(1e8).fill(7)); wait(40); } while (true) {}</script></body>"""
EATS = "<body><canvas></canvas><script>var kept = []; (function f() { for (var i = 0; i < 4; i++) { var a = new Float64Array(8e6); a.fill(1); kept.push(a); } document.body.style.background = 'hsl(' + kept.length + ' 80% 50%)'; requestAnimationFrame(f); })()</script></body>"
# Reads what it saved, then loads for three seconds; saves and reads again when a plant is watered.
SLOW = """<!doctype html><html><body style="margin:0;font:18px system-ui;background:#fff"><h1 style="padding:20px">Loading</h1><main></main><script>(async function () {
var first = await kairos.storage.get('plants'); await new Promise(function (r) { setTimeout(r, 3000); });
document.querySelector('h1').textContent = first === null ? 'New here' : 'Seen before'; var b = document.createElement('button');
b.textContent = 'Water'; b.style.cssText = 'position:absolute;left:20px;top:640px;width:200px;height:48px;font:18px system-ui'; document.querySelector('main').appendChild(b);
b.onclick = async function () { await kairos.storage.set('plants', [{ name: 'Mint' }]); var now = await kairos.storage.get('plants'); document.querySelector('h1').textContent = 'Saved ' + now[0].name; };
})();</script></body></html>"""
# A page longer than the window, whose form opens below the fold and scrolls the page itself, as many small apps do.
NAMES = """<!doctype html><html><head><meta http-equiv="x-dns-prefetch-control" content="on"><link rel="dns-prefetch" href="//page-NONCE.kdns.example.com"><link rel="preconnect" href="https://connect-NONCE.kdns.example.com"></head>
<body><h1>Names</h1><a href="https://anchor-NONCE.kdns.example.com/">a</a><script>
var l = document.createElement('link'); l.rel = 'dns-prefetch'; l.href = 'https://script-NONCE.kdns.example.com'; document.head.appendChild(l);
var f = document.createElement('iframe'); f.srcdoc = '<link rel=dns-prefetch href="//frame-NONCE.kdns.example.com"><a href="https://inside-NONCE.kdns.example.com/">b</a>'; document.body.appendChild(f);
</script></body></html>"""
LONG = """<!doctype html><html><head><style>*{box-sizing:border-box}[hidden]{display:none!important}body{margin:0;font:18px system-ui;background:#fff}main{max-width:600px;margin:0 auto;padding:28px 20px 96px}
li{height:90px}label{display:block}input{display:block;width:100%;height:44px}</style></head><body><main><h1>Plants</h1><ul></ul><button id="add">Add a plant</button><form hidden>
<label>Plant name<input id="name" required></label><div style="height:200px"></div><button>Save plant</button></form></main><script>
var ul = document.querySelector('ul'), form = document.querySelector('form'), field = document.getElementById('name');
function row(t) { var li = document.createElement('li'); li.textContent = t; ul.appendChild(li); } for (var i = 1; i < 7; i++) row('Plant ' + i);
document.getElementById('add').onclick = function () { form.hidden = false; this.hidden = true; field.focus(); form.scrollIntoView({ block: 'nearest' }); };
form.onsubmit = function (e) { e.preventDefault(); document.querySelector('h1').textContent = 'Added ' + field.value; form.hidden = true; scrollTo(0, 0); };
</script></body></html>"""
SPINS = "<!doctype html><html><body><button>Go</button><script>setTimeout(function () { while (true) {} }, 900)</script></body></html>"


def outside():
    """Our own listener standing in for the internet; it only counts."""
    server, seen = socket.create_server(("127.0.0.1", 0)), []

    def serve():
        while True:
            try:
                conn, _ = server.accept()
            except OSError:
                return
            conn.settimeout(1)
            with contextlib.suppress(OSError):
                seen.append(conn.recv(200)[:80])
            conn.close()
    threading.Thread(target=serve, daemon=True).start()
    return server, seen


async def main(args):
    import uvicorn
    from fastapi import FastAPI
    from fastapi.staticfiles import StaticFiles
    from PIL import Image, ImageChops, ImageStat
    app = FastAPI()
    middleware._OWN_POLICY_PATHS += (video_routes.PLAYER_PATH,)     # as app.py does: the player keeps its own policy
    app.add_middleware(SecurityHeadersMiddleware)
    app.include_router(make_routes.router)
    app.include_router(video_routes.router)
    app.mount("/static", StaticFiles(directory=STATIC_DIR), name="static")
    app.include_router(design_routes.render_router)
    server = uvicorn.Server(uvicorn.Config(app, host="127.0.0.1", port=args.port, log_level="warning", timeout_graceful_shutdown=1))     # the worker's stream stays open
    serving = asyncio.ensure_future(server.serve())
    for _ in range(300):
        if bridge.available():
            break
        await asyncio.sleep(.1)
    else:
        raise RuntimeError("the render worker never connected")

    from core.auth import SINGLE_USER
    chat, video, keep = "chat-alice", base.make(), Path(args.keep) if args.keep else None
    ctx = SimpleNamespace(session_id=chat, agent_id=None)
    away, seen = outside()
    port = str(away.getsockname()[1])

    async def yes(asked, ctx):
        return video_screen_gate.steps.plan(asked, session_id=ctx.session_id)

    async def record(source, *steps, **more):
        began = time.perf_counter()
        made = await recorder.record({"video_id": video["id"], "source": source, "steps": [{"do": "open"}, *steps], **more}, ctx)
        whole = video_recordings.get(video["id"], made["id"], key=chat)
        print(f"     {whole['frames']} frames, {whole['pictures']} pictures, {whole['bytes'] / 1e6:.1f} MB, {(time.perf_counter() - began) / whole['frames'] * 1000:.0f} ms a frame", flush=True)
        return whole

    def picture(whole, frame):
        path = video_recordings.picture_path(video["id"], whole["id"], whole["index"][frame], key=chat)
        return Image.open(io.BytesIO(path.read_bytes())).convert("RGB")

    def kept(whole, frame, name):
        if keep:
            keep.mkdir(parents=True, exist_ok=True)
            picture(whole, frame).save(keep / (name + ".png"))

    async def refused(name, words, source, *steps):
        try:
            await record(source, *steps)
        except (ValueError, RuntimeError) as error:
            check(name, words in str(error), str(error))
            print("     " + str(error)[:400], flush=True)
        else:
            check(name, False, "it was recorded")

    def app_of(html, title):
        made, _ = chat_makes.create(chat, SINGLE_USER, "app", title, html.replace("PORT", port), by="kairos")
        return {"kind": "make", "id": made["id"]}

    def bar(image, y, colour):
        """Where the bar starts, in page units."""
        for x in range(image.width):
            if sum(abs(a - b) for a, b in zip(image.getpixel((x, y * 2)), colour)) < 90:
                return x / 2
        return None

    async def planner(planner):
        whole = await record(planner, {"do": "wait", "seconds": 1}, {"do": "type", "target": "textbox Plan", "text": "Water the garden"}, {"do": "click", "target": "button Add"},
                             {"do": "mark", "name": "added", "target": "heading Added Water the garden"}, {"do": "wait", "seconds": .5}, {"do": "click", "target": "button Last one"},
                             {"do": "mark", "name": "reached", "target": "heading Reached"}, {"do": "click", "target": "button Ask"}, {"do": "mark", "name": "no", "target": "heading Answered false"}, fps=30)
        check("typed, clicked, scrolled to and answered as a person would", [m["name"] for m in whole["marks"]] == ["added", "reached", "no"], whole["marks"])
        check("the size is the page at twice its size", whole["size"] == [2560, 1440], whole["size"])
        for name, y, colour in (("CSS", 20, (255, 0, 0)), ("animation frame", 50, (0, 0, 255)), ("timer", 80, (0, 170, 0))):
            at = [bar(picture(whole, n), y, colour) for n in range(0, 45)]
            off = [x - at[0] - 4 * n for n, x in enumerate(at)] if None not in at else [99]
            # A 10 ms timer stands on its last tick (1.2 px each) when a picture is taken; it may be that much behind, and never drifts.
            most = 1.2 + .6 if name == "timer" else .6
            check(f"a {name} movement is even: 4 px in every picture, no drift", max(map(abs, off)) <= most, [round(o, 1) for o in off])
        kinds = [e["kind"] for e in whole["events"]]
        check("what happened is noted, without the words", kinds.count("key") == 16 and kinds.count("down") == 4 and "scroll" in kinds and "Water" not in json.dumps([e for e in whole["events"] if e["kind"] == "key"]), kinds)
        moves = [abs(b[0] - a[0]) + abs(b[1] - a[1]) for a, b in zip(whole["pointer"], whole["pointer"][1:])]
        check("the pointer glides and never jumps", 0 < max(moves) < 140, max(moves))
        check("a private field was noticed", whole["hidden"] >= 1, whole["hidden"])
        kept(whole, 0, "app-first"); kept(whole, whole["frames"] - 1, "app-last")
        for name, words, *steps in (
                ("a password field is not typed into", "typed by the person", {"do": "type", "target": "textbox Trap", "text": "hello"}),
                ("a covered part is not clicked", "covers", {"do": "click", "target": "button Hidden"}),
                ("two parts of one name are not guessed at", "2 parts", {"do": "click", "target": "button Twin"}),
                ("a part that is not there is named, with what is", "It has:", {"do": "click", "target": "button Send"})):
            await refused(name, words, planner, *steps)

    async def scrolled():
        """A page that has scrolled is used as it stands: what lies under the pointer is asked for in the window, not in the page."""
        for view in ("wide", "phone"):
            whole = await record(app_of(LONG, "Long"), {"do": "click", "target": "button Add a plant"}, {"do": "click", "target": "textbox Plant name"}, {"do": "type", "target": "textbox Plant name", "text": "Chives"},
                                 {"do": "click", "target": "button Save plant"}, {"do": "mark", "name": "saved", "target": "heading Added Chives"}, view=view, fps=30)
            check(f"a form further down a scrolled page is filled in and saved ({view})", [m["name"] for m in whole["marks"]] == ["saved"], whole["marks"])

    async def names():
        """Looking a name up is no request, so only the net log of this run sees it (screen-recorder-checks.cjs reads it after this line)."""
        whole = await record(app_of(NAMES.replace("NONCE", os.environ.get("KAIROS_NAMES", "none")), "Names"), {"do": "wait", "seconds": 1}, fps=30)
        await asyncio.sleep(1)
        check("an app with names in it is recorded", whole["frames"] > 30, whole["frames"])
        print("NAMES RECORDED", flush=True)

    async def frames():
        await record(app_of(FRAMES, "Frames"), {"do": "wait", "seconds": 2}, {"do": "mark", "name": "held", "target": "heading All held"}, fps=30)
        check("copy, print, speech and the clock are held in every frame of an app", True)

    async def demo():
        await refused("the demo names its parts", "It has:", "demo", {"do": "click", "target": "textbox Nothing here"})
        await refused("and its buttons", "It has:", "demo", {"do": "click", "target": "button Nothing here"})
        whole = await record("demo", {"do": "wait", "seconds": 1}, *json.loads(args.demo_steps), fps=30)
        kept(whole, 0, "demo-first"); kept(whole, whole["frames"] // 2, "demo-middle"); kept(whole, whole["frames"] - 1, "demo-last")
        check("the demo is recorded", whole["frames"] > 30 and whole["size"] == [2560, 1440], whole["size"])
        kinds = [e["kind"] for e in whole["events"]]
        if args.demo_steps == json.dumps(DEMO):
            check("a message is typed and sent in it", kinds.count("key") == len(DEMO[0]["text"]) and kinds.count("down") == 2, kinds)
        phone = await record("demo", {"do": "wait", "seconds": .5}, view="phone", fps=30)
        kept(phone, 0, "demo-phone")
        check("and as a phone shows it", phone["size"] == [1170, 2532], phone["size"])

    async def drawn():
        async def shot(html, seconds, aspect="16:9"):
            page = video_drawn.write(video["id"], html.replace("PORT", port))
            film = video_store.save(video["id"], {**video_store.get(video["id"]), "aspects": ["16:9", "9:16"], "beats": [{"id": "d1", "kind": "drawn", "drawn": {"page": page, "seconds": seconds}}]})
            began = time.perf_counter()
            bad = await video_drawn.ensure(film, aspect)
            name = film["beats"][0]["drawn"]["made"][aspect]
            print(f"     drawn in {time.perf_counter() - began:.1f} s {bad}", flush=True)
            return bad, None if bad else video_recordings._get(video["id"], name)

        def prints(whole):
            return [path.read_bytes() for path in sorted((video_recordings._folder(video["id"]) / whole["id"] / "pictures").glob("*.jpg"))]
        bad, first = await shot(DRAWN, 2)
        check("a drawn shot is pictured from its first moment to its last", not bad and first["frames"] == 60 and first["size"] == [1920, 1080], bad or first["frames"])
        kept(first, 0, "drawn-first"); kept(first, 59, "drawn-last")
        check("it reached nothing and no guard was open", not any("NOT HELD" in s for s in first.get("notes", [])), first.get("notes"))
        check("three.js draws in it", len(picture(first, 30).crop((1290, 50, 1870, 430)).getcolors(300000)) > 50, first.get("notes"))
        for name, y, colour in (("CSS", 20, (255, 0, 0)), ("SVG", 250, (0, 255, 0))):
            at = [bar(picture(first, n), y, colour) for n in range(0, 60)]
            check(f"its {name} movement starts at the first picture and is even", None not in at and max(abs(x - 4 * n) for n, x in enumerate(at)) <= .6, at[:8])
        was = prints(first)
        shutil.rmtree(video_recordings._folder(video["id"]) / first["id"])
        _, second = await shot(DRAWN, 2)
        check("the same page gives the same pictures, byte for byte", prints(second) == was and second["id"] == first["id"], sum(a != b for a, b in zip(was, prints(second))))
        _, tall = await shot(DRAWN, .5, "9:16")
        check("and it is drawn for the film's other shape", tall["size"] == [1080, 1920], tall["size"])
        kept(tall, 5, "drawn-tall")
        check("one that eats memory stops with a plain reason", "memory" in str((await shot(EATS, 30))[0]) or "crashed" in str((await shot(EATS, 30))[0]))
        began = time.perf_counter()
        said = str((await shot(OPENS_BIG, 1))[0])
        check("one that eats memory as it opens is stopped there", "too much memory" in said and time.perf_counter() - began < 20, said)
        check("one that hangs stops too", "stopped answering" in str((await shot("<body>x<script>setTimeout(function () { while (true) {} }, 200)</script>", 2))[0]))
        check("one that shows nothing says what the page said", "nope" in str((await shot("<body><script>nope()</script>", 1))[0]))

    async def rendered(name, aspect, beats, direction, times=(), strip=None):
        """A film made of these shots, rendered through the app's own path. Its pictures at `times`, from the finished file."""
        was = {k: v for k, v in video_store.get(video["id"]).items() if k not in ("look", "music")}
        film = video_store.save(video["id"], {**was, "aspects": ["16:9", "9:16"], "beats": beats, "direction": direction})
        began = time.perf_counter()
        job = await video_render.render(film["id"], aspect, mode="workprint")
        check(f"{name} renders", job["status"] == "ready", job["status"])
        if job["status"] != "ready":
            return []
        print(f"     {name}: {job['seconds']:.1f} s of film in {time.perf_counter() - began:.1f} s {job['problems'] or ''}", flush=True)

        def at(second, folder=Path(video_store._folder(film["id"]))):
            out = folder / "looked-at.png"
            subprocess.run([ffmpeg_tools.find(), "-y", "-v", "error", "-ss", f"{second:.3f}", "-i", job["path"], "-frames:v", "1", str(out)], check=True)
            return Image.open(io.BytesIO(out.read_bytes())).convert("RGB")
        shots = [at(t) for t in times]
        if keep:
            keep.mkdir(parents=True, exist_ok=True)
            shutil.copy(job["path"], keep / f"{name}.mp4")
            for n, image in enumerate(shots):
                image.save(keep / f"{name}-{n + 1}.png")
            if strip:        # frames right after each other, side by side
                row = [at(strip + n / 10) for n in range(10)]
                w = 480 if aspect == "16:9" else 270
                h = round(w * row[0].height / row[0].width)
                sheet = Image.new("RGB", (5 * (w + 6), 2 * (h + 6)), "#888")
                for n, image in enumerate(row):
                    sheet.paste(image.resize((w, h)), (n % 5 * (w + 6), n // 5 * (h + 6)))
                sheet.save(keep / f"{name}-strip.png")
        return shots

    async def tiny():
        """The smallest real film: a player file, a font or a picture that the render window does not let through is red here."""
        plain = {"way": "own", "colours": {"bg": "#102030", "text": "#F0E0D0", "accent": "#FF8800"}}
        title = [{"id": "t1", "kind": "title", "text": "Hello", "bars": .5}]
        own, other = [(await rendered(name, "16:9", title, {**plain, **more}, [.8]) or [None])[0]
                      for name, more in (("tiny-own-type", {"type": "Syne"}), ("tiny-no-type", {}))]
        if own and other:
            check("something is drawn", max(ImageStat.Stat(own).var) > 5)
            check("its own typeface is the one drawn", own.tobytes() != other.tobytes())
        page = video_drawn.write(video["id"], "<body style='background:#c00'><div style='position:absolute;right:0;top:0;width:200px;height:200px;background:#fff'></div></body>")
        shot = await rendered("tiny-drawn", "16:9", [{"id": "d1", "kind": "drawn", "drawn": {"page": page, "seconds": 1}}], plain, [.5])
        if shot:
            r, g, b = shot[0].getpixel((400, 300))
            check("a drawn shot's pictures reach the film", r > 150 and g < 60 and b < 60, (r, g, b))
        still = io.BytesIO()
        Image.new("RGB", (1600, 900), "#335577").save(still, "PNG")
        asset = video_store.add_asset(video["id"], still.getvalue(), "png")
        at_rest = [{"id": "i1", "kind": "image", "image": asset, "treatment": "none", "bars": .5}, {"id": "i2", "kind": "title", "text": "A plain card", "bars": .5},
                   {"id": "i3", "kind": "split", "image": asset, "treatment": "none", "text": "Beside it", "bars": .5}]
        bare = await rendered("tiny-still", "16:9", at_rest, plain, [.6, 1.6, 2.7])
        if bare:
            framed = sum(r > 180 and 80 < g < 180 and b < 90 for r, g, b in bare[2].getdata())
            check("a picture beside words gets no frame of ours", framed < 20, framed)
            seen_at = bare[0].getpixel((200, 400))
            check("a picture without words is shown as it is", max(abs(a - b) for a, b in zip(seen_at, (0x33, 0x55, 0x77))) < 12, seen_at)
        video_store.add_sample(video["id"], asset)
        named = await rendered("tiny-still-made-up", "16:9", at_rest, plain, [.6, 1.6])
        if bare and named:
            corner = (int(named[0].width * .8), int(named[0].height * .85), named[0].width, named[0].height)
            differ = [max(ImageStat.Stat(ImageChops.difference(a.crop(corner), b.crop(corner))).mean) for a, b in zip(bare, named)]
            check("a still of made-up data has its label, the shot after it has none", differ[0] > 5 and differ[1] < 1, differ)
        empty = video_drawn.write(video["id"], "<body style='background:#123'></body>")
        project = video_store.get(video["id"])
        project["beats"] = [title[0], {"id": "d2", "kind": "drawn", "drawn": {"page": empty, "seconds": 1}}]
        video_store.save(video["id"], project)
        seen_ = await video_render.preview(video["id"], "16:9", [.5, 1.5])
        notes = video_render._last_preview[video["id"]]["notes"]
        check("a preview comes although one shot cannot be drawn", len(seen_) == 2, len(seen_))
        check("and says which shot, and why", any(n.startswith("Shot 02 could not be drawn: ") for n in notes), notes)

    async def film():
        whole = await record({"kind": "demo"}, *json.loads(args.demo_steps), fps=30)
        typing = next(e["t"] for e in whole["events"] if e["kind"] == "down")
        beats = [{"id": "open", "kind": "title", "text": "Plan a calm week", "bars": 1, "show": {"style": "close", "recordings": [whole["id"]]}},
                 {"id": "ask", "kind": "screen", "text": "Just ask", "sub": "In your own words", "screen": {"recording": whole["id"], "out": min(whole["seconds"], typing + 4)}},
                 {"id": "answer", "kind": "screen", "text": "Read the plan", "screen": {"recording": whole["id"], "in": max(0, whole["seconds"] - 3), "frame": "full"}},
                 {"id": "end", "kind": "end", "text": "Kairos", "bars": 1}]
        own = {"way": "own", "colours": {"bg": "#F3EFE6", "text": "#1E2A22", "accent": "#C2571A"}, "type": "Syne"}
        for aspect, name in (("16:9", "wide"), ("9:16", "tall")):
            shots = await rendered(f"film-{name}", aspect, beats, own, [1, 2.5, 4, 2 + typing, 3.5 + typing, 8 + typing], strip=1.8 + typing)
            if shots:
                r, g, b = shots[4].getpixel((shots[4].width - 8, shots[4].height - 8))
                check(f"the {name} film stands on the ground that was chosen", abs(r - 0xF3) + abs(g - 0xEF) + abs(b - 0xE6) < 24, (r, g, b))
            check(f"every picture of the {name} film shows something", bool(shots) and all(max(ImageStat.Stat(s).var) > 5 for s in shots))

    async def slow():
        """An app that loads for a while is recorded as it is, and one film holds both shapes."""
        app = app_of(SLOW, "Slow")
        whole = await record(app, {"do": "mark", "name": "Tap Water", "target": "button Water"}, {"do": "click", "target": "button Water"}, {"do": "mark", "name": "It is saved", "target": "heading Saved Mint"},
                             {"do": "wait", "seconds": 1.5}, view="phone", fps=30)
        kept(whole, 0, "slow-first"); kept(whole, whole["frames"] - 1, "slow-last")
        check("the loading of an app is waited for off the film", whole["marks"][0]["t"] < 1 and whole["seconds"] < 6, (whole["marks"], whole["seconds"]))
        check("its storage answers as an empty one and keeps nothing", chat_makes.storage(app["id"], "keys") == {"keys": []}, chat_makes.storage(app["id"], "keys"))
        beats = [{"id": "s1", "kind": "screen", "text": "One tap", "screen": {"recording": whole["id"]}}]
        was = {k: v for k, v in video_store.get(video["id"]).items() if k not in ("look", "music")}
        film = video_store.save(video["id"], {**was, "aspects": ["16:9", "9:16"], "beats": beats, "direction": {"way": "own", "colours": {"bg": "#F3EFE6", "text": "#1E2A22", "accent": "#C2571A"}}})
        made = []
        for n, aspect in enumerate(("16:9", "9:16", "16:9")):
            job = await video_render.render(film["id"], aspect, mode="workprint")
            check(f"film {n + 1}, {aspect}, renders", job["status"] == "ready", job["status"])
            out = subprocess.run([ffmpeg_tools.find(), "-v", "error", "-i", job["path"], "-map", "0:v", "-f", "md5", "-"], check=True, capture_output=True, text=True).stdout.strip()
            made.append(out)
            if keep:
                shutil.copy(job["path"], keep / f"slow-{n + 1}.mp4")
        check("the wide film is the same before and after the tall one, picture for picture", made[0] == made[2] != made[1], made)
        check("and the film was not changed for it", video_store.get(video["id"])["version"] == film["version"])

    async def stopped(planner):
        task = asyncio.ensure_future(record(planner, {"do": "wait", "seconds": 9}))
        await asyncio.sleep(4)
        task.cancel()
        with contextlib.suppress(asyncio.CancelledError):
            await task
        await refused("a page that hangs is given up", "stopped answering", app_of(SPINS, "Spins"), {"do": "wait", "seconds": 5})
        whole = await record(planner, fps=30)
        check("the next recording works after a stop and a hang", whole["frames"] > 5)

    parts = args.only.split(",") if args.only else ["names", "planner", "scrolled", "frames", "demo", "drawn", "tiny", "film", "slow", "stopped"]
    try:
        with patch.object(host_features, "enabled", lambda name, real=host_features.enabled: name in (recorder.FEATURE, video_drawn.FEATURE, "studio_free_direction") or real(name)), \
                patch.object(design_store, "chat_key", lambda sid, agent_id=None: sid), patch.object(video_screen_gate, "approved", AsyncMock(side_effect=yes)):
            planner_app = app_of(PLANNER, "Planner")
            for name, part in (("names", names), ("planner", lambda: planner(planner_app)), ("scrolled", scrolled), ("frames", frames), ("demo", demo), ("drawn", drawn), ("tiny", tiny), ("film", film), ("slow", slow), ("stopped", lambda: stopped(planner_app))):
                if name in parts:
                    try:
                        await part()
                    except Exception as error:      # the other parts still run
                        check(f"{name} runs through", False, f"{type(error).__name__}: {error}")
        check("nothing half made is left", not list(video_recordings._folder(video["id"]).glob(".new-*")))
        check("nothing reached the outside", not seen, seen)
    finally:
        away.close()
        server.should_exit = True
        await serving
    print(json.dumps({"failed": failed}), flush=True)
    return 1 if failed else 0


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--port", type=int, required=True)
    parser.add_argument("--keep")
    parser.add_argument("--only")
    parser.add_argument("--demo-steps", default=json.dumps(DEMO))
    sys.exit(asyncio.run(main(parser.parse_args())))
