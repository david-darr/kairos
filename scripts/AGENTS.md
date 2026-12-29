# scripts/

Tests, Electron checks and helpers. Suites run independently with temp data (`test_data_support.py`). It also brings `no_real_models.py`: a suite that starts the real Claude, Codex or Antigravity program is refused and fails; one that asks a model and does not use it imports the guard itself.

## Kinds of file
- Run backend and API suites (`test_*.py`) directly with `.venv\Scripts\python.exe -B -X utf8 scripts\test_<name>.py`.
- Node suites for UI logic (`test_*.cjs`) may need `node --experimental-vm-modules`.
- `test_window_*.cjs`: page modules in plain Node with failing, late or refused answers; the loader and its small DOM are `fixtures/window-fakes.cjs`.
- `test_gate_<number>_<word>.py`/`.cjs`: one combined check across several features, on the real app with two accounts and paired phones (`gate_support.py`).
- `ui-smoke.cjs` runs Electron UI checks (`*-checks.cjs`) against the mock backend `demo/fixtures.js`. Most run only with their own `--<area>-only` flag.
- `*smoke*.cjs` files such as `chat-smoke.cjs` run standalone Electron smoke tests.
- `app-results-checks.cjs` (`--app-results-only`) and `bots-appresults-checks.cjs` (`--bots-appresults-only`): what a connected app made, in every state, and the price, with a made-up app.
- `app-screen-checks.cjs` (`--app-screen-only`): a connected app's own screen in a reply and beside the chat, with a made-up page (`fixtures/app-screen-page.html`); the frame against the real server is `app-page-checks.cjs`. `app-load-checks.cjs` (`--app-load-only`): what results and pages cost in a long chat; with `APP_LOAD_ROUNDS=5` it measures them off against on.
- `call-reach-checks.cjs` (standalone): what a call with Kip does in the window in use, in a real call from another page too, on the real server with a made-up model that reaches no other computer (`call_reach_try.py`).
- `closed-chat-checks.cjs` (`--closed-chat-only`): a closed chat, and the old sidebar after a trip to Bots, are let go, by the page's nodes and listeners after 30 openings; also after whole calls, and what a call, a voice and Dictate leave behind; `CLOSED_CHAT_HEAP=<file>` writes the heap to find what holds it.
- Bots checks load by name. `bots-<name>-checks.cjs` runs with `--bots-<name>-only` and in the full run. While `demoState.botsLive` is set, each `fixtures/bots-*-backend.cjs` answers routes before `demo/fixtures.js`.
- `test_cli_launchers.py` really starts `cli/kairos.cmd` and `cli/kairos` (the app's kind of Python and an ordinary one); `packaged-cli-check.cjs` does it on a built package, from `verify-packaged-app.cjs`.
- `electron-main-checks.cjs` starts the real app (launch, tray, quit); with `--notch-only`, only the notch when another account signs in (`notch-account-checks.cjs`).
- `site-demo-checks.cjs` opens the built website demo (`docs/demo/`): Kip, the bots, every sidebar row and tab, failing on any error a visitor could read, a missing file or an outside request. The demo's Kip and bots are `demo/bots/` (sample conversations over the same `fixtures/bots-*-backend.cjs`), bundled to `docs/demo/bots.js` by `build_site_demo.py`.
- Helpers include `run-electron-test.cjs`, `build_site_demo.py`, `dev_instance.py`, `fixtures/`, and the `bench_*` and `*_audit.py` measurement scripts. How fast Kairos feels (2026-12-22): `bench_felt_speed.cjs` (the real app at a laptop's speed: open, switch, type, send, Studio, idle), `bench_turn_start.py` (Send to the model asked), `bench_connected_apps.py` (what connected apps cost a chat, their host features off and on in turn),
  `bench_board_look.cjs` (a model's picture of a board). Each takes `--root <another checkout>`: measure old and new in turn.
- `vault_exam.py`: is the right note found, and at how many tokens (200 made-up notes, 60 questions, each way a model searches, no model asked). Write no search to fit a question.
- `computer_bench.py` runs the tasks in `computer_bench/tasks/` in the contained browser (Docker). `--oracle` needs no model;
  `--compare <host feature> --rounds N` runs it without and with the feature in turn: attempts passed and ms per step.
- `.github/workflows/build-macos.yml` runs `mac-ci/` steps on the macOS runner (launch check, window pictures, update feed, Mach-O list). `test_mac_host.py` tests their logic. `test_linux_host.cjs` and `test_linux_host.py` check the Linux parts on any computer, with the platform passed in; `linux-ci/build.sh` builds the packages on a Linux and `linux-ci/first-chat.cjs` takes a built one from its start to an answered chat.

## Rules

- Electron test runs take one of `KAIROS_ELECTRON_SLOTS` machine-wide slots (default 2, managed by
  `electron-slots.cjs`). In the main checkout, slot 1 uses `data/electron.lock` and slot 2 uses `data/electron.lock.2`. Wait for a free slot only when all are taken. Only the owner removes their lock. Personal windows never take slots. A check that starts the real `electron/main.js` loads `scripts/electron-no-boxes.cjs` first (`-r`), so an error is printed and never a box on the desktop; `scripts/test_electron_no_boxes.cjs`. No window of a check may be seen: `scripts/electron-out-of-sight.cjs` (loaded by `scripts/electron-exit.cjs`) makes each one transparent and lets presses through; to watch one, `KAIROS_SHOW_TEST_WINDOWS=1`, never while the person may be at the computer.
- Serial-only suites take every slot: `usage-overlay-smoke`,
  `electron-main-checks`, `call-float-electron-checks`, `chat-speed-checks`, `chat-typing-latency-checks`,
  `motion-engine-checks`, `video-render-smoke`, and the full `ui-smoke` or a
  `--part` run (cursor, focus, timing, GPU). See `scripts/electron-slots.json` for the list. Suites use free ports and per-run folders (`run-isolation.cjs`). A suite that writes `data/ui-review/<kind>-<time>` calls `sweepOldRuns(output)`: its newest 10 and the last 6 hours stay.
- The full `ui-smoke.cjs` takes about an hour. Its four parts run in order, each with its own Electron instance and time limit (`ui-smoke-parts.cjs`). The summary prints each part's PASS or FAIL and elapsed time. Rerun one with `ui-smoke --part 2`.
- While working, use `node scripts/run-electron-test.cjs ui-smoke --changed` to run only the checks for files changed on the branch. `--list` shows areas and `--dry` prints the plan. A shared or unmapped screen file triggers the full run and is named in the output. Map new screen files to an area in `ui-smoke-areas.cjs`. Run the full suite once before merging.
- `run-electron-test.cjs` and `test_changed.py` take the slots themselves (every slot when a serial-only item is in the plan); let them.
- Clear `NO_COLOR` before CLI suites so their colour snapshots pass.
- A git worktree has no installed dependencies of its own. Link `.venv`, `node_modules` and `electron/node_modules` to the main checkout's (directory junctions; all three are ignored by git) before running tests there: without
  `electron/node_modules`, anything that starts Electron fails (`test_mascot.cjs`'s render, every Electron suite). Remove the links before deleting the worktree, so the delete cannot follow them into the main checkout.
- Keep a failing test that shows a real app bug. Fix the test only if the test is wrong.

## Which tests to run

- `test_changed.py` runs only affected checks (`--list` shows them). `--full` is the release gate. Keep its `STALE` lists empty. They list checks skipped because they fail on unchanged `dev`.
- `test_changed.py --feature --base REV` (`feature_testing.py`) is feedback while building one feature, never a release verdict. It selects at least the default plan, runs parallel-safe Electron suites two at a time, and discards results if an input changes mid-run, so edit elsewhere while it runs. Exit 2 means a broader run is needed.
- It reads every `--<area>-only` flag from `ui-smoke.cjs` and the modules each flag and each `--part` runs. Changing a helper (fixture, backend a check starts, or `overlap-check.cjs`) selects checks that load or start it. Add new plain-Node `*-checks.cjs` checks to `NODE_CHECKS`. Register standalone Electron suites in
  `ELECTRON_SUITES` and `run-electron-test.cjs` (in its `NODE_SUITES` if they start Electron or Chrome themselves).
- While another run holds the Electron lock, `test_changed.py` keeps waiting and reports it every 10 minutes. It clears a lock whose run is gone.
- Turn off emulated settings (reduced motion, a colour scheme) before the next check so it sees the defaults.
- Voice: `voice_corpus.py` (a repeatable corpus, one setting changed per pass) and `voice_listening.py` (a blind A/B listening sheet and summary) run offline; sound and listening need a live run. Suites: `test_voice_*.py`, `test_call_*.py`/`.cjs`.

## Remote accounts

- `fixtures/tiny-dom.cjs` runs real `static/js` modules in a small page in Node, with stand-ins by file name (`test_notch_typing.cjs`, `test_failed_reads_said.cjs`).
- `fixtures/remote-host-backend.cjs` is a real backend that acts as another computer's Kairos. It uses TLS with a per-run certificate. Only `KAIROS_REMOTE_TEST_CERT` in a dev run makes the app trust it.
  `remote-accounts-checks.cjs` drives the real app against it.
  `remote-accounts-ui-checks.cjs` stubs the bridge (`--remote-accounts-only`).
- Set `KAIROS_FIRST_CHOICE=0` for packaged launch checks so a fresh profile skips the first-launch question.

## Bots (Phases 1 to 6)

- Names use the area in `test_bots_<area>.py`, `test_bots_<area>.cjs`, Electron checks `bots-<area>-checks.cjs`, and each check's in-memory backend `fixtures/bots-<area>-backend.cjs`. List them with `ls scripts/*bots*`.
- `bots-check-support.cjs` isolates each check's fixture store and page preferences. Other shared helpers include `bots_chat_harness.py`, `bots_memory_support.py`, and `bots_routine_test_support.py`.
- `test_bots_legacy_upgrade.py` uses `fixtures/legacy-agents-v2/`, an Agents 2.0 data folder written by v2.2.0.
- `test_design_quality.py` runs offline; `run-design-bench.cjs` runs `design-bench.cjs` under the Electron lock with real model turns.
- `test_design_references.py` fails when look files change: rebuild with `build_design_kit.py --shots <folder>` (or `--confirm-unchanged`). `feature_isolation.py` keeps a suite to its own host features; `test_beta_defaults.py` runs the real defaults.
