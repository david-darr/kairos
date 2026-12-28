// A bot that answers in an ordinary chat (host feature chat_bot; design "Chats and bots additions", section 2, 2026-12-22;
// core/chat_bot.py, routes/chat_bot_routes.py). mountChatBot() gives the open chat: the button with the bot's face beside
// the model button, the pick card, the card to read before a bot joins (and while it answers), the bar over the prompt, the
// lines "Pia answers from here" and the bot's head on its replies. Words and rules: chatBotModel.js. Styles:
// ../css/chat-bot.css, over the shared notice and buttons of chat-archive.css.
import { api, clearSharedReads, el, modelMark, toast } from './api.js';
import { agentAvatar } from './agentAvatar.js';
import { fieldFeatureOn } from './fieldFeatures.js';
import { createMascot } from './mascot.js';
import { withReach } from './botsEditImpact.js';
import { modelLineButton, mountHold } from './botsModelChoice.js';
import { accessRows, answerBar, choiceGroups, findBots, FIND_FROM, jobAndModel, lineText, lineUndo, notShared, promptText, whoMark } from './chatBotModel.js';

export const BOT_EVENT = 'kairos:chat-bot';
const BASE = '/api/chat-bot';
const svg = (path, size = 16) => `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${path}"/></svg>`;
const ICONS = {
  shield: svg('M12 3 5 6v5c0 4.5 3 8 7 10 4-2 7-5.5 7-10V6z'), plug: svg('M9 3v5M15 3v5M7 8h10v3a5 5 0 0 1-10 0zM12 16v5'), book: svg('M12 6v14M12 6C10 4.5 7 4.5 4 5v13c3-.5 6-.5 8 2 2-2.5 5-2.5 8-2V5c-3-.5-6-.5-8 1z'),
  folder: svg('M3 7h7l2 2h9v10H3z'), code: svg('M8 7l-5 5 5 5M16 7l5 5-5 5'), chat: svg('M4 5h16v11H9l-5 4z'), back: svg('M15 5l-7 7 7 7'), open: svg('M14 4h6v6M20 4l-9 9M18 13v7H4V6h7'),
  tick: svg('M5 12.5l4.5 4.5L19 7.5'), plus: svg('M12 5v14M5 12h14'), swap: svg('M4 8h15l-3-3M20 16H5l3 3', 14), alert: svg('M12 7.5v5.5M12 16.3v.2M12 3.5a8.5 8.5 0 1 0 0 17 8.5 8.5 0 0 0 0-17z'),
  clock: svg('M12 7v5l3.5 2M12 3.5a8.5 8.5 0 1 0 0 17 8.5 8.5 0 0 0 0-17z'), search: svg('M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14zM20 20l-4-4'),
  bot: svg('M5 9h14v10H5zM12 9V5M9.5 13v2M14.5 13v2M12 5h.01'),
};
export const BOT_ICON = ICONS.bot;
const icon = name => { const node = el('span', { class: 'ca-icon', 'aria-hidden': 'true' }); node.innerHTML = ICONS[name]; return node; };
const kairosFace = size => { const node = createMascot({ state: 'idle', size, decorative: true }); return el('span', { class: 'cb-kairos', 'aria-hidden': 'true' }, [node]); };
const faceOf = (bot, size) => bot ? agentAvatar(bot, size) : kairosFace(size);
const go = detail => document.dispatchEvent(new CustomEvent('jarvis:navigate', { detail }));
const plain = error => String(error?.message || '').replace(/^\d+:\s*/, '');

let on = false;
export const chatBotOn = async () => (on = await fieldFeatureOn('chat_bot'));
export const chatBotIsOn = () => on;
if (typeof document !== 'undefined') chatBotOn();

const post = (path, body) => api(BASE + path, { method: 'POST', body: JSON.stringify(body || {}), toast: false });

/** The head of a reply in a chat a bot answers in: its face, name and job. `faces`: present faces by id (a deleted bot
 * keeps its name). Returns null for a reply that carries nobody, and for Kairos's own. */
export function replyHead(by, faces = {}, time = '') {
  if (!by?.id) return null;
  const bot = faces[by.id] || { id: by.id, name: by.name };
  return el('div', { class: 'chat-author cb-author' }, [faceOf(bot, 22), el('span', { class: 'cb-name', text: by.name }), by.job ? el('span', { class: 'cb-job', text: by.job }) : null,
    el('span', { class: 'rd-chat-author-time', text: ` · ${time}` })].filter(Boolean));
}

/** Under a reply by a bot that picks its model: which one and why (its card: time, cost, Run again with). Else null. */
export function replyModel(message, opts = {}) {
  return message?.model_pick && message.answered_by?.id ? modelLineButton(message, { agentId: message.answered_by.id, ...opts }) : null;
}

/** "You cancelled this.", centred: the message above gets no answer. */
export function stoppedLine(message) {
  const row = el('div', { class: 'msg assistant cb-line', role: 'note' }, [el('i'), el('span', { text: message.content }), el('i')]);
  row.dataset.ts = String(message.ts || ''); row.dataset.stopped = String(message.ts || '');
  return row;
}

/** "Pia answers from here", centred, with Undo while it is the newest change. */
export function answererLine(message, { undo = null } = {}) {
  const line = message.answerer || {}, said = !line.undo && !line.bot && message.content ? message.content : lineText(line);
  const row = el('div', { class: 'msg assistant cb-line', role: 'note' }, [el('i'), faceOf(line.bot, 16), el('span', { text: said }), undo ? el('button', { type: 'button', class: 'ca-link', text: 'Undo', onclick: undo }) : null, el('i')].filter(Boolean));
  row.dataset.ts = String(message.ts || Date.now() / 1000); row.dataset.answerer = line.id || '';
  return row;
}

/**
 * dock, composer, input, main, messages: the chat's own parts. wrap: the model pill; model: its createModelButton().
 * sessionId() / ensureSession(); usual(): paints the prompt's own words again; modelChanged(session): the model button follows.
 */
export function mountChatBot({ dock, composer, input, main, messages, wrap, model, sessionId, ensureSession, usual, modelChanged, sent, onPhone, phoneModels }) {
  let state = null, faces = {}, failed = null, forKairos = false, card = null, disposed = false, token = 0;
  const bar = el('div', { class: 'ca-notice ca-open-bar cb-bar', role: 'status', hidden: true });
  const holdHost = el('div', { class: 'bmc-hold-slot cb-hold' });
  dock.insertBefore(bar, composer); dock.insertBefore(holdHost, composer);
  // A message that waits because none of the bot's models can be used: the card Bots shows, with Kairos as a way out here.
  // A bot that is off is turned on from the card, an archived one restored, and what waited starts then. The bar's words and presses.
  const wakeWith = () => { const [name, label] = answerBar({ ...state, model_hold: null }, {})?.acts.at(-1) || []; return ['on', 'restore'].includes(name) ? { label, run: () => wake(name, state.bot.id) } : null; };
  const wake = (name, id) => {
    const change = name === 'on' ? { enabled: true } : { hidden: false };
    return withReach(id, change, () => api(`/api/agents/${id}`, { method: 'PATCH', toast: false, body: JSON.stringify(change) }));
  };
  const holdCard = mountHold(holdHost, { onChanged: () => follow(), cancel: true, wake: wakeWith, more: { label: 'Ask Kairos', action: 'kairos', run: () => api(`${BASE}/chats/${sessionId()}/ask-kairos`, { method: 'POST', body: '{}', toast: false }) } });
  const who = el('button', { type: 'button', class: 'cb-who', 'aria-haspopup': 'dialog', 'aria-expanded': 'false', hidden: true, onclick: () => card ? closeCard() : openCard() });
  const level = el('button', { type: 'button', class: 'chat-prompt-chip cb-level', hidden: true, title: 'Approvals', onclick: () => openAccess() });
  const narrow = new ResizeObserver(([entry]) => dock.classList.toggle('cb-narrow', entry.contentRect.width < 560));
  narrow.observe(main);
  const slimRow = el('div', { class: 'cb-slim', hidden: true });
  dock.append(slimRow);
  const openAccess = () => { if (state?.bot) go({ tab: 'botsShell', agentId: state.bot.id, section: 'access' }); };

  // -- under the prompt, the bar and the prompt itself --
  function place() {   // the phone layout has no row under the prompt: its own small one carries the two buttons
    const start = dock.querySelector('.chat-under-start');
    if (onPhone() || !start) { slimRow.append(level, who); slimRow.hidden = !state?.bot; }
    else { start.querySelector('.chat-project-wrap')?.after(level); wrap.append(who); slimRow.hidden = true; }
  }
  const holding = () => !!(state?.bot && state.model_hold && state.can_change);
  const block = () => holding() || !!answerBar(state, { failed, forKairos })?.block;
  function paint() {
    const bot = state?.bot, shown = answerBar(state, { failed, forKairos });
    dock.classList.toggle('has-bot', !!bot); dock.dataset.answers = bot?.name || '';   // the phone's heading reads it (mobileShell.js)
    who.hidden = level.hidden = !bot;
    if (bot) {
      who.replaceChildren(...[faceOf(bot, 18), el('b', { text: bot.name }), whoMark(state, markOf()) ? modelMark(whoMark(state, markOf()), '') : null, el('span', { class: 'cb-model', text: state.model?.name || '' })].filter(Boolean));
      who.classList.toggle('is-off', !state.model?.connected);
      who.setAttribute('aria-label', `${bot.name} answers here, ${state.model?.name || ''}. Change`);
      level.replaceChildren(icon('shield'), el('span', { text: state.approvals }));
      level.setAttribute('aria-label', `Approvals: ${state.approvals}. Open ${bot.name}’s access`);
    }
    place();
    holdCard.update(holding() ? state.model_hold : null);
    bar.hidden = !shown; bar.dataset.state = shown?.key || '';
    bar.classList.toggle('is-failed', shown?.tone === 'failed');
    bar.setAttribute('role', shown?.tone === 'failed' ? 'alert' : 'status');
    if (shown) bar.replaceChildren(icon({ later: 'clock', busy: 'clock', moved: 'folder', no_model: 'plug' }[shown.key] || 'alert'), el('span', { class: 'ca-notice-text', text: shown.text }),
      ...shown.acts.map(([name, words, look]) => el('button', { type: 'button', class: look === 'link' ? 'ca-link' : `ca-button${look === 'primary' ? ' is-primary' : ''}`, 'data-act': name, text: words, onclick: event => act(name, event.currentTarget) })));
    const blocked = block();
    // While a message waits for a busy bot or a model the next one can be written, not sent; otherwise the prompt is closed.
    const waits = blocked && (holding() || shown?.key === 'busy');
    composer.classList.toggle('cb-blocked', blocked && !waits);
    composer.classList.toggle('cb-waits', waits);
    input.readOnly = blocked && !waits;
    usual();
  }
  // The bot's model is one of this person's connections: the button beside it already knows the mark.
  let mark = '';
  const markOf = () => mark;

  // -- reading --
  async function refresh() {
    const id = sessionId();
    if (!on || !id) return;
    const mine = ++token;
    let found;
    try { found = await api(`${BASE}/chats/${id}`, { toast: false }); } catch { return; }
    if (disposed || mine !== token || sessionId() !== id) return;
    apply(found);
  }
  function apply(next) {
    const before = state?.bot?.id || null;
    state = next?.session_id ? next : null;
    if (state?.bot) faces[state.bot.id] = state.bot;
    if ((state?.bot?.id || null) !== before) forKairos = false;
    paint();
  }
  /** The chat that is open, as GET /api/sessions/{id} answered it (null: a new chat). */
  function show(session) {
    token++; failed = null; forKairos = false; closeCard(false);
    faces = { ...(session?.answer_faces || {}) };
    apply(session?.answerer || null);
  }
  /** What changed in this chat, here or in another window: its lines, its model and who answers. */
  async function follow() {
    const id = sessionId();
    if (!on || !id || messages.dataset.sessionId !== id) return;
    let session;
    clearSharedReads();
    try { session = await api(`/api/sessions/${id}`, { toast: false }); } catch { return; }
    if (disposed || sessionId() !== id || messages.dataset.sessionId !== id) return;
    Object.assign(faces, session.answer_faces || {});
    drawLines(session);
    const changed = (state?.bot?.id || null) !== (session.answerer?.bot?.id || null);
    if (session.answerer) { token++; apply(session.answerer); } else await refresh();
    if (changed) modelChanged(session);
    markWaiting();
  }
  /** The waiting message on screen, so the reply that starts later goes under it instead of saying it again. */
  function markWaiting() {
    const users = [...messages.querySelectorAll('.msg.user')];
    if (holding() && !messages.querySelector('[data-live-turn]')) users.at(-1)?.setAttribute('data-cb-waiting', '');
  }
  function drawLines(session) {
    for (const m of session.messages.filter(m => m.kind === 'stopped' && m.display_only))
      if (!messages.querySelector(`[data-stopped="${CSS.escape(String(m.ts || ''))}"]`) && m === session.messages.at(-1)) { messages.append(stoppedLine(m)); messages.querySelector('[data-cb-waiting]')?.removeAttribute('data-cb-waiting'); }
    const rows = session.messages.filter(m => m.kind === 'answerer' && m.answerer), newest = rows.at(-1);
    const have = new Map([...messages.querySelectorAll('.cb-line[data-answerer]')].map(n => [n.dataset.answerer, n]));
    const ids = new Set(rows.map(m => m.answerer.id));
    for (const [id, node] of have) if (!ids.has(id)) node.remove();
    const atEnd = messages.scrollHeight - messages.scrollTop - messages.clientHeight < 100;
    for (const m of rows) {
      const drawn = line(m, m === newest), old = have.get(m.answerer.id);
      if (old) old.replaceWith(drawn);
      else if (m === newest) messages.append(drawn);
    }
    if (atEnd) messages.scrollTop = messages.scrollHeight;
  }
  const line = (message, newest) => answererLine(message, { undo: lineUndo(message.answerer, newest) ? () => undo(message.answerer.id) : null });

  // -- changing --
  async function choose(bot) {
    let id = sessionId();
    failed = null;
    try {
      id ||= await ensureSession();
      const answer = await post(`/chats/${id}`, { bot_id: bot?.id || null });
      if (sessionId() !== id) { closeCard(); return; }   // another chat is on the page by now: it has its own bot
      apply(answer);
      closeCard(); await follow();
      input.focus({ preventScroll: true });
    } catch (error) {
      closeCard();
      failed = { name: bot?.name || 'Kairos', bot, text: /^409:/.test(error.message) ? plain(error) : bot ? '' : `Could not remove ${state?.bot?.name || 'the bot'}.` };
      paint();
    }
  }
  async function undo(lineId = null) {
    try { apply(await post(`/chats/${sessionId()}/undo`, { line_id: lineId })); await follow(); }
    catch (error) { toast(plain(error) || 'Could not undo that.', 'error'); await follow(); }
  }
  async function act(name, button) {
    const id = sessionId(), bot = state?.bot;
    button.disabled = true;
    try {
      if (name === 'retry') { const again = failed; failed = null; paint(); return choose(again.bot); }
      if (name === 'undo-later') return await undo();
      if (name === 'bot') { forKairos = false; paint(); return; }
      if (name === 'pick') return openPick();
      if (name === 'fix') return go({ tab: 'botsShell', agentId: bot.id, section: 'access' });   // its models are in Access
      if (name === 'kairos') {
        if (state.waiting) { await post(`/chats/${id}/ask-kairos`); await refresh(); return; }
        forKairos = true; paint();
        if (input.value.trim()) sent(); else input.focus();
        return;
      }
      if (name === 'on' || name === 'restore') {
        await wake(name, bot.id);
        await refresh(); input.focus();
        return;
      }
      if (name === 'unmove') {
        await api(`/api/sessions/${id}/project`, { method: 'POST', toast: false, body: JSON.stringify({ project_id: state.moved.from?.id || null }) });
        document.dispatchEvent(new CustomEvent('kairos:chat-moved', { detail: { sessionId: id, projectId: state.moved.from?.id || null, undone: true } }));
      }
    } catch (error) { toast(plain(error) || 'That did not work. Try again.', 'error'); }
    finally { if (button.isConnected) button.disabled = false; }
  }

  // -- the cards: one at a time, over the row under the prompt, in line with the prompt's right edge --
  const anchor = () => [who, model.button, composer].find(node => node.getClientRects().length) || composer;
  let opener = null;
  function closeCard(focus = true) {
    if (!card) return;
    card.remove(); card = null; who.setAttribute('aria-expanded', 'false');
    document.removeEventListener('pointerdown', outside, true); removeEventListener('resize', fit);
    if (focus && opener?.isConnected) opener.focus({ preventScroll: true });
  }
  const outside = event => { if (!card?.contains(event.target) && !who.contains(event.target)) closeCard(false); };
  function fit() {
    if (!card) return;
    const at = anchor().getBoundingClientRect(), box = composer.getBoundingClientRect(), gap = 6, edge = 8;
    const above = at.top - gap - edge, below = innerHeight - at.bottom - gap - edge, down = card.scrollHeight > above && below > above;
    card.style.right = `${Math.max(edge, innerWidth - box.right)}px`;
    card.style.maxWidth = `${Math.min(innerWidth - edge * 2, box.right - edge)}px`;
    card.style.maxHeight = `${Math.max(180, down ? below : above)}px`;
    card.style.top = down ? `${at.bottom + gap}px` : 'auto'; card.style.bottom = down ? 'auto' : `${innerHeight - at.top + gap}px`;
  }
  function put(kind, label, children) {
    if (!card) {
      opener = document.activeElement;
      card = el('div', { class: 'cb-card', role: 'dialog' });
      document.body.append(card);
      card.addEventListener('keydown', keys);
      document.addEventListener('pointerdown', outside, true); addEventListener('resize', fit);
    }
    card.dataset.card = kind; card.setAttribute('aria-label', label);
    card.replaceChildren(...children.filter(Boolean)); who.setAttribute('aria-expanded', 'true');
    fit();
    for (const ms of [150, 400, 700]) setTimeout(fit, ms);   // the prompt may still be sliding to its place
  }
  function keys(event) {
    if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); closeCard(); return; }
    if (event.key === 'Tab') {   // stays in the card, as a dialog's does
      const stops = [...card.querySelectorAll('button:not(:disabled), input')], at = stops.indexOf(document.activeElement);
      const next = event.shiftKey ? (at <= 0 ? stops.at(-1) : null) : at === stops.length - 1 ? stops[0] : null;
      if (next) { event.preventDefault(); next.focus(); }
      return;
    }
    const step = { ArrowDown: 1, ArrowUp: -1 }[event.key], rows = [...card.querySelectorAll('.cb-row')];
    if (!step || !rows.length) return;
    event.preventDefault();
    const at = rows.indexOf(document.activeElement);
    rows[(at + step + rows.length) % rows.length].focus();
  }

  // Who answers here
  async function openPick({ switching = false } = {}) {
    const present = state?.pending ? state.pending.bot?.id || null : state?.bot?.id || null;
    const list = el('div', { class: 'cb-list', role: 'listbox', 'aria-label': 'Who answers here' });
    const make = el('button', { type: 'button', class: 'cb-make', onclick: async () => { closeCard(false); (await import('./botsCreate.js')).openNewBot(); } }, [icon('plus'), el('span', { text: 'Make a bot' })]);
    const find = el('input', { type: 'search', placeholder: 'Find', 'aria-label': 'Find a bot' }), box = el('label', { class: 'cb-find', hidden: true }, [icon('search'), find]);
    const back = switching ? el('button', { type: 'button', class: 'cb-icon', 'aria-label': 'Back', onclick: () => openCard() }, [icon('back')]) : null;
    put('pick', 'Who answers here', [el('header', { class: 'cb-head is-small' }, [back, el('span', { text: 'Who answers here' })].filter(Boolean)), box, list, make]);
    const row = bot => {
      const chosen = (bot?.id || null) === present;
      return el('button', { type: 'button', class: `cb-row${chosen ? ' is-on' : ''}`, role: 'option', 'aria-selected': String(chosen), 'data-bot': bot?.id || '',
        onclick: () => chosen ? closeCard() : bot ? openAdd(bot) : choose(null) }, [faceOf(bot, 24),
        el('span', { class: 'cb-copy' }, [el('span', { text: bot?.name || 'Kairos' }), el('small', { text: bot ? bot.job : 'The model you choose' })]),
        bot?.status === 'off' ? el('small', { class: 'cb-end', text: 'Off' }) : null, chosen ? icon('tick') : null].filter(Boolean));
    };
    const draw = (bots, query = '') => {
      const found = findBots(bots, query);
      list.replaceChildren(...[query ? null : row(null), ...found.map(row), !bots.length ? el('p', { class: 'cb-none', text: 'No bots yet.' }) : !found.length ? el('p', { class: 'cb-none', text: 'Nothing found.' }) : null].filter(Boolean));
      fit();
    };
    const read = async () => {
      const own = card;
      list.replaceChildren(row(null), ...[0, 1, 2, 3].map(() => el('div', { class: 'cb-skeleton', 'aria-hidden': 'true' }, [el('i'), el('span', {}, [el('b'), el('b')])])));
      list.setAttribute('aria-busy', 'true'); fit();
      try {
        const { bots } = await api(`${BASE}/bots`, { toast: false });
        if (card !== own || card.dataset.card !== 'pick') return;
        box.hidden = bots.length < FIND_FROM;
        find.oninput = () => draw(bots, find.value);
        draw(bots);
        (box.hidden ? list.querySelector('.is-on') || list.querySelector('.cb-row') : find)?.focus({ preventScroll: true });
      } catch {
        if (card !== own || card.dataset.card !== 'pick') return;
        list.replaceChildren(row(null), el('div', { class: 'cb-error', role: 'alert' }, [icon('alert'), el('span', { text: 'Could not read your bots.' }), el('button', { type: 'button', class: 'ca-link', text: 'Try again', onclick: read })]));
        fit();
      } finally { list.removeAttribute('aria-busy'); }
    };
    await read();
  }

  const accessList = (name, access) => [...accessRows(name, access).map(([heading, rows]) => el('section', { class: 'cb-access' }, [el('h4', { text: heading }),
    ...rows.map(([mark, label, value]) => el('div', { class: 'cb-fact' }, [icon(mark), el('span', { text: label }), el('b', { text: value })]))])),
  notShared(access) ? el('p', { class: 'cb-note', text: notShared(access) }) : null];
  async function readAccess(bot, build) {
    const id = sessionId() || await ensureSession().catch(() => null), own = card, face = card?.dataset.card;
    const still = () => card && card === own && card.dataset.card === face;   // not turned to another of its faces meanwhile
    try {
      const access = await api(`${BASE}/chats/${id}/access?bot_id=${encodeURIComponent(bot.id)}`, { toast: false });
      if (still()) build(access);
    } catch {
      if (still()) build(null);
    }
  }
  const unread = again => el('div', { class: 'cb-error', role: 'alert' }, [icon('alert'), el('span', { text: 'Could not read its access.' }), el('button', { type: 'button', class: 'ca-link', text: 'Try again', onclick: again })]);
  const waitRows = () => el('div', { class: 'cb-reading', role: 'status', 'aria-label': 'Loading' }, [0, 1, 2, 3].map(() => el('b')));

  // Add Pia to this chat?
  function openAdd(bot) {
    const draw = access => {
      const add = el('button', { type: 'button', class: 'ca-button is-primary', text: `Add ${bot.name}`, disabled: !access, onclick: () => { add.disabled = true; choose(bot); } });
      put('add', `Add ${bot.name} to this chat?`, [
        el('header', { class: 'cb-head' }, [el('button', { type: 'button', class: 'cb-icon', 'aria-label': 'Back', onclick: () => openPick() }, [icon('back')]), faceOf(bot, 30),
          el('span', { class: 'cb-copy' }, [el('strong', { text: `Add ${bot.name} to this chat?` }), el('small', { text: jobAndModel(bot, access?.model || { name: bot.model }) })])]),
        ...(access ? accessList(bot.name, access) : [access === null ? unread(() => openAdd(bot)) : waitRows()]),
        el('footer', { class: 'cb-foot' }, [el('span', { class: 'ca-gap' }), el('button', { type: 'button', class: 'ca-button', text: 'Cancel', onclick: () => closeCard() }), add])]);
      if (access) add.focus({ preventScroll: true }); else card.querySelector('.cb-icon').focus({ preventScroll: true });
    };
    draw(undefined); readAccess(bot, draw);
  }

  // Pia answers here
  function openCard() {
    const bot = state?.bot;
    if (!bot) return openPick();
    const own = state.can_change;
    const draw = access => {
      put('bot', `${bot.name} answers here`, [
        el('header', { class: 'cb-head' }, [faceOf(bot, 30), el('span', { class: 'cb-copy' }, [el('strong', { text: `${bot.name} answers here` }), el('small', { text: jobAndModel(bot, state.model) })]),
          own ? el('button', { type: 'button', class: 'cb-icon', title: 'Open in Bots', 'aria-label': `Open ${bot.name} in Bots`, onclick: () => { closeCard(false); go({ tab: 'botsShell', agentId: bot.id }); } }, [icon('open')]) : null].filter(Boolean)),
        ...(!own ? [] : access ? accessList(bot.name, access) : [access === null ? unread(() => openCard()) : waitRows()]),
        own ? el('footer', { class: 'cb-foot' }, [el('button', { type: 'button', class: 'ca-button is-plain', text: `Remove ${bot.name}`, onclick: () => choose(null) }), el('span', { class: 'ca-gap' }),
          el('button', { type: 'button', class: 'ca-button', text: 'Model', onclick: () => { if (onPhone() && state.model_choice?.on) return openModels(); closeCard(false); if (onPhone()) phoneModels(); else model.open('models'); } }),
          el('button', { type: 'button', class: 'ca-button', onclick: () => openPick({ switching: true }) }, [icon('swap'), el('span', { text: 'Switch bot' })])]) : null]);
      card.querySelector('.cb-foot .ca-button:last-child, .cb-icon')?.focus({ preventScroll: true });
    };
    draw(undefined); if (own) readAccess(bot, draw);
  }

  // Its models, on a phone: the header's sheet lists every connection, and this bot uses only its own list.
  function openModels() {
    const groups = choiceGroups(state?.model_choice);
    if (!groups) return;
    put('models', `${state.bot.name}’s models`, [el('header', { class: 'cb-head is-small' }, [el('button', { type: 'button', class: 'cb-icon', 'aria-label': 'Back', onclick: () => openCard() }, [icon('back')]), el('span', { text: `${state.bot.name}’s models` })]),
      el('div', { class: 'cb-list', role: 'listbox', 'aria-label': `${state.bot.name}’s models` }, groups.flatMap(group => group.items.map(item => el('button', { type: 'button', class: `cb-row${item.current ? ' is-on' : ''}`, role: 'option', 'aria-selected': String(item.current), onclick: async () => { closeCard(); await pickModel(item); } },
        [item.mark ? modelMark(item.mark, '') : null, el('span', { class: 'cb-copy' }, [el('span', { text: item.auto ? 'It picks' : item.name }), el('small', { text: item.auto ? item.name : group.label })]), item.current ? icon('tick') : null].filter(Boolean)))))]);
    card.querySelector('.cb-row.is-on, .cb-row')?.focus({ preventScroll: true });
  }
  /** The person's model here among the bot's own, or back to its pick. */
  async function pickModel(item) {
    const body = item.auto ? { model_endpoint_id: null } : { model_endpoint_id: item.endpointId, ...(item.model !== undefined ? { model_override: item.model } : {}), effort: null };
    try { await api(`/api/sessions/${sessionId()}/model`, { method: 'POST', body: JSON.stringify(body) }); } catch { return; }   // api() shows the reason
    await follow();
  }

  // Its message started to wait, goes on, or waits no more (services/bot_model_holds.py).
  const onHold = event => {
    const { type, sessionId: about, hold } = event.detail || {};
    if (type !== 'bot_model_hold' || about !== sessionId() || !state?.bot) return;
    state = { ...state, model_hold: hold || null };
    paint();
  };
  const onEvent = event => { if (event.detail?.sessionId === sessionId()) follow(); };
  const onAgents = () => { if (state?.bot) refresh(); };
  document.addEventListener(BOT_EVENT, onEvent);
  document.addEventListener('kairos:bot-runtime', onHold);
  document.addEventListener('jarvis:agents-changed', onAgents);
  chatBotOn().then(() => { if (!disposed && on && sessionId() && !state) refresh(); });
  return {
    show, follow, refresh, openPick, openCard, line, paint, place,
    get name() { return state?.bot?.name || 'Kairos'; },
    get has() { return !!state?.bot; },
    get canChange() { return !state || state.can_change !== false; },
    prompt: words => promptText(forKairos ? null : state, words),
    setMark(value) { if (value !== mark) { mark = value; if (state?.bot) paint(); } },
    head: (by, time) => replyHead(by, faces, time),
    /** Who the next reply is by: what the live turn says (`run`), else what the card drawn at Send says. */
    next: run => run?.answeredBy ? run.answeredBy : state?.bot && !forKairos ? { id: state.bot.id, name: state.bot.name, job: state.bot.job } : null,
    blocked: () => { if (!block()) return false; (holding() ? holdHost : bar).querySelector('button')?.focus(); return true; },
    /** This chat's message waits for a model: the reply card drawn at Send goes, for no reply is coming yet. */
    holding, markWaiting,
    /** The model button's list while the bot picks from its own (null: the chat's usual list), and a pick in it. */
    models: () => state?.bot ? choiceGroups(state.model_choice) : null, pickModel, openModels,
    /** This message's own answerer: `answerBy` for the check before sending, `take` once at Send. */
    answerBy: () => (forKairos && state?.bot ? 'kairos' : undefined),
    take() { const by = this.answerBy(); if (forKairos) { forKairos = false; paint(); } return by; },
    waitingIndex: () => state?.waiting?.index ?? state?.model_hold?.index ?? null,
    dispose() { disposed = true; narrow.disconnect(); closeCard(false); holdCard.dispose(); document.removeEventListener(BOT_EVENT, onEvent); document.removeEventListener('kairos:bot-runtime', onHold); document.removeEventListener('jarvis:agents-changed', onAgents); },
  };
}
