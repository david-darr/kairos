// The connected apps' pages that are alive in this window (chatAppScreen.js), and the one clock that looks after them. The clock
// runs only while there is one. It ends a page whose place has gone from the screen (another chat was opened), and, where the
// desktop app can measure it (electron/app-pages.js), it stops the pages when they keep a processor busy or fill the memory. All of
// them share one process, so none can be told from the others: all are stopped, and each says so. A page that no longer answers is
// taken down by its own frame (appFrame.js `sure`). With the last page the desktop app looks whether their process runs on.
// Pure of the page's look: scripts/test_chat_app_awake.cjs.
export const TICK = 5000, BUSY_TICKS = 12, BUSY_SHARE = 0.85, MOST_MEMORY = 900;   // a minute busy; MB

const alive = new Set(), leaving = new Set();
let timer = 0, seconds = null, busy = 0, measuring = false;

/** One reading of the desktop app against the one before: 'memory', 'busy' or ''. */
export function judge(reading, before, ticks, gap = TICK) {
  if (!reading || reading.shared || !Number.isFinite(reading.cpu)) return { why: '', ticks: 0 };
  if (reading.memory > MOST_MEMORY) return { why: 'memory', ticks };
  const share = before === null ? 0 : (reading.cpu - before) * 1000 / gap;
  const next = share >= BUSY_SHARE ? ticks + 1 : 0;
  return { why: next >= BUSY_TICKS ? 'busy' : '', ticks: next };
}
async function measure() {
  const read = window.jarvis?.appPages?.read;
  if (!read || measuring) return;
  measuring = true;
  try {
    const reading = await read();
    const found = judge(reading, seconds, busy);
    seconds = reading && !reading.shared ? reading.cpu : null; busy = found.ticks;
    if (found.why) for (const one of [...alive]) one.stopped(found.why);
  } catch { /* an older desktop app */ } finally { measuring = false; }
}
const sweep = () => { for (const one of [...alive]) if (!one.standing()) one.left(); for (const fn of leaving) fn(); };
export function tick() {
  sweep();
  if (alive.size) measure();
}
/** `one`: { standing(), left(), stopped(why) }. Returns what ends it. */
export function awake(one) {
  alive.add(one);
  timer ||= setInterval(tick, TICK);
  return { end() {
    if (!alive.delete(one) || alive.size) return;
    clearInterval(timer); timer = 0; seconds = null; busy = 0;
    window.jarvis?.appPages?.ended?.();
  } };
}
export const aliveCount = () => alive.size;
/** `fn` runs whenever a place may have gone: for what waits without a page, which no clock looks after. */
export const whenLeft = fn => { leaving.add(fn); };

// Another conversation or page in this window: the places that went are looked at now, not at the next tick.
if (typeof document !== 'undefined') for (const type of ['kairos:tab-change', 'kairos:tab-fade-end', 'kairos:chat-session', 'kairos:chat-panes']) document.addEventListener(type, () => { if (alive.size || leaving.size) for (const wait of [0, 400]) setTimeout(sweep, wait); });
