import { mountChatPane } from './chatPaneLayout.js';
// static/js/browserPane.js — the side browser's UI (David's ask 2026-09-15).
//
// One set of chrome (back / forward / reload / address / open-externally /
// close) over two very different engines:
//
//   - In the desktop app, the page is a native Chromium view owned by the
//     main process (electron/browser.js). This module never touches page
//     content; it positions the view and drives its controls. Because that
//     view is composited ABOVE the HTML, the panel here reserves an empty
//     "viewport" box and continuously reports its rectangle — and anything
//     that must appear over the page (Settings, modals, menus) hides the
//     view rather than trying to out-stack it with z-index, which cannot
//     work against a native layer.
//
//   - In an ordinary browser tab there is no such view, so it falls back to
//     an iframe. That fallback genuinely cannot show much of the web: any
//     site sending X-Frame-Options or a frame-ancestors CSP refuses to load
//     in a frame, and JavaScript cannot read either header cross-origin to
//     detect it. Rather than pretend, "Open in new tab" is always visible,
//     and a load that never arrives says plainly that the site refused.
//
// The pane shares the right-hand region with the file preview panel and only
// one is ever open, so a native layer and a DOM panel never fight over the
// same space.

import { el } from './api.js';
import { panelHead, iconButton } from './popupKit.js';

const bridge = () => (window.jarvis && window.jarvis.browser) || null;

let pane = null;
// Depth counter, not a boolean: Settings can open over a modal, and the
// first thing to close would otherwise reveal the page underneath.
let suppressDepth = 0;

export function isBrowserOpen() { return !!pane; }

// Where a link goes (David, 2026-11-03): in a Kairos chat, this pane; anywhere
// else in the desktop app, a new Browse tab. Returns the open result, or null
// where there is no Browse (the web and phone clients).
export async function openInBrowse(url) {
  const browse = window.jarvis && window.jarvis.browse;
  if (!browse) return null;
  const result = await browse.open(url);
  if (result && result.ok) {
    const { switchMode } = await import('./app.js');
    await switchMode('browse');
  }
  return result;
}

// Sign-in pages that send the browser back to Kairos's own address leave
// Kairos: Browse and this pane never open Kairos's ports, so the sign-in
// could not finish inside. The system browser takes them (https only, checked
// in the main process), as Google sign-in already does.
export function openOutside(url) {
  const shell = window.jarvis && window.jarvis.browser;
  if (shell && shell.openExternal) return shell.openExternal(url);
  window.open(url, '_blank', 'noopener');
  return Promise.resolve({ ok: true });
}

// Called by anything that renders HTML over the chat area. Only meaningful
// for the native view; the iframe path obeys normal stacking and ignores it.
export function suppressBrowser() {
  suppressDepth += 1;
  if (suppressDepth === 1 && pane && pane.native) bridge()?.setVisible(false);
}
export function releaseBrowser() {
  suppressDepth = Math.max(0, suppressDepth - 1);
  if (suppressDepth === 0 && pane && pane.native) bridge()?.setVisible(true);
}

export function closeBrowser() {
  if (!pane) return;
  const { panel, cleanups, native, layout } = pane;
  pane = null;
  for (const fn of cleanups) { try { fn(); } catch { /* best effort */ } }
  if (native) bridge()?.close();
  layout.dispose(); panel.remove();
}

function normalizeForDisplay(url) {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'about:' ? '' : parsed.toString();
  } catch { return url || ''; }
}

export function openBrowser(initialUrl) {
  // mountChatPane closes the previous pane before mounting this browser.
  closeBrowser();

  const host = document.querySelector('.chat-layout');
  if (!host) return;
  const native = !!bridge();
  const cleanups = [];

  const back = iconButton({ label: 'Back', text: '\u2190' }); back.disabled = true;
  const forward = iconButton({ label: 'Forward', text: '\u2192' }); forward.disabled = true;
  const reload = iconButton({ label: 'Reload', text: '\u27F3' });
  const address = el('input', {
    type: 'text', class: 'browser-address', spellcheck: 'false', autocomplete: 'off',
    'aria-label': 'Address', placeholder: 'Search or enter address',
  });
  const external = el('button', { type: 'button', class: 'rd-pill rd-pill-quiet browser-pill', text: 'Open externally', title: 'Open this page in your default browser' });
  // Kairos Browser U4: the pane shares Browse's profile (same sign-ins, D10),
  // and this moves the page into a Browse tab. Desktop app only.
  const toBrowse = el('button', { type: 'button', class: 'rd-pill rd-pill-quiet browser-pill', text: 'Open in Browse', title: 'Open this page as a tab in Browse', hidden: true });
  const status = el('p', { class: 'browser-status', role: 'status' });
  const viewport = el('div', { class: 'browser-viewport' });

  const form = el('form', { class: 'browser-address-form', onsubmit: e => { e.preventDefault(); go(address.value); } }, [address]);
  // The popup family's header (popupKit.js): the title with the page's name under it, then close. The address row sits below it.
  const head = panelHead({ title: 'Browser', actions: [toBrowse, external], onClose: () => closeBrowser(), closeLabel: 'Close browser' });
  const panel = el('aside', { class: 'artifact-panel browser-panel', role: 'region', 'aria-label': 'Web browser' }, [
    head.head,
    el('div', { class: 'browser-toolbar' }, [back, forward, reload, form]),
    status, viewport,
  ]);

  const onKey = event => {
    if (event.key === 'Escape' && !suppressDepth) { event.preventDefault(); closeBrowser(); }
  };
  document.addEventListener('keydown', onKey);
  cleanups.push(() => document.removeEventListener('keydown', onKey));

  // A native view receives its own pointer events above the DOM. Hide it for
  // the captured divider drag and restore it after the new bounds settle.
  const layout = mountChatPane(host, panel, closeBrowser, {
    onDrag: dragging => dragging ? suppressBrowser() : releaseBrowser(),
  });
  pane = { panel, cleanups, native, layout };

  let go;
  if (native) {
    const api = bridge();
    // The native view is positioned in window coordinates, so its rectangle
    // has to be re-sent on every layout change — panel resize, window
    // resize, and the artifact/history panels opening beside it.
    const syncBounds = () => {
      if (!pane) return;
      const r = viewport.getBoundingClientRect();
      api.setBounds({ x: r.left, y: r.top, width: r.width, height: r.height });
    };
    const observer = new ResizeObserver(syncBounds);
    observer.observe(viewport);
    cleanups.push(() => observer.disconnect());
    window.addEventListener('resize', syncBounds);
    cleanups.push(() => window.removeEventListener('resize', syncBounds));
    // The pane slides in, which moves the viewport without resizing it, so the
    // observer above misses the final position: re-send once motion settles.
    for (const type of ['animationend', 'transitionend']) {
      host.addEventListener(type, syncBounds);
      cleanups.push(() => host.removeEventListener(type, syncBounds));
    }
    cleanups.push(api.onHostResized(syncBounds));

    const browse = window.jarvis && window.jarvis.browse;
    let currentUrl = '';
    if (browse) {
      toBrowse.hidden = false;
      toBrowse.onclick = async () => {
        if (!currentUrl) return;
        const url = currentUrl;
        const result = await browse.open(url);
        if (result && !result.ok) { status.textContent = result.reason || "That address can't be opened in Browse."; return; }
        const { switchMode } = await import('./app.js');
        await switchMode('browse');
      };
    }
    cleanups.push(api.onState(state => {
      if (!pane) return;
      currentUrl = state.open ? state.url || '' : '';
      back.disabled = !state.canGoBack;
      forward.disabled = !state.canGoForward;
      if (document.activeElement !== address) address.value = normalizeForDisplay(state.url);
      status.textContent = state.loading ? 'Loading…' : '';
      panel.setAttribute('aria-label', state.title ? `Web browser: ${state.title}` : 'Web browser');
      head.setSub(state.title || '');
    }));
    cleanups.push(api.onError(err => {
      if (pane) status.textContent = `This page didn't load. ${err.description || ''}`.trim();
    }));

    // An address submitted before the pane's own open() has reached the main process would be refused ("not open")
    // and lost (2026-12-02): every navigation waits for that open first.
    let opened = null;
    go = async value => {
      status.textContent = '';
      if (opened) await opened;
      const result = await api.navigate(value);
      if (result && !result.ok && result.reason) status.textContent = result.reason;
    };
    back.onclick = () => api.back();
    forward.onclick = () => api.forward();
    reload.onclick = () => api.reload();
    external.onclick = () => api.openExternal();

    // Every dialog and the command palette render over the chat area, and the
    // native view would paint over them, so it stays hidden while one shows.
    const OVERLAYS = '.modal-backdrop:not(.hidden), .palette-backdrop:not(.hidden)';
    let overlaid = false;
    const watchOverlays = () => {
      const now = !!document.querySelector(OVERLAYS);
      if (now === overlaid) return;
      overlaid = now;
      if (now) suppressBrowser(); else releaseBrowser();
    };
    const overlays = new MutationObserver(watchOverlays);
    overlays.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['class'] });
    cleanups.push(() => { overlays.disconnect(); if (overlaid) { overlaid = false; releaseBrowser(); } });
    watchOverlays();

    syncBounds();
    opened = api.open(initialUrl, viewport.getBoundingClientRect()).then(result => {
      if (pane && result && !result.ok && result.reason) status.textContent = result.reason;
      // A blank pane (Browse the web) leaves whatever the person has typed meanwhile.
      else if (pane && result && result.ok && (result.url || !address.value)) address.value = normalizeForDisplay(result.url);
      syncBounds();
    }).catch(() => {});
    if (suppressDepth) api.setVisible(false);
  } else {
    // -- plain-browser fallback. Same chrome, an iframe underneath, and no
    // pretending about what it can show.
    let current = '';
    let timer = null;
    let loading = false;
    const frame = el('iframe', {
      class: 'browser-frame', title: 'Embedded web page',
      referrerpolicy: 'no-referrer',
      // Scripts and same-origin are needed for real sites to function at
      // all, but allow-same-origin is safe here precisely because the frame
      // is cross-origin to the app: the browser's own origin rules keep it
      // away from Kairos. allow-top-navigation is deliberately absent, so a
      // framed page cannot navigate the app out from under the user.
      sandbox: 'allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox',
    });
    viewport.append(frame);

    const armTimeout = () => {
      clearTimeout(timer);
      // A site that refuses framing usually produces no load event at all.
      // There is no header to read cross-origin, so elapsed time is the only
      // signal available — and the message says exactly that.
      loading = true;
      timer = setTimeout(() => {
        loading = false;
        if (pane) status.textContent = 'This site may not allow being displayed here. Use "Open in new tab" to view it.';
      }, 4000);
    };
    // Only a load this pane is still waiting on may clear the status. A
    // refused address writes its own message, and the page that was loading
    // before it must not wipe that message when it finally settles.
    frame.addEventListener('load', () => { clearTimeout(timer); if (!loading) return; loading = false; if (pane) status.textContent = ''; });
    const refuse = message => { clearTimeout(timer); loading = false; status.textContent = message; };
    cleanups.push(() => clearTimeout(timer));

    go = value => {
      const text = String(value || '').trim();
      if (!text) return;
      let target;
      try {
        target = /^[a-z][a-z0-9+.-]*:/i.test(text) ? new URL(text)
          : /^[^\s/]+\.[^\s/]{2,}(\/|$|\?|#)/i.test(text) ? new URL(`https://${text}`)
          : new URL(`https://duckduckgo.com/?q=${encodeURIComponent(text)}`);
      } catch { refuse("That address couldn't be opened."); return; }
      if (target.protocol !== 'http:' && target.protocol !== 'https:') {
        refuse('Only web addresses can be opened here.');
        return;
      }
      current = target.toString();
      address.value = current;
      status.textContent = 'Loading…';
      frame.src = current;
      armTimeout();
    };
    // History is not readable across origins, so these stay disabled rather
    // than offering controls that would silently do nothing.
    back.title = forward.title = 'Browsing history is only available in the desktop app';
    external.textContent = 'Open in new tab';
    external.onclick = () => { if (current) window.open(current, '_blank', 'noopener,noreferrer'); };
    reload.onclick = () => { if (current) { frame.src = current; armTimeout(); } };
    go(initialUrl);
  }

  address.addEventListener('keydown', e => { if (e.key === 'Escape') { e.stopPropagation(); address.blur(); } });
  return panel;
}
