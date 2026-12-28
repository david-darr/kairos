// What the connected apps' own pages in this window cost (static/js/chatAppAwake.js, window.jarvis.appPages): the seconds of
// processor and the memory of the process they live in. Chromium puts every sandboxed frame of Kairos's address into one process,
// apart from Kairos's own page. A page in an endless loop keeps that process running after its frame is gone, so once the
// window has no such page any more, a process of theirs that is still busy with no page of anyone's in it is ended. An idle one
// Chromium ends or uses again by itself. It answers the window's own page only. scripts/test_app_pages.cjs.
const PAGE = /^https?:\/\/[^/]+\/api\/app-results\/[^/]+\/[^/]+\/frame(?:\?|$)/, WAIT = 2000, BUSY = 0.4;      // ms; seconds of processor in that time
const isPage = frame => { try { return PAGE.test(frame.url); } catch { return false; } };
const framesOf = contents => { try { return contents.isDestroyed() ? [] : contents.mainFrame.framesInSubtree; } catch { return []; } };
const pidOf = frame => { try { return frame.osProcessId; } catch { return 0; } };

/** { cpu: seconds so far, memory: MB, shared: whether something else of Kairos lives there }, or null without a page. */
function read(contents, { all, metrics }) {
  const own = pidOf(contents.mainFrame), pids = new Set(framesOf(contents).filter(isPage).map(pidOf).filter(pid => pid && pid !== own));
  if (!pids.size) return null;
  const rows = metrics().filter(row => pids.has(row.pid));
  if (!rows.length) return null;
  return { pids: [...pids], cpu: rows.reduce((sum, row) => sum + (row.cpu.cumulativeCPUUsage || 0), 0), memory: Math.round(rows.reduce((sum, row) => sum + row.memory.workingSetSize, 0) / 1024),
    shared: all().some(one => framesOf(one).some(frame => pids.has(pidOf(frame)) && !isPage(frame))) };
}

function install({ ipcMain, windowOf, all, metrics, created = () => {}, kill = pid => process.kill(pid), later = setTimeout }) {
  const seen = new WeakMap();          // the window's page -> the processes its app pages have lived in
  const note = contents => { const own = pidOf(contents.mainFrame || {}); for (const frame of framesOf(contents)) if (isPage(frame)) { const pid = pidOf(frame); if (pid && pid !== own) seen.set(contents, (seen.get(contents) || new Set()).add(pid)); } };
  // Known from the page's first moment: one that never comes to rest may be gone again before anybody measures it.
  const follow = contents => contents.on?.('did-frame-navigate', (_event, url) => { if (PAGE.test(url)) note(contents); });
  for (const contents of all()) follow(contents);
  created(follow);
  const asks = event => { const win = windowOf(event); return !!win && !win.isDestroyed() && !!event.senderFrame && event.senderFrame === event.sender.mainFrame; };
  ipcMain.handle('app:pages', event => {
    if (!asks(event)) return null;
    const found = read(event.sender, { all, metrics });
    if (!found) return null;
    note(event.sender);
    return { cpu: found.cpu, memory: found.memory, shared: found.shared };
  });
  ipcMain.handle('app:pages-ended', event => {
    if (!asks(event)) return;
    const pids = seen.get(event.sender);
    if (!pids?.size) return;
    const spent = () => new Map(metrics().filter(row => row.type === 'Tab' && pids.has(row.pid)).map(row => [row.pid, row.cpu.cumulativeCPUUsage || 0])), before = spent();
    later(() => {
      const used = new Set(all().flatMap(one => framesOf(one).map(pidOf))), after = spent();
      for (const pid of [...pids]) {
        if (used.has(pid)) continue;           // a page came back meanwhile: looked at again when that one ends
        pids.delete(pid);
        if (after.get(pid) - before.get(pid) >= BUSY) { try { kill(pid); } catch { /* it has ended by itself */ } }
      }
    }, WAIT);
  });
}
module.exports = { install, read, PAGE };
