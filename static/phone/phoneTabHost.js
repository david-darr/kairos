// The page a custom tab runs in on the Kairos iPhone app (routes/phone_tab_routes.py builds the HTML around this).
// The page has no inline script, so everything it needs rides on <html> as data attributes: the tab's slug and its
// view module's address. It does what the desktop app does to open a tab: import the view, call render(container,
// tabId, options), and keep any cleanup the view registers. A view that fails says so in plain words, with no stack.
const root = document.documentElement;
const container = document.getElementById('view-content');
const slug = root.dataset.tabSlug;
const viewUrl = root.dataset.viewUrl;
const cleanups = [];

function say(text) {
  container.replaceChildren();
  const note = document.createElement('div');
  note.className = 'empty-state';
  note.setAttribute('role', 'status');
  note.textContent = text;
  container.append(note);
}

async function open() {
  try {
    const mod = await import(viewUrl);
    container.replaceChildren();
    const result = await mod.render(container, slug, { phone: true, registerCleanup(fn) { cleanups.push(fn); } });
    if (typeof result === 'function') cleanups.push(result);
  } catch {
    say('This tab could not be shown. Reload it, or check it on your desktop.');
  }
}

window.addEventListener('pagehide', () => { for (const fn of cleanups.splice(0)) { try { fn(); } catch { /* leaving anyway */ } } });
open();
