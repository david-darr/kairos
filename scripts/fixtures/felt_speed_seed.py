"""Made-up data for scripts/bench_felt_speed.cjs: long chats, bots with threads, Kip, makes, designs and videos,
written straight through the stores (no model, no network), so a run starts in seconds.

    JARVIS_DATA_DIR=<empty folder> python scripts/fixtures/felt_speed_seed.py <fake model port>

Prints one JSON line with the ids the bench opens."""
import json
import os
import sys
from pathlib import Path

ROOT = Path(os.environ.get("FELT_ROOT") or Path(__file__).resolve().parents[2])
sys.path.insert(0, str(ROOT))
os.environ.setdefault("AUTH_ENABLED", "false")

import app  # noqa: E402,F401  (the app's own set-up of the data folder)
from core import chat_makes, custom_tabs, design_store, model_endpoints, settings, video_store  # noqa: E402
from core.host_features import FEATURES  # noqa: E402
from core.session_manager import session_manager as sm  # noqa: E402
from services import bot_threads, front_desk  # noqa: E402
from services.agent_service import agent_service  # noqa: E402

port = int(sys.argv[1])
features = sys.argv[2] if len(sys.argv) > 2 else "on"
settings.update_settings(host_features={name: True for name in FEATURES} if features == "on" else {}, onboarding_complete=True)
custom_tabs.set_template_enabled("studio", True)
endpoint = model_endpoints.create_endpoint("Bench model", base_url=f"http://127.0.0.1:{port}/v1", model="bench-1", kind="api")

REPLY = """Here is what I found for item {i}.

```python
def step_{i}(rows):
    total = sum(row["amount"] for row in rows)
    return {{"total": total, "count": len(rows)}}
```

| Part | State | Note |
|---|---|---|
| Plan | Done | Ready since Monday |
| Draft | In review | Two comments left |

- **First**, the numbers match the sheet.
- Then `step_{i}` runs once for each region.
- Last, a summary goes to the team.

""" + "The longer explanation covers what changed, why it changed and what is left to check before the next step. " * 4


def fill(sid, turns, name):
    for i in range(turns):
        sm.append_message(sid, "user", f"{name} question {i}: how does part {i} look, and what is left to do?")
        sm.append_message(sid, "assistant", REPLY.format(i=i))


owner = front_desk.account_owner()
chats = []
for name, turns in (("Alpha plan", 60), ("Beta plan", 60), ("Gamma notes", 8)) + tuple((f"Older chat {n}", 2) for n in range(25)):
    session = sm.create_session(name, owner_user=owner)
    sm.set_model_endpoint(session["id"], endpoint["id"])
    fill(session["id"], turns, name)
    chats.append(session["id"])

bots = []
for n, name in enumerate(("Ada", "Bram", "Cleo", "Dov", "Esme", "Finn", "Gwen", "Hugo")):
    bot = agent_service.create(name, role=f"Looks after area {n}", instructions="Answer in plain words. Check each number twice.", endpoint_id=endpoint["id"])
    thread = bot_threads.create_thread(agent_service.get(bot["id"]), owner, title="Main")
    sid = (thread.get("session") or thread).get("id") or (thread.get("session") or thread).get("session_id")
    fill(sid, 40 if n < 2 else 4, name)
    bots.append({"id": bot["id"], "session": sid})
    if n % 2 == 0:
        agent_service.add_item(bot["id"], "question", f"Question from {name}", "Which one?")

kip = front_desk.ensure()
kip_thread = front_desk.main_thread_id()
agent_service.update(kip["id"], endpoint_id=endpoint["id"])
sm.set_model_endpoint(kip_thread, endpoint["id"])
fill(kip_thread, 30, "Kip")

makes = []
page = "<!doctype html><html><head><style>body{font-family:sans-serif}</style></head><body><h1>Board %d</h1>" + "<p>Row</p>" * 60 + "</body></html>"
for n in range(12):
    data, _ = chat_makes.create(chats[n % 2], owner, "app", f"Bench app {n}", page % n, by="Bench model")
    makes.append(data["id"])
designs = []
for n in range(6):
    data, _ = design_store.create(f"Bench design {n}", owner=owner, chat_key_=chats[n % 2], by="You",
                                  boards=[{"title": f"Screen {b}", "format": "app", "size": "phone", "orientation": "portrait",
                                           "html": f'<main style="padding: 24px"><h1>Screen {b}</h1>' + "<p>One line of text</p>" * 12 + "</main>"} for b in range(4)])
    designs.append(data["id"])
videos = []
for n in range(6):
    data = video_store.create(f"Bench video {n}", look="sport", bpm=120, fps=30, aspects=["16:9"], owner=owner, chat_key_=chats[n % 2],
                              beats=[{"id": f"b{b}", "kind": "title", "bars": 1, "text": f"Beat {b}"} for b in range(8)],
                              music={"mood": "energetic", "volume": .7})
    videos.append((data[0] if isinstance(data, tuple) else data)["id"])
print("SEED " + json.dumps({"endpoint": endpoint["id"], "chats": chats, "bots": bots, "kip": kip["id"], "kipThread": kip_thread,
                            "makes": makes, "designs": designs, "videos": videos}), flush=True)
os._exit(0)
