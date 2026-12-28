// One make in the Makes pane (Makes unit B, 2026-11-29): an app, a document, a diagram or code that a chat made,
// stored with its versions on the server (core/chat_makes.py). chatContent.js owns the pane and its header; this file
// draws one make's body and tells the header what it can do, through the same hooks a file uses:
//   content.views {mode, can, set}  Preview / Code (not for code, which is only its source)
//   content.copyText()              the version on show
//   tab.download {href, filename}   that version as a file
//   tab.make.version() / step(d)    the stepper, over the stored versions
//
// An app loads the frame route, whose header carries its policy and sandbox (routes/make_routes.py). In the desktop shell
// it runs in a <webview> in its own session, which the main process holds to its frame route and gives no network and
// no WebRTC (electron/makesFrameGuard.js, review N1, 2026-11-30); elsewhere in <iframe sandbox="allow-scripts
// allow-forms">, never with allow-same-origin, after a click on Run for each version. Its only door is makesBridge.js: an error the
// app throws shows here with "Try fixing" (sent to the chat as an app_error reference, fenced by the server); a line it
// sends goes into the composer for the person to send or not; a link it offers opens only after a click here.
// A document is Markdown (the same renderer as files), a diagram an SVG shown through <img> (its scripts never run),
// and code its source with line numbers.
// Unit D (2026-11-30): an app's storage calls (window.kairos.storage) are answered here for this make only, through the
// owner-only storage route; an app's Download is its self-contained export (one offline HTML file, decision D3); and
// tab.startVersion (Library > Makes) opens the make at that version instead of the latest.
import { api, el } from './api.js';
import { deliverableKind, revisionName } from './chatDeliverableModel.js';
import { stepWords } from './makesSideCardModel.js';
import { renderMarkdown, renderSource, loadingSkeleton } from './artifactViewer.js';
import { resolveTheme, watchTheme } from './botsAppBridge.js';
import { SANDBOX, frameUrl, newChannel, newNonce, createMakesBridge } from './makesBridge.js';
import { fadeIn } from './makesPane.js';

export const MAKE_URL = /^\/makes\/([a-f0-9]{12})$/;
export const MAKE_BADGES = { app: 'App', document: 'Doc', diagram: 'Diagram', code: 'Code' };
const SOURCE_LANGUAGE = { app: 'html', document: 'markdown', diagram: 'xml' };
const MAX_ERRORS = 5;
// Can this window run an app in its own guarded session? Only a window the desktop shell made with webviewTag has a working
// <webview> element (a plain browser has none), and the main process guards every guest in the make partition whatever
// window holds it: a fact about the window, not a flag the page or the preload sets (review N6, 2026-11-30).
export const MAKE_PARTITION = 'kairos-makes';
export function hostedRun() {
  try { return typeof document.createElement('webview').getWebContentsId === 'function'; } catch { return false; }
}
const START_MS = 15_000;

// A short plain-language hint for what an app's sandbox does not allow, shown under its error.
export function sandboxHint(message) {
  if (/localStorage|sessionStorage|indexedDB|SecurityError|storage/i.test(message)) return 'Apps have no browser storage: they keep their data with kairos.storage instead.';
  if (/connect-src|fetch|XMLHttpRequest|WebSocket|NetworkError/i.test(message)) return 'Apps cannot reach the network.';
  if (/script-src|Could not load https?:/i.test(message)) return 'Apps run offline: they load only the libraries Kairos provides.';
  return '';
}

/**
 * Mount one make into its tab. `hooks`: onChange() (the header should re-read what the make can do), fixError({ make,
 * version, error }) for Try fixing, draft(text, make) for a line the app sends, onGone(error) when the make is no longer
 * available. Returns the make's controller (also set as tab.make).
 */
export function mountMake(tab, hooks = {}) {
  const makeId = tab.url.match(MAKE_URL)[1];
  const content = tab.content;
  const state = { meta: null, n: null, mode: 'preview', texts: new Map(), errors: [], fixed: false, frame: null, bridge: null, listener: null,
    observer: null, ready: false, timer: 0, blobUrl: '', ticket: 0, disposed: false, allowRun: 0 };
  const preview = el('div', { class: 'makes-view' });
  const code = el('div', { class: 'makes-code', hidden: true });
  const notices = el('div', { class: 'makes-notices' });
  const errorBox = el('div', { class: 'makes-app-error', role: 'alert', hidden: true });
  const linkBox = el('div', { class: 'makes-app-link', hidden: true });
  const noteBox = el('p', { class: 'makes-app-note', role: 'status', hidden: true });
  notices.append(errorBox, linkBox, noteBox);
  tab.container.insertBefore(notices, content);

  const changed = () => { if (!state.disposed) hooks.onChange?.(); };
  const kind = () => state.meta?.type || 'app';
  const list = () => (state.meta?.versions || []).map(v => v.n);

  // -- the header's hooks ------------------------------------------------------------------------------------------
  const controller = {
    makeId,
    get meta() { return state.meta; },
    get shown() { return state.n; },
    version() {
      const versions = list();
      if (versions.length < 2 || !state.n) return null;
      const at = versions.indexOf(state.n);
      return { label: stepWords(state.n, state.meta.latest, deliverableKind(state.meta.type)), canPrev: at > 0, canNext: at >= 0 && at < versions.length - 1 };
    },
    async step(delta) {
      const versions = list();
      const target = versions[versions.indexOf(state.n) + delta];
      if (!target) return;
      try { await show(target); fadeIn(content); } catch { /* That version could not be read: the make stays on the one it shows. */ }
    },
    // The element picker (Library phase 4b; tab.edit): talk to it, and the app's frame on the page (for its boxes).
    pick(method, params = {}) {
      if (!tab.edit || !state.pickNonce) return;
      state.bridge?.post(method, method === 'pick/mode' ? { ...params, nonce: state.pickNonce } : params);
    },
    get frame() { return state.frame || null; },
    get running() { return state.ready; },
    /** Run the version on show, again if it runs already (the side card's Run). A press lets that version run, and only that one. */
    run() {
      if (state.disposed || state.meta?.type !== 'app' || !state.n) return;
      state.allowRun = state.n; clearError(); mountFrame(state.n);
    },
    async refresh(packet) {
      if (state.disposed) return;
      const followed = !state.meta || state.n === state.meta.latest;
      await loadMeta();
      if (followed && state.meta && (packet?.version ?? state.meta.latest) !== state.n) { await show(state.meta.latest); fadeIn(content); }
      changed();
    },
    dispose,
  };
  tab.make = controller;

  function setViews() {
    if (kind() === 'code') { content.views = null; return; }
    const views = content.views = { mode: state.mode, can: { preview: true, code: true }, set(mode) {
      if (mode !== 'preview' && mode !== 'code') return;
      state.mode = views.mode = mode;
      paintMode();
      content.dispatchEvent(new CustomEvent('artifact-views', { bubbles: true }));
    } };
    content.dispatchEvent(new CustomEvent('artifact-views', { bubbles: true }));
  }

  function paintMode() {
    const codeOn = state.mode === 'code' || kind() === 'code';
    preview.hidden = codeOn && kind() !== 'code';
    code.hidden = !codeOn || kind() === 'code';
    content.classList.toggle('is-app', kind() === 'app' && !codeOn);
    if (state.mode === 'code' && kind() !== 'code' && state.n) renderSource(code, state.texts.get(state.n) || '', SOURCE_LANGUAGE[kind()] || 'text');
  }

  // -- reading ---------------------------------------------------------------------------------------------------
  async function loadMeta() {
    try {
      const meta = await api(`/api/makes/${makeId}`, { signal: tab.controller.signal });
      if (state.disposed) return;
      state.meta = meta;
      tab.name = meta.title;
      tab.title.textContent = meta.title;
      tab.badge.textContent = MAKE_BADGES[meta.type] || 'Make';
      tab.container.setAttribute('aria-label', meta.title);
    } catch (error) {
      if (error.name !== 'AbortError' && !state.disposed) hooks.onGone?.(error);
      throw error;
    }
  }
  async function text(n) {
    if (state.texts.has(n)) return state.texts.get(n);
    const data = await api(`/api/makes/${makeId}/versions/${n}`, { signal: tab.controller.signal });
    state.texts.set(n, data.content);
    return data.content;
  }

  async function show(n) {
    const ticket = ++state.ticket;
    const body = await text(n);
    if (ticket !== state.ticket || state.disposed) return;
    state.n = n;
    const meta = state.meta;
    const version = meta.versions.find(v => v.n === n);
    tab.detail.textContent = `${{ app: 'App', document: 'Document', diagram: 'Diagram', code: meta.language ? `Code · ${meta.language}` : 'Code' }[meta.type]} · ${revisionName(deliverableKind(meta.type), n)}${version?.by ? ` · by ${version.by}` : ''}`;
    const ext = { app: 'html', document: 'md', diagram: 'svg' }[meta.type] || 'txt';
    // An app downloads as its export: one HTML file that runs offline on its own (its libraries inlined, unit D).
    const route = meta.type === 'app' ? 'export' : 'download';
    tab.download = { href: `/api/makes/${makeId}/${route}?v=${n}`, filename: `${meta.title.replace(/[^A-Za-z0-9_-]+/g, '-').slice(0, 60) || 'make'}-v${n}.${ext}` };
    content.copyText = () => state.texts.get(state.n) || '';
    clearError();
    // In a browser, a click on Run lets that version run, and only that one: a later version waits for its own click (N3).
    if (meta.type === 'app') { if (hostedRun() || state.allowRun === n) mountFrame(n); else showRunGate(n); }
    else if (meta.type === 'document') renderMarkdown(preview, body);
    // In the Library's make tab a diagram is drawn by the element picker's sandboxed frame instead (libraryMakeEdit.js).
    else if (meta.type === 'diagram') { if (tab.edit && hooks.diagramFrame) hooks.diagramFrame(preview, body); else showDiagram(body); }
    else renderSource(preview, body, meta.language || 'text');
    paintMode();
    changed();
  }

  function showDiagram(body) {
    if (state.blobUrl) URL.revokeObjectURL(state.blobUrl);
    state.blobUrl = URL.createObjectURL(new Blob([body], { type: 'image/svg+xml' }));
    preview.replaceChildren(el('div', { class: 'artifact-svg-viewport' }, [el('img', { class: 'artifact-svg-image', src: state.blobUrl, alt: state.meta.title, draggable: 'false' })]));
  }

  // -- an app's frame --------------------------------------------------------------------------------------------
  function teardownFrame() {
    state.bridge?.destroy(); state.bridge = null;
    if (state.listener) { window.removeEventListener('message', state.listener); state.listener = null; }
    state.observer?.disconnect(); state.observer = null;
    clearTimeout(state.timer);
    state.frame?.remove(); state.frame = null;
    state.ready = false;
  }
  function mountFrame(n) {
    teardownFrame();
    const channel = newChannel();
    const hosted = hostedRun();
    // A new nonce for every frame: picks from an earlier frame, or any other window, are not heard.
    state.pickNonce = tab.edit ? newNonce() : null;
    let frame, target;
    if (hosted) {
      // The desktop shell: a guest in the make partition. Its bridge messages arrive as ipc-message events (the guest's
      // preload, electron/makes-guest-preload.js) and the pane's go back through send(); the bridge sees `target` as the
      // frame's window, so its checks are the same as for an iframe.
      frame = document.createElement('webview');
      frame.className = 'makes-app-frame';
      frame.setAttribute('partition', MAKE_PARTITION);
      frame.setAttribute('title', state.meta.title);
      // send() answers with a promise that rejects when the guest is not attached yet or already gone: caught, not left unhandled.
      target = { postMessage: message => { try { Promise.resolve(frame.send('makes', message)).catch(() => {}); } catch { /* not attached yet, or gone */ } } };
      frame.addEventListener('ipc-message', event => { if (event.channel === 'makes') state.bridge?.handle({ source: target, data: event.args?.[0] }); });
    } else {
      frame = el('iframe', { class: 'makes-app-frame', sandbox: SANDBOX, title: state.meta.title, referrerpolicy: 'no-referrer', allow: '' });
    }
    const stage = el('div', { class: 'makes-app-stage is-loading' }, [frame]);
    state.frame = frame;
    state.bridge = createMakesBridge({
      getWindow: () => hosted ? target : frame.contentWindow, channel,
      onReady: () => { state.ready = true; stage.classList.remove('is-loading'); state.bridge?.post('ui/theme', resolveTheme()); preview.dataset.ready = 'true'; hooks.onPickReady?.(); },
      onError: error => addError(error, n),
      onMessage: line => { if (hooks.draft?.(line, state.meta, n)) say('The app offered a message: it is in your composer as an App message, marked as the app’s.'); },
      onOpen: url => offerLink(url),
      // A read-only copy (Library Compare, libraryMake.js) has no storage: an older version never rewrites the make's data.
      onStorage: tab.readOnly ? null : (op, params) => storageCall(op, params),
      onPick: tab.edit ? pick => hooks.onPick?.(pick) : null, pickNonce: state.pickNonce,
    });
    if (!hosted) {
      state.listener = event => state.bridge?.handle(event);
      window.addEventListener('message', state.listener);
    }
    preview.dataset.ready = 'false';
    // The page comes from the server with its policy and sandbox in the header; an iframe's own sandbox matches it. A
    // guest's address is absolute and set before it attaches, so the main process sees which make it shows.
    if (hosted) frame.setAttribute('src', new URL(frameUrl(makeId, n, channel, !!tab.edit), location.origin).href);
    preview.replaceChildren(stage);
    if (!hosted) frame.src = frameUrl(makeId, n, channel, !!tab.edit);
    state.observer = watchTheme(theme => state.bridge?.post('ui/theme', theme));
    state.timer = setTimeout(() => { if (!state.ready && state.frame === frame) addError({ kind: 'load', message: 'The app did not start within 15 seconds.', where: '' }, n); }, START_MS);
  }

  // Outside the desktop app nothing keeps an app's frame on its own route or off the network (electron/makesFrameGuard.js
  // does that in the shell), so a browser runs an app only after a click, and says why (review H1). The click is for this
  // version only (review N3, 2026-11-30): a new version the model makes later waits for its own.
  function showRunGate(n) {
    teardownFrame();
    preview.dataset.ready = 'false';
    const run = el('button', { type: 'button', class: 'btn makes-run-app', text: 'Run app', onclick: () => { state.allowRun = n; mountFrame(n); } });
    preview.replaceChildren(el('div', { class: 'makes-run-gate' }, [
      el('p', { text: 'In a browser, Kairos cannot keep an app off the network or stop it opening other pages inside its frame, so it waits for you. Run it if you trust what it does. Each new version asks again.' }),
      run]));
  }

  // window.kairos.storage: always this make's own storage (the make this viewer shows; the app never names one).
  async function storageCall(op, params) {
    try {
      return await api(`/api/makes/${makeId}/storage`, { method: 'POST', body: JSON.stringify({ op, ...params }), signal: tab.controller.signal, toast: false });
    } catch (error) { throw new Error(String(error?.message || 'The storage call failed.').replace(/^\d{3}:\s*/, '')); }
  }

  function say(line) { noteBox.textContent = line; noteBox.hidden = !line; }

  function clearError() { state.errors = []; state.fixed = false; errorBox.hidden = true; errorBox.replaceChildren(); tab.container.classList.remove('has-make-error'); say(''); }
  function addError(error, n) {
    if (n !== state.n || state.disposed) return;
    const line = `${error.message}${error.where ? ` (${error.where})` : ''}`;
    if (!state.errors.includes(line) && state.errors.length < MAX_ERRORS) state.errors.push(line);
    paintError();
  }
  function paintError() {
    if (!state.errors.length) { errorBox.hidden = true; return; }
    const hint = sandboxHint(state.errors.join('\n'));
    const fix = el('button', { type: 'button', class: 'btn makes-try-fix', text: state.fixed ? 'Sent to the chat' : 'Try fixing', disabled: state.fixed,
      onclick: async () => {
        if (state.fixed) return;
        state.fixed = true; paintError();
        const sent = await hooks.fixError?.({ make: state.meta, version: state.n, error: state.errors.join('\n') });
        if (sent === false) { state.fixed = false; paintError(); }
      } });
    const dismiss = el('button', { type: 'button', class: 'btn quiet makes-error-dismiss', text: 'Dismiss', onclick: () => { errorBox.hidden = true; tab.container.classList.remove('has-make-error'); } });
    errorBox.replaceChildren(
      el('div', { class: 'makes-error-text' }, [el('strong', { text: state.errors.length > 1 ? `This app hit ${state.errors.length} errors` : 'This app hit an error' }),
        ...state.errors.map(line => el('code', { class: 'makes-error-line', text: line })), hint ? el('span', { class: 'makes-error-hint', text: hint }) : null].filter(Boolean)),
      el('div', { class: 'makes-error-actions' }, [fix, dismiss]));
    errorBox.hidden = false;
    tab.container.classList.add('has-make-error');
  }

  // A link the app offers opens only after the person clicks it here, in Kairos.
  function offerLink(url) {
    let host = url;
    try { host = new URL(url).hostname; } catch { /* kept as it is */ }
    const go = el('button', { type: 'button', class: 'btn', text: `Open ${host}`, onclick: () => { window.open(url, '_blank', 'noopener,noreferrer'); linkBox.hidden = true; } });
    const dismiss = el('button', { type: 'button', class: 'btn quiet', text: 'Dismiss', onclick: () => { linkBox.hidden = true; } });
    linkBox.replaceChildren(el('span', { text: 'This app wants to open a link.' }), go, dismiss);
    linkBox.hidden = false;
  }

  function dispose() {
    if (state.disposed) return;
    state.disposed = true;
    teardownFrame();
    if (state.blobUrl) URL.revokeObjectURL(state.blobUrl);
    notices.remove();
    content.views = null; content.copyText = null;
    if (tab.make === controller) tab.make = null;
  }
  tab.controller.signal.addEventListener('abort', dispose, { once: true });

  loadingSkeleton(content);
  controller.ready = (async () => {
    try { await loadMeta(); } catch { return null; }
    content.replaceChildren(preview, code);
    setViews();
    const start = state.meta.versions.some(v => v.n === tab.startVersion) ? tab.startVersion : state.meta.latest;
    try { await show(start); } catch (error) {
      if (error.name !== 'AbortError' && !state.disposed) preview.replaceChildren(el('p', { class: 'office-note', text: `This make could not be loaded. ${error.message}` }));
    }
    content.viewerRoot = preview;
    return preview;
  })();
  return controller;
}
