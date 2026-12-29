# app.py — slim orchestrator (Odysseus-style: wiring only, no business logic here)
import asyncio
import logging
import os
import sys
import threading
from contextlib import asynccontextmanager

# --- bytecode outside a Mac app (mac-plan-v2 H1) ---
# Python writing .pyc files into Kairos.app breaks its signature. electron/mac-host.js sets PYTHONPYCACHEPREFIX for the
# backend it starts; this covers a backend started some other way from inside the app (and every import after this
# line), and hands the folder on to the Python processes it starts. Only inside a Mac app bundle: a source checkout
# and Windows keep their __pycache__ folders.
if (sys.pycache_prefix is None and os.environ.get("JARVIS_DATA_DIR")
        and "/Contents/Resources/backend/" in os.path.abspath(__file__).replace(os.sep, "/")):
    sys.pycache_prefix = os.path.join(os.path.dirname(os.path.abspath(os.environ["JARVIS_DATA_DIR"])), "pycache")
    os.environ["PYTHONPYCACHEPREFIX"] = sys.pycache_prefix
# --- end bytecode ---

# --- numpy's memory (F154) ---
# When numpy loads, its maths library sets memory aside for every thread it may use: about 740 MB on a computer with 24
# or more, for a backend that multiplies only small matrices. One thread here, for this process alone: the setting is
# gone again before anything else starts, so FFmpeg, Blender and code run through Kairos keep theirs. A person's own
# setting stays. Must come before any import that may load numpy (scripts/test_backend_maths_threads.py).
if not any(name in os.environ for name in ("OPENBLAS_NUM_THREADS", "GOTO_NUM_THREADS", "OMP_NUM_THREADS")):
    os.environ["OPENBLAS_NUM_THREADS"] = "1"
    try:
        import numpy  # noqa: F401
    except ImportError:
        pass            # whoever needs it says so
    finally:
        del os.environ["OPENBLAS_NUM_THREADS"]
# --- end numpy ---

from fastapi import FastAPI, HTTPException
from fastapi.staticfiles import StaticFiles
from fastapi.responses import FileResponse

# A backup chosen in Settings is swapped in here, before any module below
# reads the data folder (core/backup.py, roadmap phase 8). Most services load
# their files when imported.
from core import backup as _backup
from core import account_migration as _account_migration
# Either can take minutes on a large profile, and uvicorn only opens the port after this file and the
# start-up below: until then the port answers with the progress (core/startup_progress.py), from the first second.
from core import startup_progress as _startup_progress
# A store another program holds is waited for, and named in the start window: Kairos never starts without it.
from core import start_stores as _start_stores
_start_stores.wait_until_free()
_start_stores.begin()       # and one that is taken after that look, before it is loaded
_startup_progress.serve_if_needed(_backup.pending_restore_file() is not None, _account_migration.pending())
_RESTORED = _backup.apply_pending_restore()
# Then personal data moves into account folders, still before anything opens it (core/account_migration.py).
from core import accounts as _accounts_module
_LAYOUT = _account_migration.run()
_start_stores.wait_until_free()      # again: a restore or the move has just written them, and a scanner looks at new files
_startup_progress.update("starting", "Starting Kairos")

from core.constants import STATIC_DIR
from core.middleware import SecurityHeadersMiddleware
from core import custom_tabs, tab_hooks, image_gen, remote_access, task_scheduler, vault_sync
from core.builtin_tasks import autoenable_builtins, migrate_builtin_schedules
from services.store_catalog import start_watch as start_store_watch, stop_watch as stop_store_watch
from core.channels import discord_channel
from core.connectors import hub as connector_hub
from routes import (
    auth_routes,
    chat_routes,
    session_routes,
    skills_routes,
    notes_routes,
    task_routes,
    calendar_routes,
    email_routes,
    settings_routes,
    model_routes,
    model_setup_routes,
    speech_routes,
    call_routes,
    ring_routes,
    phone_routes,
    workspace_routes,
    forge_routes,
    system_routes,
    store_routes,
    integrations_routes,
    creative_routes, addon_routes,
    google_routes,
    microsoft_routes,
    channels_routes,
    document_routes,
    vault_routes,
    cookbook_routes,
    remote_routes,
    project_routes,
    swarm_routes,
    permission_routes,
    sandbox_routes,
    checkpoint_routes,
    agent_routes,
    connector_routes, connectors_page_routes,
    computer_routes,
    trigger_routes,
    hook_routes,
    tool_routes,
    run_routes,
    notification_routes,
)
from routes import cli_routes  # Kairos CLI terminal pairing (core/cli_access.py)
from routes import image_routes
from routes import design_routes  # The Design canvas (vault: Design Canvas (Build Spec))
from core import llamacpp_engine
from services import chat_service, mobile_notifications, skills_service, swarm_service

from core import logs as log_files  # installs the chat/task tag on every record

logging.basicConfig(level=logging.INFO, format=log_files.LOG_FORMAT)

# Also log to files in the data directory. In a packaged install the backend
# is a child process of Electron and its output goes to Electron's own stdout
# — i.e. nowhere a user or a support session can see it. Diagnosing anything
# meant reproducing it outside the app (which is exactly what the 2026-09-03
# remote-access investigation had to do). Rotating, capped, and in the data
# directory so it survives updates and never grows unbounded; readable in
# Settings > Admin > Logs (core/logs.py).
try:
    from core.constants import DATA_DIR

    log_files.setup(os.path.join(DATA_DIR, "logs"))
except Exception:  # never let logging setup stop the app from booting
    logging.getLogger(__name__).exception("couldn't set up file logging")


class _ProactorResetNoiseFilter(logging.Filter):
    """Drop a specific, non-actionable asyncio traceback on Windows.

    Every local HTTP call (Ollama polling especially) tears down its
    connection afterwards, and Windows' Proactor event loop raises
    ConnectionResetError [WinError 10054] inside
    _ProactorBasePipeTransport._call_connection_lost while doing so. The
    request itself has already succeeded — this fires purely on cleanup —
    but asyncio logs it at ERROR with a full traceback, dozens of times a
    session. David spotted it in the logs and reasonably read it as a real
    fault (2026-09-03); worse, the volume buries errors that do matter.

    Scoped as tightly as possible so it can never hide a genuine problem:
    only records from the asyncio logger, only when the exception really is
    a ConnectionResetError, and only from that one transport callback.
    Anything else — including any other ConnectionResetError — still logs.
    """

    def filter(self, record: logging.LogRecord) -> bool:
        if record.name != "asyncio":
            return True
        exc = record.exc_info[1] if record.exc_info else None
        if not isinstance(exc, ConnectionResetError):
            return True
        return "_call_connection_lost" not in str(record.getMessage())


logging.getLogger("asyncio").addFilter(_ProactorResetNoiseFilter())


@asynccontextmanager
async def lifespan(_app: FastAPI):
    from services import agent_calls
    _start_stores.begin()

    # Replaces the deprecated @app.on_event("startup"/"shutdown") pair —
    # FastAPI's own docs mark those deprecated in favor of this single
    # context manager; identical behavior, one modern mechanism.
    # Vault <-> Notes reconciliation before anything reads Notes (David's ask
    # 2026-09-03: the app reported "no priorities" while the connected vault
    # was full of them). See core/vault_sync.py.
    from core import tool_access
    from core import image_gen
    from core import call_voices
    from core import accounts as _startup_accounts
    for _account in _startup_accounts.all_accounts():  # each account's own folders
        with _startup_accounts.as_account(_account):
            tool_access.sweep_screens()
            image_gen.sweep_scratch()
            call_voices.sweep_old_filler_cache()   # thinking fillers were removed (2026-11-11): drop their cached clips
            from core import content_trash
            try:
                content_trash.purge_expired()      # characters and styles in the trash for 30 days or more
            except Exception:
                logging.getLogger(__name__).exception("content trash: the startup sweep failed")
            try:
                from core import chat_trash
                chat_trash.purge_expired()         # chats in Recently deleted for 30 days or more
            except Exception:
                logging.getLogger(__name__).exception("chat trash: the startup sweep failed")
            try:
                from core import style_compare
                style_compare.sweep(ttl=-1)        # Studio's temporary reference frames from before this start
            except Exception:
                logging.getLogger(__name__).exception("studio references: the startup sweep failed")
            try:
                from core import creative_move
                creative_move.carry_over(restored=bool(_RESTORED and _RESTORED.get("ok")))   # Higgsfield as a connector, once; or back
            except Exception:
                logging.getLogger(__name__).exception("Higgsfield: carrying the connection over failed")
            try:
                from core import app_spend
                app_spend.after_a_stop()           # a paid request to an app that was out when Kairos closed: said in its chat, never sent again
            except Exception:
                logging.getLogger(__name__).exception("connected apps: the startup check of paid requests failed")
    try:
        from core import antigravity_frames
        antigravity_frames.clear_left()            # messages of text-only runs that ended with the last Kairos
    except Exception:
        logging.getLogger(__name__).exception("antigravity folders: the startup sweep failed")
    vault_sync.sync_on_startup()
    if _RESTORED:  # a backup swapped in before the imports (core/backup.py)
        from core import events
        if _RESTORED.get("ok"):
            events.emit("backup.restored", f"Restored from a backup; the data before it is kept at {_RESTORED['safety_copy']}.")
        else:
            events.emit("backup.restore_failed", f"Restoring a backup failed and nothing changed: {_RESTORED.get('error')}",
                        level="error")
    # Bundled skills (build-custom-tab, humanizer) copied into the user's
    # skills folder on first run — data/ isn't packaged, so they can only
    # arrive from skill_templates/. Per-slug once-only; see the function.
    skills_service.seed_default_skills()
    from core import addons
    addons.migrate()
    if addons.enabled('roblox'):
        custom_tabs.mount_one(_app, 'roblox')
    # Moves already-enabled built-ins onto a wall-clock schedule when their
    # definition gained one (the Daily Brief, 2026-09-04). Without this, the
    # new 6am default would only ever apply to people who enable it AFTER
    # updating — anyone already running it would keep the drifting interval
    # forever, which is precisely the group the fix is for.
    migrate_builtin_schedules()
    # Switches on automations that are meant to just run (daily sync, email
    # triage). Once per install — see autoenable_builtins() for why it can't
    # resurrect something the user turned off.
    autoenable_builtins()
    await tab_hooks.reconcile()
    # Studio jobs (host feature studio_jobs): a job that was running when Kairos stopped is interrupted, with its last verified step.
    from core import studio_job_bridge; studio_job_bridge.interrupt_on_start()
    # Turns off pulled community installs (services/store_catalog.py).
    start_store_watch()
    from services import background_tasks; background_tasks.start()
    # Public price lists for cost estimates (Session Usage and Model Tracking): daily, only with API connections.
    from core import price_feeds; price_feeds.start()
    # Deleted characters and styles: removed for good after 30 days in the trash, swept daily (core/content_trash.py).
    from core import content_trash as _content_trash; _content_trash.start()
    # A delegator's review that was refused or cut off before Kairos closed is tried again, its waiting time from now.
    try:
        from services import agent_handoff; agent_handoff.forget_waits()
    except Exception:
        logging.getLogger(__name__).exception("bots: the waiting reviews could not be brought up to date")
    # Bot conversations: reconcile uncertain dispatches and restart waiting queues.
    from services import bot_chat_service; await bot_chat_service.startup()
    # Nested chats: a child's report that was waiting for its parent when Kairos stopped is delivered now.
    from services import chat_family; await chat_family.resume_pending()
    # Chats that were to be archived when their reply ended, which the restart ended.
    from core import chat_archive; chat_archive.settle_all_accounts()
    # Who answers in an ordinary chat: a change, or a message for a busy bot, that waited for a reply the restart ended.
    from services import chat_bot_service; await chat_bot_service.startup()
    from services import bot_skill_library
    # A one-time copy of the old global skills; it records what it finished and retries the rest next start. A
    # failure here costs that copy, never the whole backend (CI run 48451451020: one bad path stopped startup).
    try:
        bot_skill_library.migrate_global()
    except Exception:
        logging.getLogger(__name__).exception("bot skills: the one-time library import failed; it retries next start")
    from routes import bot_memory_routes
    from services import bot_memory_upkeep
    async def tidy_notebook(bot_id):
        return await bot_memory_upkeep.tidy(bot_id, force=True) or {"passes": []}
    bot_memory_routes.tidy_runner = tidy_notebook
    from core import bot_app_events
    bot_app_events.start()
    # Bots Phases 4-6: rooms mark cut-off turns and resume their queues, incidents listen for failed turns,
    # the front desk exists and keeps its watch, warm caches and run-detail pruning run in the background.
    from services import bot_rooms, bot_incidents, front_desk, bot_keep_warm, bot_sweeps
    from core import front_desk_tick
    await bot_rooms.startup()
    bot_incidents.start()
    try:
        front_desk.ensure_all()
    except Exception:
        logging.getLogger(__name__).exception("the front desk could not be set up; Bots home offers to bring it back")
    from services import kip_full_access; kip_full_access.first_start()   # before the first tick tells anybody
    front_desk_tick.start()
    bot_keep_warm.start()
    bot_sweeps.start()
    from services import bot_cards, bot_automation_changes, chat_live
    def publish_bot_resource(packet):
        record = packet.get("card") or packet.get("receipt") or {}
        thread = record.get("thread_id")
        if thread:
            chat_live.broadcast_owner({**packet, "sessionId": thread})
    remove_card_listener = bot_cards.store().add_listener(publish_bot_resource)
    remove_change_listener = bot_automation_changes.store().add_listener(publish_bot_resource)
    from core.channels import channel_made; channel_made.first_start()   # before a task runs or a channel listens
    from services import routine_access; routine_access.first_start()
    from services import bot_push; bot_push.start()     # it only listens: the scheduler tells at once what Kairos was closed in
    task_scheduler.start()
    # Tool-result search text for old chats: batched in a daemon thread so it never holds the
    # store lock against startup (core/session_manager_store.py).
    from core import session_manager_store; session_manager_store.start_background_migration()
    await discord_channel.start()
    # Every other messaging platform (core/connectors), each supervised so a
    # bad token or an outage is a status in Settings, not a failed boot.
    await connector_hub.start_all()
    # Restores the remote listener across restarts if the user turned it on
    # (core/remote_access.py). Never raises — a machine that's dropped off
    # the tailnet must still boot normally.
    await remote_access.start_if_enabled()
    # The Kairos address through Cloudflare (core/remote_address.py): its watchdog brings up the tunnel listener
    # and cloudflared if the person turned it on. Never raises.
    from core import remote_address
    await remote_address.start_if_enabled()
    await swarm_service.startup(_app)
    from core import file_checkpoints
    checkpoint_stop = threading.Event()
    # Its own thread: it runs for the life of the backend and must not take a slot of the shared executor.
    checkpoint_maintenance = threading.Thread(
        target=file_checkpoints.maintain, args=(checkpoint_stop, file_checkpoints.claim_source_warmup(), True),
        name="checkpoint-maintenance", daemon=True)
    checkpoint_maintenance.start()
    try:
        # Startup after Swarm must share its cleanup boundary (2026-10-15).
        from core import mobile_activity
        mobile_activity.recover()
        mobile_notifications.start()
        await agent_calls.recover()
        # Start-up is done: the progress answer (if one was open) gives uvicorn its port.
        _start_stores.end()
        from core import startup_progress
        startup_progress.stop()
        yield
    finally:
        task_scheduler.closing()   # before anything is cancelled: a run cut off now is not the person's stop
        checkpoint_stop.set()
        remove_card_listener()
        remove_change_listener()
        from services.forge_apps import forge_apps
        from services.forge_terminals import forge_terminals
        try:
            forge_apps.shutdown()
        finally:
            try:
                forge_terminals.shutdown()
            finally:
                from services.chat_terminals import chat_terminals
                chat_terminals.shutdown()
        await stop_store_watch()
        try:
            await swarm_service.shutdown(_app)
        finally:
            from core import computer
            await computer.manager.close_all()
            await remote_access.stop()
            from core import remote_address, remote_tunnel
            await remote_address.shutdown()  # cloudflared first, so it never answers for a closed listener
            await remote_tunnel.stop()
            await agent_calls.shutdown()
            await background_tasks.stop()
            await price_feeds.stop()
            await _content_trash.stop()
            session_manager_store.stop_background_migration()
            task_scheduler.stop()
            bot_app_events.stop()
            await front_desk_tick.stop()
            bot_keep_warm.stop()
            bot_sweeps.stop()
            from services import bot_data
            bot_data.close_all()
            from core import bot_rooms_store
            bot_rooms_store.close()
            from services import bot_memory_upkeep, bot_turn_context
            await bot_memory_upkeep.shutdown()
            await bot_turn_context.shutdown()
            await discord_channel.stop()
            await connector_hub.stop_all()
            await tab_hooks.stop_all()
            from services import chat_live
            await chat_live.shutdown()
            await mobile_notifications.shutdown()
            await chat_service.shutdown()
            # Do not leave the built-in model process orphaned at shutdown.
            llamacpp_engine.stop()
            from core import speech_acceleration
            speech_acceleration.stop()
            # Saves still waiting to be written (tasks and run history, core/store_writer.py) land now.
            from core import store_writer
            store_writer.flush()
            await asyncio.to_thread(checkpoint_maintenance.join, 15)


app = FastAPI(title="Kairos", lifespan=lifespan)

app.add_middleware(SecurityHeadersMiddleware)
# Added last, so outermost: every request knows its account before anything else runs (core/accounts.py).
from core.middleware import AccountContextMiddleware; app.add_middleware(AccountContextMiddleware)


@app.exception_handler(_accounts_module.NoAccount)
async def _no_account(request, exc):
    # Personal data asked for with nobody signed in: the same answer as any route that needs a sign-in.
    from fastapi.responses import JSONResponse
    return JSONResponse({"detail": "authentication required"}, status_code=401)



from core.atomic_io import StoreBusy


@app.exception_handler(StoreBusy)
async def _store_busy(request, exc):
    # A file another program holds: nothing was changed, and the person is told which one.
    from fastapi.responses import JSONResponse
    return JSONResponse({"detail": str(exc)}, status_code=503, headers={"Retry-After": "1"})


app.include_router(auth_routes.router)
app.include_router(session_routes.router)
from routes import chat_workspace_routes; app.include_router(chat_workspace_routes.router)  # a chat's read-only workspace
app.include_router(chat_routes.router)
from routes import chat_media_routes; app.include_router(chat_media_routes.router)  # replies with pictures, the viewer's tools
from routes import background_task_routes; app.include_router(background_task_routes.router)
app.include_router(skills_routes.router)
app.include_router(notes_routes.router)
app.include_router(task_routes.router)
app.include_router(calendar_routes.router)
app.include_router(email_routes.router)
app.include_router(settings_routes.router)
app.include_router(model_routes.router)
app.include_router(model_setup_routes.router)
from routes import model_sign_in_routes; app.include_router(model_sign_in_routes.router)  # Settings > Model sign-ins
app.include_router(speech_routes.router)
app.include_router(call_routes.router)
from routes import voice_engine_routes; app.include_router(voice_engine_routes.router)
app.include_router(ring_routes.router)
app.include_router(phone_routes.router)
from routes import phone_app_routes; app.include_router(phone_app_routes.router)  # the Kairos iPhone app: pairing, home, push
from routes import phone_tab_routes; app.include_router(phone_tab_routes.router)  # the iPhone app's tab list and the page a tab runs in
from routes import device_routes; app.include_router(device_routes.router)  # a paired Mac's tool channel and its sources
from routes import reach_me_routes; app.include_router(reach_me_routes.router)  # Settings > Reach me
from routes import business_routes; app.include_router(business_routes.router)  # Kairos Business: the install's brand and apps
from routes import safety_routes; app.include_router(safety_routes.router)  # Settings > Safety: kill switch, blocked recipients
app.include_router(workspace_routes.router)
app.include_router(forge_routes.router)
app.include_router(system_routes.router)
app.include_router(store_routes.router)
app.include_router(integrations_routes.router)
app.include_router(creative_routes.router)
app.include_router(addon_routes.router)
app.include_router(google_routes.router)
app.include_router(microsoft_routes.router)
app.include_router(channels_routes.router)
app.include_router(document_routes.router)
app.include_router(vault_routes.router)
app.include_router(cookbook_routes.router)
app.include_router(remote_routes.router)
app.include_router(remote_routes.tunnel_router)
app.include_router(project_routes.router)
app.include_router(swarm_routes.router)
app.include_router(permission_routes.router)
from routes import desktop_shell_routes; app.include_router(desktop_shell_routes.router)  # the Mac's Quit question
from routes import remote_update_routes; app.include_router(remote_update_routes.router)  # Restart to update, remotely
from routes import notch_routes; app.include_router(notch_routes.router)
from routes import browse_routes; app.include_router(browse_routes.router)
app.include_router(sandbox_routes.router)
app.include_router(checkpoint_routes.router)
# Bots Phase 1 routers (conversations at /api/bot-chat, attention at /api/bot-attention), declared
# before the generic /api/agents routes; /api/notifications stays device enrollment.
from routes import bot_chat_routes, bot_attention_routes, bot_pulse_routes
app.include_router(bot_chat_routes.router)
app.include_router(bot_attention_routes.router)
app.include_router(bot_pulse_routes.router)  # the Bots sidebar's one poll
# A missing optional Bots module leaves its UI's visible recovery in place.
from importlib import import_module as _bots_import_module
for _bots_extra_name in ("routes.bot_voice_routes", "routes.bot_onboarding_routes"):
    try:
        _bots_extra = _bots_import_module(_bots_extra_name)
    except ModuleNotFoundError as _bots_missing:
        if _bots_missing.name != _bots_extra_name:
            raise
    else:
        app.include_router(_bots_extra.router)
# Bots Phase 2 resources (memory, skills, grants, connections) beneath /api/bots, one aggregate router.
from routes import bot_resources_routes; app.include_router(bot_resources_routes.router)
from routes import bot_teams_routes; app.include_router(bot_teams_routes.router)
from routes import bot_gaps_routes; app.include_router(bot_gaps_routes.router)  # 2.4.0 audit gaps: every route behind its own host feature
from routes import bot_model_routes; app.include_router(bot_model_routes.router)  # a bot picks its model for each job
from routes import know_how_routes; app.include_router(know_how_routes.router)  # Shared know-how cards (specs/know-how.md), behind host feature know_how
# Bots Phase 5 front desk and Phase 6 workbench, data, widgets, usage and lifecycle: each mounted once.
from routes import (front_desk_routes, front_desk_make_routes, front_desk_watch_routes, front_desk_work_routes,
                    bot_data_routes, bot_widget_routes, bot_workbench_routes, bot_usage_routes, bot_lifecycle_routes)
for _bots_router in (front_desk_routes, front_desk_make_routes, front_desk_watch_routes, front_desk_work_routes,
                     bot_data_routes, bot_widget_routes, bot_workbench_routes, bot_usage_routes, bot_lifecycle_routes):
    app.include_router(_bots_router.router)
app.include_router(agent_routes.router)
app.include_router(image_routes.router)
app.include_router(computer_routes.router)
app.include_router(connector_routes.router)
app.include_router(connectors_page_routes.router)
from routes import phone_chats_routes; app.include_router(phone_chats_routes.router)  # the iPhone Chats screens' reads (flagged)
app.include_router(trigger_routes.router)
app.include_router(hook_routes.router)
app.include_router(tool_routes.router)
app.include_router(run_routes.router)
from routes import usage_screens_routes; app.include_router(usage_screens_routes.router)  # which Token and Context screens are on
app.include_router(notification_routes.router)
app.include_router(cli_routes.router)
app.include_router(cli_routes.files_router)
from routes import video_routes
from core import middleware as _video_middleware
# Only this exact fixed-script player may retain its restrictive response CSP.
_video_middleware._OWN_POLICY_PATHS += (video_routes.PLAYER_PATH,)
app.include_router(video_routes.router)
from routes import character_routes  # Pack A characters: specs, sheets and the person's approval (Video Styles unit 3)
_video_middleware._OWN_POLICY_PATHS += (character_routes.SHEET_PAGE_PATH,)
app.include_router(character_routes.router)
from routes import style_pack_routes  # user-made style packs: brief, duplicate, starter, import/export, the person's approval
app.include_router(style_pack_routes.router)
from routes import content_trash_routes  # deleting, restoring and purging characters and styles: the person's own act
app.include_router(content_trash_routes.router)
from routes import chat_archive_routes  # archived chats: archive, list, restore, undo, a proposed list's presses
app.include_router(chat_archive_routes.router)
from routes import chat_bot_routes  # a bot that answers in an ordinary chat: the pick list, its access, the change, Undo
app.include_router(chat_bot_routes.router)
from routes import chat_trash_routes  # Recently deleted chats: list, restore, the ask for Delete forever
app.include_router(chat_trash_routes.router)
app.include_router(design_routes.router)
app.include_router(design_routes.systems_router)
app.include_router(design_routes.render_router)
from routes import make_routes; app.include_router(make_routes.router)  # Makes: a chat's apps, documents, diagrams and code (unit B)
from routes import app_result_routes; app.include_router(app_result_routes.router)  # what connected apps returned, and their pages
from routes import share_manage_routes; app.include_router(share_manage_routes.router)  # the sharer's controls: people and links (core/share_service.py)
from routes import shared_with_me_routes; app.include_router(shared_with_me_routes.router)  # Library > Makes > Shared with you (core/shared_with_me.py)
from routes import share_routes; app.include_router(share_routes.router)  # /s/: shared makes and designs for people with a token or key (core/share_store.py)
from routes import library_routes; app.include_router(library_routes.router)  # shared library (Multi-Account phase 5)
from routes import connector_grant_routes; app.include_router(connector_grant_routes.router); app.include_router(connector_grant_routes.phone_router)  # 2.4.0 field runs: connector grants from chat
from routes import bot_manage_routes; app.include_router(bot_manage_routes.router)  # 2.4.0 field runs: managing bots from chat
from routes import chat_settings_routes; app.include_router(chat_settings_routes.router)  # settings changed by asking in a chat
from routes import app_reach_routes; app.include_router(app_reach_routes.router)  # a page a chat asked to open
from routes import watchdog_routes; app.include_router(watchdog_routes.router)  # 2.4.0 field runs: the watchdog's status route and its tokens
from routes import field_report_routes; app.include_router(field_report_routes.router)  # 2.4.0 field reports: standing rules, scheduled emails, connection chips
from routes import content_studio_routes; app.include_router(content_studio_routes.router)  # Content Studio team: scoring record, pipeline, approvals
app.include_router(content_studio_routes.worker_router)  # the desktop app's page-read worker (per-launch render token)
app.include_router(content_studio_routes.social_router)  # TikTok and Instagram sign-in return (state-checked, no session)

# Developer Mode (David's ask 2026-09-01) — the only app.py edit a custom
# tab ever needs. Eligible folder tabs and approved legacy routes get
# mounted; adding a tab is purely new files, see core/custom_tabs.py.
# Tabs the user builds live in the data directory so app updates can't wipe
# them (David's ask 2026-09-03). migrate_user_tabs() relocates any created by
# an older build, before discovery runs.
# An app update can change an installed add-on's files (the Roblox tab lives in one): refresh them
# before the tabs mount, so the tab loads the new code instead of failing once.
def _refresh_addons():
    from core import addons
    try:
        refreshed = addons.refresh()
        if refreshed: logging.getLogger(__name__).info('Refreshed add-on files: %s', ', '.join(refreshed))
    except Exception:
        logging.getLogger(__name__).exception('Add-on refresh failed; continuing')


_refresh_addons()
custom_tabs.migrate_user_tabs()
from core import business_brand as _business_brand; _business_brand.load()  # a build's shipped brand turns its tabs on before they mount
custom_tabs.mount_all(app)
app.include_router(system_routes.custom_views_router)

app.mount("/static", StaticFiles(directory=STATIC_DIR), name="static")
# User-built tab views use a guarded route that verifies the approved source
# fingerprint before returning JavaScript (routes/system_routes.py).
# Generated images (David's ask 2026-09-10 — image generation for chat and
# Discord). StaticFiles needs the directory to exist before mounting, same
# reason custom_tabs.ensure_user_tab_dirs() runs before its own mount above.
def _generated_file_response(folder, name):
    """Serve one file from the current account's generated folder: a strict name (no .., drive, absolute path,
    backslash, colon or NUL), and the real path must stay inside the folder, else 404."""
    target = image_gen.served_file(folder, name)
    if not target:
        raise HTTPException(404, "Not Found")
    return FileResponse(target)


# The folders are per account, so these are routes that look the folder up per request, not fixed mounts
# (a mount would keep the folder of whoever started the app). Registered here, before any catch-all.
@app.api_route(image_gen.GENERATED_URL_PREFIX + "/{name:path}", methods=["GET", "HEAD"], name="generated-images")
async def generated_image(name: str):
    return _generated_file_response(image_gen.generated_dir(), name)


# Generated Office/PDF files (David's ask 2026-09-10, same session — a pptx/docx/xlsx/pdf a skill builds locally
# via Bash, not an image pulled from a URL). See core/image_gen.py's GENERATED_FILES_DIR comment.
@app.api_route(image_gen.GENERATED_FILES_URL_PREFIX + "/{name:path}", methods=["GET", "HEAD"], name="generated-files")
async def generated_file(name: str):
    return _generated_file_response(image_gen.generated_files_dir(), name)


@app.get("/")
async def index() -> FileResponse:
    return FileResponse(f"{STATIC_DIR}/index.html")


# Every page has its own address (/calendar, /chats/<id>; static/js/routes.js): a GET that no route answered and that
# is a page address (core/app_pages.py: not /api, /static or another reserved prefix, not a file) gets the app page,
# which opens the page the address names. An exception handler, not a catch-all route, so a tab mounted later
# (custom_tabs.mount_one) still answers its own paths, and every reserved path keeps its real 404 (JSON under /api).
from starlette.exceptions import HTTPException as _StarletteHTTPException
from fastapi.exception_handlers import http_exception_handler as _default_http_exception_handler
from core.app_pages import is_app_page_path as _is_app_page_path


@app.exception_handler(_StarletteHTTPException)
async def _app_page_fallback(request, exc):
    if exc.status_code == 404 and request.method in ("GET", "HEAD") and _is_app_page_path(request.url.path):
        return FileResponse(f"{STATIC_DIR}/index.html")
    return await _default_http_exception_handler(request, exc)


@app.get("/sw.js")
async def service_worker() -> FileResponse:
    return FileResponse(f"{STATIC_DIR}/sw.js", media_type="application/javascript",
                        headers={"Cache-Control": "no-store", "Service-Worker-Allowed": "/"})


@app.get("/usage-overlay")
async def usage_overlay_page() -> FileResponse:
    # The path has no .html suffix, so the middleware's no-store rule misses it;
    # a cached copy kept the retired edge handles on screen after an update.
    return FileResponse(f"{STATIC_DIR}/usage-overlay.html", headers={"Cache-Control": "no-store"})


@app.get("/api/health")
async def health() -> dict:
    return {"status": "ok"}


_start_stores.end()     # everything above is loaded; the start-up itself (lifespan) begins it again
