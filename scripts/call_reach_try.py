"""The real app on a throwaway data folder, with a made-up talking model for calls with Kip and in a chat, for scripts/call-reach-checks.cjs:
what the person says is answered with a fixed step, or with work whose answer a made-up model server gives. No model, no sound, no network. Run: .venv\\Scripts\\python.exe -B -X utf8 scripts\\call_reach_try.py <port> [empty folder]"""
import asyncio
import json
import os
import sys
import tempfile
import threading
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(ROOT), str(ROOT / "scripts")]
DATA = sys.argv[2] if len(sys.argv) > 2 else tempfile.mkdtemp(prefix="kairos-call-reach-")      # whoever gives the folder takes it away
os.environ.update(JARVIS_DATA_DIR=DATA, JARVIS_VAULT_DIR=str(Path(DATA, "vault")), KAIROS_FIRST_CHOICE="0", AUTH_ENABLED="false")
Path(DATA, "vault").mkdir()

import socket  # noqa: E402

_connect, _lookup = socket.socket.connect, socket.getaddrinfo


def _here(host) -> bool:
    return str(host or "").strip("[]").lower() in ("", "none", "localhost", "127.0.0.1", "::1", "0.0.0.0")


def _only_here(self, address):
    if isinstance(address, tuple) and not _here(address[0]):
        raise OSError(f"this made-up Kairos reaches no other computer: {address[0]}")
    return _connect(self, address)


def _look_here(host, *args, **kwargs):
    if not _here(host.decode() if isinstance(host, bytes) else host):
        raise socket.gaierror(f"this made-up Kairos reaches no other computer: {host}")
    return _lookup(host, *args, **kwargs)


socket.socket.connect, socket.getaddrinfo = _only_here, _look_here

import no_real_models  # noqa: E402,F401  (a real Claude or Codex is refused)
import uvicorn  # noqa: E402
import app as kairos  # noqa: E402
from core import model_endpoints, settings, speech, tool_registry  # noqa: E402
from core.session_manager import session_manager  # noqa: E402
from core.voice_dialogue import WORK_MARKER  # noqa: E402
from services import agent_calls, call_reach, front_desk  # noqa: E402

STEPS = {"light mode": ("change_setting", {"setting": "look.mode", "value": "default"}), "dark mode": ("change_setting", {"setting": "look.mode", "value": "night"}),
         "calendar": ("open_page", {"page": "calendar"}), "settings": ("open_page", {"page": "setting", "item": "notifications"}),
         "captions": ("find_settings", {"query": "captions"})}
WORK = {"title": "Make the garden list", "request": "Make a list for the garden."}
ANSWER = "Tomatoes go in the first bed, beans in the second."


class Talker:
    """Takes the step that fits what was said, then says the step's result as it is."""
    kind, endpoint_id, model, local = "local", "made-up", "made-up", True

    async def prepare(self): pass
    async def close(self): pass

    async def stream(self, messages, max_tokens=320, oneshot=False, prompt=None):
        last = next(m["content"] for m in reversed(messages) if m["role"] == "user")
        if last.startswith("[Result"):
            if any(call_reach.TAG in m["content"] and "find_settings" in m["content"] for m in messages[-2:]):
                yield "The captions are "
                yield "switched on."
                return
            yield last.split("\n", 1)[1][:300]
            return
        if "garden list" in last:
            yield "On it. " + WORK_MARKER + json.dumps(WORK) + WORK_MARKER.replace("<", "</")
            return
        step = next((step for words, step in STEPS.items() if words in last.lower()), None)
        yield call_reach.TAG + json.dumps({"tool": step[0], "args": step[1]}) + call_reach.END if step else "Hello."


_call = tool_registry.call


async def _slower(name, *args, **kwargs):
    if name == "find_settings":
        await asyncio.sleep(2.2)        # a step slow enough for the line that says so
    return await _call(name, *args, **kwargs)


tool_registry.call, call_reach.SAY_AFTER = _slower, 1.5
settings.update_settings(onboarding_complete=True)
agent_calls._conversation = lambda call: Talker()
agent_calls.schedule_summary = lambda call: None
# A call downloads its speech model when there is none: here one counts as present, and none can be fetched.
_models = speech.list_models
speech.list_models = lambda: [{**entry, "downloaded": True} for entry in _models()]
speech.installed_model = lambda: speech.DEFAULT_MODEL


@kairos.app.get("/api/made-up/call")
async def ids():
    kip = front_desk.ensure()
    known = next(iter(model_endpoints.list_endpoints()), None) or model_endpoints.create_endpoint("Made up", base_url="http://127.0.0.1:9/v1", model="made-up", kind="local")
    return {"agent_id": kip["id"], "parent_id": front_desk.main_thread_id(), "endpoint_id": known["id"], "model": "made-up"}


@kairos.app.post("/api/made-up/chat")
async def chat():
    server = model_endpoints.create_endpoint("Made up chat", base_url=f"http://127.0.0.1:{int(sys.argv[1])}/made-up/v1", model="made-up-chat", kind="api")
    session = session_manager.create_session("Garden")
    session_manager.set_model_endpoint(session["id"], server["id"], "made-up-chat")
    session_manager.append_message(session["id"], "user", "Hello")
    session_manager.append_message(session["id"], "assistant", "Hello. What shall we plant?")
    return {"id": session["id"]}


@kairos.app.get("/api/made-up/saved/{sid}")
async def saved(sid: str):
    return (session_manager.get_session(sid) or {}).get("messages") or []


@kairos.app.post("/made-up/v1/chat/completions")
async def completion():
    await asyncio.sleep(2.5)            # long enough to see what the call says while it works
    return {"choices": [{"message": {"role": "assistant", "content": ANSWER}, "finish_reason": "stop"}], "usage": {"prompt_tokens": 10, "completion_tokens": 9}}


@kairos.app.post("/api/speech/prepare")
async def speech_ready():
    return {"engine": "cpu", "prepare_ms": 1}      # no speech model is loaded: what is said is typed


# Before the app's own routes, the last of which answers any other address with the page.
for _ in range(5):
    kairos.app.router.routes.insert(0, kairos.app.router.routes.pop())

if __name__ == "__main__":
    server = uvicorn.Server(uvicorn.Config(kairos.app, host="127.0.0.1", port=int(sys.argv[1]), log_level="warning", timeout_graceful_shutdown=2))
    threading.Thread(target=lambda: (sys.stdin.read(), setattr(server, "should_exit", True)), daemon=True).start()   # the check closes this to end it
    server.run()
