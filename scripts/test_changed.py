"""Run only the tests that cover what changed (Changed-Only Tests, 2026-11-05).

    .venv\\Scripts\\python.exe -X utf8 scripts\\test_changed.py            run what the change touches
    .venv\\Scripts\\python.exe -X utf8 scripts\\test_changed.py --list     show the choice, run nothing
    .venv\\Scripts\\python.exe -X utf8 scripts\\test_changed.py --full     everything (the release gate: the full ui-smoke, then each flag-only ui-smoke area it never reaches)
    .venv\\Scripts\\python.exe -X utf8 scripts\\test_changed.py --refresh-coverage   re-record which files each UI unit loads

What changed: everything committed on this branch since it left `dev` (--base to choose another), plus
anything uncommitted. How it is matched:
- Python suites (scripts/test_*.py) by import graph: module-level imports all the way down, imports inside
  functions only when the test itself makes them, never through the hubs (app, core.tool_registry); by
  naming a changed non-Python file; and by naming a scripts/ helper they start as a process
  (`cli_backend_fixture:app`, `scripts/bg_tasks_scripted.py`).
- Test helpers in scripts/ (a check module's helpers, a backend fixture a check starts) pick every test,
  check and suite that loads or starts them, directly or through another helper (script_users below). A check
  module that no --<area>-only flag runs picks the part of the full ui-smoke that runs it (--part=N).
- Node unit tests (scripts/test_*.cjs, test-*.cjs, test_*.mjs) by the files they load, followed through the
  front end's own imports (not through static/js/app.js).
- ui-smoke units (its --<area>-only flags, read from ui-smoke.cjs, and --bots-<name>-only checks) by recorded coverage: which app files
  each unit loaded (scripts/fixtures/ui-unit-coverage.json). Files every unit loads at start-up match by name
  (bots.css picks the Bots units), else the six CORE_UNITS; a file no unit loads gets the boot check only.
  STALE units (fail on unchanged dev, never in the full run) are skipped and named.
- The other Electron suites by their declared files (ELECTRON_SUITES below).
- A change to the Electron test machinery runs only what that change touches, never the whole app (David,
  2026-12-10: a whole-app run holds every Electron test slot for hours and blocks every other run behind it).
  ui-smoke.cjs: the area or part block each changed line sits in, or the core screens for its shared code.
  run-electron-test.cjs: the suites its changed lines name. The fake backend (demo/fixtures.js): the core screens.
  bots-check-support.cjs: the Bots checks. ui-smoke-parts.cjs, electron-exit.cjs, electron-slots.*: the boot check. Python helpers
  still run all Python suites (they run side by side and hold no lock). A 4-second boot check always runs with any
  UI work. The whole app runs only with --full.
Python changes never run ui-smoke: it runs on a fake backend written in JavaScript.
"""
import argparse
import ast
import fnmatch
import json
import os
import re
import shutil
import subprocess
import sys
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import ui_line_coverage  # noqa: E402

ROOT = Path(__file__).resolve().parents[1]
SCRIPTS = ROOT / "scripts"
PY = ROOT / ".venv" / "Scripts" / "python.exe"
COVERAGE = SCRIPTS / "fixtures" / "ui-unit-coverage.json"
# Electron test slots (scripts/electron-slots.cjs, 2026-12-10): up to KAIROS_ELECTRON_SLOTS Electron runs at once
# machine-wide (default in electron-slots.json, shared with the Node runner), one folder lock per slot. Slot 1 is
# data/electron.lock in the main checkout (a worktree shares it), slot 2 data/electron.lock.2, and so on.
# KAIROS_ELECTRON_LOCK names slot 1's folder instead.
SLOTS_CONFIG = json.loads((SCRIPTS / "electron-slots.json").read_text(encoding="utf-8"))
LOCK = ROOT / "data" / "electron.lock"
try:  # the main checkout's data/, as scripts/electron-slots.cjs finds it, so every worktree shares the slots
    common = subprocess.check_output(["git", "rev-parse", "--path-format=absolute", "--git-common-dir"],
                                     cwd=ROOT, encoding="utf-8", stderr=subprocess.DEVNULL).strip()
    LOCK = Path(common).parent / "data" / "electron.lock"
except (OSError, subprocess.CalledProcessError):
    if "worktrees" in ROOT.parts and "data" in ROOT.parts:
        LOCK = Path(*ROOT.parts[:ROOT.parts.index("data")]) / "data" / "electron.lock"
if os.environ.get("KAIROS_ELECTRON_LOCK"):
    LOCK = Path(os.environ["KAIROS_ELECTRON_LOCK"])
HELD_SLOTS = []  # the slot numbers this process holds

# How the Electron tests run. A change to one runs only what the change touches (tooling_selection), not every test
# of its kind. PY_TOOLING still runs every Python suite. (This runner itself is checked with --list on past commits;
# changing it runs nothing extra.)
UI_TOOLING = ["scripts/ui-smoke.cjs", "scripts/ui-smoke-parts.cjs", "scripts/run-electron-test.cjs", "scripts/electron-exit.cjs",
              "scripts/electron-slots.cjs", "scripts/electron-slots.json",
              "demo/fixtures.js", "scripts/bots-check-support.cjs"]
PY_TOOLING = ["scripts/tab_test_support.py", "scripts/test_data_support.py"]


def python_suites():
    return [t for t in sorted(SCRIPTS.glob("test_*.py")) if t.name != "test_changed.py"]

# ui-smoke's own areas: unit name -> flag. Every other --<area>-only flag in ui-smoke.cjs is added from the file
# (smoke_flags, 2026-12-02: chat-popups, makes-gallery, shell and seven more were missing), Bots checks from theirs.
UI_FLAGS = {"design": "--design-only", "google": "--google-only", "g3": "--g3-only", "agents-call": "--agents-call-only",
            "agents-ecosystem": "--agents-ecosystem-only", "agents-messenger": "--agents-messenger-only",
            "agents-layout": "--agents-layout-only", "agents-birth": "--agents-birth-only", "agents-phone": "--agents-phone-only",
            "mascot": "--mascot-only", "agents-profile": "--agents-profile-only", "interface": "--interface-only",
            "interface-details": "--interface-details-only", "mobile-chrome": "--mobile-chrome-only",
            "agents-appearance": "--agents-appearance-only", "app-shell": "--app-shell-only", "g8": "--g8-only",
            "g10": "--g10-only", "g1": "--g1-only", "g4": "--g4-only", "g4-calendar": "--g4-calendar-only", "g5": "--g5-only",
            "g6": "--g6-only", "a13-detail": "--a13-detail-only", "g7": "--g7-only", "a14-settings": "--a14-settings-only",
            "mobile": "--mobile-only", "mobile-shell": "--mobile-shell-only", "g2": "--g2-only",
            "chat-references": "--chat-references-only", "desktop-layout": "--desktop-layout-only", "home": "--home-only",
            "media-viewer": "--media-viewer-only", "media-reply": "--media-reply-only", "makes": "--makes-only",
            "settings-desk": "--settings-desk-only", "composer-voice": "--composer-voice-only",
            "text-controls": "--text-controls-only"}
# Plain-language words for the units named after Part 2 groups, so file names can match them.
UNIT_WORDS = {"g1": "kip appearance home mascot", "g2": "chat composer attachments voice dictation artifact panes",
              "g3": "agents phone appearance village", "g4": "notes email", "g4-calendar": "calendar", "g5": "library documents vault",
              "g6": "tasks toolstore tool store cookbook", "g7": "settings", "g8": "admin settings users", "g10": "forge",
              "a13-detail": "toolstore tool store", "a14-settings": "settings", "interface": "interface composer drawers",
              "interface-details": "interface", "mobile-chrome": "mobile", "desktop-layout": "notes vault tasks",
              "media-viewer": "chat media viewer images video audio attachments artifact",
              "media-reply": "chat reply replies media viewer pictures video document tools",
              "makes": "makes pane design designs files artifact chat apps react sucrase chart runtime gallery library remix duplicate trash restore storage export draft drafts stream streaming",
              "settings-desk": "settings desk sections connections integrations account",
              "composer-voice": "composer voice dictate dictation open mic send forge bots chat mobiledictation",
              "text-controls": "chat composer permission permissions model picker approval text controls",
              "chat-popups": "chat popup popups menu menus panel panels popover",
              "makes-gallery": "makes gallery library remix duplicate trash restore export",
              "makes-stream": "makes stream streaming draft drafts", "browse": "browse browser",
              "chrome-shell": "chrome shell window titlebar backdrop", "shell": "shell switcher sidebar rail marks",
              "shell-speed": "shell speed switch", "layout-jank": "layout jank sidebar tabs strip history popout bots top bar smooth has", "settings-patch": "settings", "settings-integrations": "settings integrations connections",
              "home-tab-cards": "home cards tabs",
              "chat-trash": "chat chats trash restore recently deleted delete history drawer popout"}
SYNONYMS = {"agents": "bots", "agent": "bots", "bot": "bots", "frontdesk": "fdbot fdwork frontdesk kip", "kip": "frontdesk mascot",
            "redesign": "", "views": ""}

# The other Electron suites (run-electron-test.cjs names) and the files they exercise.
ELECTRON_SUITES = {
    "chat-smoke": ["static/js/views/chat.js", "static/js/chat*.js", "static/css/chat.css", "static/css/redesign-chat.css", "static/js/modelEffort*.js", "static/css/prompt-bar.css", "static/js/artifact*.js",
                   "static/js/makes*.js", "static/css/makes-pane.css", "static/css/makes-gallery.css"],
    "chat-scroll-checks": ["static/js/views/chat.js", "static/js/chatScrollAnchor.js", "static/js/chatTimeline.js", "static/js/forgeTranscript.js",
                           "static/js/sessionChat.js", "static/js/sideChat.js", "static/css/chat.css", "scripts/cli_backend_fixture.py"],
    "chat-speed-checks": ["static/js/views/chat.js", "static/js/chatScrollAnchor.js", "static/js/chatTimeline.js", "static/js/chatBackdrop.js",
                          "static/js/botsComposer.js", "static/js/sessionChat.js",
                          "static/js/sideChat.js", "static/css/chat.css", "static/css/style.css", "static/css/bots-composer.css",
                          "scripts/cli_backend_fixture.py", "scripts/chat-speed-checks.cjs"],
    "chat-bot-maker-checks": ["core/bot_maker_tools.py", "static/js/botCreatedCard.js", "static/js/agentHandoff.js",
                              "static/js/botsRowKinds.js", "scripts/cli_backend_fixture.py", "scripts/chat-bot-maker-checks.cjs"],
    "chat-team-maker-checks": ["core/bot_team_maker.py", "services/bot_team_drafts.py", "static/js/botTeamDraftCard.js",
                               "static/js/agentHandoff.js", "static/js/botsRowKinds.js", "scripts/cli_backend_fixture.py",
                               "scripts/chat-team-maker-checks.cjs"],
    "mobile-tabs-checks": ["static/js/mobile*.js", "static/css/mobile*.css", "static/css/redesign-mobile.css", "scripts/mobile-tabs-checks.cjs"],
    "remote-update-checks": ["static/js/remoteUpdate.js", "static/css/settings.css", "scripts/remote-update-checks.cjs"],
    "site-demo-checks": ["demo/*", "scripts/build_site_demo.py", "scripts/fixtures/bots-*-backend.cjs", "scripts/site-demo-checks.cjs"],
    "usage-screens-width-checks": ["static/js/usageScreens*.js", "static/css/usage-screens.css", "scripts/usage-screens-width-checks.cjs"],
    "ask-user-checks": ["static/js/*question*.js", "static/js/*askUser*.js", "static/css/question-prompt.css", "scripts/ask-user-checks.cjs"],
    "browser-smoke": ["electron/browser.js", "electron/studio-prepare.js", "electron/studio-pages.js", "static/js/browserPane.js",
                      "scripts/browser-smoke.cjs", "scripts/fixtures/studio-mock/*"],
    # Browse's cameras, microphones and screen sharing (2.3.0).
    "browse-media-checks": ["electron/browser-media.js", "electron/browser-permissions.js", "electron/browser-browse.js",
                            "electron/browser-ipc.js", "electron/browser-tabs.js", "scripts/browse-media-checks.cjs"],
    "preview-smoke": ["electron/forgePreview.js", "static/js/forgeAppPreview.js", "scripts/preview-smoke.cjs"],
    "bg-tasks-smoke": ["static/js/backgroundTasks.js", "static/css/background-tasks.css", "routes/background_task_routes.py", "scripts/bg-tasks-smoke.cjs"],
    "crm-smoke": ["tabs/crm/*", "scripts/crm-smoke.cjs"],
    "school-smoke": ["tabs/school/*", "scripts/school-smoke.cjs"],
    "call-reach-checks": ["services/call_reach.py", "services/app_reach.py", "services/chat_settings.py", "static/js/appReach.js", "static/js/settingChangeCard.js",
                          "static/js/deviceSettings.js", "scripts/call_reach_try.py", "scripts/call-reach-checks.cjs"],
    "swarm-smoke": ["static/js/swarm*.js", "static/js/views/swarm.js", "static/css/swarm.css", "scripts/swarm-smoke.cjs"],
    "usage-overlay-smoke": ["electron/usage-overlay*", "static/js/usage-overlay*.js", "static/js/notch*.js", "static/css/usage-overlay*", "static/css/notch-v2.css", "scripts/usage-overlay-smoke.cjs"],
    # The notch redesign (host feature notch_redesign): every state beside its board, dark and light.
    "notch-redesign-checks": ["static/js/notch*.js", "static/js/callNotchSetting.js", "electron/call-float.js", "static/css/notch-v2.css", "static/usage-overlay.html", "routes/notch_routes.py",
                              "electron/usage-overlay-preload.js", "scripts/notch-redesign-checks.cjs"],
    "roblox-smoke": ["tabs/roblox/*", "static/js/roblox*.js", "scripts/roblox-smoke.cjs"],
    # The web capture's checked proxy and request rules (design-quality follow-up 24, security fix pass 2026-12-06).
    "web-capture-checks": ["electron/webCaptureProxy.js", "electron/designRender.js", "scripts/web-capture-checks.cjs"],
    # Screen recordings for a film: the closed window, its clock and the backend that judges each field.
    "screen-recorder-checks": ["electron/screenRecorder.js", "electron/screenClock.js", "electron/makesFrameGuard.js", "core/video_screen_*.py", "core/video_recordings.py", "core/video_drawn.py",
                               "scripts/screen_recorder_smoke.py", "scripts/screen-recorder-checks.cjs"],
    # Three films of a second each, really rendered: a player file, font or picture the render window does not let through is red.
    "tiny-film-checks": ["electron/designRender.js", "static/motion/*", "core/video_render.py", "core/video_direction.py", "core/video_drawn.py", "core/three_vendor.py",
                         "core/middleware.py", "routes/video_routes.py", "scripts/screen_recorder_smoke.py", "scripts/tiny-film-checks.cjs"],
    "video-render-smoke": ["electron/designRender.js", "static/motion/*", "core/video_*.py", "core/ffmpeg_tools.py",
                           "core/design_render_bridge.py", "routes/video_routes.py", "scripts/video_render_smoke.py",
                           "scripts/video-render-smoke.cjs"],
    "studio-checks": ["tabs/studio/*", "static/motion/*", "static/js/studioEditor*.js", "static/js/studioShotList*.js", "static/js/studioTimeline.js", "static/js/studioSceneForm.js",
                      "static/css/studio-editor.css", "static/css/studio-video.css", "static/js/studioGaps.js", "scripts/studio-checks.cjs",
                      # Studio 2.4's pages (Create, Library, Shot plan, Delivery check, Compare cuts), all opened by these checks.
                      "static/js/studioPages.js", "static/js/studioCreate.js", "static/js/studioShotPlan.js",
                      "static/js/studioDelivery.js", "static/js/studioCompare.js", "static/css/studio-pages.css",
                      # The model button and its effort popup on the Studio home (2.4.0 prompt bar).
                      "static/js/modelEffort*.js", "static/css/prompt-bar.css"],
    "studio-content-checks": ["static/js/studioContent*.js", "static/css/studio-content.css", "static/css/studio-content-v2.css", "static/css/studio-editor.css", "scripts/studio-content-checks.cjs",
                              # Content is reached from Create through the Library (Studio 2.4).
                              "tabs/studio/view.js", "static/js/studioPages.js", "static/js/studioCreate.js", "static/css/studio-pages.css"],
    # A recording of an app as a shot: every state of the board in the real editor.
    "studio-screen-checks": ["static/js/studioScreen*.js", "static/js/studioShotOffers.js", "static/js/studioShotKinds.js", "static/js/studioTimeline.js", "static/js/studioVideo.js", "static/js/studioModelCard.js", "static/css/studio-video.css",
                             "static/motion/screen.js", "static/motion/bookends.js", "tabs/studio/view.js", "scripts/studio-screen-checks.cjs"],
    # The prebuilt tabs' screenshots against a mocked backend (run-electron-test.cjs had it, this map did not).
    "custom-tab-shots": ["scripts/custom-tab-shots.cjs"],
    "motion-engine-checks": ["static/motion/*", "scripts/motion-engine-checks.cjs"],
    # Real backend, real Chromium (2026-12-02: run-electron-test.cjs had them, this map did not).
    "account-switcher-checks": ["static/js/accountSwitcher.js", "static/css/account-switcher.css", "routes/auth_routes.py",
                                "scripts/account-switcher-checks.cjs"],
    "bot-reports-checks": ["static/js/botsActivityReport.js", "static/js/botsReport.js", "static/css/bots-report.css",
                           "scripts/fixtures/bot_reports_seed.py", "scripts/bot-reports-checks.cjs"],
    # Standalone checks that had no runner until 2026-12-02 (run-electron-test.cjs now starts them).
    "chat-typing-latency-checks": ["static/js/views/chat.js", "static/js/composerKeyboard.js", "static/js/sessionChat.js",
                                   "static/js/chatStream.js", "scripts/chat-typing-latency-checks.cjs"],
    "context-menu-checks": ["electron/contextMenu.js", "scripts/context-menu-checks.cjs"],
    "role-figures-checks": ["static/motion/*", "core/character_checks.py", "core/character_store.py", "scripts/role-figures-checks.cjs"],
    "routes-electron-checks": ["electron/lastAddress.js", "electron/chat-windows.js", "static/js/router.js", "static/js/routes.js",
                               "static/js/tabSwitcher.js", "static/js/windowTabs.js", "static/reserved-paths.json",
                               "scripts/routes-electron-checks.cjs"],
    "call-float-electron-checks": ["electron/call-float*.js", "electron/usage-overlay-focus.js", "electron/preload.js", "static/call-float.html",
                                   "static/js/callFloatWindow.js", "static/js/chatCallFloat.js", "static/js/chatCallDevices.js", "static/css/chat-call.css",
                                   "scripts/call-float-electron-checks.cjs"],
    "load-cut-off-checks": ["electron/load-errors.js", "electron/main.js", "scripts/load-cut-off-checks.cjs"],
    "electron-main-checks": ["electron/main.js", "electron/backend-wait.js", "electron/preload.js", "electron/instance.js", "electron/launch-flags.js",
                             "scripts/electron-main-checks.cjs", "scripts/notch-account-checks.cjs"],
    "side-browser-native-checks": ["electron/browser.js", "electron/browser-*.js", "electron/preload.js", "static/js/browserPane.js",
                                   "scripts/side-browser-native-checks.cjs"],
    "phone-header-checks": ["static/js/mobile*.js", "static/js/phoneRowDetails.js", "static/css/redesign-mobile.css",
                            "static/css/mobile*.css", "scripts/phone-header-checks.cjs"],
}
# Each suite's own script (scripts/<suite>.cjs) and every helper it loads or starts count too (script_users).


def git(*args):
    return subprocess.run(["git", *args], cwd=ROOT, capture_output=True, text=True, encoding="utf-8").stdout


def diff_base(base):
    return base or git("merge-base", "HEAD", "dev").strip() or "HEAD"


def changed_files(base):
    base = diff_base(base)
    files = set(git("diff", "--name-only", f"{base}...HEAD").split())
    for line in git("status", "--porcelain", "--untracked-files=all").splitlines():
        path = line[3:].strip().strip('"')
        if " -> " in path:
            path = path.split(" -> ")[1]
        files.add(path.replace("\\", "/"))
    return sorted(f for f in files if f and not f.startswith(("data/", "docs/demo/", ".venv", "node_modules")))


# -- test helpers in scripts/ -----------------------------------------------------------------------------------
REQUIRE = re.compile(r"""require\(\s*['"](\.{1,2}/[^'"]+)['"]\s*\)""")
_USERS = None


def launches(text, helper, quoted=False):
    """Whether a test's text starts or opens the scripts/ helper `helper`: by its file name (scripts/bg_tasks_scripted.py,
    path.join(__dirname, 'fixtures', 'browse-bridge-stub.cjs')) or as a uvicorn app (cli_backend_fixture:app).
    quoted: only a name inside a string, not one in a comment. Short names (view.js, routes.py) are too common to match."""
    if len(Path(helper).stem) <= 6:
        return False
    name = re.escape(Path(helper).name)
    if re.search(rf"""['"`]{re.escape(Path(helper).stem)}:""", text):
        return True
    return re.search(rf"""[/\\'"`]{name}['"`]""" if quoted else name, text) is not None


def script_users():
    """scripts/ file -> the scripts/ JavaScript files that require it or start it, directly. Cached."""
    global _USERS
    if _USERS is None:
        _USERS = {}
        scripts = [p for p in [*SCRIPTS.rglob("*.cjs"), *SCRIPTS.rglob("*.js"), *SCRIPTS.rglob("*.mjs")] if "node_modules" not in p.parts]
        helpers = [p.relative_to(ROOT).as_posix() for p in [*SCRIPTS.rglob("*.py"), *scripts]
                   if "__pycache__" not in p.parts and not p.name.startswith(("test_", "test-"))
                   and not any(part.startswith(".tab-test-") for part in p.parts)]
        # Both launch patterns need the literal stem, so skip the regexes for helpers a script cannot name.
        candidates = [(p, Path(p).stem) for p in helpers if len(Path(p).stem) > 6]
        for path in scripts:
            rel = path.relative_to(ROOT).as_posix()
            text = path.read_text(encoding="utf-8", errors="replace")
            for spec in REQUIRE.findall(text):
                target = (path.parent / spec).resolve()
                for candidate in (target, target.with_name(target.name + ".cjs"), target.with_name(target.name + ".js")):
                    if candidate.is_file() and candidate.is_relative_to(ROOT):
                        _USERS.setdefault(candidate.relative_to(ROOT).as_posix(), set()).add(rel)
                        break
            for helper, stem in candidates:
                if helper != rel and stem in text and launches(text, helper, quoted=True):
                    _USERS.setdefault(helper, set()).add(rel)
    return _USERS


# The runners: what loads them is not a dependent of everything they load (ui-smoke.cjs's own map, smoke_map, says
# which unit runs which check).
SCRIPT_HUBS = {"scripts/ui-smoke.cjs", "scripts/run-electron-test.cjs"}


def script_dependents(f):
    """Every scripts/ JavaScript file that loads or starts `f`, through any chain of helpers, stopping at the runners."""
    users, seen, stack = script_users(), set(), [f]
    while stack:
        current = stack.pop()
        if current in SCRIPT_HUBS and current != f:
            continue
        for user in users.get(current, ()):
            if user not in seen:
                seen.add(user)
                stack.append(user)
    return seen


# -- Python -----------------------------------------------------------------------------------------------------
def python_modules():
    mods = {}
    for folder in ("core", "services", "routes", "mcp_servers", "scripts", "tabs"):
        for path in (ROOT / folder).rglob("*.py"):
            # A suite running beside this one keeps its data in scripts/.tab-test-*, and deletes it when it ends.
            if any(part in ("__pycache__", "node_modules") or part.startswith(".tab-test-") for part in path.parts):
                continue
            rel = path.relative_to(ROOT).with_suffix("")
            name = ".".join(rel.parts[:-1] if rel.name == "__init__" else rel.parts)
            mods[name] = path
    mods["app"] = ROOT / "app.py"
    return mods


def imports_of(path, mods, source=None):
    try:
        tree = ast.parse(source if source is not None else path.read_text(encoding="utf-8", errors="replace"))
    except SyntaxError:
        return set(), set()
    top, lazy = set(), set()
    package = ".".join(path.relative_to(ROOT).with_suffix("").parts[:-1])
    inside = set()  # nodes inside a function: imported only when that function runs
    for fn in ast.walk(tree):
        if isinstance(fn, (ast.FunctionDef, ast.AsyncFunctionDef, ast.Lambda)):
            inside.update(id(n) for n in ast.walk(fn) if n is not fn)
    for node in ast.walk(tree):
        names = []
        if isinstance(node, ast.Import):
            names = [a.name for a in node.names]
        elif isinstance(node, ast.ImportFrom):
            module = node.module or ""
            if node.level:
                parts = package.split(".")[: len(package.split(".")) - node.level + 1] if package else []
                module = ".".join([p for p in parts if p] + ([module] if module else []))
            names = [module] + [f"{module}.{a.name}" for a in node.names]
        elif isinstance(node, ast.Call) and getattr(node.func, "attr", None) == "import_module" and node.args and isinstance(node.args[0], ast.Constant):
            names = [str(node.args[0].value)]
        for name in names:
            # A test in scripts/ imports its sibling helpers by bare name (scripts/ is on its path):
            # `import bots_routine_test_support`, `from realtime_mock import ...`.
            if package == "scripts" and name not in mods and f"scripts.{name}" in mods:
                name = f"scripts.{name}"
            while name:
                if name in mods:
                    (lazy if id(node) in inside or isinstance(node, ast.Call) else top).add(name)
                    break
                name = name.rpartition(".")[0]
    return top, lazy - top


# Modules that import nearly everything (the app, the tool registry): a test that reaches a change only through one
# of them is not testing it, so the search does not pass through them.
PY_HUBS = {"app", "core.tool_registry"}
JS_HUBS = {"static/js/app.js"}


def reach(start, top, lazy, hubs):
    """What `start` loads: module-level imports all the way down, plus what the test itself imports inside its
    functions. Imports inside the app's own functions run on some paths only; following them connects every
    module to every other (core.permissions lazily loads the routine runner, so every chat test "used" it)."""
    seen, stack = set(), [start, *lazy.get(start, ())]
    while stack:
        current = stack.pop()
        if current in seen:
            continue
        seen.add(current)
        if current in hubs and current != start:
            continue
        stack.extend(top.get(current, ()))
    return seen


def python_tests(changed, dependency_index=None):
    mods = python_modules()
    edges = (dependency_index(mods) if dependency_index else
             {name: imports_of(path, mods) for name, path in mods.items()})
    top = {n: e[0] for n, e in edges.items()}
    lazy = {n: e[1] for n, e in edges.items()}
    changed_mods = {name for name, path in mods.items() if path.relative_to(ROOT).as_posix() in changed}
    chosen = {}
    for test in python_suites():
        seen = reach(f"scripts.{test.stem}", top, lazy, PY_HUBS)
        why = sorted(changed_mods & seen)
        text = None
        for f in changed:
            # A file of a fixture folder the test names (scripts/fixtures/tabs/job_tracker/routes.py: test_tabs.py names job_tracker).
            if f.startswith("scripts/fixtures/") and len(Path(f).parts) > 3:
                text = text if text is not None else test.read_text(encoding="utf-8", errors="replace")
                if any(len(d) > 6 and re.search(rf"""['"/\\]{re.escape(d)}['"/\\]""", text) for d in Path(f).parts[2:-1]):
                    why.append(f + " (a fixture folder the test names)")
                    continue
            if f.endswith(".py"):
                # A scripts/ helper the test starts as a process, which the import graph never sees
                # (test_kairos_cli_live.py runs cli_backend_fixture:app under uvicorn).
                if f.startswith("scripts/") and not Path(f).name.startswith("test_") and ".".join(Path(f).with_suffix("").parts) not in seen:
                    text = text if text is not None else test.read_text(encoding="utf-8", errors="replace")
                    if launches(text, f):
                        why.append(f + " (started by the test)")
                continue
            text = text if text is not None else test.read_text(encoding="utf-8", errors="replace")
            # A JavaScript helper reached through a script the test runs (node scripts/x.cjs, which requires it).
            if f.startswith("scripts/") and any(Path(d).name in text for d in script_dependents(f) - SCRIPT_HUBS):
                why.append(f + " (through a script the test runs)")
                continue
            if f in text or Path(f).name in text and len(Path(f).stem) > 6 and Path(f).stem not in ("index", "manifest", "README"):
                why.append(f)
        if f"scripts/{test.name}" in changed:
            why.append("the test itself")
        if why:
            chosen[test.name] = why
    return chosen


# -- Node unit tests -------------------------------------------------------------------------------------------
JS_IMPORT = re.compile(r"""(?:import\s[^'"]*?from\s*|import\s*\(\s*|require\(\s*|export\s[^'"]*?from\s*)['"]([^'"]+)['"]""")
FILE_REF = re.compile(r"""['"`]([\w./@-]+\.(?:m?js|cjs|css|json|py|html))['"`]""")


def js_graph():
    graph = {}
    for path in list((ROOT / "static").rglob("*.js")) + list((ROOT / "tabs").rglob("*.js")) + list((ROOT / "demo").rglob("*.js")):
        if "vendor" in path.parts or "node_modules" in path.parts:
            continue
        rel = path.relative_to(ROOT).as_posix()
        text = path.read_text(encoding="utf-8", errors="replace")
        deps, lazy = set(), set()
        for match in JS_IMPORT.finditer(text):
            spec = match.group(1)
            if spec.startswith("."):
                target = (path.parent / spec).resolve()
                spec = target.relative_to(ROOT).as_posix() if target.is_relative_to(ROOT) else spec
            elif spec.startswith("/static/"):
                spec = spec.lstrip("/")
            else:
                continue
            (lazy if match.group(0).lstrip().startswith("import(") or "import (" in match.group(0) else deps).add(spec)
        graph[rel] = (deps, lazy - deps)
    return graph


# Plain-Node checks named *-checks.cjs or *-tests.cjs (no Electron, no browser) run with the Node tests
# (2026-12-02: nothing ran them, so a change to them or to what they load picked nothing).
# library-controls-checks.cjs: the Library's custom controls (Library Redesign, phase 1); it names its files,
# so a change to the Library parts, their stylesheet or the components page selects it.
NODE_CHECKS = ["artifact-foreign-state-checks.cjs", "css-root-has-checks.cjs", "ecosystem-model-checks.cjs", "library-controls-checks.cjs",
               "mobile-notification-checks.cjs", "speech-segments-checks.cjs"]


def node_test_files():
    return sorted(set(SCRIPTS.glob("test_*.cjs")) | set(SCRIPTS.glob("test-*.cjs")) | set(SCRIPTS.glob("test_*.mjs"))
                  | set(SCRIPTS.glob("*-tests.cjs")) | {SCRIPTS / n for n in NODE_CHECKS})


def node_tests(changed):
    graph = js_graph()
    top = {k: v[0] for k, v in graph.items()}
    lazy = {k: v[1] for k, v in graph.items()}
    by_name = {}
    for rel in graph:
        by_name.setdefault(Path(rel).name, []).append(rel)
    chosen = {}
    tests = node_test_files()
    for test in tests:
        text = test.read_text(encoding="utf-8", errors="replace")
        refs = set()
        for ref in FILE_REF.findall(text) + JS_IMPORT.findall(text):
            clean = ref.lstrip("./").replace("../", "")
            if (ROOT / clean).exists():
                refs.add(clean)
            for rel in by_name.get(Path(ref).name, []):
                refs.add(rel)
        seen = set()
        for ref in refs:
            seen |= reach(ref, top, lazy, JS_HUBS)
        why = sorted(set(changed) & seen)
        why += [f + " (it loads or reads it)" for f in changed if f.startswith("scripts/") and f not in why
                and f"scripts/{test.name}" in script_dependents(f)]
        if test.name == "test_ui_empty_children.cjs": why += [f + " (it reads every UI file)" for f in changed if re.fullmatch(r"static/js/(?!vendor/).+\.m?js", f)]
        if f"scripts/{test.name}" in changed:
            why.append("the test itself")
        if why:
            chosen[test.name] = why
    return chosen


# -- UI ---------------------------------------------------------------------------------------------------------
# Area checks that only run through their own flag (the full ui-smoke run never calls them) and fail on unchanged
# `dev`: never picked until fixed; --list names them when a change touches their area. Empty since 2026-11-10
# (fix/test-bar): g3 and interface were brought up to date; mobile, mobile-chrome, g8, g10, a14-settings, g6 and
# g7 pass on dev again (fixed by later work).
STALE = {}

# Units the default (flag-less) ui-smoke run already goes through, read from scripts/ui-smoke.cjs (the Bots checks
# are all in it too). Every other unit only runs behind its own flag, so --full runs it after the full ui-smoke:
# the release gate then covers every area. A new unit is flag-only until it is listed here, so the gate errs toward
# running more, never less.
IN_DEFAULT_RUN = {"design", "google", "mascot", "agents-layout", "agents-birth", "agents-phone", "agents-profile",
                  "agents-appearance", "app-shell", "g4-calendar", "home", "media-viewer", "media-reply", "chat-references", "mobile-shell", "makes",
                  "chat-popups", "makes-gallery", "makes-stream", "browse", "settings-patch", "settings-integrations", "shell-speed",
                  "home-tab-cards"}
SMOKE = SCRIPTS / "ui-smoke.cjs"
# The full run's parts (ui-smoke-parts.cjs): a check module no --<area>-only flag runs is checked by its part.
PART_UNITS = {"part-1": "--part=1", "part-2": "--part=2", "part-3": "--part=3", "part-4": "--part=4"}


def smoke_flags(text=None):
    """Every --<area>-only flag ui-smoke.cjs answers (not --boot-only, --bots-only or a Bots check's own)."""
    text = text if text is not None else SMOKE.read_text(encoding="utf-8")
    names = set(re.findall(r"process\.argv\.includes\('--([a-z0-9-]+)-only'\)", text))
    return sorted(n for n in names if n not in ("boot", "bots") and not n.startswith("bots-"))


def smoke_map(units):
    """unit (a flag unit or part-N) -> the scripts/ check modules ui-smoke.cjs runs for it. A flag's block is its
    `if (process.argv.includes('--<area>-only')) {` up to the `}` at the same indent, plus a require on the line just
    before it (--chat-references-only runs the check above its flag); a part's runs from `if (inPart(N))` to its
    partDone(N, ...).
    Modules loaded once at the top under a name (designChecks, textControls) count where the name is used."""
    lines = SMOKE.read_text(encoding="utf-8").splitlines()
    named = {}
    for line in lines:
        m = re.match(r"\s*const\s+(\w+)\s*=\s*require\('\./([\w.-]+)'\)", line)
        if m:
            named[m.group(1)] = m.group(2)
    def modules(block):
        found = set()
        for line in block:
            # require('./x.cjs') and a module chosen in the call (require(flag ? './a-checks.cjs' : './b-checks.cjs')).
            found.update(m if m.endswith((".cjs", ".js")) else m + ".cjs" for m in re.findall(r"require\('\./([\w.-]+)'\)", line))
            found.update(re.findall(r"'\./([\w.-]+\.cjs)'", line))
            found.update(module for name, module in named.items() if re.search(rf"\b{name}\b[.(]", line))
        return {f"scripts/{m}" for m in found}
    return {unit: set().union(*(modules(lines[a:b]) for a, b in spans)) if spans else set()
            for unit, spans in smoke_spans(units, lines).items()}


def smoke_spans(units, lines=None):
    """unit (a flag unit or part-N) -> the (start, end) line slices of ui-smoke.cjs that run it (0-based, end
    exclusive): smoke_map's blocks."""
    lines = lines if lines is not None else SMOKE.read_text(encoding="utf-8").splitlines()
    def block_end(i):
        indent = len(lines[i]) - len(lines[i].lstrip())
        return next((j + 1 for j in range(i + 1, len(lines))
                     if lines[j].strip().startswith("}") and len(lines[j]) - len(lines[j].lstrip()) == indent), len(lines))
    out = {}
    for unit, flag in {**units, **PART_UNITS}.items():
        if unit.startswith("bots-"):
            continue
        part = unit.startswith("part-")
        needle = f"inPart({flag[-1]})" if part else f"process.argv.includes('{flag}')"
        spans = []
        for i, line in enumerate(lines):
            if needle not in line or "if (" not in line:
                continue
            # A part's body is not indented: it runs to its partDone(N, ...).
            end = (next((j + 1 for j in range(i, len(lines)) if f"partDone({flag[-1]}," in lines[j]), len(lines))
                   if part else block_end(i))
            first = i - 1 if not part and i and lines[i - 1].strip().startswith("await require(") else i
            spans.append((first, end))
        out[unit] = spans
    return out


def ui_units():
    units = {k: v for k, v in UI_FLAGS.items() if k not in STALE}
    for name in smoke_flags():
        if name not in STALE:
            units.setdefault(name, f"--{name}-only")
    for check in sorted(SCRIPTS.glob("bots-*-checks.cjs")):
        name = check.name[len("bots-"):-len("-checks.cjs")]
        units[f"bots-{name}"] = f"--bots-{name}-only"
    return units


def words(text):
    parts = re.split(r"[^a-z0-9]+", re.sub(r"([a-z])([A-Z])", r"\1 \2", text).lower())
    out = set()
    for part in parts:
        if len(part) >= 4:
            out.add(part)
            out.update(SYNONYMS.get(part, "").split())
    return out


def unit_words(name):
    return words(name) | set(UNIT_WORDS.get(name, "").split())


# A file every screen loads at start (app.js, slashCommands.js, style.css) could break any screen. Rather than the
# whole run, these core screens check it (about 2 minutes); the release gate runs the rest.
CORE_UNITS = ["app-shell", "interface-details", "home", "desktop-layout", "mobile-shell", "chat-references"]


def diff_lines(path, base, commit=None):
    """What the change did to `path`: (line numbers in the file as it is now, 1-based; the added lines' text; the
    removed lines' text). A pure deletion counts the lines on either side of it."""
    out = git("diff", "-U0", *([f"{commit}^", commit] if commit else [base]), "--", path)
    nums, added, removed = set(), [], []
    for line in out.splitlines():
        m = re.match(r"@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@", line)
        if m:
            start, count = int(m.group(1)), int(m.group(2) if m.group(2) is not None else 1)
            nums.update(range(start, start + count) if count else (start, start + 1))
        elif line.startswith("+") and not line.startswith("+++"):
            added.append(line[1:])
        elif line.startswith("-") and not line.startswith("---"):
            removed.append(line[1:])
    return nums, added, removed


def suite_names(lines):
    """The Electron suites the changed lines of run-electron-test.cjs name. A line listing three or more (SUITES)
    counts only the names added to it or taken from it, not every name it lists."""
    def names(line):
        return {s for s in [*ELECTRON_SUITES, "ui-smoke"] if re.search(rf"(?<![\w-]){re.escape(s)}(?![\w-])", line)}
    added, removed = lines
    found, listed_add, listed_rm = set(), set(), set()
    for text, listed in ((added, listed_add), (removed, listed_rm)):
        for line in text:
            hit = names(line)
            (listed if len(hit) >= 3 else found).update(hit)
    return found | (listed_add ^ listed_rm)


def tooling_selection(f, units, base, commit=None):
    """A change to the Electron test machinery: only what it touches, never the whole app (David, 2026-12-10).
    Returns (ui-smoke unit -> why, other Electron suite -> why)."""
    core = [u for u in CORE_UNITS if u in units]
    ui, other = {}, {}
    if f == "scripts/ui-smoke.cjs":
        nums = diff_lines(f, base, commit)[0]
        text = SMOKE.read_text(encoding="utf-8").splitlines()
        spans = smoke_spans(units, text)
        mods = smoke_map(units)
        # A part of the full run calls checks that also have their own flag (`await require('./top-bar-checks.cjs')(...)
        # // the same run as --top-bar-only`). A changed stretch of a part that calls such a check, and asserts nothing
        # itself, runs that check's flag, not the whole part.
        hunks, current = [], []
        for n in sorted(nums):
            if current and n != current[-1] + 1:
                hunks.append(current)
                current = []
            current.append(n)
        hunks += [current] if current else []
        lines_of = {}
        for hunk in hunks:
            body = [text[n - 1] for n in hunk if 0 < n <= len(text)]
            called = {f"scripts/{m}" for line in body for m in re.findall(r"require\('\./([\w.-]+\.cjs)'\)", line)}
            owners = [u for u, ms in mods.items() if not u.startswith("part-") and ms & called]
            for n in hunk:
                inside = [u for u, sp in spans.items() if any(a <= n - 1 < b for a, b in sp)]
                flags = [u for u in inside if not u.startswith("part-")]
                if not flags and owners and not any("assert" in line for line in body):
                    flags = owners
                for u in flags or inside or core:
                    lines_of.setdefault((u, bool(flags or inside)), []).append(n)
        for (u, own), ns in lines_of.items():
            where = f"{f} line{'s' if len(ns) > 1 else ''} {', '.join(map(str, ns[:6]))}{' ...' if len(ns) > 6 else ''}"
            ui.setdefault(u, []).append(where + ("" if own else " (shared code: the core screens)"))
        if any(not own for _, own in lines_of):
            # Its shared code (the harness and fake backend) is also read by suites that reuse it (mobile-tabs-checks,
            # phone-header-checks).
            for suite in ELECTRON_SUITES:
                if suite not in STALE_SUITES and f"scripts/{suite}.cjs" in script_dependents(f):
                    other[suite] = [f"{f} (shared harness code it reuses)"]
    elif f == "scripts/run-electron-test.cjs":
        found = suite_names(diff_lines(f, base, commit)[1:])
        for s in sorted(found - {"ui-smoke"}):
            other[s] = [f"{f} (its lines for {s})"]
        if "ui-smoke" in found:
            for u in core:
                ui.setdefault(u, []).append(f"{f} (how ui-smoke runs: the core screens)")
        if not found:
            ui["boot"] = [f"{f} (names no suite: the boot check)"]
    elif f == "scripts/bots-check-support.cjs":
        for u in units:
            if u.startswith("bots-"):
                ui[u] = [f"{f} (the Bots checks' helper)"]
    elif f == "demo/fixtures.js":
        for u in core:
            ui[u] = [f"{f} (the fake backend: the core screens)"]
    else:  # ui-smoke-parts.cjs, electron-exit.cjs, electron-slots.*: how a run starts and ends
        ui["boot"] = [f"{f} (how a run starts and ends: the boot check)"]
    return ui, other


def ui_selection(changed, units, coverage, base=None, commit=None):
    boot = set(coverage.get("_boot", []))
    known = set(coverage.get("_files", []))  # every front-end file when the map was recorded
    chosen = {}
    runs = None
    def add(unit, why):
        chosen.setdefault(unit, []).append(why)
    for f in changed:
        if f in UI_TOOLING:
            for u, whys in tooling_selection(f, units, base, commit)[0].items():
                for why in whys:
                    add(u, why)
            continue
        if f.startswith("scripts/"):
            m = re.fullmatch(r"scripts/bots-(.+)-checks\.cjs", f)
            if m and f"bots-{m.group(1)}" in units:
                add(f"bots-{m.group(1)}", "the check itself")
                continue
            if f.startswith("scripts/fixtures/bots-") and f.endswith("-backend.cjs"):
                for u in units:
                    if u.startswith("bots-"):
                        add(u, f)
                continue
            if Path(f).name.startswith(("test_", "test-")):
                continue
            # The check module itself, or a helper of the checks that load it (overlap-check.cjs, g4-backend.cjs).
            runs = runs if runs is not None else smoke_map(units)
            checks = {f, *script_dependents(f)}
            flag_units = [u for u, mods in runs.items() if not u.startswith("part-") and mods & checks]
            if "scripts/ui-smoke.cjs" in script_users().get(f, ()) and not f.endswith("-checks.cjs") and not flag_units:
                # ui-smoke.cjs loads it itself, not as a check (shell-support.cjs, a fixture), and no area block uses
                # it by name: the core screens, not the whole app (David, 2026-12-10).
                for u in CORE_UNITS:
                    if u in units:
                        add(u, f + " (loaded by ui-smoke.cjs: the core screens)")
                continue
            bots = [f"bots-{c[len('scripts/bots-'):-len('-checks.cjs')]}" for c in checks
                    if re.fullmatch(r"scripts/bots-.+-checks\.cjs", c)]
            bots = [u for u in bots if u in units]
            for u in flag_units + bots:
                add(u, "the check itself" if f in runs.get(u, ()) else f + " (a helper of its checks)")
            if not flag_units and not bots:
                for u, mods in runs.items():
                    if u.startswith("part-") and mods & checks:
                        add(u, f + " (only the full run checks it: that part)")
            continue
        if not f.startswith(("static/", "tabs/", "demo/")):
            continue
        users = [u for u, files in coverage.items() if u in units and f in files]
        near = [u for u in units if words(Path(f).stem) & unit_words(u)]
        if f in boot:
            # What each unit used of it (ui_line_coverage.py, 2026-12-16): the rules or lines this change touches.
            narrowed, why = ui_line_coverage.resolve(f, diff_base(base), commit, units) if coverage else (None, "")
            if narrowed is not None:
                for u in sorted(narrowed) or ["boot"]:
                    add(u, f + (f" ({why})" if narrowed else f" ({why}: no unit's pages could match it; the boot check only)"))
                continue
            for u in near or [u for u in CORE_UNITS if u in units]:
                add(u, f + (" (loaded at start; by name)" if near else " (loaded at start: the core screens)"))
        elif users:
            for u in users:
                add(u, f)
        elif coverage and f in known:
            add("boot", f + " (no ui-smoke unit loads it: the boot check only)")
        elif near:
            for u in near:
                add(u, f + (" (new since the coverage map; by name)" if coverage else " (no coverage map yet; by name)"))
        else:
            add("boot", f + " (no coverage and no name match: the boot check only)")
    return chosen, False


# Electron suites that fail on unchanged `dev`; skipped and named until fixed. Empty since 2026-11-10: roblox-smoke
# (a stale shared read in the Roblox tab) and bg-tasks-smoke (its harness hashed the whole checkout) are fixed.
STALE_SUITES = {}


def electron_selection(changed, units, base=None, commit=None):
    chosen = {}
    tooling = {}
    for f in changed:
        if f in UI_TOOLING:
            for suite, why in tooling_selection(f, units, base, commit)[1].items():
                tooling.setdefault(suite, []).extend(why)
    for suite, globs in ELECTRON_SUITES.items():
        if suite in STALE_SUITES:
            continue
        hits = [f for f in changed if f not in UI_TOOLING and (any(fnmatch.fnmatch(f, g) for g in globs)
                or f == f"scripts/{suite}.cjs" or f.startswith("scripts/") and f"scripts/{suite}.cjs" in script_dependents(f))]
        if hits or suite in tooling:
            chosen[suite] = hits + tooling.get(suite, [])
    return chosen


# -- running ----------------------------------------------------------------------------------------------------
def run(cmd, timeout=1800):
    t0 = time.time()
    try:
        r = subprocess.run(cmd, cwd=ROOT, capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=timeout,
                           env={**os.environ, "PYTHONUTF8": "1"})
        code, out = r.returncode, (r.stdout or "") + (r.stderr or "")
    except subprocess.TimeoutExpired:
        code, out = "timeout", ""
    return code, out, round(time.time() - t0, 1)


def pid_alive(pid):
    """Whether process `pid` is still running. (On Windows os.kill(pid, 0) would end the process, so it asks the OS.)"""
    if os.name == "nt":
        import ctypes
        handle = ctypes.windll.kernel32.OpenProcess(0x1000, False, int(pid))  # PROCESS_QUERY_LIMITED_INFORMATION
        if not handle:
            return ctypes.windll.kernel32.GetLastError() == 5  # access denied: it exists
        code = ctypes.c_ulong()
        ok = ctypes.windll.kernel32.GetExitCodeProcess(handle, ctypes.byref(code))
        ctypes.windll.kernel32.CloseHandle(handle)
        return bool(ok) and code.value == 259  # STILL_ACTIVE
    try:
        os.kill(int(pid), 0)
        return True
    except ProcessLookupError:
        return False
    except PermissionError:
        return True


def slot_count():
    """KAIROS_ELECTRON_SLOTS, else the shared default (electron-slots.json)."""
    try:
        n = int(os.environ.get("KAIROS_ELECTRON_SLOTS", ""))
    except ValueError:
        n = 0
    return n if n >= 1 else int(SLOTS_CONFIG["defaultSlots"])


def slot_path(slot):
    """Slot 1 keeps the old folder name, so a runner on an older branch (which knows only it) still waits for it."""
    return LOCK if slot == 1 else LOCK.with_name(f"{LOCK.name}.{slot}")


def serial_only(cmd):
    """Whether a run-electron-test.cjs command must run alone (electron-slots.json serialOnly); ui-smoke only for its
    full run or a --part run, as electron-slots.cjs isSerialOnly."""
    suite, args = cmd[0], cmd[1:]
    if suite not in SLOTS_CONFIG["serialOnly"]:
        return False
    if suite != "ui-smoke":
        return True
    picked = any(re.match(r"^--.+-only$|^--(changed|list|dry|makes-shots|agents-phone-report|agents-layout-captures|agents-layout-before)$", a)
                 for a in args)
    return not picked or any(a == "--part" or a.startswith("--part=") for a in args)


def lock_owner(slot=1):
    """The slot's owner.json as a dict, or None when it has none or it cannot be read."""
    try:
        owner = json.loads((slot_path(slot) / "owner.json").read_text(encoding="utf-8"))
        int(owner["pid"])
        return owner
    except (OSError, ValueError, KeyError, TypeError):
        return None


def lock_is_stale(slot=1):
    """The same rule as electron-slots.cjs: the owner process is gone, or (no owner.json) the slot is older than
    staleMinutes (45)."""
    owner = lock_owner(slot)
    if owner:
        return not pid_alive(int(owner["pid"]))
    try:
        return time.time() - slot_path(slot).stat().st_mtime > SLOTS_CONFIG["staleMinutes"] * 60
    except OSError:
        return False


def describe_slot(slot):
    owner = lock_owner(slot)
    if not owner:
        return f"slot {slot} ({slot_path(slot)}, no owner named)"
    extra = "".join(f", {owner[k]}" for k in ("suite", "worktree") if owner.get(k))
    return f"slot {slot} (process {owner['pid']}, started {owner.get('started', '?')}{extra}{', serial-only' if owner.get('serial') else ''})"


def take_slot(slot, count, serial, suite):
    """One attempt at one slot: True when this process now owns it (a stale slot is cleared first)."""
    path = slot_path(slot)
    path.parent.mkdir(parents=True, exist_ok=True)
    for _ in range(2):
        try:
            path.mkdir(exist_ok=False)
        except FileExistsError:
            if lock_is_stale(slot):
                print(f"Clearing stale Electron test slot {slot} ({path}; its run is no longer going).", flush=True)
                shutil.rmtree(path, ignore_errors=True)
                continue
            return False
        (path / "owner.json").write_text(json.dumps({
            "pid": os.getpid(), "started": time.strftime("%Y-%m-%dT%H:%M:%S"), "worktree": str(ROOT), "slot": slot,
            "of": count, "serial": serial, "suite": suite}), encoding="utf-8")
        return True
    return False


def take_lock(all_slots=False, suite="test_changed.py"):
    """Wait for an Electron test slot (every slot, in slot order, when all_slots: a serial-only item is in the plan) as
    long as other live runs hold them, saying so at once, when what it waits for changes, and every 10 minutes
    (2026-12-02: it used to give up silently after an hour). A slot left by a killed run is cleared. A one-slot wait
    leaves free slots to a serial-only run that is waiting for every slot. owner.json names this process, so the Node
    runner can tell the slot is live."""
    count, t0, said, last = slot_count(), time.time(), None, 0.0

    def say(text):
        nonlocal said, last
        if text != said or time.time() - last >= 600:
            print(f"{text} (waited {round((time.time() - t0) / 60)} min)", flush=True)
            said, last = text, time.time()

    if all_slots:
        for slot in range(1, count + 1):
            while not take_slot(slot, count, True, suite):
                held = f"holding slot {', '.join(map(str, HELD_SLOTS))}, " if HELD_SLOTS else ""
                say(f"Serial-only plan needs all {count} Electron test slots: {held}waiting for {describe_slot(slot)}.")
                time.sleep(5)
            HELD_SLOTS.append(slot)
    else:
        while True:
            serial = [describe_slot(s) for s in range(1, count + 1)
                      if (o := lock_owner(s)) and o.get("serial") and int(o["pid"]) != os.getpid() and pid_alive(int(o["pid"]))]
            got = None if serial else next((s for s in range(1, count + 1) if take_slot(s, count, False, suite)), None)
            if got:
                HELD_SLOTS.append(got)
                break
            taken = [d + ": a serial-only run, which gets every slot first" for d in serial] or \
                    [describe_slot(s) for s in range(1, count + 1)]
            say(f"Waiting for an Electron test slot ({count} in all); taken: {'; '.join(taken)}.")
            time.sleep(5)
    print(f"{'Got' if said else 'Took'} Electron test slot {', '.join(map(str, HELD_SLOTS))} of {count}"
          + (f" after {round((time.time() - t0) / 60, 1)} min." if said else "."), flush=True)
    return True


def release_lock():
    """Remove only the slots whose owner.json names this process; someone may already have cleared one, and that must
    not crash the summary."""
    for slot in list(HELD_SLOTS):
        owner = lock_owner(slot)
        if owner and int(owner["pid"]) == os.getpid():
            shutil.rmtree(slot_path(slot), ignore_errors=True)
        HELD_SLOTS.remove(slot)


def failure_tail(name, out):
    """The end of a failed run's output for the summary; the whole of it goes to data/test-changed/<name>.log
    (2026-12-02: 1,500 characters of a backend's request log hid why side-browser-native-checks failed)."""
    folder = ROOT / "data" / "test-changed"
    folder.mkdir(parents=True, exist_ok=True)
    log = folder / (re.sub(r"[^\w.-]+", "_", name) + ".log")
    log.write_text(out or "", encoding="utf-8")
    return (out or "")[-1500:] + f"\n(whole output: {log.relative_to(ROOT)})"


def smoke_limit(args):
    """Seconds for a ui-smoke run in parts, from the parts' own limits (ui-smoke-parts.cjs), or None for any other run.
    The runner ends a part at its limit and says which one it was, so this script's own limit comes after it: three
    minutes per part for its start and end."""
    if args[0] != "ui-smoke":
        return None
    said = subprocess.run(["node", "-e", "const { PARTS, isFullRun, partOf } = require('./scripts/ui-smoke-parts.cjs'), args = JSON.parse(process.argv[1]), part = partOf(args);"
                           "console.log(JSON.stringify(PARTS.filter(p => part ? p.part === part : isFullRun(args)).map(p => p.limit)))",
                           json.dumps(args[1:])], cwd=ROOT, capture_output=True, text=True, encoding="utf-8", timeout=60)
    if said.returncode:
        raise RuntimeError("ui-smoke-parts.cjs gave no limits: " + said.stderr.strip()[-400:])
    limits = json.loads(said.stdout)
    return sum((limit + 3) * 60 for limit in limits) or None


def electron(args, timeout=None):
    timeout = timeout or smoke_limit(args) or 2400
    # 2026-11-10: this script already holds the lock, so the runner must not wait on it.
    # Without this flag every Electron run here waited forever on its own parent's lock.
    os.environ["JARVIS_ELECTRON_LOCK_HELD"] = "1"
    os.environ["JARVIS_ELECTRON_SLOT"] = ",".join(map(str, HELD_SLOTS))
    if args[0] == "bg-tasks-smoke":
        return bg_tasks(args[1:], timeout)
    return run(["node", "scripts/run-electron-test.cjs", *args], timeout)


def bg_tasks(extra, timeout):
    """bg-tasks-smoke runs against its scripted backend (bg_tasks_scripted.py), whose last startup line is JSON
    naming the port, session and data folder."""
    import socket
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        port = s.getsockname()[1]
    t0 = time.time()
    harness = subprocess.Popen([str(PY), "-X", "utf8", "scripts/bg_tasks_scripted.py", "--port", str(port)], cwd=ROOT,
                               stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, encoding="utf-8", errors="replace")
    try:
        start, seen = None, []
        while start is None and time.time() - t0 < 120:
            line = harness.stdout.readline()
            if not line:
                break
            seen.append(line)
            if line.lstrip().startswith("{") and '"sessionId"' in line:
                start = json.loads(line)
        if start is None:
            return 1, "bg_tasks_scripted.py gave no startup line:\n" + "".join(seen[-30:]), round(time.time() - t0, 1)
        import threading  # keep reading its log so a full pipe never stalls it
        threading.Thread(target=lambda: seen.extend(harness.stdout), daemon=True).start()
        code, out, _ = run(["node", "scripts/run-electron-test.cjs", "bg-tasks-smoke", f"--bg-url=http://127.0.0.1:{port}",
                            f"--bg-session={start['sessionId']}", f"--bg-data-dir={start['dataDir']}",
                            f"--surface={start['surface']}", *extra], timeout)
        return code, out, round(time.time() - t0, 1)
    finally:
        harness.terminate()
        try:
            harness.wait(15)
        except subprocess.TimeoutExpired:
            harness.kill()


def refresh_coverage(units, only=None):
    """Re-record every unit, or just the named ones (and _boot) into the existing map."""
    out = json.loads(COVERAGE.read_text(encoding="utf-8")) if only and COVERAGE.exists() else {}
    tmp = ROOT / "data" / "ui-coverage"
    tmp.mkdir(parents=True, exist_ok=True)
    details = {}
    take_lock(suite="test_changed.py --refresh-coverage")
    try:
        for name, flag in [("_boot", "--boot-only"), *units.items()]:
            if only and name not in only:
                continue
            file = tmp / f"{name}.json"
            file.unlink(missing_ok=True)
            file.with_name(file.name + ".detail.json").unlink(missing_ok=True)
            code, text, secs = electron(["ui-smoke", flag, f"--record-coverage={file}"])
            files = json.loads(file.read_text(encoding="utf-8")) if file.exists() else []
            out[name] = files
            extra = file.with_name(file.name + ".detail.json")
            if name != "_boot" and extra.exists():
                details[name] = json.loads(extra.read_text(encoding="utf-8"))
                # A failed unit may have stopped short, and a window whose start-up ran before recording began left
                # lines out: either way the unit is always chosen.
                details[name]["incomplete"] = code != 0 or bool(details[name].get("incomplete"))
            print(f"{'ok  ' if code == 0 else 'FAIL'} {name:24} {secs:6}s {len(files):4} files", flush=True)
    finally:
        release_lock()
    out["_files"] = sorted(f for f in git("ls-files", "static", "tabs", "demo", "docs").split() if not f.startswith("docs/demo/"))
    COVERAGE.write_text(json.dumps(out, indent=1, sort_keys=True) + "\n", encoding="utf-8")
    print("wrote", COVERAGE.relative_to(ROOT))
    write_detail(details, set(out.get("_boot", [])), keep=bool(only))


def write_detail(details, boot, keep):
    """scripts/fixtures/ui-unit-detail.json: per unit, the start-up script lines that ran and the DOM tokens its pages
    showed (ui_line_coverage.py). Each start-up script is stored with the git blob the lines belong to (written to
    the object store, so the text stays readable). A partial re-record drops a file whose text has changed since the
    rest was recorded: the other units' lines would no longer line up, so that file falls back to the old choice."""
    path = ui_line_coverage.DETAIL
    old = json.loads(path.read_text(encoding="utf-8")) if keep and path.exists() else {"tokens": [], "units": {}, "files": {}}
    scripts = sorted(f for f in boot if f.endswith((".js", ".mjs")))
    blobs = {f: git("hash-object", "-w", f).strip() for f in scripts if (ROOT / f).exists()}
    tokens = list(old["tokens"])
    index = {t: i for i, t in enumerate(tokens)}
    units = {u: {"tokens": [tokens[i] for i in v["tokens"]], "js": v["js"], "incomplete": v.get("incomplete", False)}
             for u, v in old["units"].items()}
    for name, d in details.items():
        units[name] = {"tokens": d.get("tokens", []), "js": {f: r for f, r in d.get("js", {}).items() if f in blobs},
                       "incomplete": bool(d.get("incomplete"))}
    files = {}
    for f, blob in blobs.items():
        before = old["files"].get(f, {}).get("blob")
        if keep and before and before != blob and set(units) - set(details):
            continue  # recorded against another text for the units not re-recorded now
        files[f] = {"blob": blob}
    final = {}
    for name, v in sorted(units.items()):
        ids = []
        for t in v["tokens"]:
            if t not in index:
                index[t] = len(tokens)
                tokens.append(t)
            ids.append(index[t])
        final[name] = {"tokens": sorted(ids), "js": {f: r for f, r in sorted(v["js"].items()) if f in files}}
        if v["incomplete"]:
            final[name]["incomplete"] = True
    path.write_text(json.dumps({"tokens": tokens, "units": final, "files": files}, separators=(",", ":")) + "\n",
                    encoding="utf-8")
    print("wrote", path.relative_to(ROOT), f"({len(final)} units, {len(files)} start-up scripts, {len(tokens)} tokens)")


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--base", help="compare against this commit (default: where the branch left dev)")
    parser.add_argument("--commit", help="judge one commit's files instead (with --list, to see what it would have run)")
    parser.add_argument("--list", action="store_true", help="show the choice and run nothing")
    parser.add_argument("--full", action="store_true", help="run everything")
    parser.add_argument("--refresh-coverage", action="store_true", help="re-record which files each ui-smoke unit loads")
    parser.add_argument("--only", help="with --refresh-coverage: re-record only these units (comma separated)")
    parser.add_argument("--no-ui", action="store_true", help="skip Electron suites")
    parser.add_argument("--feature", action="store_true",
                        help="development feedback for one feature, never a release verdict (feature_testing.py); needs --base REV")
    parser.add_argument("--json", action="store_true", help="with --feature --list: print the plan as JSON")
    args = parser.parse_args()
    if args.json and not (args.feature and args.list):
        parser.error("--json requires --feature --list")
    if args.feature:
        if not args.base or args.full or args.commit or args.refresh_coverage or args.only:
            parser.error("use --feature --base REV on its own, without --full, --commit or coverage recording")
        import feature_testing
        sys.exit(feature_testing.main(sys.modules[__name__], args))
    units = ui_units()
    if args.refresh_coverage:
        return refresh_coverage(units, set(args.only.split(",")) if args.only else None)
    coverage = json.loads(COVERAGE.read_text(encoding="utf-8")) if COVERAGE.exists() else {}
    changed = (sorted(f for f in git('show', '--name-only', '--format=', args.commit).split() if not f.startswith(('docs/demo/', 'data/')))
               if args.commit else changed_files(args.base))
    if args.full:
        py = {t.name: ["--full"] for t in python_suites()}
        node = {t.name: ["--full"] for t in node_test_files()}
        # The full ui-smoke, then each flag-only area it never reaches (g1, g2, g3, g4, g5, g6, g7, g8, g10, a13, a14,
        # interface, mobile, agents-call and the rest), so no area slips past the release gate unrun.
        ui = {u: ["flag-only area, not in the full ui-smoke"] for u in units
              if u not in IN_DEFAULT_RUN and not u.startswith("bots-")}
        full_ui, other = True, {s: ["--full"] for s in ELECTRON_SUITES if s not in STALE_SUITES}
    else:
        py, node = python_tests(changed), node_tests(changed)
        base = None if args.commit else diff_base(args.base)
        ui, full_ui = ui_selection(changed, units, coverage, base, args.commit)
        other = electron_selection(changed, units, base, args.commit)
        if any(f in PY_TOOLING for f in changed):
            py = {t.name: ["test machinery"] for t in python_suites()}
    demo = any(f.startswith(("static/", "tabs/")) for f in changed)
    ui_work = bool(ui or other or full_ui)
    print(f"{len(changed)} changed file(s)" + ("" if args.full else ": " + ", ".join(changed[:12]) + (" ..." if len(changed) > 12 else "")))
    extra = len([u for u in ui if u != 'boot'])
    print(f"Python suites: {len(py)}   Node tests: {len(node)}   ui-smoke: {('the full run + ' + str(extra) + ' flag-only unit(s)') if full_ui else str(extra) + ' unit(s)'}"
          f"   other Electron suites: {len(other)}   boot check: {'yes' if ui_work else 'no'}   site demo: {'rebuild and test' if demo else 'no'}")
    for title, picks in (("Python", py), ("Node", node), ("ui-smoke", ui), ("Electron", other)):
        for name, why in picks.items():
            print(f"  {title:9} {name:40} {'; '.join(why)[:110]}")
    stale = sorted(u for u in STALE if not full_ui and any(words(Path(f).stem) & unit_words(u) for f in changed
                                                         if f.startswith(("static/", "tabs/", "demo/"))))
    for u in stale:
        print(f"  skipped   {u:40} stale check, fails on dev: {STALE[u]}"[:200])
    for suite in STALE_SUITES:
        if suite in other or any(fnmatch.fnmatch(f, g) for g in ELECTRON_SUITES[suite] for f in changed):
            print(f"  skipped   {suite:40} stale suite, fails on dev: {STALE_SUITES[suite]}"[:200])
    if not coverage and ui and not full_ui:
        print("  note: no coverage map yet; run --refresh-coverage once (UI picks are by name until then)")
    if args.list:
        return
    t0, failures = time.time(), []
    with ThreadPoolExecutor(3) as pool:
        jobs = [(n, pool.submit(run, [str(PY), "-X", "utf8", f"scripts/{n}"])) for n in py]
        jobs += [(n, pool.submit(run, ["node", "--experimental-vm-modules", f"scripts/{n}"])) for n in node]
        for name, job in jobs:
            code, out, secs = job.result()
            print(f"{'ok  ' if code == 0 else 'FAIL'} {name:44} {secs:6}s", flush=True)
            if code != 0:
                failures.append((name, failure_tail(name, out)))
    if demo:
        for cmd, name in (([str(PY), "-X", "utf8", "scripts/build_site_demo.py"], "site demo rebuild"),
                          ([str(PY), "-X", "utf8", "scripts/test_site_demo.py"], "test_site_demo.py"),
                          (["node", "scripts/test_site_demo_live.cjs"], "test_site_demo_live.cjs")):
            code, out, secs = run(cmd)
            print(f"{'ok  ' if code == 0 else 'FAIL'} {name:44} {secs:6}s", flush=True)
            if code != 0:
                failures.append((name, failure_tail(name, out)))
    if ui_work and not args.no_ui:
        plan = [("boot", ["ui-smoke", "--boot-only"])]
        if full_ui:
            plan.append(("ui-smoke (full)", ["ui-smoke"]))
        flags = {**units, **PART_UNITS}
        plan += [(u, ["ui-smoke", flags[u]]) for u in ui if u in flags]
        plan += [(s, [s]) for s in other]
        # One hold around the whole plan: every slot if any item must run alone (electron-slots.json), else one.
        serial = [name for name, cmd in plan if serial_only(cmd)]
        take_lock(bool(serial), "test_changed.py" + (f" (serial-only: {', '.join(serial)})" if serial else ""))
        try:
            for name, cmd in plan:
                code, out, secs = electron(cmd)
                print(f"{'ok  ' if code == 0 else 'FAIL'} {name:44} {secs:6}s", flush=True)
                if code != 0:
                    failures.append((name, failure_tail(name, out)))
        finally:
            release_lock()
    print(f"\n{'PASS' if not failures else 'FAIL'}: {len(failures)} failure(s) in {round((time.time() - t0) / 60, 1)} min")
    for name, out in failures:
        print(f"\n--- {name}\n{out}")
    sys.exit(1 if failures else 0)


if __name__ == "__main__":
    main()
