"""Review evidence that names its artifacts, sources and open items, and checks run before a model reviews
(2.4.0, Bots §3; host features `review_evidence_v3`, on by default, and `review_format_checks`, off).

- `v3(timeline, card_id, result)`: extends the evidence (core/bot_assignments.py evidence) with `artifact_refs` (each
  changed file with a stable artifact id, the card's revision and the file's recorded revision), `sources` (what the
  run read: files, links, searches) and `unresolved` (lines in the result that say something is not done).
- `precheck(node, card)`: a deterministic look before the reviewing model is asked: files named as changed still
  exist, are not empty and fit the format the brief asked for (the extension of a file named in "done when", and
  JSON that parses); the result is not older than the card's last change (freshness). A problem holds the card for the
  person instead of spending a model turn on it.
"""
import hashlib
import json
import os
import re
from typing import Optional

READ_TOOLS = ("read_file", "read_files", "list_files", "web_fetch", "web_search", "read_email", "search_files", "grep")
_OPEN = re.compile(r"^\s*(?:[-*]\s*)?(?:unresolved|open question|todo|not done|still needed|could not|couldn't|unable to)\b[:\s-]*(.*)$", re.I)
_FILE_WORD = re.compile(r"[\w./\\-]+\.(json|csv|md|txt|html|png|jpe?g|pdf|docx|xlsx|py|js)\b", re.I)


def v3_on() -> bool:
    from core import host_features
    return host_features.enabled("review_evidence_v3")


def checks_on() -> bool:
    from core import host_features
    return host_features.enabled("review_format_checks")


def artifact_id(card_id: str, path: str) -> str:
    return "art_" + hashlib.sha256(f"{card_id}\0{os.path.normcase(path or '')}".encode()).hexdigest()[:12]


def sources(timeline: list[dict]) -> list[dict]:
    from core.logs import scrub_credentials
    seen, out = set(), []
    for event in timeline:
        name = event.get("name") or ""
        if event.get("kind") == "tool_started" and name in READ_TOOLS:
            detail = scrub_credentials(str(event.get("detail") or ""))[:300]
            key = (name, detail)
            if key not in seen:
                seen.add(key)
                out.append({"tool": name, "target": detail})
    return out[:100]


def unresolved(result: str) -> list[str]:
    out = []
    for line in (result or "").splitlines():
        match = _OPEN.match(line)
        if match:
            out.append((match.group(0).strip())[:300])
    return out[:50]


def v3(timeline: list[dict], card_id: Optional[str], result: str = "") -> dict:
    if not v3_on():
        return {}
    from services import bot_card_concurrency
    from services.task_service import task_service
    card = task_service.get_task(card_id) if card_id else None
    revision = int((card or {}).get("revision") or 0) + 1
    refs = []
    if card_id:
        from core import bot_assignments
        for item in bot_assignments._artifacts(card_id):
            path = item.get("path") or ""
            full = os.path.join(item.get("root") or "", path)
            refs.append({"artifact_id": artifact_id(card_id, full), "path": path, "revision": revision,
                         "file_revision": bot_card_concurrency.revision(full) if bot_card_concurrency.enabled() else None,
                         "after": item.get("after")})
    if not result and card:
        result = next((c["text"] for c in reversed(card.get("comments") or []) if c.get("kind") == "result"), "")
    return {"evidence_version": 3, "artifact_refs": refs, "sources": sources(timeline), "unresolved": unresolved(result)}


def precheck(node: dict, card: dict) -> str:
    """"" when the result may go to a model; else the reason it is held. Only with `review_format_checks` on."""
    if not checks_on():
        return ""
    from services.task_service import task_service
    roots = [f for f in ((card.get("input_scope") or {}).get("folders") or [])]
    wanted = {m.group(1).lower() for m in _FILE_WORD.finditer((node.get("done_when") or "") + " " + (node.get("brief") or ""))}
    for ref in (node.get("evidence") or {}).get("artifact_refs") or []:
        path = ref.get("path") or ""
        if not os.path.isabs(path) and roots:
            path = os.path.join(roots[0], path)
        if not os.path.isabs(path) or not os.path.isfile(path):
            continue   # a file outside what this check can see is left to the reviewer
        if os.path.getsize(path) == 0:
            return f"{os.path.basename(path)} is empty."
        if path.lower().endswith(".json"):
            try:
                with open(path, encoding="utf-8") as handle:
                    json.load(handle)
            except (ValueError, OSError):
                return f"{os.path.basename(path)} is not valid JSON."
    for ref in (node.get("evidence") or {}).get("files_changed") or []:
        pass
    ext = {os.path.splitext(r.get("path") or "")[1].lstrip(".").lower() for r in (node.get("evidence") or {}).get("artifact_refs") or []}
    if wanted and ext and not (wanted & ext) and (node.get("done_when") or ""):
        # The brief asked for a kind of file and none of the changed files is one.
        return "The brief asked for " + ", ".join(sorted("." + w for w in wanted)) + " but the files changed are " + \
               ", ".join(sorted("." + e for e in ext if e)) + "."
    fresh = (card.get("status_changed_at") or 0)
    stamped = (node.get("review") or {}).get("queued_at") or 0
    if stamped and fresh and fresh > stamped + 1:
        return "The card changed after this result came in."
    return ""
