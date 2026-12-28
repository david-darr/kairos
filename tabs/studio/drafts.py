"""Studio creation drafts and their start receipts (2.4.0, Studio change set C, host feature studio_drafts).

A draft is what the person is writing before a project exists: the idea, the style choice, the output targets and the
model connection. It lives in this account's Studio tab data (never synced to another account), with a revision: a
save that names an older revision is refused, so two windows cannot overwrite each other.

Starting a draft materializes it once. The client sends its own request id; the same id with the same draft returns
the same receipt (a lost response never makes a second video), the same id with a different draft is a conflict. The
model connection is resolved on the server at start and a pick that cannot plan is refused with its reason, never
swapped. The receipt links the project and its Studio chat, where the brief is planned.
"""
import hashlib
import re
import json
import threading
import time

FILE = "drafts.json"
KEEP = 50
LOCK = threading.Lock()
FIELDS = ("idea", "style", "targets", "binding", "locks")
ASPECTS = ("16:9", "9:16", "1:1")


class Conflict(Exception):
    def __init__(self, message, current=None):
        super().__init__(message)
        self.current = current


def _all(api) -> dict:
    data = api.read_json(FILE, {})
    return data if isinstance(data, dict) else {}


def _mine(data, user, draft_id):
    draft = data.get(draft_id)
    if draft is None or draft.get("owner") != user:
        raise LookupError("No such draft.")
    return draft


def public(draft) -> dict:
    return {**{k: draft.get(k) for k in ("id", "revision", *FIELDS, "video_id", "session_id", "updated_at")}, "style": _style(draft),
            "references": _labelled(draft.get("references") or [])}


def _labelled(references) -> list:
    """With Studio's references on (studio_references), a link is marked context_only on every read: the server keeps it as
    typed and never fetches it, so the page can say so. Not stored: it is derived here."""
    from core import tab_api
    if not tab_api.feature_enabled("studio_references"):
        return references
    return [{**r, "context_only": True} if r.get("kind") == "link" else r for r in references]


def _own() -> bool:
    from core import tab_api
    return tab_api.feature_enabled("studio_free_direction")


def _style(draft):
    """The draft's style choice as it counts now: a kept "free" is no choice while its feature is off."""
    style = draft.get("style")
    return {"kind": "auto"} if (style or {}).get("kind") == "free" and not _own() else style


def clean(body: dict) -> dict:
    idea = " ".join(str(body.get("idea") or "").split())[:4000]
    style = body.get("style") or {"kind": "auto"}
    if not isinstance(style, dict) or style.get("kind") not in ("auto", "builtin", "saved", "reference") and not (style.get("kind") == "free" and _own()):
        raise ValueError("style: auto, builtin, saved or reference")
    style = {k: (str(style[k])[:120] if k in ("pack_id", "report_id") else style[k])
             for k in ("kind", "pack_id", "version", "report_id") if k in style}
    if (body.get("style") or {}).get("take") is not None:
        style["take"] = clean_take(body["style"]["take"])
    targets = body.get("targets") or [{"aspect": "16:9"}]
    if not isinstance(targets, list) or not 1 <= len(targets) <= 3 or any(
            not isinstance(t, dict) or t.get("aspect") not in ASPECTS for t in targets):
        raise ValueError("targets: one to three of 16:9, 9:16 and 1:1")
    if any("seconds" in t and (isinstance(t["seconds"], bool) or not isinstance(t["seconds"], (int, float)) or not 3 <= t["seconds"] <= 600)
           for t in targets):
        raise ValueError("targets: a length from 3 to 600 seconds")
    binding = body.get("binding")
    if binding is not None and (not isinstance(binding, dict) or not isinstance(binding.get("endpoint_id"), str)):
        raise ValueError("binding: a model connection id")
    locks = [str(x)[:200] for x in (body.get("locks") or [])][:12]
    effort = (binding or {}).get("effort")
    if effort is not None and (not isinstance(effort, str) or not re.fullmatch(r"[a-z]{2,16}", effort)):
        raise ValueError("binding: effort is a level name such as low, medium or high")
    model = (binding or {}).get("model")
    if model is not None and (not isinstance(model, str) or not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._:/@\[\]-]{0,119}", model)):
        raise ValueError("binding: model is a model id from the connection's list")
    references = clean_references(body.get("references"))
    return {"idea": idea, "style": style, "targets": [{"aspect": t["aspect"], **({"seconds": t["seconds"]} if "seconds" in t else {})} for t in targets],
            # The connection, and the model within it when one is chosen (the model card, as Home's); otherwise its chat
            # uses that connection's own model. The thinking effort and the model are kept only when chosen, so a draft
            # saved before them reads the same.
            "binding": ({"endpoint_id": binding["endpoint_id"][:120], **({"model": model} if model else {}),
                         **({"effort": effort} if effort else {})} if binding else None),
            "locks": locks, **({"references": references} if references else {})}


def clean_take(value) -> dict:
    """"What to take" from a reference video: each trait on or off (core/style_traits.py names them)."""
    if not isinstance(value, dict) or len(value) > 12 or any(
            not re.fullmatch(r"[a-z]{2,16}", str(k)) or not isinstance(v, bool) for k, v in value.items()):
        raise ValueError("take: each trait of the reference true or false")
    return dict(value)


REFERENCE_CAP = 3
ATTACHMENT_ID = re.compile(r"^[0-9a-f]{12}$")


def clean_references(raw) -> list:
    """Up to three of the person's own references (2.4.0, Studio's Reference knob): a web link they pasted, or a file they
    uploaded through /api/chat/attachments. Links are kept as typed, never fetched here."""
    if raw is None:
        return []
    if not isinstance(raw, list) or len(raw) > REFERENCE_CAP:
        raise ValueError(f"references: up to {REFERENCE_CAP} for one video")
    out = []
    for item in raw:
        kind = item.get("kind") if isinstance(item, dict) else None
        if kind == "link":
            url = str(item.get("url") or "").strip()
            if len(url) > 500 or not re.fullmatch(r"https?://[^\s<>\"']+", url):
                raise ValueError("references: a link starts with http:// or https://")
            out.append({"kind": "link", "url": url})
        elif kind == "file":
            if not ATTACHMENT_ID.fullmatch(str(item.get("id") or "")):
                raise ValueError("references: a file is one you uploaded here")
            out.append({"kind": "file", "id": item["id"], "filename": " ".join(str(item.get("filename") or "file").split())[:200]})
            # Once it has been read (studio_references): its report, and what the person takes from it.
            if item.get("report_id") is not None:
                if not ATTACHMENT_ID.fullmatch(str(item["report_id"])):
                    raise ValueError("references: report_id is the one its reading gave")
                out[-1]["report_id"] = item["report_id"]
            if item.get("start_at"):            # the second of the video its reading starts at (studio_reference_start)
                at = item["start_at"]
                if isinstance(at, bool) or not isinstance(at, (int, float)) or not 0 <= at <= 86400:
                    raise ValueError("references: start_at is a time in the video, in seconds")
                out[-1]["start_at"] = at
            if item.get("take") is not None:
                out[-1]["take"] = clean_take(item["take"])
        else:
            raise ValueError("references: a link or a file")
    return out


def references_text(references) -> str:
    """The references as the person gave them, for the Studio chat and the shot plan's brief."""
    lines = [f"- {r['url']}" if r["kind"] == "link" else f"- {r['filename']} (attached)" for r in references or []]
    return ("References for this video, from the person:\n" + "\n".join(lines)) if lines else ""


def get(api, user, draft_id) -> dict:
    with LOCK:
        return public(_mine(_all(api), user, draft_id))


def save(api, user, draft_id, body, expected_revision) -> dict:
    """Create (expected_revision 0) or update a draft. A stale revision raises Conflict with the current draft."""
    fields = clean(body)
    with LOCK:
        data = _all(api)
        draft = data.get(draft_id)
        if draft is not None and draft.get("owner") != user:
            raise LookupError("No such draft.")
        current = draft["revision"] if draft else 0
        if expected_revision != current:
            raise Conflict("This draft changed in another window.", public(draft) if draft else None)
        draft = {**(draft or {"id": draft_id, "owner": user, "receipts": {}}), **fields,
                 "revision": current + 1, "updated_at": time.time()}
        if "references" not in fields:
            draft.pop("references", None)   # all removed
        data[draft_id] = draft
        mine = sorted((k for k in data if data[k].get("owner") == user), key=lambda k: data[k].get("updated_at") or 0)
        for old in mine[:max(0, len(mine) - KEEP)]:   # each person keeps their newest KEEP; nobody evicts another's
            data.pop(old)
        api.write_json(FILE, data)
        return public(draft)


def _digest(draft) -> str:
    """What the draft says, not its revision: a save that changed nothing keeps a lost start's retry valid."""
    said = [draft.get(k) for k in FIELDS] + ([draft["references"]] if draft.get("references") else [])   # 2.4.0, only when added
    return hashlib.sha256(json.dumps(said, sort_keys=True).encode()).hexdigest()


def start(api, user, draft_id, request_id, *, resolve, create, link, pin=None, efforts=None, style_start=None, style_named=None, style_over=None) -> dict:
    """Materialize the draft as one project with its Studio chat. resolve(endpoint_id) checks the model pick
    (LookupError with the reason); pin(pack_id, version) checks a saved style is an approved version; create(draft,
    style_pack) makes the project and returns its id; link(video_id, binding) returns the chat session id, its chat on
    the picked connection. style_start(style, references) says what a built-in or reference style does: fields for the
    project (draft["style_project"] while create runs) and words kept on the draft for the chat and the plan. Each runs
    at most once per draft."""
    with LOCK:
        data = _all(api)
        draft = _mine(data, user, draft_id)
        digest = _digest(draft)
        receipt = (draft.get("receipts") or {}).get(request_id)
        if receipt:
            if receipt["digest"] != digest:
                raise Conflict("This request id was used for a different draft. Start again.")
            return {**receipt, "replayed": True}
        if not draft["idea"]:
            raise ValueError("idea: say what the video is about.")
        if draft.get("binding"):
            resolve(draft["binding"]["endpoint_id"])
            effort = draft["binding"].get("effort")
            # 2.4.0: a thinking effort the model does not publish fails before anything is made (efforts(endpoint_id)).
            if effort and efforts is not None and effort not in efforts(draft["binding"]["endpoint_id"], draft["binding"].get("model")):
                raise ValueError("binding: that thinking effort is not one this model offers. Choose another.")
        style = _style(draft) or {}
        against = style_over(style, draft["idea"]) if style_over else None      # the pressed tile counts over a style named in the idea
        if style_named and style.get("kind", "auto") == "auto":
            style = style_named(draft["idea"]) or style
        style_pack = None
        if style.get("kind") == "saved":
            if not style.get("pack_id") or not isinstance(style.get("version"), int):
                raise ValueError("style: a saved style needs its pack and version.")
            style_pack = pin(style["pack_id"], style["version"])
        told = []
        if not draft.get("video_id"):
            begin = style_start(style, draft.get("references") or []) if style_start else {}
            draft["video_id"] = create({**draft, "style_project": begin.get("project") or {}}, style_pack)
            draft["style_brief"], draft["style_note"], told = begin.get("brief") or "", begin.get("plan_note"), begin.get("notes") or []
            if against:
                draft["style_over"] = against
                draft["style_brief"] = "\n\n".join(x for x in (against["words"], draft["style_brief"]) if x)
            if begin.get("shots"):
                draft["style_shots"] = begin["shots"]
            draft["made_from"] = digest
            api.write_json(FILE, data)   # the project exists before anything else can fail
        if not draft.get("session_id"):
            draft["session_id"] = link(draft["video_id"], draft.get("binding"), draft.get("references") or [],
                                       *([draft["style_brief"]] if draft.get("style_brief") else []))
        # The draft keeps its one project. When it was edited since that project was made, say so: the edit is for
        # the Studio chat to apply, it did not rewrite the project.
        edited = draft.get("made_from", digest) != digest
        receipt = {"request_id": request_id, "digest": digest, "draft_revision": draft["revision"],
                   "video_id": draft["video_id"], "session_id": draft["session_id"],
                   "binding": draft.get("binding"), "at": time.time(), "edited_since_made": edited,
                   **({"note": "This draft's project already exists; your changes since are not in it yet. Ask for them in its Studio chat."} if edited
                      else {"note": " ".join(told)} if told else {})}
        receipts = draft.setdefault("receipts", {})
        receipts[request_id] = receipt
        for old in sorted(receipts, key=lambda k: receipts[k]["at"])[:-20]:
            receipts.pop(old)
        api.write_json(FILE, data)
        return receipt


# -- 2.4.0 Studio change set E: planning a started draft into shots (host feature studio_storyboard) -----------

PLAN_KEEP = 10
PLAN_CAP = 30
TARGET_SECONDS = 30


def plan_record(api, user, draft_id, request_id) -> dict:
    """One plan of this person's draft as it stands: planning, proposed, applied or failed."""
    with LOCK:
        record = (_mine(_all(api), user, draft_id).get("plans") or {}).get(request_id)
        if not record:
            raise LookupError("No such plan.")
        return dict(record)


def _kept(draft, keep_from, keep) -> list:
    """The shots of an earlier plan the person kept, as (index, shot) pairs in that plan's order."""
    if not keep:
        return []
    earlier = (draft.get("plans") or {}).get(keep_from or "")
    if not earlier or earlier.get("status") not in ("proposed", "applied") or not isinstance(earlier.get("shots"), list):
        raise ValueError("keep: the plan these shots came from is gone. Plan again without keeping them.")
    wanted, ids = set(keep), [s.get("id") for s in earlier["shots"]]
    if wanted - set(ids):
        raise ValueError("keep: " + ", ".join(sorted(wanted - set(ids))[:6]) + " is not a shot of that plan.")
    return [(i, s) for i, s in enumerate(earlier["shots"]) if s.get("id") in wanted]


NO_PLAN = ("This model could not write a shot plan that works, not even when asked again. Nothing was changed. Plan again, or choose Create to go "
           "back to your idea and choose another model.")


def _plain_faults(errors) -> list[str]:
    """`shots[0].text: ...` as a person reads it. The film's direction is never why a plan is refused."""
    return list(dict.fromkeys(_plain_fault(e) for e in errors if not e.startswith(("idea:", "free:"))))


def _plain_fault(error) -> str:
    if error.startswith(("the answer was not", "version:")):
        return "The answer was not a plan."
    return re.sub(r"^(?:shots|beats)\[(\d+)\]\.?", lambda m: f"Shot {int(m[1]) + 1}, ", error).replace(", :", ":")


async def plan(api, user, draft_id, request_id, *, make_plan, keep_from=None, keep=()) -> dict:
    """Plan the started draft once per request id. make_plan(video_id, brief, seconds, aspect, endpoint_id, locks,
    kept) is the model call (core/video_storyboard.py through tab_api); it saves nothing. The result waits on the draft
    for the person's Apply. The same id returns the same result; a second call while the first is still planning says
    so. keep: shot ids of the plan keep_from that the new plan returns exactly as they were (the Keep toggles)."""
    with LOCK:
        data = _all(api)
        draft = _mine(data, user, draft_id)
        if not draft.get("video_id"):
            raise ValueError("Start the draft first; its project is what gets planned.")
        digest = _digest(draft)
        plans = draft.setdefault("plans", {})
        known = plans.get(request_id)
        if known:
            if known["digest"] != digest:
                raise Conflict("This request id was used for a different draft. Plan again.")
            return {**known, "replayed": True}
        if not draft["idea"]:
            raise ValueError("idea: say what the video is about.")
        kept = _kept(draft, keep_from, keep)
        target = draft["targets"][0]
        plans[request_id] = {"request_id": request_id, "digest": digest, "status": "planning", "at": time.time(),
                             "kept": [s["id"] for _, s in kept]}
        # Finished plans (applied or failed) go first; one still planning or waiting for Apply is kept unless the draft
        # holds more than PLAN_CAP of those, so an Apply never meets "No such plan" for a plan it was just shown.
        done = sorted((k for k in plans if plans[k].get("status") in ("applied", "failed")), key=lambda k: plans[k]["at"])
        for old in done[:max(0, len(plans) - PLAN_KEEP)]:
            plans.pop(old)
        for old in sorted(plans, key=lambda k: plans[k]["at"])[:-PLAN_CAP]:
            plans.pop(old)
        api.write_json(FILE, data)
        brief = "\n\n".join(x for x in (draft["idea"], references_text(draft.get("references")), draft.get("style_brief")) if x)
        style_note, own_shots = draft.get("style_note"), {"style": draft["style_shots"]} if draft.get("style_shots") else {}
        against = draft.get("style_over")
        asked = {"idea": draft["idea"][:3998 - len(against["words"])] + "\n" + against["words"] if against else draft["idea"], "locks": [x.strip() for x in draft.get("locks") or [] if x.strip()]}
        args = (draft["video_id"], brief, target.get("seconds", TARGET_SECONDS), target["aspect"],
                (draft.get("binding") or {}).get("endpoint_id"), draft.get("locks") or [], kept)
    result = {"status": "failed", "error": "Planning was interrupted. Try again.", "error_kind": "interrupted"}
    try:
        result = {"status": "proposed", **await make_plan(*args, **own_shots)}
        if any(s.get("kind") in ("drawn", "filmed") for s in result.get("shots") or []):
            result["asked"] = asked
        if style_note and not result.pop("styled", False):
            result["warnings"] = [style_note, *(result.get("warnings") or [])]
        if against:
            result["warnings"] = [against["note"], *(result.get("warnings") or [])]
    except LookupError as error:
        result = {"status": "failed", "error": str(error).strip("'\"")}
    except ValueError as error:   # the plan did not fit after one repair: the draft and project stay as they were
        errors = getattr(error, "errors", [])[:30]
        result = {"status": "failed", "error": NO_PLAN if errors else str(error), "errors": _plain_faults(errors)}
    except Exception as error:     # the model call itself failed: record it, so a retry with a new id can plan again
        # The class only: a provider's message can carry account or prompt text.
        result = {"status": "failed", "error": "The model could not plan this (" + type(error).__name__ + "). Try again.",
                  "error_kind": type(error).__name__}
    finally:   # recorded whatever happened, even a cancelled request: a plan is never left "planning"
        with LOCK:
            data = _all(api)
            record = _mine(data, user, draft_id).setdefault("plans", {}).setdefault(
                request_id, {"request_id": request_id, "digest": digest, "at": time.time()})
            record.update(result)
            api.write_json(FILE, data)
    return dict(record)


def apply_plan(api, user, draft_id, request_id, *, save) -> dict:
    """Save a proposed plan into the draft's project, once. save(video_id, beats, base_version) raises the store's
    VersionConflict when the project moved on since the plan was made; then nothing is saved."""
    with LOCK:
        data = _all(api)
        draft = _mine(data, user, draft_id)
        record = (draft.get("plans") or {}).get(request_id)
        if not record:
            raise LookupError("No such plan.")
        if record["status"] == "applied":
            return {**record, "replayed": True}
        if record["status"] != "proposed":
            raise ValueError("This plan is not waiting to be applied.")
        saved = save(draft["video_id"], record["beats"], record["base_version"], **{k: record[k] for k in ("idea", "cast", "free", "asked") if record.get(k)})
        record.update(status="applied", applied_version=saved["version"], applied_at=time.time())
        api.write_json(FILE, data)
        return dict(record)
