"""Large repositories bench (2.4.0 Chats Workspace row 13): offline numbers, no model and no browser.

Three acceptance experiments, each printed as one JSON line (and written with --out):
  paths     100,000 paths: the tree's window of rows (static/js/virtualRows.js, run through node) and the cost of choosing it
  writes    500 file writes a second for 10 s through the batcher (static/js/changeBatch.js): repaints a second, the longest wait
  rewrites  10,000 rewritten lines: the server's diff of one file (services/chat_workspace.py DiffBudget) and the client's diffRows

Run: .venv/Scripts/python.exe -B -X utf8 scripts/bench_large_repos.py [--out file.json]
"""
import json
import os
import subprocess
import sys
import tempfile
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
os.environ.setdefault("JARVIS_DATA_DIR", tempfile.mkdtemp(prefix="kairos-bench-"))

NODE = r'''
const path = require('node:path'); const { pathToFileURL } = require('node:url');
const load = n => import(pathToFileURL(path.join(process.argv[1], 'static', 'js', n)).href);
(async () => {
  const V = await load('virtualRows.js'), B = await load('changeBatch.js');
  const fs = require('node:fs'), vm = require('node:vm'); const ctx = {}; vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(process.argv[1], 'static/js/chatWorkspaceTree.js'), 'utf8').replace(/^import .*;\r?\n/gm, '').replace(/export /g, '') + '\nthis.diffRows = diffRows;', ctx);
  const T = { diffRows: ctx.diffRows };
  // paths: 100k rows, 2,000 random scroll positions; rows drawn is the window's size
  const count = 100000, drawn = []; let t0 = process.hrtime.bigint();
  for (let i = 0; i < 2000; i++) { const w = V.windowOf({ count, scrollTop: Math.floor(Math.random() * count * 28), viewHeight: 700 }); drawn.push(w.end - w.start); }
  const paths = { rows: count, windowMax: Math.max(...drawn), windowMin: Math.min(...drawn), microsecondsPerWindow: Number(process.hrtime.bigint() - t0) / 1000 / 2000 };
  // writes: a simulated clock, 500 events a second for 10 s
  let now = 0, timer = null, timerAt = 0; const flushes = [], first = [];
  const b = B.createBatcher(batch => flushes.push({ at: now, n: batch.length, first: first[0] }), { now: () => now,
    setTimer: (fn, ms) => { timer = fn; timerAt = now + ms; return 1; }, clearTimer: () => { timer = null; } });
  let sent = 0, worst = 0, startOf = null;
  for (let ms = 0; ms < 10000; ms += 2) {                       // one event every 2 ms = 500 a second
    now = ms; if (timer && timerAt <= now) { const f = timer; timer = null; f(); }
    if (startOf == null) startOf = now; b.push({ i: sent++ });
    const waited = now - startOf; if (waited > worst) worst = waited;
    const last = flushes.at(-1); if (last && last.at === now) startOf = null;
  }
  now = 10300; if (timer) timer();
  const gaps = flushes.slice(1).map((f, i) => f.at - flushes[i].at);
  const writes = { eventsPerSecond: 500, events: sent, repaints: flushes.length, repaintsPerSecond: +(flushes.length / 10).toFixed(2), longestWaitMs: worst, meanGapMs: +(gaps.reduce((a, c) => a + c, 0) / gaps.length).toFixed(1), eventsLost: sent - flushes.reduce((s, f) => s + f.n, 0) };
  // rewrites: a 10,000-line patch through the client's diffRows
  const patch = ['--- a/x', '+++ b/x', '@@ -1,10000 +1,10000 @@'];
  for (let i = 0; i < 10000; i++) { patch.push('-old line ' + i); patch.push('+new line ' + i); }
  t0 = process.hrtime.bigint(); const rows = T.diffRows(patch.join('\n'));
  const client = { patchRows: rows.length, diffRowsMs: +(Number(process.hrtime.bigint() - t0) / 1e6).toFixed(1), windowRows: V.windowOf({ count: rows.length, scrollTop: 28 * 8000, viewHeight: 700 }).end - V.windowOf({ count: rows.length, scrollTop: 28 * 8000, viewHeight: 700 }).start };
  console.log(JSON.stringify({ paths, writes, client }));
})();
'''


def main():
    out = sys.argv[sys.argv.index("--out") + 1] if "--out" in sys.argv else ""
    ran = subprocess.run(["node", "--input-type=commonjs", "-e", NODE, str(ROOT)], capture_output=True, text=True, timeout=120)
    if ran.returncode:
        print(ran.stderr[-1500:])
        raise SystemExit(1)
    client = json.loads(ran.stdout.strip().splitlines()[-1])
    from services import chat_workspace as ws
    old = "".join(f"line {i} of the old file\n" for i in range(10000)).encode()
    new = "".join(f"line {i} of the rewritten file\n" for i in range(10000)).encode()
    budget = ws.DiffBudget()
    started = time.perf_counter()
    row = budget.diff(dict(path="big.txt", status="modified", added=None, removed=None, binary=False, too_large=False, patch="", hunks=[]), old, new)
    server = {"lines": 10000, "seconds": round(time.perf_counter() - started, 3), "tooLarge": bool(row.get("too_large")), "added": row.get("added"),
              "removed": row.get("removed"), "patchBytes": len(row.get("patch") or ""), "patchTruncated": bool(row.get("patch_truncated")),
              "maxDiffLines": ws.MAX_DIFF_LINES}
    # A rewrite of every line of a 2,000-line file, which the server does diff
    old2 = "".join(f"line {i} old\n" for i in range(2000)).encode()
    new2 = "".join(f"line {i} new\n" for i in range(2000)).encode()
    started = time.perf_counter()
    row2 = ws.DiffBudget().diff(dict(path="mid.txt", status="modified", added=None, removed=None, binary=False, too_large=False, patch="", hunks=[]), old2, new2)
    server["rewrites2000"] = {"seconds": round(time.perf_counter() - started, 3), "tooLarge": bool(row2.get("too_large")), "added": row2.get("added"), "removed": row2.get("removed")}
    report = {"when": time.strftime("%Y-%m-%d %H:%M:%S"), "python": sys.version.split()[0], **client, "server": server}
    print(json.dumps(report, indent=1))
    if out:
        Path(out).parent.mkdir(parents=True, exist_ok=True)
        Path(out).write_text(json.dumps(report, indent=1), encoding="utf-8")


if __name__ == "__main__":
    main()
