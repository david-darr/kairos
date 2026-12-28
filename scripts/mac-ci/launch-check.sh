#!/bin/bash
# launch-check.sh <Kairos.app> <label>: launch a packaged Kairos for Mac, require it to reach its own backend
# (/api/health on 8420, which happens only once electron/main.js gets through createWindow), stop it, and prove the
# launch changed nothing inside the app: no __pycache__, no new, removed or changed file, and (when the app is
# signed) its signature still verifies. The terminal command `kairos` is started once too, before the app is looked at
# again. A write into Kairos.app breaks its seal (mac-plan-v2 H1). Used by
# .github/workflows/build-macos.yml for the built app and for the quarantined copy installed from the DMG.
set -uo pipefail
APP=$1
LABEL=$2
BIN="$APP/Contents/MacOS/Kairos"
LOG="$RUNNER_TEMP/launch-$LABEL.log"
BEFORE="$RUNNER_TEMP/bundle-$LABEL-before.txt"
AFTER="$RUNNER_TEMP/bundle-$LABEL-after.txt"

test -x "$BIN" || { echo "::error::No executable at $BIN"; exit 1; }

# Every file, folder and link in the app with its size and modification time.
listing() { (cd "$APP" && find . -print0 | sort -z | xargs -0 stat -f '%N %z %m'); }
listing > "$BEFORE"

# KAIROS_FIRST_CHOICE=0: a fresh Mac asks "Set up here or sign in to another Kairos" first; this check is about hosting.
KAIROS_FIRST_CHOICE=0 ELECTRON_ENABLE_LOGGING=1 "$BIN" > "$LOG" 2>&1 &
APP_PID=$!

healthy=0
for _ in $(seq 1 90); do
  if curl -fsS http://127.0.0.1:8420/api/health > /dev/null 2>&1; then healthy=1; break; fi
  kill -0 "$APP_PID" 2>/dev/null || { echo "The app exited early."; break; }
  sleep 2
done
if [ "$healthy" = 1 ]; then
  curl -fsS http://127.0.0.1:8420/ -o /dev/null && echo "$LABEL: the app reached its backend and the UI is served"
  sleep 5  # let start-up work that follows the first answer (skills, vault sync) run before looking at the app
fi

# Stop it: politely first, then for sure. The backend is a child the app may leave behind.
kill "$APP_PID" 2>/dev/null || true
for _ in $(seq 1 10); do kill -0 "$APP_PID" 2>/dev/null || break; sleep 1; done
kill -9 "$APP_PID" 2>/dev/null || true
pkill -f "uvicorn app:app" 2>/dev/null || true
sleep 2
pkill -9 -f "uvicorn app:app" 2>/dev/null || true

echo "--- app output ($LABEL) ---"
cat "$LOG" || true

failed=0
# Startup errors in Electron's main process are otherwise silent: the app keeps running and shows nothing.
if grep -qE "UnhandledPromiseRejection|Failed to load image|\[tray\] unavailable|\[startup\]" "$LOG"; then
  echo "::error::$LABEL: the app reported a startup error (see the output above)"
  failed=1
fi
if [ "$healthy" != 1 ]; then
  echo "::error::$LABEL: the packaged app never reached its own backend"
  failed=1
fi

# The terminal command, started as a program from a folder with files of the client's and Python's own names. PATH has
# only the system's folders, so it needs the app's own Python (the system's has none of the client's packages).
CLI="$APP/Contents/Resources/backend/cli"
WANTED="kairos $(sed -n 's/^__version__ = "\(.*\)"$/\1/p' "$CLI/kairos_cli/__init__.py")"
PERSON=$(mktemp -d "$RUNNER_TEMP/person-$LABEL-XXXXXX")
mkdir "$PERSON/kairos_cli"
for name in kairos_cli/__init__.py kairos_cli/__main__.py kairos_cli/main.py argparse.py start.py; do
  echo 'print("from the wrong folder")' > "$PERSON/$name"
done
SAID=$(cd "$PERSON" && PATH=/usr/bin:/bin "$CLI/kairos" --version 2>&1)
CLI_EXIT=$?
if [ "$CLI_EXIT" = 0 ] && [ "$SAID" = "$WANTED" ]; then
  echo "$LABEL: the terminal command starts ($SAID)"
else
  echo "::error::$LABEL: the terminal command does not start (exit $CLI_EXIT, wanted: $WANTED):"
  echo "$SAID" | head -20
  failed=1
fi

listing > "$AFTER"
NEW_BYTECODE=$(diff "$BEFORE" "$AFTER" | grep -E '^>.*(__pycache__|\.pyc )' || true)
if [ -n "$NEW_BYTECODE" ]; then
  echo "::error::$LABEL: Python wrote bytecode inside the app:"
  echo "$NEW_BYTECODE" | head -20
  failed=1
else
  echo "$LABEL: no __pycache__ or .pyc appeared inside the app"
fi
if ! diff -q "$BEFORE" "$AFTER" > /dev/null; then
  echo "::error::$LABEL: the launch changed files inside the app:"
  diff "$BEFORE" "$AFTER" | head -40
  failed=1
else
  echo "$LABEL: nothing inside the app changed during the launch ($(wc -l < "$AFTER" | tr -d ' ') entries checked)"
fi
SIG=$(codesign -dv "$APP" 2>&1 || true)   # captured: grep -q ending a pipe early fails it under pipefail
if echo "$SIG" | grep -q 'Signature=adhoc'; then
  codesign --verify --deep --strict "$APP" 2>&1 | sed "s#$APP#Kairos.app#" || { echo "::error::$LABEL: the ad-hoc signature no longer verifies"; failed=1; }
else
  if codesign --verify --deep --strict "$APP" > /dev/null 2>&1; then
    echo "$LABEL: the signature still verifies after the launch"
  else
    echo "::error::$LABEL: the signature no longer verifies after the launch"
    codesign --verify --deep --strict "$APP" 2>&1 | sed "s#$APP#Kairos.app#" | head -20
    failed=1
  fi
fi

[ "$failed" = 0 ] && echo "PASS ($LABEL): launched, reached its backend, started the terminal command, left the app unchanged"
exit "$failed"
