// A connected app's own screen in the reply that asked for it (host feature chat_app_pages; Designs/Chats/Connected apps,
// section 4). Kairos draws the edge, the header and what stands under it, so it always says whose screen this is; the app is
// inside its sandboxed frame (appFrame.js) and reaches nothing of Kairos. chatAppResult.js puts it in place of its own cards,
// and takes it away again when it does not open. Rules and words: chatAppScreenModel.js; looks: ../css/chat-app-screen.css.
//
//   const screen = mountAppScreen({ sessionId, live, onFail, onNote });   screen.node, screen.update(record), screen.dispose()
//
// Larger puts the very same frame beside the chat (chatAppPane.js): it is moved, never loaded again. What the app says to the
// chat is shown as the app's line and goes to no model. A press on something that changes anything asks on the Permission card.
import { api, confirmDialog, el, openOptionMenu, toast } from './api.js';
import { callThroughKairos, LIVE_PAGES, mountAppFrame, pagesRunHere } from './appFrame.js';
import { resolveTheme, watchTheme } from './botsAppBridge.js';
import { appMark } from './connectorMarks.js';
import { dismissPermissionPrompt, showPermissionPrompt } from './permissionPrompt.js';
import { appLink } from './chatAppResultModel.js';
import { awake, whenLeft } from './chatAppAwake.js';
import { keepLine, whileNear, whileUnseen } from './chatAppNear.js';
import * as S from './chatAppScreenModel.js';

// A page opens as the reader comes within a few lines of it and rests again once they are well away, so a long chat has only
// the pages near the view alive. The one the person used last stays, with what they did in it.
// Only LIVE_PAGES run at a time (appFrame.js). One that opens by itself takes the place of one out of view and never of one in view:
// it waits as its picture until there is room, or until the person presses Show again.
const living = new Set(), waiting = new Set(), goodbyes = new Set();
// One that waits as its picture in a chat that was left waits for nothing, and would hold the whole chat. Back in view, it waits again.
const letGo = () => { for (const one of waiting) if (!one.node.isConnected) waiting.delete(one); };
whenLeft(letGo);
// Said once the person can read it: a note in a hidden window would be gone before they are back.
const tellWhenHere = words => { if (document.visibilityState !== 'hidden') toast(words); else document.addEventListener('visibilitychange', () => tellWhenHere(words), { once: true }); };
const OPENS_WITHIN = 15_000, STILL_AFTER = 1500, NEAR = 300, FAR = 1200, OPENS_AFTER = 150, RESTS_AFTER = 4000;
const svg = (path, size = 16) => `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${path}</svg>`;
export const SCREEN_ICONS = {
  beside: svg('<rect x="3.500" y="5" width="17" height="14" rx="2.500"/><path d="M13 5v14"/>'),
  more: svg('<g fill="currentColor" stroke="none"><circle cx="5.500" cy="12" r="1.500"/><circle cx="12" cy="12" r="1.500"/><circle cx="18.500" cy="12" r="1.500"/></g>'),
  fill: svg('<path d="M14 4h6v6M20 4l-7 7M10 20H4v-6M4 20l7-7"/>'),
  close: svg('<path d="M6 6l12 12M18 6L6 18"/>'),
  eye: svg('<path d="M2.500 12S6 5.500 12 5.500 21.500 12 21.500 12 18 18.500 12 18.500 2.500 12 2.500 12z"/><circle cx="12" cy="12" r="2.800"/>', 14),
  ring: svg('<path d="M12 3a9 9 0 0 1 9 9"/>', 20),
  lock: svg('<rect x="5" y="11" width="14" height="9" rx="2.500"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/>'),
  shield: svg('<path d="M12 3l7 3v5c0 5-3 8-7 10-4-2-7-5-7-10V6z"/>'),
  globe: svg('<circle cx="12" cy="12" r="8.500"/><path d="M3.500 12h17M12 3.500c3 3 3 14 0 17M12 3.500c-3 3-3 14 0 17"/>'),
  plug: svg('<path d="M9 3v5M15 3v5M6 8h12v3a6 6 0 0 1-12 0zM12 17v4"/>'),
  manage: svg('<circle cx="12" cy="12" r="3"/><path d="M12 3v3M12 18v3M3 12h3M18 12h3M5.600 5.600l2.100 2.100M16.300 16.300l2.100 2.100M18.400 5.600l-2.100 2.100M7.700 16.300l-2.100 2.100"/>'),
};
const iconButton = (name, label, onclick, attrs = {}) => { const node = el('button', { type: 'button', class: 'as-icon', 'aria-label': label, title: label, onclick, ...attrs }); node.innerHTML = SCREEN_ICONS[name]; return node; };
const glyph = (name, cls = '') => { const node = el('span', { class: `as-glyph ${cls}`.trim(), 'aria-hidden': 'true' }); node.innerHTML = SCREEN_ICONS[name]; return node; };
const button = (text, onclick, cls = '') => el('button', { type: 'button', class: `as-btn ${cls}`.trim(), text, onclick });
const mark = (record, size) => appMark(record.app, size);
const openLink = url => import('./browserPane.js').then(m => m.openOutside(url)).catch(() => toast('That page could not be opened.', 'error'));
// A node with a page in it is moved without loading it again, where the browser can; elsewhere the page is opened anew.
const movable = typeof Element !== 'undefined' && 'moveBefore' in Element.prototype;

// -- about the app: press its name --------------------------------------------------------------------------------------------
let about = null;
export function openAbout(anchor, { record, sessionId }) {
  if (about) { const same = about.anchor === anchor; about.close(); if (same) return; }
  const name = S.appOf(record);
  const row = (icon, text, extra = {}) => el(extra.onclick ? 'button' : 'div', { class: 'as-about-row', ...(extra.onclick ? { type: 'button' } : {}), ...extra }, [glyph(icon), el('span', { text })]);
  const off = row('plug', 'Off in this chat', { onclick: async () => { close(); try { await turnOff(sessionId, record); toast(`${name} is off in this chat.`); } catch (error) { toast(String(error?.message || '').replace(/^\d{3}:\s*/, '') || 'That could not be changed.', 'error'); } } });
  const manage = row('manage', 'Manage', { onclick: () => { close(false); import('./connectorOpen.js').then(m => m.openConnector(record.connector || record.app?.product || record.app?.name)); } });
  const card = el('div', { class: 'as-about', role: 'dialog', 'aria-label': `About ${name}` }, [
    el('div', { class: 'as-about-head' }, [mark(record, 32), el('span', {}, [el('strong', { text: name }), record.app?.account ? el('small', { text: record.app.account }) : null].filter(Boolean))]),
    el('div', { class: 'as-about-part' }, S.aboutLines(record).map(line => row(line.icon, line.text, line.title ? { title: line.title } : {}))),
    el('div', { class: 'as-about-part' }, [off, manage])]);
  const outside = event => { if (!card.contains(event.target) && !anchor.contains(event.target)) close(false); };
  const away = () => { if (document.activeElement?.tagName === 'IFRAME') close(false); };     // a press inside an app's frame
  const keys = event => {
    if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close(); return; }
    const stops = [off, manage], at = stops.indexOf(document.activeElement);
    if (event.key === 'Tab' || event.key === 'ArrowDown' || event.key === 'ArrowUp') { event.preventDefault(); stops[(at + 1) % 2].focus(); }
  };
  function close(back = true) {
    about = null; card.remove(); anchor.setAttribute('aria-expanded', 'false');
    document.removeEventListener('pointerdown', outside, true); window.removeEventListener('blur', away); window.removeEventListener('resize', shut); document.removeEventListener('scroll', shut, true);
    if (back) anchor.focus({ preventScroll: true });
  }
  const shut = event => { if (!card.contains(event.target)) close(false); };
  document.body.append(card);
  const at = anchor.getBoundingClientRect(), box = card.getBoundingClientRect(), under = at.bottom + 6 + box.height <= innerHeight - 8;
  card.style.left = `${Math.max(8, Math.min(at.left, innerWidth - box.width - 8))}px`;
  card.style.top = `${under ? at.bottom + 6 : Math.max(8, at.top - box.height - 6)}px`;
  about = { anchor, close };
  anchor.setAttribute('aria-expanded', 'true');
  card.addEventListener('keydown', keys);
  document.addEventListener('pointerdown', outside, true); window.addEventListener('blur', away); window.addEventListener('resize', shut); document.addEventListener('scroll', shut, true);
  off.focus({ preventScroll: true });
}
/** This app off for this chat, exactly as its switch in + > Connectors does it. */
async function turnOff(sessionId, record) {
  const [{ connectors }, session] = await Promise.all([api('/api/mcp-connectors/accounts', { toast: false }), api(`/api/sessions/${encodeURIComponent(sessionId)}`, { toast: false })]);
  const all = connectors.flatMap(group => group.accounts.map(account => ({ ...account, product: group.product })));
  const same = all.filter(one => one.product === (record.app?.product || record.app?.name) || one.product === record.app?.name);
  const mine = same.find(one => one.label === record.app?.account) || (same.length === 1 ? same[0] : null);
  if (!mine) throw new Error('This app is not among your connectors any more.');
  const on = session.enabled_integration_ids ?? all.filter(one => !one.rea && !one.opt_in).map(one => one.id);
  await api(`/api/sessions/${encodeURIComponent(sessionId)}/integrations`, { method: 'POST', toast: false, body: JSON.stringify({ enabled_integration_ids: on.filter(id => id !== mine.id) }) });
}

// How tall each screen was here: its place has that height before it is loaded, so nothing under it moves.
const HEIGHTS = 'kairos:app-heights', heights = (() => { try { return new Map(JSON.parse(localStorage.getItem(HEIGHTS) || '[]')); } catch { return new Map(); } })();
function keepHeight(id, height) {
  if (heights.get(id) === height) return;
  heights.delete(id); heights.set(id, height);
  while (heights.size > 80) heights.delete(heights.keys().next().value);
  try { localStorage.setItem(HEIGHTS, JSON.stringify([...heights])); } catch { /* only for this visit then */ }
}
let used = null;       // the screen the person was in last
if (typeof window !== 'undefined') window.addEventListener('blur', () => setTimeout(() => { const at = document.activeElement; if (at?.tagName === 'IFRAME' && at._appScreen) used = at._appScreen; }, 0));

// Heads that are drawn after the chat has opened: one at a time while the window is idle, and none while a tab is on its way (app.js tabFade).
const bare = new Set(), whenIdle = fn => (window.requestIdleCallback ? requestIdleCallback(fn, { timeout: 1000 }) : setTimeout(fn, 50));
let drawing = false;
function drawBare() {
  const [draw] = document.documentElement.classList.contains('tab-fade') ? [] : bare;
  draw?.();
  drawing = bare.size > 0;
  if (drawing) whenIdle(drawBare);
}

// -- one screen ---------------------------------------------------------------------------------------------------------------
export function mountAppScreen({ sessionId, live = false, surface = {}, onFail = () => {}, onNote = () => {} }) {
  let record = null, frame = null, state = 'none', height = 0, pane = null, opening = 0, timer = 0, stillTimer = 0, disposed = false, look = null, headKey = '', life = null, wait = 0, restTimer = 0, pictured = false, taken = 0;
  let seen = false, near = false, far = false;       // in view; within NEAR of it; beyond FAR
  const calls = new Set();                          // the page's calls that go on, each with what ends it
  const head = el('div', { class: 'as-head' });
  const holder = el('div', { class: 'as-app' });
  const cut = el('div', { class: 'as-cut', hidden: true }, [button('Show all of it', () => larger())]);
  const deadWords = el('span', { class: 'as-dead-words', text: 'Its buttons don’t work here.' });
  const said = el('span', { class: 'ar-said', role: 'status' });
  const dead = el('div', { class: 'as-dead', hidden: true });
  const card = el('section', { class: 'as' }, [head, holder, cut, dead]);
  const beside = el('button', { type: 'button', class: 'as-beside', hidden: true, onclick: () => pane?.focus() });
  const node = el('div', { class: 'as-place' }, [card, beside, said]);
  const url = tail => `/api/app-results/${encodeURIComponent(sessionId)}/${encodeURIComponent(record.id)}/${tail}`;
  const nameButton = () => head.querySelector('.as-name');

  const nameOf = (inPane = false) => el('button', { type: 'button', class: 'as-name', 'aria-haspopup': 'dialog', 'aria-expanded': 'false', 'aria-label': `About ${S.appOf(record)}${record.app?.account ? `, ${record.app.account}` : ''}`,
    onclick: event => openAbout(event.currentTarget, { record, sessionId }), ...(inPane ? { 'data-pane': '' } : {}) }, [mark(record, 22), el('span', { class: 'as-title', text: S.appOf(record) }), record.app?.account ? el('span', { class: 'as-account', text: record.app.account }) : ''].filter(Boolean));
  const pill = () => el('span', { class: 'as-pill' }, [glyph('eye'), el('span', { text: 'View only' })]);
  const more = () => iconButton('more', 'More', event => {
    const from = event.currentTarget, link = appLink(record), name = S.appOf(record);
    openOptionMenu(from, [...(link ? [{ value: 'open', text: `Open in ${name}` }] : []), ...(frame ? [{ value: 'again', text: 'Load it again' }] : []), { value: 'about', text: `About ${name}` }],
      value => { if (value === 'open') openLink(link); else if (value === 'again') reload(); else openAbout(from, { record, sessionId }); });
  }, { 'aria-haspopup': 'listbox' });

  // The head of a page far from the view is drawn after the chat has opened (`bare`), or as the reader comes near. Its room is
  // there from the start, and one in view is drawn before its first frame is painted. A view-only page has a line under it with
  // a height of its own, so that one is drawn at once.
  let ends = [], follows = false;
  function headLater() {
    if (S.viewOnly(record) || typeof ResizeObserver !== 'function' || typeof IntersectionObserver !== 'function') { paintHead(); return; }
    bare.add(paintHead); if (!drawing) { drawing = true; whenIdle(drawBare); }
    const placed = new ResizeObserver(() => {
      if (!node.getClientRects().length) return;
      placed.disconnect();
      const box = node.getBoundingClientRect();
      if (box.bottom > 0 && box.top < innerHeight) headNow();
    });
    placed.observe(node); ends.push(() => placed.disconnect());
  }
  const headNow = () => { if (bare.has(paintHead)) paintHead(); };
  function paintHead() {
    bare.delete(paintHead);
    const picture = state === 'still' || state === 'parked', key = JSON.stringify([record.app, picture, S.viewOnly(record), record.at]);
    if (key === headKey) return;
    headKey = key;
    head.replaceChildren(nameOf(), el('span', { class: 'ar-gap' }), ...(picture
      ? [el('span', { class: 'as-date', text: S.dayWords(record.at) }), !pagesRunHere() ? '' : button('Show again', () => { follow(); makeRoom(true); open(true); })]
      : [S.viewOnly(record) ? pill() : null, iconButton('beside', 'Open beside the chat', () => larger(), { class: 'as-icon as-larger' }), more()].filter(Boolean)));
    dead.hidden = !S.viewOnly(record) || picture;
    const link = appLink(record);
    dead.replaceChildren(deadWords, link ? button(`Open in ${S.appOf(record)}`, () => openLink(link)) : '');
    beside.replaceChildren(mark(record, 22), el('span', { class: 'as-title', text: S.appOf(record) }), el('span', { class: 'as-account', text: 'Open beside the chat' }));
  }
  function size() {
    const now = S.fit(height), hides = !!pane || state !== 'open' || !now.cut;
    if (holder.style.height === (pane ? '' : `${now.height}px`) && cut.hidden === hides) fitIn(now, hides); else keepLine(node, () => fitIn(now, hides));
  }
  function fitIn(now, hides) {
    const inside = pane ? '' : `${now.height}px`;
    if (holder.style.height !== inside) holder.style.height = inside;
    if (frame) frame.frame.style.height = pane ? '100%' : `${Math.max(now.whole, now.height)}px`;
    cut.hidden = hides;
    cut.firstChild.setAttribute('aria-label', `Show all of it: open ${S.appOf(record)} beside the chat`);
  }

  // A press inside the frame that went nowhere is never silent: the line under it lights up once and is read out.
  function pressedDead() {
    for (const line of [dead, pane?.dead].filter(Boolean)) { line.classList.remove('is-lit'); void line.offsetWidth; line.classList.add('is-lit'); }
    said.textContent = ''; requestAnimationFrame(() => { said.textContent = `${S.appOf(record)} is view only. Its buttons don’t work here.`; });
  }
  // `press`: the real press in the page this call follows (appFrame.js). Without one the server asks nobody: it refuses the page.
  async function callTool(name, args, { press = '' } = {}) {
    let shown = null, card = null, unwatch = null, until = 0, late = false;
    const over = () => { unwatch?.(); unwatch = null; shown = null; };
    const call = new AbortController(); calls.add(call);
    try {
      return await callThroughKairos(sessionId, record.id, name, args, { press, signal: call.signal, onPermission: request => {
        if (!request) { const id = shown; late = !!id && Date.now() / 1000 >= until; over(); if (id) dismissPermissionPrompt(id); return; }
        shown = request.id; until = request.expires_at || Infinity;
        // In the chat the card stands under the screen and can be answered in words; where words do not work it is a window.
        const box = holder.getBoundingClientRect(), here = surface.words && !pane && box.bottom > 0 && box.top < innerHeight && !matchMedia('(max-width: 768px)').matches;
        card = showPermissionPrompt(S.askedCard(request, record, { tool: name, args, mine: !!press }), over, { returns: true, ...(here ? { modeless: true, sessionId, mount: node, focus: enter } : {}) });
        // Nobody else shows this question, so it never waits unseen: away from the view it ends after a while, as refused.
        if (card) unwatch = whileUnseen(card, () => { if (card.dataset.answered !== 'true') call.abort(new Error('Not run: the question was not in view any more.')); });
      } });
    } catch (error) {
      if (late && !call.signal.aborted) tellWhenHere(S.lateWords(record));      // only when it ended as a no: a yes in the last moment counts
      throw call.signal.aborted ? call.signal.reason : error;      // our words, not the browser's for a cut stream
    } finally {
      const id = shown, unanswered = id && call.signal.aborted && card?.dataset.answered !== 'true';
      calls.delete(call); over(); if (id) dismissPermissionPrompt(id);
      if (unanswered) tellWhenHere(S.unseenWords(record));
      pictured = false; keepStill(); arrange(); setTimeout(() => { if (frame && document.activeElement === frame.frame) enter.focus(); }, 0);
    }
  }
  // Escape inside the frame, told by Kairos's own script in the page: it only takes the keyboard out of that very frame.
  const outOfFrame = () => { if (frame && document.activeElement === frame.frame) (pane ? pane.focus() : nameButton()?.focus({ preventScroll: true })); };
  // The app's page stands inside a small one of Kairos's own (appFrame.js): the keyboard goes to the app's.
  const enter = { get isConnected() { return !!frame?.frame.isConnected; }, focus() { frame?.frame.focus({ preventScroll: true }); frame?.page()?.focus({ preventScroll: true }); } };
  const onLink = async link => {
    const name = S.appOf(record);
    if (!await confirmDialog({ title: `Open this link from ${name}?`, message: link, confirmLabel: 'Open', danger: false })) return false;
    openLink(link);
    return true;
  };
  // The app's words for the chat: its own line, kept with the result. No model reads it and it is never an answer.
  const onMessage = text => { onNote(text); return true; };

  // A picture of the screen as it looks, for the day the chat is old. Only the desktop app can take one, of its own window.
  function keepStill() {
    clearTimeout(stillTimer);
    const take = window.jarvis?.appPicture;
    if (!take || pictured || state !== 'open') return;
    stillTimer = setTimeout(async () => {
      if (disposed || state !== 'open' || pane || !frame || document.visibilityState !== 'visible') return;
      const box = holder.getBoundingClientRect(), mid = box.left + box.width / 2;
      const seen = [box.top + 4, box.top + box.height / 2, box.bottom - 4].every(y => y > 0 && y < innerHeight && document.elementFromPoint(mid, y) === frame.frame);
      if (!seen) return;
      const png = await take({ x: Math.round(box.left), y: Math.round(box.top), width: Math.round(box.width), height: Math.round(box.height) }).catch(() => null);
      if (png?.byteLength && !disposed) { pictured = true; fetch(url('still'), { method: 'PUT', headers: { 'Content-Type': 'image/png' }, body: png }).then(answer => { if (answer.ok) taken = Date.now(); }).catch(() => {}); }
    }, STILL_AFTER);
  }

  // The page goes, and with it what it asks the person: nothing is paid or changed for a page that nobody sees (a call that has left
  // Kairos ends by itself and is written down).
  function close() {
    for (const call of [...calls]) call.abort();
    life?.end(); life = null; clearTimeout(timer); clearTimeout(stillTimer); look?.disconnect(); look = null;
    const old = frame; frame = null;
    if (old) { const bye = old.destroy('closed').catch(() => {}); goodbyes.add(bye); bye.then(() => goodbyes.delete(bye)); }
    if (living.delete(self)) for (const one of waiting) one.soon();
  }
  function fail(why = '') { if (state === 'failed') return; state = 'failed'; close(); pane?.close(); onFail(why); }
  /** Out of the page and out of memory, its place as tall as it was; it opens again when the reader comes back. */
  function rest() {
    if (state !== 'open' && state !== 'loading') return;
    close(); opening++; state = 'none';
    if (used === self) used = null;
    pane?.close();
    holder.classList.add('is-loading'); holder.replaceChildren(); size();
  }
  /** Its picture, until there is room for the page or the person wants it. */
  function park() { if (disposed) return; rest(); keepLine(node, () => still('parked')); letGo(); waiting.add(self); }
  /** Whether one more page may run. A page out of view makes room for one that comes into it, the farther one first; a press may also
   *  take a page in view. */
  function makeRoom(pressed = false) {
    const others = [...living].filter(one => one !== self);
    if (others.length < LIVE_PAGES) return true;
    const goes = others.filter(one => !one.asks() && !(seen || pressed ? one.seen() : one.near())).sort((a, b) => (a === used) - (b === used) || a.near() - b.near())[0];
    goes?.rest();
    return !!goes;
  }
  function seek() {
    if (disposed || !(state === 'none' ? near : state === 'parked' && seen)) return;
    if (makeRoom()) open(); else if (seen && state === 'none') park();
  }
  // What is in view goes first, or a page beside the view would start only to make room for it.
  const soon = () => { clearTimeout(wait); wait = setTimeout(seek, seen ? OPENS_AFTER : 2 * OPENS_AFTER); };
  function arrange() { clearTimeout(restTimer); if (far && !disposed) restTimer = setTimeout(() => { if (!pane && !calls.size && used !== self) rest(); }, RESTS_AFTER); }
  async function open(byPress = false) {
    if (disposed || state === 'loading' || state === 'open') return;
    const mine = ++opening;
    state = 'loading'; headKey = ''; paintHead(); living.add(self); waiting.delete(self);
    const place = pane?.holder || holder;
    place.classList.remove('is-still'); place.classList.add('is-loading');
    place.replaceChildren(glyph('ring', 'is-ring')); size();
    said.textContent = byPress ? `Opening ${S.appOf(record)}.` : '';
    let found;
    try { found = await api(url('view'), { toast: false }); await Promise.all(goodbyes); } catch { if (mine === opening && !disposed) fail(); return; }
    if (mine !== opening || disposed) return;
    timer = setTimeout(() => fail(), OPENS_WITHIN);
    frame = mountAppFrame(pane?.holder || holder, found, { title: S.frameTitle(record), theme: resolveTheme().scheme, version: document.documentElement.dataset.version || '',
      callTool, onLink, onMessage, onDead: pressedDead, onGone: () => fail(state === 'open' ? 'silent' : ''), onMoved: () => { close(); opening++; state = 'none'; open(); }, onParked: () => { if (mine === opening) park(); }, onEscape: outOfFrame,
      onSize: next => { if (!pane && next.height !== height) { height = next.height; keepHeight(record.id, height); size(); keepStill(); } },
      onReady: () => {
        clearTimeout(timer); state = 'open';
        for (const one of [holder, pane?.holder].filter(Boolean)) { one.classList.remove('is-loading'); one.querySelector(':scope > .is-ring')?.remove(); }
        size(); keepStill();
        if (byPress) { said.textContent = `${S.appOf(record)} is open.`; enter.focus(); }
      } });
    frame.frame._appScreen = self;
    life = awake({ standing: () => node.isConnected, left: rest, stopped: fail });
    size();
    look = watchTheme(next => frame?.host.setTheme(next.scheme));
  }
  /** The page to where it is shown now: into the side card, or back into the message. */
  function carry() {
    const to = pane?.holder || holder;
    if (frame && movable && to.isConnected && frame.frame.isConnected) {
      if (state === 'loading') { to.classList.add('is-loading'); to.replaceChildren(glyph('ring', 'is-ring')); }
      to.moveBefore(frame.frame, null);
    } else if (frame || state === 'loading') { close(); opening++; state = 'none'; open(); }
  }
  function reload() { close(); pane?.close(); state = 'none'; open(true); }
  function still(as = 'still') {
    const has = taken || record.view?.still;
    state = as; headKey = ''; paintHead();
    holder.classList.add('is-still'); holder.classList.remove('is-loading');
    if (has) holder.replaceChildren(el('img', { src: `${url('still')}?t=${Math.round(taken || record.at || 0)}`, alt: `${S.appOf(record)}, as it looked on ${S.dayWords(record.at)}`, decoding: 'async', draggable: 'false',
      onload: () => keepLine(node, () => { holder.style.height = ''; }), onerror: event => { event.currentTarget.remove(); keepLine(node, () => { holder.style.height = ''; }); } }));
    else holder.replaceChildren();
    // Its place is as tall as the screen was here, until the picture is there.
    holder.style.height = has ? `${S.fit(heights.get(record.id)).height}px` : '';
  }

  // Beside the chat: the same frame in the chat's side card; a small line stays in the message.
  async function larger() {
    if (pane) { pane.focus(); return; }
    const { openAppPane } = await import('./chatAppPane.js');
    if (disposed || pane || state === 'failed') return;
    const from = card.contains(document.activeElement);
    pane = openAppPane({ from: node, name: S.appOf(record), head: [nameOf(true), S.viewOnly(record) ? pill() : null].filter(Boolean), more: more(),
      dead: S.viewOnly(record) ? { words: 'Its buttons don’t work here.', link: appLink(record), label: `Open in ${S.appOf(record)}`, open: openLink } : null,
      onClose: () => {
        const had = pane; pane = null;
        card.hidden = false; beside.hidden = true;
        if (disposed || !had) return;
        if (node.isConnected) carry(); else { close(); opening++; state = 'none'; }
        size(); keepStill(); arrange();
        if (had.focused && node.isConnected) head.querySelector('.as-larger')?.focus({ preventScroll: true });
      } });
    if (!pane) return;
    carry();
    card.hidden = true; beside.hidden = false;
    size();
    if (from) pane.focus();
  }

  // Opens when it comes near the page's edge: a long chat does not load every app at once.
  function follow() {
    if (follows) return;
    follows = true;
    ends.push(whileNear(node, on => { near = on; clearTimeout(wait); if (on) soon(); }, NEAR),
      whileNear(node, on => { seen = on; if (on) { if (state === 'parked') waiting.add(self); soon(); } else for (const one of waiting) one.soon(); }),
      whileNear(node, on => { far = !on; if (on) headNow(); arrange(); }, FAR));
  }
  const self = {
    node,
    state: () => state, rest, soon, seen: () => seen || !!pane, near: () => near || !!pane, asks: () => calls.size > 0,
    update(next) {
      const first = !record;
      record = next;
      card.setAttribute('aria-label', `${S.appOf(record)}’s own screen`);
      if (first && (!pagesRunHere() || (!live && S.isOld(record)))) still();      // where no page may run, its picture
      else { if (first && !live) headLater(); else if (!bare.has(paintHead)) paintHead(); if (first) { height = heights.get(record.id) || 0; size(); holder.classList.add('is-loading'); follow(); } }
    },
    /** Try again, after it did not open. */
    again() { state = 'none'; makeRoom(true); open(true); },
    dispose() { if (disposed) return; disposed = true; waiting.delete(self); bare.delete(paintHead); ends.forEach(end => end()); clearTimeout(wait); clearTimeout(restTimer); if (used === self) used = null; close(); pane?.close(); if (about && node.contains(about.anchor)) about.close(false); },
  };
  return self;
}

/** What an app told the chat: "Fernway  Chose the Ridge route, 16 km". The app's own words, never the person's. */
export function noteChip(record, text) {
  const words = el('span', { class: 'as-note-words', text });
  const chip = el('button', { type: 'button', class: 'as-note', 'aria-expanded': 'false', 'aria-label': `${S.appOf(record)} says: ${text}`, onclick: () => chip.setAttribute('aria-expanded', String(chip.classList.toggle('is-whole'))) },
    [mark(record, 17), el('span', { class: 'as-title', text: S.appOf(record) }), words]);
  return chip;
}
