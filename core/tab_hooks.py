"""Declared folder-tab hooks. Failures and slow consumers never stop the app."""
import asyncio
import copy
import contextvars
import importlib
import inspect
import logging
import re
import threading

from core import tab_folders

logger = logging.getLogger(__name__)
TIMEOUT = 2
_active = {}
_retired = []
_tasks = set()
_lock = None
_lock_loop = None
_thread_slots = threading.BoundedSemaphore(8)


def _track(task, *, report=True):
    _tasks.add(task)
    def finished(done):
        _tasks.discard(done)
        if not done.cancelled():
            try:
                done.result()
            except Exception:
                if report:
                    logger.exception("tab hook task failed")
    task.add_done_callback(finished)
    return task


async def _in_thread(fn, *args):
    # Abandoned sync calls cannot occupy the app's shared executor or keep
    # Python alive at exit. Bound them so repeated messages cannot leak threads.
    if not _thread_slots.acquire(blocking=False):
        raise RuntimeError("Tab hook workers are busy; skipped")
    loop = asyncio.get_running_loop()
    future = loop.create_future()
    context = contextvars.copy_context()
    def finish(result, error):
        if not future.done():
            if error is not None:
                future.set_exception(error)
            else:
                future.set_result(result)
    def run():
        result, error = None, None
        try:
            result = context.run(fn, *args)
        except BaseException as exc:
            error = exc
        finally:
            _thread_slots.release()
        try:
            loop.call_soon_threadsafe(finish, result, error)
        except RuntimeError:
            pass  # the caller's loop closed after abandonment
    try:
        threading.Thread(target=run, name="tab-hook", daemon=True).start()
    except BaseException:
        _thread_slots.release()
        raise
    return await future


async def _invoke(slug, name, fn, *args):
    async def run():
        try:
            if inspect.iscoroutinefunction(fn):
                return await fn(*args)
            result = await _in_thread(fn, *args)
            return await result if inspect.isawaitable(result) else result
        except asyncio.CancelledError:
            raise
        except BaseException:
            if name == "home_cards":
                logger.error("tab %s hook %s failed; skipped category=exception", slug, name)
            else:
                logger.exception("tab %s hook %s failed; skipped", slug, name)
            return None
    task = _track(asyncio.create_task(run()), report=False)
    try:
        done, _ = await asyncio.wait({task}, timeout=TIMEOUT)
    except asyncio.CancelledError:
        task.cancel()
        raise
    if not done:
        task.cancel()
        logger.warning("tab %s hook %s exceeded %s seconds; abandoned category=timeout", slug, name, TIMEOUT)
        return None
    try:
        return task.result()
    except asyncio.CancelledError:
        return None
    except Exception:
        logger.exception("tab %s hook %s failed; skipped", slug, name)
        return None


def _module(entry):
    if not tab_folders._allowed(entry):
        return None
    return importlib.import_module(f"kairos_tabs.{entry['slug']}.hooks")


async def _declared(entry, name, *args):
    if name not in entry["_metadata"].get("hooks", []):
        return None
    async def call():
        mod = await _in_thread(_module, entry)
        if mod is None:
            return None
        fn = getattr(mod, name)
        if inspect.iscoroutinefunction(fn):
            return await fn(*args)
        result = await _in_thread(fn, *args)
        return await result if inspect.isawaitable(result) else result
    return await _invoke(entry["slug"], name, call)


def retire(slug):
    """Keep the old stop function before its package is unregistered."""
    old = _active.pop(slug, None)
    if old:
        _retired.append((slug, old))
    from core.tab_api import unregister_sync
    unregister_sync(slug)
    request_refresh()


def request_refresh():
    try:
        loop = asyncio.get_running_loop()
    except RuntimeError:
        return  # app startup reconciles synchronous discovery
    _track(loop.create_task(reconcile()))


async def reconcile():
    global _lock, _lock_loop
    loop = asyncio.get_running_loop()
    if _lock_loop is not loop:
        _lock, _lock_loop = asyncio.Lock(), loop
    async with _lock:
        for slug, (entry, mod) in list(_active.items()):
            if (tab_folders._registered.get(slug) is not entry
                    or not await _invoke(slug, "policy", tab_folders._allowed, entry)):
                _active.pop(slug, None)
                _retired.append((slug, (entry, mod)))
                from core.tab_api import unregister_sync
                unregister_sync(slug)
        while _retired:
            slug, (entry, mod) = _retired.pop(0)
            if "stop" in entry["_metadata"].get("hooks", []):
                await _invoke(slug, "stop", getattr(mod, "stop", None))
        for slug, entry in list(tab_folders._registered.items()):
            if slug in _active or not entry["_metadata"].get("hooks"):
                continue
            # Loading and policy checks have the same deadline as a hook.
            mod = await _invoke(slug, "load", lambda: _module(entry))
            if mod is None:
                continue
            _active[slug] = (entry, mod)
            if "start" in entry["_metadata"]["hooks"]:
                await _invoke(slug, "start", getattr(mod, "start", None))


async def stop_all():
    for task in list(_tasks):
        task.cancel()
    for slug in list(_active):
        old = _active.pop(slug)
        _retired.append((slug, old))
        from core.tab_api import unregister_sync
        unregister_sync(slug)
    while _retired:
        slug, (entry, mod) = _retired.pop(0)
        if "stop" in entry["_metadata"].get("hooks", []):
            await _invoke(slug, "stop", getattr(mod, "stop", None))


def emit_message(source, message):
    """Schedule passive consumers; do no imports, scans or hook work here."""
    async def dispatch():
        await asyncio.gather(*(_declared(entry, "on_message", copy.deepcopy(source), copy.deepcopy(message))
                               for entry in list(tab_folders._registered.values())))
    try:
        _track(asyncio.get_running_loop().create_task(dispatch()))
    except Exception:
        logger.exception("tab message dispatch could not be scheduled")


def emit_chat_turn(session, message, reply):
    """Passive, owner-scoped receipts for successful completed chat runs."""
    from core.auth import auth_enabled, SINGLE_USER
    from core import session_manager_store
    owner = session.get("owner_user") if auth_enabled() else SINGLE_USER
    latest = (session.get("messages") or [{}])[-1]
    run_id = latest.get("run_id")
    run = session_manager_store.get_run(run_id) if run_id else None
    if not owner or not run or run.get("outcome") != "finished":
        return
    turn = {"id": run_id, "session_id": session["id"], "message": message,
            "reply": reply, "at": run["ended_at"],
            "actions": [step for step in session_manager_store.run_events(run_id)
                        if step.get("kind") == "tool_finished"]}
    async def dispatch():
        await asyncio.gather(*(_declared(entry, "on_chat_turn", owner, copy.deepcopy(turn))
                               for entry in list(tab_folders._registered.values())))
    try:
        _track(asyncio.get_running_loop().create_task(dispatch()))
    except Exception:
        logger.exception("tab chat receipt dispatch could not be scheduled")


async def calendar_items(user, start, end):
    results = await asyncio.gather(*(_declared(entry, "calendar_items", user, start, end)
                                    for entry in list(tab_folders._registered.values())))
    items = []
    for result in results:
        if isinstance(result, list):
            for item in result:
                if (isinstance(item, dict) and item.get("source") == "tab"
                        and isinstance(item.get("source_label"), str)
                        and isinstance(item.get("toggle_url"), str)
                        and item["toggle_url"].startswith("/api/") and not "\\" in item["toggle_url"]):
                    items.append(item)
    return items


async def emit_task_run(task, run_id, message, reply):
    """Successful owned background receipts, bounded by declared tab hooks."""
    from core import session_manager_store, task_scope
    owner = task_scope.current_owner(task.get("agent_id"), task["id"])
    run = session_manager_store.get_run(run_id)
    if (not owner or not run or run.get("outcome") != "finished"
            or run.get("task_id") != task["id"] or run.get("agent_id") != task.get("agent_id")
            or run.get("surface") not in ("goal", "task", "card")):
        return
    turn = {"id": run_id, "kind": "routine", "routine_id": task["id"], "agent_id": task.get("agent_id"),
            "message": "", "request": message, "reply": reply, "at": run["ended_at"],
            "actions": [step for step in session_manager_store.run_events(run_id)
                        if step.get("kind") == "tool_finished"]}
    await asyncio.gather(*(_declared(entry, "on_task_run", owner, copy.deepcopy(turn))
                           for entry in list(tab_folders._registered.values())))


async def task_items(user, query="", slug=None):
    """Read owner-scoped task summaries from approved tabs, without app imports."""
    entries = [e for e in list(tab_folders._registered.values()) if slug is None or e["slug"] == slug]
    results = await asyncio.gather(*(_declared(e, "task_items", user, query[:300]) for e in entries))
    items = []
    for entry, result in zip(entries, results):
        if (tab_folders._registered.get(entry["slug"]) is not entry
                or not await _invoke(entry["slug"], "policy", tab_folders._allowed, entry)
                or not isinstance(result, list)):
            continue
        for row in result[:20]:
            if (not isinstance(row, dict) or not isinstance(row.get("id"), str) or not 1 <= len(row["id"]) <= 200
                    or not isinstance(row.get("title"), str) or not row["title"].strip()):
                continue
            item = {k: str(row[k])[:500] for k in ("id", "title", "status", "priority", "due_date", "contact", "project")
                    if row.get(k) is not None}
            item["tab"] = entry["slug"]
            items.append(item)
            if len(items) >= 20:
                return items
    return items


async def task_context(user, slug, task_id):
    entry = tab_folders._registered.get(slug)
    if entry is None:
        return None
    result = await _declared(entry, "task_context", user, task_id)
    if (tab_folders._registered.get(slug) is not entry
            or not await _invoke(slug, "policy", tab_folders._allowed, entry)):
        return None
    if not isinstance(result, str) or not result.strip():
        return None
    return result if len(result) <= 24000 else result[:24000] + "\n[Task context truncated; ask for the remaining requirements before assuming the full scope.]"


async def complete_task(user, slug, task_id, receipt):
    """An owner's agent closes one task it finished; the tab validates state."""
    entry = tab_folders._registered.get(slug)
    if entry is None or "complete_task" not in entry["_metadata"].get("hooks", []):
        return None
    if not await _invoke(slug, "policy", tab_folders._allowed, entry):
        return None
    result = await _declared(entry, "complete_task", user, task_id, copy.deepcopy(receipt))
    return result[:500] if isinstance(result, str) and result.strip() else None


def _plain(value, limit):
    """What a hook gave, as plain data no longer than `limit` characters of JSON; None when it is not that."""
    import json
    try:
        text = json.dumps(value, ensure_ascii=False)
    except (TypeError, ValueError, RecursionError):
        return None
    return json.loads(text) if len(text) <= limit else text[:limit] + " [more, ask with narrower words]"


async def _of_tab(slug, name, *args):
    """One hook of one tab that is on before and after the call."""
    entry = tab_folders._registered.get(slug)
    if entry is None or name not in entry["_metadata"].get("hooks", []) or not await _invoke(slug, "policy", tab_folders._allowed, entry):
        return None
    result = await _declared(entry, name, *args)
    if tab_folders._registered.get(slug) is not entry or not await _invoke(slug, "policy", tab_folders._allowed, entry):
        return None
    return result


async def look(user, slug, query=""):
    """What a tab holds that fits the words, as the tab itself tells it (hook `look`)."""
    result = await _of_tab(slug, "look", user, query[:300])
    return None if result in (None, "", [], {}) else _plain(result, 12000)


# What a tab may say a change is: something new, or something changed that can be changed back. Any other word, or none, asks each time.
CHANGE_KINDS = ("add", "change")


async def changes(user, slug):
    """The changes a tab offers to a chat (hook `changes`): at most 20 of {name, what, kind, takes}; kind is "" when it is not one of CHANGE_KINDS."""
    result = await _of_tab(slug, "changes", user)
    found = []
    for row in (result if isinstance(result, list) else [])[:20]:
        if (isinstance(row, dict) and isinstance(row.get("name"), str) and re.fullmatch(r"[a-z][a-z0-9_]{0,40}", row["name"])
                and isinstance(row.get("what"), str) and row["what"].strip()):
            takes = row.get("takes")
            found.append({"name": row["name"], "what": row["what"].strip()[:300],
                          "kind": row.get("kind") if row.get("kind") in CHANGE_KINDS else "",
                          "takes": {str(k)[:40]: str(v)[:200] for k, v in list(takes.items())[:12]} if isinstance(takes, dict) else {}})
    return found


async def change(user, slug, name, args):
    """Make one of them (hook `change`). The tab says what it did, or None when it did not."""
    result = await _of_tab(slug, "change", user, name, copy.deepcopy(args))
    return result.strip()[:2000] if isinstance(result, str) and result.strip() else None


async def home_cards(user):
    from core.home_cards import validate_cards
    entries = list(tab_folders._registered.values())
    results = await asyncio.gather(*(_declared(entry, "home_cards", user) for entry in entries))
    cards = []
    for entry, result in zip(entries, results):
        # A tab may have been turned off while its hook was running.
        if (tab_folders._registered.get(entry["slug"]) is entry
                and await _invoke(entry["slug"], "policy", tab_folders._allowed, entry)):
            cards.extend(validate_cards(result, entry, logger))
    return cards
