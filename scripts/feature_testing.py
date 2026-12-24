"""test_changed.py --feature --base REV: development feedback for one feature, never a release verdict.

It selects at least what the default test_changed.py run would select for the same files (2.4.0: no rule here
narrows coverage), adds the bot-creation suites for team and bot-maker files, and runs the plan faster:

- the files are committed, staged, unstaged and untracked changes since REV, both sides of a rename;
- Python import edges are cached by file content in data/test-changed/feature-imports.json (edges only, never a pass);
- one feature run per checkout at a time;
- Electron: the boot check first, then up to two parallel-safe suites at once (one machine-wide slot each, the same
  slots test_changed.py and electron-slots.cjs use), then each serial-only suite alone with every slot;
- results are discarded when an input file changes during the run;
- exit 0 all passed, 1 a failure, 2 selection stopped or coverage needs a broader run (see "needs review").

Ported from the Codex pilot (C:/Users/David/kairos-feature-tests, 2026-12-14) without its two narrowing shortcuts
(pinned renderer blobs, team-card CSS) and its version-bump shortcut: each ran fewer checks than the default.
"""
import hashlib
import json
import multiprocessing
import os
import subprocess
import sys
import tempfile
import time
from concurrent.futures import ProcessPoolExecutor, ThreadPoolExecutor, as_completed
from contextlib import contextmanager, nullcontext
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
# Bot creation, ownership and install (2.3.1): a change here also runs these suites, which import graphs miss.
TEAM = {"core/bot_team_maker.py", "services/bot_team_drafts.py",
        "static/js/botTeamDraftCard.js", "scripts/chat-team-maker-checks.cjs"}
MAKER = {"core/bot_maker_tools.py", "static/js/botCreatedCard.js"}
CREATION_PY = ("test_bot_maker.py", "test_bot_team_maker.py", "test_bot_team_approvals.py",
               "test_bot_team_flow.py", "test_bots_package.py")
CREATION_ELECTRON = ("chat-team-maker-checks", "chat-bot-maker-checks")
# A change to one of these always asks for a broader run than a feature plan.
RISK = {"core/bot_policy.py", "core/permissions.py", "core/tool_registry.py", "app.py",
        "scripts/test_changed.py", "scripts/feature_testing.py", "scripts/cli_backend_fixture.py"}
EXCLUDED = ("data/", "docs/demo/", ".venv/", "node_modules/")  # as test_changed.changed_files
FULL_UI = "ui-smoke (full)"


def git(*args):
    return subprocess.check_output(["git", *args], cwd=ROOT, encoding="utf-8")


def snapshot(ref):
    """(base, head, files, excluded, fingerprint) of the checkout against REV, an ancestor of HEAD."""
    base = git("rev-parse", "--verify", "--end-of-options", ref + "^{commit}").strip()
    head = git("rev-parse", "HEAD").strip()
    if git("merge-base", base, head).strip() != base:
        raise ValueError("Choose an ancestor of HEAD as the feature baseline.")
    if git("ls-files", "-u"):
        raise ValueError("Resolve merge conflicts before selecting tests.")
    # NUL delimiters keep spaces; no rename detection, so both paths of a rename count.
    paths = set()
    for cmd in (["diff", "--name-only", "--no-renames", "-z", base, head],
                ["diff", "--name-only", "--no-renames", "-z", "--cached", head],
                ["diff", "--name-only", "--no-renames", "-z"],
                ["ls-files", "--others", "--exclude-standard", "-z"]):
        paths.update(git(*cmd, "--").split("\0"))
    paths.discard("")
    excluded = sorted(f for f in paths if f.startswith(EXCLUDED))
    files = sorted(paths.difference(excluded))
    if not files and head == base and not excluded:
        raise ValueError("Empty comparison. Supply the last validated commit before the feature.")
    fingerprint = hashlib.sha256((base + head).encode())
    for f in files:
        p = ROOT / f
        fingerprint.update(f.encode() + b"\0")
        fingerprint.update(hashlib.sha256(p.read_bytes()).digest() if p.is_file() else b"missing")
    return base, head, files, excluded, fingerprint.hexdigest()


def dependency_index(tc, mods):
    """Import edges per module, cached by content. Never a pass. A module added or removed changes bare-name
    resolution, so the module list is part of the signature."""
    cache = ROOT / "data" / "test-changed" / "feature-imports.json"
    signature = hashlib.sha256(Path(tc.__file__).read_bytes() + Path(__file__).read_bytes()
                               + sys.version.encode() + json.dumps(sorted(mods)).encode()).hexdigest()
    try:
        previous = json.loads(cache.read_text(encoding="utf-8"))
        if not isinstance(previous, dict) or previous.get("signature") != signature:
            previous = {}
    except (OSError, ValueError):
        previous = {}
    entries = {"signature": signature}
    edges = {}
    for name, path in mods.items():
        content = path.read_bytes()
        digest = hashlib.sha256(content).hexdigest()
        row = previous.get(name)
        if (isinstance(row, list) and len(row) == 3 and row[0] == digest and
                all(isinstance(values, list) and all(isinstance(v, str) and v in mods for v in values)
                    for values in row[1:])):
            top, lazy = set(row[1]), set(row[2])
        else:
            top, lazy = tc.imports_of(path, mods, content.decode("utf-8", errors="replace"))
        entries[name] = [digest, sorted(top), sorted(lazy)]
        edges[name] = top, lazy
    if previous != entries:
        tmp = cache.with_suffix(f".{os.getpid()}.tmp")
        try:
            cache.parent.mkdir(parents=True, exist_ok=True)
            tmp.write_text(json.dumps(entries), encoding="utf-8")
            tmp.replace(cache)
        except OSError:
            pass  # a read-only cache never blocks selection
    return edges


def ui_narrowed(tc, f, base):
    """A start-up file the line-level map answers for (ui_line_coverage.py): its units are chosen by evidence."""
    return tc.ui_line_coverage.resolve(f, tc.diff_base(base), None, tc.ui_units())[0] is not None


def select(tc, state, no_ui):
    """The default selection for these files, plus the bot-creation suites, plus what needs a broader run."""
    base, head, files, excluded, key = state
    units = tc.ui_units()
    coverage = json.loads(tc.COVERAGE.read_text(encoding="utf-8")) if tc.COVERAGE.exists() else {}
    changed = list(files)
    py = tc.python_tests(changed, lambda mods: dependency_index(tc, mods)) if changed else {}
    node = tc.node_tests(changed) if changed else {}
    if set(changed).intersection(tc.PY_TOOLING):
        py = {t.name: ["test machinery"] for t in tc.python_suites()}
    ui, full_ui = tc.ui_selection(changed, units, coverage, base) if changed else ({}, False)
    if full_ui:
        ui = {FULL_UI: ["a shared or unmapped screen file (as the default run)"], **ui}
    other = tc.electron_selection(changed, units, base) if changed else {}
    creation = (TEAM | MAKER) & set(changed)
    if creation:
        reason = "bot creation, ownership and install: " + ", ".join(sorted(creation))
        for name in CREATION_PY:
            py.setdefault(name, []).append(reason)
        for name in CREATION_ELECTRON:
            other.setdefault(name, []).append(reason)
    for name in ui:
        if name not in ("boot", FULL_UI) and name not in units and name not in tc.PART_UNITS:
            raise ValueError("Unregistered UI check " + name)
    demo = any(f.startswith(("static/", "tabs/")) for f in changed)
    if demo:  # the demo steps below run these once, after the rebuild
        py.pop("test_site_demo.py", None)
        node.pop("test_site_demo_live.cjs", None)
    skipped = [f"{u}: stale check, fails on dev: {tc.STALE[u]}" for u in sorted(tc.STALE)
               if not full_ui and any(tc.words(Path(f).stem) & tc.unit_words(u) for f in changed
                                      if f.startswith(("static/", "tabs/", "demo/")))]
    skipped += [f"{s}: stale suite, fails on dev: {tc.STALE_SUITES[s]}" for s in tc.STALE_SUITES
                if s in other or any(tc.fnmatch.fnmatch(f, g) for g in tc.ELECTRON_SUITES[s] for f in changed)]
    reasons = [r for group in (py, node, ui, other) for why in group.values() for r in why]
    risks = []
    for f in changed:
        module = f[:-3].replace("/", ".") if f.endswith(".py") else None
        if f.endswith(".md") and f.startswith(("docs/", "specs/")):
            continue  # prose: the default run selects nothing for it either
        if not (ROOT / f).is_file():
            risks.append(f + " (deleted or renamed)")
        elif (f in RISK or f in tc.UI_TOOLING or f in tc.PY_TOOLING or "migrat" in f or "auth" in f
              or f.endswith(("package-lock.json", "package.json", "requirements.lock", "requirements.txt"))):
            risks.append(f + " (shared boundary or test infrastructure)")
        elif f.startswith(("static/", "tabs/")) and (
                f not in coverage.get("_files", []) or f in coverage.get("_boot", [])) and not (
                f in coverage.get("_boot", []) and ui_narrowed(tc, f, base)):
            risks.append(f + " (shared or unrecorded UI)")
        elif not (f in TEAM | MAKER or (f.startswith("scripts/") and (Path(f).name in py or Path(f).name in node))
                  or any(r == f or r.startswith(f + " (") or module == r for r in reasons)):
            risks.append(f + " (coverage unresolved)")
    if changed and not (py or node or ui or other or demo):
        risks.append("No tests selected for changed files")
    if not changed and excluded:
        risks.append("Only excluded paths changed. Verify the baseline and generated files.")
    if no_ui and (ui or other):
        risks.append("Electron checks explicitly omitted")
    return dict(base=base, head=head, fingerprint=key, changed=changed, excluded=excluded,
                python=py, node=node, ui=ui, electron=other, demo=demo, boot=bool(ui or other),
                no_ui=no_ui, skipped=skipped, needs_review=risks, release_gate=False)


@contextmanager
def single_run():
    """One feature run per checkout, demo rebuild included. The OS releases the lock when the process ends."""
    directory = Path(tempfile.gettempdir()) / "kairos-feature-tests"
    directory.mkdir(exist_ok=True)
    filename = hashlib.sha256(os.path.normcase(str(ROOT)).encode()).hexdigest() + ".lock"
    with (directory / filename).open("a+b") as stream:
        stream.seek(0)
        try:
            if os.name == "nt":
                import msvcrt
                msvcrt.locking(stream.fileno(), msvcrt.LK_NBLCK, 1)
            else:
                import fcntl
                fcntl.flock(stream, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError as exc:
            raise ValueError("A feature run already owns this checkout or its lock is unavailable.") from exc
        yield


def electron_worker(job):
    """One Electron suite in a spawned process, so HELD_SLOTS and the runner's environment stay its own. `lock` is
    the parent's test_changed.LOCK (the main checkout's data/electron.lock, 49d6e0b5), never worked out again."""
    import test_changed as tc
    name, cmd, lock = job
    tc.LOCK = Path(lock)
    tc.PY = Path(sys.executable)
    os.environ["KAIROS_ELECTRON_LOCK"] = lock
    started = time.monotonic()
    try:
        tc.take_lock(tc.serial_only(cmd), "test_changed.py --feature: " + name)
        wait = time.monotonic() - started
        code, out, secs = tc.electron(cmd, 4500) if cmd == ["ui-smoke"] else tc.electron(cmd)
        return code, out, secs, wait
    finally:
        tc.release_lock()


def batches(tc, plan):
    """The boot check, then every parallel-safe suite together, then each serial-only suite alone."""
    flags = {**tc.ui_units(), **tc.PART_UNITS}
    jobs = [(FULL_UI, ["ui-smoke"])] if FULL_UI in plan["ui"] else []
    jobs += [(u, ["ui-smoke", flags[u]]) for u in plan["ui"] if u not in ("boot", FULL_UI)]
    jobs += [(s, [s]) for s in plan["electron"]]
    if plan["boot"]:
        yield [("boot", ["ui-smoke", "--boot-only"])]
    parallel = [j for j in jobs if not tc.serial_only(j[1])]
    if parallel:
        yield parallel
    for job in jobs:
        if tc.serial_only(job[1]):
            yield [job]


def execute(tc, plan):
    failures = []

    def report(name, result):
        code, out, secs, *queue = result
        wait = f" (slot wait {queue[0]:.1f}s)" if queue else ""
        print(f"{'FAIL' if code else 'ok  '} {name:44} {secs:6}s{wait}", flush=True)
        if code:
            failures.append(name)
            print(tc.failure_tail(name, out), flush=True)

    python = [str(tc.PY) if Path(tc.PY).exists() else sys.executable, "-B", "-X", "utf8"]
    jobs = [(n, [*python, "scripts/" + n]) for n in plan["python"]]
    jobs += [(n, ["node", "--experimental-vm-modules", "scripts/" + n]) for n in plan["node"]]
    with ThreadPoolExecutor(3) as pool:
        pending = {pool.submit(tc.run, cmd): n for n, cmd in jobs}
        for future in as_completed(pending):
            report(pending[future], future.result())
    if plan["demo"]:
        for name, cmd in (("build_site_demo.py", python), ("test_site_demo.py", python),
                          ("test_site_demo_live.cjs", ["node"])):
            result = tc.run([*cmd, "scripts/" + name])
            report(name, result)
            if name == "build_site_demo.py" and result[0]:
                failures.append("site demo checks (not run: the rebuild failed)")
                break
    if plan["boot"] and not plan["no_ui"]:
        lock = str(tc.LOCK)
        with ProcessPoolExecutor(min(2, tc.slot_count()), mp_context=multiprocessing.get_context("spawn")) as pool:
            for batch in batches(tc, plan):
                pending = {pool.submit(electron_worker, (name, cmd, lock)): name for name, cmd in batch}
                for future in as_completed(pending):
                    report(pending[future], future.result())
    return failures


def main(tc, args):
    started = time.monotonic()
    try:
        with nullcontext() if args.list else single_run():
            return run_locked(tc, args, started)
    except (OSError, ValueError, subprocess.CalledProcessError) as exc:
        print(f"Feature selection stopped: {exc}", file=sys.stderr)
        return 2


def run_locked(tc, args, started):
    state = snapshot(args.base)
    plan = select(tc, state, args.no_ui)
    if args.json:
        print(json.dumps(plan, sort_keys=True, indent=2))
        return 0
    print(f"Feature feedback only, not a release verdict | {plan['base'][:10]} to {plan['head'][:10]}"
          f" | {len(plan['changed'])} file(s)")
    for title, group in (("Python", "python"), ("Node", "node"), ("ui-smoke", "ui"), ("Electron", "electron")):
        for name, reasons in plan[group].items():
            print(f"  {title:9} {name:40} {'; '.join(reasons)[:110]}")
    print(f"Boot check: {'yes' if plan['boot'] else 'no'}   site demo: {'rebuild and test' if plan['demo'] else 'no'}"
          f"   Electron omitted: {'yes' if args.no_ui else 'no'}")
    for line in plan["skipped"]:
        print("  skipped  ", line[:190])
    for risk in plan["needs_review"]:
        print("Needs a broader run:", risk)
    if args.list:
        return 0
    if snapshot(args.base)[4] != state[4]:
        raise ValueError("Inputs changed during planning. Plan again.")
    os.environ.pop("NO_COLOR", None)
    failures = execute(tc, plan)
    if snapshot(args.base)[4] != state[4]:
        raise ValueError("Inputs changed during the run. Discard these results.")
    print(f"{len(failures)} failure(s) in {(time.monotonic() - started) / 60:.1f} min. Release gate unchanged.")
    if failures:
        return 1
    if plan["needs_review"]:
        print("INCOMPLETE: needs a broader run, see above.")
        return 2
    return 0
