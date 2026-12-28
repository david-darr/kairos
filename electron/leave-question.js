// Before Kairos quits, restarts to update, or a window of it closes or reloads: does a page hold something that ends with
// it, a call or files in Forge that are not saved? The page says (static/js/pageLeave.js, window.kairosLeaving) and the
// person is asked once, before anything is stopped. Electron cancels a close or a quit without a word when a page's
// beforeunload asks to stay, so once leaving is settled no page may hold a window any more (will-prevent-unload).
// scripts/test_leave_question.cjs
const PROBE_MS = 1000;   // a page that hangs or is still loading never holds Kairos
const WORDS = {
  call: "A call is on. Leaving ends it.",
  unsaved: "Files in Forge are not saved. Leaving loses those changes.",
};
const ASKS = {
  quit: { message: "Quit Kairos?", yes: "Quit" },
  restart: { message: "Restart Kairos now?", yes: "Restart now" },
  close: { message: "Close this window?", yes: "Close" },
  reload: { message: "Reload this page?", yes: "Reload" },
};
const READ = "window.kairosLeaving ? window.kairosLeaving.holds() : null";
const GO = "window.kairosLeaving ? window.kairosLeaving.go() : null";

// The one question, or null when nothing would be lost. `also`: another question asked at the same moment (a Mac's
// Quit), whose detail comes first. Pure.
const lostLines = (holds) => [holds.call && WORDS.call, holds.unsaved && WORDS.unsaved].filter(Boolean);
function leaveQuestion(holds, action, also = null) {
  const lines = [also && also.detail, ...lostLines(holds)].filter(Boolean);
  if (!lines.length) return null;
  const ask = ASKS[action];
  return { type: "question", buttons: [ask.yes, "Cancel"], defaultId: 0, cancelId: 1, message: ask.message, detail: lines.join("\n") };
}

// `appPages()`: the pages of the app's own windows. `settled()`: Kairos is on its way out.
function create({ dialog, appPages, settled, parent = () => null, beforeAsk = () => {}, probeMs = PROBE_MS }) {
  const freed = new WeakSet(), asking = new WeakSet();
  const run = (contents, code) => new Promise((resolve) => {
    const timer = setTimeout(() => resolve(null), probeMs);
    const done = (value) => { clearTimeout(timer); resolve(value); };
    try { contents.executeJavaScript(code).then(done, () => done(null)); } catch { done(null); }
  });
  const alive = (pages) => pages.filter((contents) => contents && !contents.isDestroyed());
  const letGo = (pages = appPages()) => Promise.all(alive(pages).map((contents) => run(contents, GO)));

  async function holds(pages = appPages()) {
    const answers = await Promise.all(alive(pages).map((contents) => run(contents, READ)));
    return { call: answers.some((a) => a?.call === true), unsaved: answers.some((a) => a?.unsaved === true) };
  }

  // Asks when something would be lost; true to go on. After a yes the calls are ended while the backend still answers.
  // `told`: what the person already said yes to, in another question; only what came since is asked.
  async function mayLeave(action, { pages = appPages(), also = null, win = parent(), told = {} } = {}) {
    const now = await holds(pages);
    const question = leaveQuestion({ call: now.call && !told.call, unsaved: now.unsaved && !told.unsaved }, action, also);
    if (!question) { if (now.call || now.unsaved) await letGo(pages); return true; }
    beforeAsk();
    const { response } = win ? await dialog.showMessageBox(win, question) : await dialog.showMessageBox(question);
    if (response !== 0) return false;
    await letGo(pages);
    return true;
  }

  // Every window: once leaving is settled its page goes. Before that, a window of the app asks in plain words and then
  // closes or reloads itself; any other page keeps what it had.
  function watch(win) {
    const contents = win.webContents;
    let closing = false;
    // A close that something else refused (the main window only hides) is not one.
    win.on("close", (event) => { closing = true; setImmediate(() => { if (event.defaultPrevented) closing = false; }); });
    contents.on("did-navigate", () => freed.delete(contents));
    contents.on("will-prevent-unload", (event) => {
      if (settled() || freed.has(contents)) { event.preventDefault(); return; }
      if (asking.has(contents) || !appPages().includes(contents)) return;
      const action = closing ? "close" : "reload";
      closing = false;
      asking.add(contents);
      mayLeave(action, { pages: [contents], win }).catch(() => false).then((go) => {
        asking.delete(contents);
        if (!go || contents.isDestroyed()) return;
        freed.add(contents);
        if (action === "close") win.close(); else contents.reload();
      });
    });
  }

  return { mayLeave, holds, letGo, watch, free: (contents) => { freed.add(contents); } };
}

module.exports = { create, leaveQuestion, lostLines, WORDS, PROBE_MS };
