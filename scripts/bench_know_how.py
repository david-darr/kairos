"""Offline token bench for shared know-how: bytes added to a turn (matching and not) and what learning costs a task.

No model is called: the learner's prompt is measured and its answer is a fixed draft. Token figures are an estimate
of 4 characters a token; a live run is needed to know what a real model uses, whether task quality improves and
whether the steps it saves are real.

    .venv\\Scripts\\python.exe -B -X utf8 scripts\\bench_know_how.py
"""
import asyncio
import json
import os
import sys
import tempfile
from pathlib import Path
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
_DATA = tempfile.TemporaryDirectory(prefix="bench-know-how-", ignore_cleanup_errors=True)
os.environ["JARVIS_DATA_DIR"] = _DATA.name

from core import host_features, tool_registry  # noqa: E402
from services import know_how, know_how_learner as learner, know_how_lookup  # noqa: E402

OWNER = "bench"
ON = {"know_how": True, "know_how_lookup": True, "know_how_learner": True}
TOPICS = ["publish the monthly newsletter", "reconcile the petty cash sheet", "back up the photo library",
          "prepare the staff rota for next week", "update the price list on the website", "file the quarterly tax return",
          "clean the shared download folder", "summarise the sales export", "renew the domain names",
          "send the overdue invoice reminders"]


def tokens(chars: int) -> int:
    return round(chars / 4)


def main() -> None:
    with patch.object(host_features, "_overrides", return_value=dict(ON)):
        for index, topic in enumerate(TOPICS):
            know_how.add(OWNER, {"title": topic.title(), "when_to_use": f"When asked to {topic} for the team",
                                 "steps": [f"Open the folder for this job number {index}", "Check last month's copy",
                                           "Make the change and save", "Tell the team it is done"],
                                 "tools": ["read_file", "write_repo_file"], "gotchas": ["Keep the old copy"]}, merge=False)
        matching = [f"can you {t} for the team" for t in TOPICS]
        unrelated = ["what is the weather like", "tell me a joke about cats", "how far is the moon",
                     "thanks, that is all for now", "who wrote Hamlet"]
        added = [len(know_how_lookup.block(OWNER, m)) for m in matching]
        none = [len(know_how_lookup.block(OWNER, m)) for m in unrelated]
        spec = tool_registry._REGISTRY["read_know_how"]
        tool_chars = len(json.dumps({"name": spec.name, "description": spec.description, "parameters": spec.schema}))

        steps = []
        for name in ("read_file", "write_repo_file", "run_shell", "run_shell", "read_file"):
            steps.append({"kind": "tool_started", "name": name, "detail": json.dumps({"path": "reports/week.md"})})
            steps.append({"kind": "tool_finished", "name": name, "ok": True, "detail": "x" * 4000})
        prompts, answers = [], []

        def fake(prompt, system):
            prompts.append(len(prompt) + len(system))
            answer = json.dumps({"cards": [{"item": n + 1, "title": f"Job {len(prompts)} {n}", "when_to_use": f"job {len(prompts)} {n}",
                                            "steps": ["Open", "Edit", "Save"]} for n in range(prompt.count("Item "))]})
            answers.append(len(answer))
            return answer

        learner.set_generate(fake)
        for i in range(9):
            learner.observe(OWNER, kind="chat", ref=f"s{i}", name="Chat", session_id=f"s{i}", timeline=steps, status="done",
                            tainted=False, request=f"rebuild the weekly report number{i} topic{i} folder{i}", reply="Done. " * 100)
        learner.observe(OWNER, kind="chat", ref="t", name="Chat", session_id="t", timeline=steps[:2], status="done",
                        tainted=False, request="read one file please now", reply="ok")
        asyncio.run(learner.flush())
        learner.set_generate(None)

    out = {
        "cards in the store": len(TOPICS),
        "added to a matching turn (chars / ~tokens)": [max(added), tokens(max(added))],
        "added to a matching turn, average": [round(sum(added) / len(added)), tokens(sum(added) / len(added))],
        "matching requests that got a card": sum(1 for a in added if a),
        "added to an unrelated turn": sum(none),
        "added with the features off": 0,
        "read_know_how schema, sent with the tool list while lookup is on": [tool_chars, tokens(tool_chars)],
        "tasks observed / model calls": [10, len(prompts)],
        "learning input per task (chars / ~tokens)": [round(sum(prompts) / 9), tokens(sum(prompts) / 9)],
        "learning output per task, the fake draft size only (chars / ~tokens)": [round(sum(answers) / 9), tokens(sum(answers) / 9)],
    }
    for key, value in out.items():
        print(f"{key}: {value}")
    print("Not measured: whether cards improve task quality, and what they save. That needs a live run.")


if __name__ == "__main__":
    main()
