// A burst of file-change events becomes one repaint every 100 to 200 ms (2.4.0 Chats Workspace, host feature
// workspace_large_repos): a tool that writes five hundred files a second no longer repaints the tree five hundred times a second.
// Trailing: it flushes `wait` ms after the last event, and never later than `maxWait` ms after the first one of a burst, so a
// stream that never pauses still shows progress. Pure apart from the timer, which a test replaces. scripts/test_large_repos.cjs.
export const WAIT = 150, MAX_WAIT = 200;

export function createBatcher(flush, { wait = WAIT, maxWait = MAX_WAIT, now = () => Date.now(), setTimer = setTimeout, clearTimer = clearTimeout } = {}) {
  let items = [], first = 0, timer = null;
  const run = () => {
    if (timer != null) clearTimer(timer);
    timer = null;
    if (!items.length) return;
    const batch = items; items = []; first = 0;
    flush(batch);
  };
  return {
    push(item) {
      if (!items.length) first = now();
      items.push(item);
      if (timer != null) clearTimer(timer);
      const left = Math.max(0, maxWait - (now() - first));
      timer = setTimer(run, Math.min(wait, left));
    },
    flush: run,
    get pending() { return items.length; },
    cancel() { if (timer != null) clearTimer(timer); timer = null; items = []; first = 0; },
  };
}
/** One packet for a batch: the newest packet, with every path written in the burst and how many events it stood for. */
export function merge(batch) {
  const last = batch[batch.length - 1] || {};
  const paths = new Map();
  for (const packet of batch) for (const file of packet.files || packet.paths || []) paths.set(typeof file === 'string' ? file : `${file.root || ''}|${file.path || ''}`, file);
  return { ...last, batched: batch.length, pathCount: paths.size, paths: [...paths.values()], ...(batch.some(packet => packet.finished) ? { finished: true } : {}) };
}
