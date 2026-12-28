// The page's clock while its screen is recorded (electron/screenRecorder.js): put into every frame before the page's own code
// runs, it stands still until the recorder moves it on by one picture. So a recording is even, however slow the computer is.
// Script timers, requestAnimationFrame, Date, performance.now and CSS animations follow it; a web worker's own timers and a
// smooth scroll of the browser itself do not. `name` is where the recorder finds it, a new one for each recording.
// `exact` is for a shot that is drawn for a film (a source of kind drawn): the same page gives the same pictures every time. The day and
// the chance numbers are always the same too, SVG's own animations follow the clock, and a picture waits for its fonts and images.
function clock(name, exact) {
  const real = { setTimeout: window.setTimeout.bind(window), Date, raf: window.requestAnimationFrame.bind(window), Channel: MessageChannel };
  let now = 0, seq = 1;
  const base = exact ? Date.UTC(2026, 0, 1, 12) : real.Date.now(), timers = new Map(), rafs = new Map(), held = new WeakMap();
  const add = (fn, ms, args, every) => { const id = seq++; timers.set(id, { id, fn, args, at: now + Math.max(every ? 1 : 0, +ms || 0), every: every ? Math.max(1, +ms || 0) : 0 }); return id; };
  window.setTimeout = (fn, ms, ...args) => add(fn, ms, args, false);
  window.setInterval = (fn, ms, ...args) => add(fn, ms, args, true);
  window.clearTimeout = window.clearInterval = id => { timers.delete(id); };
  window.requestAnimationFrame = fn => { const id = seq++; rafs.set(id, fn); return id; };
  window.cancelAnimationFrame = id => { rafs.delete(id); };
  // Nothing of a recording reaches the computer it runs on: no printing, no spoken words, nothing on the person's clipboard.
  window.print = () => {};
  if (window.SpeechSynthesis) SpeechSynthesis.prototype.speak = () => {};
  const command = Document.prototype.execCommand;
  Document.prototype.execCommand = function (what, ...rest) { return /^(copy|cut|paste)$/i.test(String(what)) ? false : command.call(this, String(what), ...rest); };
  Performance.prototype.now = () => now;
  window.Date = class extends real.Date { constructor(...a) { if (a.length) super(...a); else super(base + now); } static now() { return base + now; } };
  if (exact) {
    let seed = 0x6b61;
    const chance = () => { seed = seed + 0x6d2b79f5 | 0; let t = Math.imul(seed ^ seed >>> 15, 1 | seed); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };
    Math.random = chance;
    Crypto.prototype.getRandomValues = array => { const bytes = new Uint8Array(array.buffer, array.byteOffset, array.byteLength); for (let i = 0; i < bytes.length; i++) bytes[i] = chance() * 256; return array; };
    Crypto.prototype.randomUUID = () => '10000000-1000-4000-8000-100000000000'.replace(/[018]/g, c => (+c ^ chance() * 16 >> +c / 4).toString(16));
    window.requestIdleCallback = fn => add(() => fn({ didTimeout: false, timeRemaining: () => 10 }), 1, [], false);
    window.cancelIdleCallback = id => { timers.delete(id); };
    Object.defineProperty(AnimationTimeline.prototype, 'currentTime', { configurable: true, get: () => now });
  }
  const settled = async () => {
    for (const svg of document.querySelectorAll('svg')) if (!svg.ownerSVGElement) { svg.pauseAnimations(); svg.setCurrentTime(now / 1000); }
    await Promise.all([...document.images].filter(i => !i.complete).map(i => i.decode().catch(() => {})));
    if (document.fonts.status === 'loading') await document.fonts.ready;
  };
  const call = (fn, ...args) => { try { if (typeof fn === 'function') fn(...args); } catch (error) { real.setTimeout(() => { throw error; }); } };
  const breathe = () => new Promise(done => { const c = new real.Channel(); c.port1.onmessage = () => { c.port1.close(); done(); }; c.port2.postMessage(0); });
  const animations = () => document.getAnimations().filter(a => a.timeline === document.timeline);
  const hold = () => { for (const a of animations()) if (!held.has(a) && a.playState === 'running') { held.set(a, now); try { a.pause(); a.currentTime = 0; } catch { /* gone meanwhile */ } } };
  const step = async ms => {
    hold();
    const until = now + ms;
    for (let guard = 0; guard < 5000; guard++) {
      let next = null;
      for (const t of timers.values()) if (t.at <= until && (!next || t.at < next.at || (t.at === next.at && t.id < next.id))) next = t;
      if (!next) break;
      now = Math.max(now, next.at);
      if (next.every) next.at = now + next.every; else timers.delete(next.id);
      call(next.fn, ...next.args); await 0;
    }
    now = until;
    const due = [...rafs.values()]; rafs.clear();
    for (const fn of due) call(fn, now);
    await breathe(); hold();
    for (const a of animations()) {
      if (!held.has(a) || a.playState === 'finished') continue;
      const t = (now - held.get(a)) * Math.abs(a.playbackRate || 1), end = a.effect?.getComputedTiming().endTime ?? Infinity;
      try { if (t >= end) a.finish(); else a.currentTime = t; } catch { /* gone meanwhile */ }
    }
    if (exact) await settled();
    return 1;
  };
  const painted = () => new Promise(done => real.raf(() => real.raf(() => done(1))));
  // Before a drawn shot's first picture: a movement that ran while the page opened may still be shown a little way on although it is
  // back at its start, because to the page nothing changed. One small step on and back shows it anew.
  const first = async () => {
    for (const at of [1, 0]) { for (const a of animations()) if (held.has(a)) try { a.currentTime = at; } catch { /* gone meanwhile */ } await painted(); }
    return 1;
  };
  Object.defineProperty(window, name, { value: Object.freeze({ step, painted, first }), enumerable: false });
}

const source = (name, exact = false) => `(${clock})(${JSON.stringify(name)}, ${exact === true});`;
module.exports = { source };
