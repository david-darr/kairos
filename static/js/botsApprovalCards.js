// Bots mode: approval and question cards (Agents 3.0 Phase 3, unit U5).
// Spec: Kairos Projects/Agents Redesign/phase-3-design.md, sections 3, 5.3 and 7.
// Styled by static/css/bots-cards.css. Data: GET /api/bot-cards, POST /api/bot-cards/{id}/respond|resume
// (routes/bot_card_routes.py). The card is the durable record of a request; the live request itself stays in the
// backend, so a reload shows the same card and an answer settles it once.
//
// Mount contract (phase-3-design.md section 3): `mount(host, ctx)` resolves to { dispose, refresh }.
// ctx is { agentId, threadId, mode, getAgent, refresh, navigate, signal, slot? }. `slot` is 'transcript'
// (compact rows for every card, plus the applied-change cards) or 'composer' (the pending action, which takes the
// composer's place). The module owns only children of `host` and never changes global panel state.
//
// The first half is plain functions with no DOM, so scripts/test_bots_cards.cjs can load this file in Node.
import { icon } from './botsIcons.js';
import { loadBotsCss } from './botsUi.js';
import { wholeStep } from './botsWholeStep.js';
let money = null;      // permissionPrice.js, read when the first card with a price comes

export const LIMITS = { questions: 6, options: 12, label: 120, description: 400, custom: 2000 };
export const POLL_MS = 3000;

const PARKED_TEXT = 'The rest of the work goes on without it.';

// -- Rows and titles ----------------------------------------------------------------

const SCOPE_TEXT = { once: 'Allowed once', session: 'Allowed for this chat', forever: 'Always allowed', team: 'Allowed for the team' };
const REMEMBER = { forever: 'always', session: 'session', team: 'team' };

// One plain line for a settled card. An action that did not run says so.
export function settledText(card) {
  const outcome = card.outcome || {};
  switch (card.status) {
    case 'allowed': {
      const base = SCOPE_TEXT[outcome.scope] || 'Allowed';
      return outcome.scope === 'forever' && card.details?.target ? `${base}: ${card.details.target}` : base;
    }
    case 'denied': return 'Denied. The action did not run.';
    case 'answered': return outcome.as_new_turn ? 'Answered. It will use this in a new turn.' : 'Answered';
    case 'skipped': return card.kind === 'question' ? 'Skipped' : 'Not now';
    case 'expired': return outcome.reason || 'Nobody answered in time.';
    case 'unavailable': return outcome.reason || 'No longer waiting, so the action did not run.';
    case 'cancelled': return outcome.reason || 'Cancelled, so the action did not run.';
    default: return '';
  }
}

export function isWaiting(card) { return card.status === 'pending' || card.status === 'settling'; }

// Whether a card keeps its row in the chat. An approval the person allowed leaves it (David, 2026-11-17: the "Allowed once"
// rows piled up in every bot chat); waiting cards, answered questions and anything that did not go through stay.
// An approval that did not go through is said once, at the end of the conversation, and leaves when a newer message comes
// (David, 2026-12-21: "Run a command ... did not run" stayed over the prompt bar for good). newestAt: that message's time in seconds.
export function shownInChat(card, newestAt = 0) {
  if (isWaiting(card) || card.kind !== 'approval') return true;
  return card.status !== 'allowed' && !(card.settled_at && newestAt > card.settled_at);
}

// The card the prompt bar shows: a request the bot is waiting on comes before a step it set aside and works on without (`parked`).
export const firstWaiting = pending => pending.find(card => !card.parked) || pending[0];

// The line over the prompt bar that leads back to the card. A set-aside step holds nothing up, so it does not say the bot waits.
export function waitingWords(cards, name) {
  const { pending } = splitCards(cards);
  if (!pending.length) return '';
  if (pending.some(card => !card.parked)) return `${name} is waiting on your answer`;
  return pending.length === 1 ? 'One step needs your OK' : `${pending.length} steps need your OK`;
}

// Oldest first; the pending cards, in the same order.
export function splitCards(cards) {
  const sorted = [...(cards || [])].sort((a, b) => a.created_at - b.created_at);
  return { pending: sorted.filter(isWaiting), settled: sorted.filter(card => !isWaiting(card)), all: sorted };
}

// For a settled question: "Which day?: Tue".
export function answerLines(card) {
  if (card.kind !== 'question' || !card.outcome?.answers) return [];
  return (card.questions || []).filter(q => card.outcome.answers[q.id] !== undefined).map(q => {
    const value = card.outcome.answers[q.id];
    return { question: q.question, answer: Array.isArray(value) ? value.join(', ') : String(value) };
  });
}

// -- Approval answers -----------------------------------------------------------------

// The "Always allow" choices the card really offers, never more.
export function rememberChoices(card) {
  if (card.kind !== 'approval') return [];
  return (card.choices || []).filter(c => c.behavior === 'allow' && c.scope !== 'once')
    .map(c => ({ id: c.id, label: c.label, remember: REMEMBER[c.scope] || 'session' }));
}

export function approvalBody(card, action, remember = 'once') {
  const body = action === 'deny' ? { action: 'deny' } : { action: 'allow', remember };
  if (card.revision) body.reviewed_revision = card.revision;
  return body;
}

// -- Questions ------------------------------------------------------------------------
// State is plain data so it can be tested: { index, picked: {id: [labels]}, custom: {id: text} }.

export function newQuestionState(questions) {
  return { index: 0, picked: Object.fromEntries(questions.map(q => [q.id, []])), custom: Object.fromEntries(questions.map(q => [q.id, ''])) };
}

const find = (questions, id) => questions.find(q => q.id === id);

export function pickOption(state, questions, id, label) {
  const q = find(questions, id);
  if (!q || !q.options.some(o => o.label === label)) return state;
  const now = state.picked[id];
  if (q.multi_select) {
    state.picked[id] = now.includes(label) ? now.filter(l => l !== label) : [...now, label];
  } else {
    state.picked[id] = [label];
    state.custom[id] = '';           // a chosen option replaces typed text
  }
  return state;
}

// Typed text is clipped to the limit; the result says whether it was.
export function typeCustom(state, questions, id, text) {
  const q = find(questions, id);
  if (!q || !q.allow_custom) return { state, clipped: false };
  const clipped = text.length > LIMITS.custom;
  state.custom[id] = clipped ? text.slice(0, LIMITS.custom) : text;
  if (!q.multi_select && state.custom[id].trim()) state.picked[id] = [];   // typed text replaces the option
  return { state, clipped };
}

export function questionAnswer(state, questions, id) {
  const q = find(questions, id);
  const typed = (state.custom[id] || '').trim();
  const picked = state.picked[id] || [];
  if (q.multi_select) return [...picked, ...(typed ? [typed] : [])];
  return typed || picked[0] || '';
}

export function isAnswered(state, questions, id) {
  const value = questionAnswer(state, questions, id);
  return Array.isArray(value) ? value.length > 0 : value !== '';
}

export function canSubmit(state, questions) { return questions.every(q => isAnswered(state, questions, q.id)); }

export function goTo(state, questions, index) {
  state.index = Math.max(0, Math.min(questions.length - 1, index));
  return state;
}
export const nextQuestion = (state, questions) => goTo(state, questions, state.index + 1);
export const previousQuestion = (state, questions) => goTo(state, questions, state.index - 1);
export const isLast = (state, questions) => state.index === questions.length - 1;

// Where Next lands: the first question after this one that is still unanswered, else the next one.
export function advanceTarget(state, questions) {
  for (let i = state.index + 1; i < questions.length; i++) if (!isAnswered(state, questions, questions[i].id)) return i;
  return Math.min(state.index + 1, questions.length - 1);
}

export function questionBody(card, state) {
  const answers = {};
  for (const q of card.questions) answers[q.id] = questionAnswer(state, card.questions, q.id);
  const body = { action: 'answer', answers };
  if (card.revision) body.reviewed_revision = card.revision;
  return body;
}

// -- DOM kit (a copy of the row builder; this file must load without the shell) --------

function h(tag, attrs = {}, children = []) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (value === undefined || value === null || value === false) continue;
    if (key === 'text') node.textContent = value;
    else if (key.startsWith('on') && typeof value === 'function') node.addEventListener(key.slice(2), value);
    else if (value === true) node.setAttribute(key, '');
    else node.setAttribute(key, value);
  }
  for (const child of [].concat(children)) if (child) node.append(child);
  return node;
}

async function request(path, { method = 'GET', body, signal } = {}) {
  const response = await fetch(path, { method, signal, headers: { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  let data = {};
  try { data = await response.json(); } catch { /* an empty body */ }
  return { status: response.status, body: data };
}

let uid = 0;
const nextId = prefix => `${prefix}-${++uid}`;

function statusIcon(card) {
  if (card.status === 'allowed' || card.status === 'answered') return icon('check', { size: 14 });
  if (card.status === 'denied') return icon('x', { size: 14 });
  if (card.status === 'skipped') return icon('minus', { size: 14 });
  return icon('clock', { size: 14 });
}

// The compact row every card becomes (waiting or settled).
export function cardRow(card) {
  const waiting = isWaiting(card);
  const text = waiting ? 'Waiting for you' : settledText(card);
  const lines = answerLines(card);
  const row = h('div', { class: 'bots-card-row', 'data-status': card.status, 'data-kind': card.kind, 'data-card-id': card.id }, [
    h('span', { class: 'bots-card-row-icon' }, waiting ? icon('shield', { size: 14 }) : statusIcon(card)),
    h('span', { class: 'bots-card-row-main' }, [
      h('span', { class: 'bots-card-row-title', text: card.title }),
      h('span', { class: 'bots-card-row-text', text }),
    ]),
  ]);
  if (lines.length) {
    row.append(h('details', { class: 'bots-card-row-answers' }, [
      h('summary', { text: `${lines.length} ${lines.length === 1 ? 'answer' : 'answers'}` }),
      h('ul', {}, lines.map(l => h('li', {}, [h('span', { class: 'bots-card-q', text: l.question }), h('span', { text: ` ${l.answer}` })]))),
    ]));
  }
  return row;
}

function detailList(card) {
  const rows = card.details?.lines || [];
  const list = rows.length ? h('dl', { class: 'bots-card-details' }, rows.flatMap(r => [h('dt', { text: r.label }), h('dd', { text: r.value })])) : null;
  const all = wholeStep(card.details?.whole);
  return list && all ? h('div', {}, [list, all]) : list || all;
}

// -- The mount ---------------------------------------------------------------------------

export async function mount(host, ctx = {}) {
  await loadBotsCss('/static/css/bots-cards.css');
  const slot = ctx.slot === 'composer' ? 'composer' : 'transcript';
  const root = h('div', { class: 'bots-cards', 'data-slot': slot });
  host.append(root);
  const control = new AbortController();
  const onAbort = () => control.abort();
  ctx.signal?.addEventListener('abort', onAbort, { once: true });
  const view = { cards: [], busy: new Set(), errors: {}, qstate: {}, timer: 0, disposed: false, change: null };

  const threadId = () => ctx.threadId || '';
  async function load() {
    const id = threadId();
    if (!id) { view.cards = []; return; }
    try {
      const { status, body } = await request(`/api/bot-cards?thread_id=${encodeURIComponent(id)}`, { signal: control.signal });
      if (status === 200) view.cards = body.cards || [];
    } catch (error) {
      if (error.name !== 'AbortError') view.errors._load = 'Could not load requests.';
    }
  }

  function schedule() {
    clearTimeout(view.timer);
    if (view.disposed || !splitCards(view.cards).pending.length || document.hidden) return;
    // A set-aside step can wait for days, and its card arrives and settles over the live feed: a slow look is enough.
    view.timer = setTimeout(() => refresh(), splitCards(view.cards).pending.every(card => card.parked) ? 30000 : POLL_MS);
  }

  // A panel's entrance plays once, when its card first appears, never again on a redraw (an option pick, a tab,
  // Next or Back, every keystroke in "Something else" all rebuild the panel; the entrance used to replay each time
  // and flicker). arrivedAt remembers when each card's panel first arrived; a redraw inside the entrance continues
  // it from where it was instead of restarting.
  const arrivedAt = new Map();
  // The window is the entrance's own length (the bouncy spring token), read when a panel arrives; 600ms if it cannot be read.
  const arriveMs = () => { const raw = getComputedStyle(root).getPropertyValue('--rd-dur-spring-bouncy').trim(); const n = parseFloat(raw); return n > 0 ? (raw.endsWith('ms') ? n : n * 1000) + 50 : 600; };
  function markArrivals() {
    const now = Date.now();
    for (const panel of root.querySelectorAll('.bots-cards-panel[data-card-id]')) {
      const id = panel.dataset.cardId;
      if (!arrivedAt.has(id)) arrivedAt.set(id, now);
      const elapsed = now - arrivedAt.get(id);
      if (elapsed >= arriveMs()) continue;
      panel.classList.add('is-arriving');
      if (elapsed > 0) panel.style.animationDelay = `-${elapsed}ms`;
      panel.addEventListener('animationend', event => { if (event.target !== panel) return; panel.classList.remove('is-arriving'); panel.style.animationDelay = ''; });
    }
  }

  // The poll redraws only when a card changed: a rebuild every few seconds would pull focus out of a half-typed answer.
  let drawn = null;
  async function refresh() {
    if (view.disposed) return;
    await load();
    if (view.disposed) return;
    const now = JSON.stringify(view.cards);
    if (now !== drawn) render();
    schedule();
  }

  function applyCard(card) {
    const at = view.cards.findIndex(c => c.id === card.id);
    if (at >= 0) view.cards[at] = card; else view.cards.push(card);
  }

  async function send(card, path, body) {
    if (view.busy.has(card.id)) return;
    view.busy.add(card.id);
    delete view.errors[card.id];
    render();
    try {
      const { status, body: data } = await request(`/api/bot-cards/${card.id}/${path}`, { method: 'POST', body, signal: control.signal });
      if (data.card) applyCard(data.card);
      if (status === 200 && data.ok !== false) {
        document.dispatchEvent(new CustomEvent('kairos:bots-card-settled', { detail: { card: data.card, resume: data.resume || null } }));
        ctx.refresh?.();
      } else if (status === 200) {
        view.errors[card.id] = data.message || 'This is no longer waiting, so the action did not run.';
      } else {
        view.errors[card.id] = data.detail || 'That did not go through. Try again.';
      }
    } catch (error) {
      if (error.name !== 'AbortError') view.errors[card.id] = 'That did not go through. Try again.';
    } finally {
      view.busy.delete(card.id);
      if (!view.disposed) render();
    }
  }

  function actions(card, buttons) {
    const busy = view.busy.has(card.id);
    return h('div', { class: 'bots-cards-actions' }, buttons.map(([label, variant, onClick, extra = {}]) =>
      h('button', { type: 'button', class: `bots-btn ${variant}`.trim(), disabled: busy, onclick: onClick, ...extra, text: label })));
  }

  // A connected app that charges: the same card as in a chat, with its price and only Deny and Allow (permissionPrice.js).
  function paidPanel(card, titleId) {
    if (!money) {
      import('./permissionPrice.js').then(m => { money = m; if (!view.disposed) render(); }).catch(() => {});
      return h('section', { class: 'bots-cards-panel', 'aria-busy': 'true', 'data-card-id': card.id });
    }
    const parts = money.priceParts({ ...card.details.paid, description: card.details.summary, choices: [{ id: 'deny', label: 'Deny', behavior: 'deny' }, { id: 'once', behavior: 'allow' }] });
    const buttons = parts.choices.map(choice => choice.behavior === 'deny'
      ? [choice.label, '', () => send(card, 'respond', approvalBody(card, 'deny')), { 'data-action': 'deny' }]
      : [choice.label, 'primary', () => send(card, 'respond', approvalBody(card, 'allow', 'once')), { 'data-action': 'allow-once' }]);
    if (parts.open) buttons.push([`Open ${parts.name}`, 'primary', () => { money.openMoney(parts.open); send(card, 'respond', approvalBody(card, 'deny')); }, { 'data-action': 'open-app' }]);
    return h('section', { class: 'bots-cards-panel rd-needs-card approval bv-ok bv-paid', role: 'group', 'aria-labelledby': titleId, 'data-card-id': card.id,
      'aria-busy': view.busy.has(card.id) ? 'true' : 'false' }, [
      h('div', { class: 'bv-paid-head' }, [icon('shield', { size: 16 }), h('h3', { class: 'bv-ok-title', id: titleId, text: parts.title }), parts.app]),
      parts.well.length ? h('div', { class: 'bv-paid-well' }, parts.well) : null, ...parts.notes, parts.line,
      detailList(card) ? h('details', { class: 'permission-args' }, [h('summary', { text: 'Full request' }), detailList(card)]) : null,
      card.parked ? h('p', { class: 'bv-ok-what bv-ok-parked', text: PARKED_TEXT }) : null,
      view.errors[card.id] ? h('p', { class: 'bots-cards-error', role: 'alert', text: view.errors[card.id] }) : null,
      actions(card, buttons),
    ]);
  }

  function approvalPanel(card) {
    const titleId = nextId('bots-card-title');
    if (card.details?.paid?.price) return paidPanel(card, titleId);
    // DOM order stays Deny first (Tab reaches Deny before Allow, and the stacked phone layout is unchanged). On a wide card
    // bots-cards.css shows Deny on the left and the gold Allow once on the right, like the iPhone's Reject | Allow (2026-11-17).
    const buttons = [
      ['Deny', '', () => send(card, 'respond', approvalBody(card, 'deny')), { 'data-action': 'deny' }],
      // The app says there is less left than this costs: the server takes no yes (core/permissions.py `only_no`).
      ...(card.only_no ? [] : [['Allow once', 'primary', () => send(card, 'respond', approvalBody(card, 'allow', 'once')), { 'data-action': 'allow-once' }]]),
      ...rememberChoices(card).map(choice => [choice.label, '', () => send(card, 'respond', approvalBody(card, 'allow', choice.remember)),
        { 'data-action': `remember-${choice.remember}` }]),
    ];
    // 2.4.0 (bots_redesign, Designs/Bots set 2): a tile in the stream: "Needs your OK", what, what it touches, Deny and gold Allow once.
    if (document.documentElement?.classList?.contains('bots-v24')) {
      return h('section', { class: 'bots-cards-panel rd-needs-card approval bv-ok', role: 'group', 'aria-labelledby': titleId, 'data-card-id': card.id,
        'aria-busy': view.busy.has(card.id) ? 'true' : 'false' }, [
        h('span', { class: 'bv-ok-word', text: card.only_no ? 'Not enough credits' : 'Needs your OK' }),
        h('h3', { class: 'bv-ok-title', id: titleId, text: card.title }),
        [card.details?.summary, card.details?.target].some(Boolean) ? h('p', { class: 'bv-ok-what', text: [card.details?.summary, card.details?.target].filter(Boolean).join(' · ') }) : null,
        detailList(card),
        card.parked ? h('p', { class: 'bv-ok-what bv-ok-parked', text: PARKED_TEXT }) : null,
        view.errors[card.id] ? h('p', { class: 'bots-cards-error', role: 'alert', text: view.errors[card.id] }) : null,
        actions(card, buttons.slice(0, 2)),
      ]);
    }
    return h('section', { class: 'bots-cards-panel rd-needs-card approval', role: 'group', 'aria-labelledby': titleId, 'data-card-id': card.id,
      'aria-busy': view.busy.has(card.id) ? 'true' : 'false' }, [
      h('div', { class: 'bots-caps', text: card.only_no ? 'Not enough credits' : 'Needs your OK' }),
      h('h3', { class: 'bots-cards-title', id: titleId }, [icon('shield', { size: 16 }), h('span', { text: card.title })]),
      card.details?.summary ? h('p', { class: 'bots-cards-summary', text: card.details.summary }) : null,
      card.details?.target ? h('p', { class: 'bots-cards-target' }, [h('span', { class: 'bots-caps', text: 'Covers ' }), h('code', { text: card.details.target })]) : null,
      detailList(card),
      card.parked ? h('p', { class: 'bots-cards-hint', text: PARKED_TEXT }) : null,
      view.errors[card.id] ? h('p', { class: 'bots-cards-error', role: 'alert', text: view.errors[card.id] }) : null,
      actions(card, buttons),
    ]);
  }

  function questionPanel(card) {
    const questions = card.questions || [];
    const state = (view.qstate[card.id] ||= newQuestionState(questions));
    const q = questions[state.index];
    const titleId = nextId('bots-card-title');
    const rerender = () => render();
    const tabs = h('div', { class: 'bots-cards-tabs', role: 'tablist', 'aria-label': 'Questions' },
      questions.map((item, i) => h('button', { type: 'button', role: 'tab', id: `${titleId}-tab-${i}`, class: 'bots-cards-tab',
        'aria-selected': i === state.index ? 'true' : 'false', 'aria-controls': `${titleId}-panel`, tabindex: i === state.index ? '0' : '-1',
        'data-answered': isAnswered(state, questions, item.id) ? 'true' : 'false',
        onclick: () => { goTo(state, questions, i); rerender(); },
        onkeydown: event => {
          const move = { ArrowRight: 1, ArrowLeft: -1 }[event.key];
          if (!move) return;
          event.preventDefault(); goTo(state, questions, state.index + move); rerender();
          document.getElementById(`${titleId}-tab-${state.index}`)?.focus();
        },
      }, [h('span', { text: item.header || `Question ${i + 1}` })])));
    const name = `${titleId}-q${state.index}`;
    const options = q.options.map(option => {
      const checked = state.picked[q.id].includes(option.label);
      return h('label', { class: 'bots-cards-option', 'data-checked': checked ? 'true' : 'false' }, [
        h('input', { type: q.multi_select ? 'checkbox' : 'radio', name, value: option.label, checked,
          onchange: () => { pickOption(state, questions, q.id, option.label); rerender(); } }),
        h('span', { class: 'bots-cards-option-main' }, [
          h('span', { class: 'bots-cards-option-label', text: option.label }),
          option.description ? h('span', { class: 'bots-cards-option-hint', text: option.description }) : null,
        ]),
      ]);
    });
    let counter = null;
    const custom = q.allow_custom ? h('input', { type: 'text', class: 'bots-cards-custom', maxlength: String(LIMITS.custom),
      'aria-label': q.options.length ? 'Something else' : 'Your answer', placeholder: q.options.length ? 'Something else' : 'Type your answer',
      value: state.custom[q.id] || '',
      oninput: event => {
        const { clipped } = typeCustom(state, questions, q.id, event.target.value);
        if (clipped) event.target.value = state.custom[q.id];
        // Keep focus while the options and Submit refresh around the field.
        const start = event.target.selectionStart;
        rerender();
        const again = root.querySelector(`[data-card-id="${card.id}"] .bots-cards-custom`);
        if (again) { again.focus(); again.setSelectionRange(start, start); }
      } }) : null;
    if (custom) counter = h('span', { class: 'bots-cards-count', 'aria-live': 'polite', text: (state.custom[q.id] || '').length > LIMITS.custom - 200 ? `${(state.custom[q.id] || '').length} of ${LIMITS.custom}` : '' });
    const last = isLast(state, questions);
    const ready = canSubmit(state, questions);
    const buttons = [
      ['Skip', '', () => send(card, 'respond', { action: 'skip', ...(card.revision ? { reviewed_revision: card.revision } : {}) }), { 'data-action': 'skip' }],
      ...(state.index > 0 ? [['Back', '', () => { previousQuestion(state, questions); rerender(); }, { 'data-action': 'back' }]] : []),
      ...(last ? [['Submit', 'primary', () => send(card, 'respond', questionBody(card, state)), { 'data-action': 'submit', ...(ready ? {} : { 'aria-disabled': 'true' }) }]]
        : [['Next', 'primary', () => { goTo(state, questions, advanceTarget(state, questions)); rerender(); }, { 'data-action': 'next' }]]),
    ];
    const panel = h('section', { class: 'bots-cards-panel rd-needs-card question', role: 'group', 'aria-labelledby': titleId, 'data-card-id': card.id,
      'aria-busy': view.busy.has(card.id) ? 'true' : 'false' }, [
      h('div', { class: 'bots-caps', text: 'Needs your answer' }),
      h('h3', { class: 'bots-cards-title', id: titleId }, [icon('circle-alert', { size: 16 }), h('span', { text: card.title })]),
      questions.length > 1 ? tabs : null,
      h('div', { class: 'bots-cards-question', id: `${titleId}-panel`, role: questions.length > 1 ? 'tabpanel' : undefined,
        'aria-labelledby': questions.length > 1 ? `${titleId}-tab-${state.index}` : undefined }, [
        h('p', { class: 'bots-cards-prompt', text: q.question }),
        q.multi_select ? h('p', { class: 'bots-cards-hint', text: 'Pick all that apply.' }) : null,
        options.length ? h('div', { class: 'bots-cards-options', role: q.multi_select ? 'group' : 'radiogroup', 'aria-label': q.question }, options) : null,
        custom ? h('div', { class: 'bots-cards-custom-row' }, [custom, counter]) : null,
      ]),
      view.errors[card.id] ? h('p', { class: 'bots-cards-error', role: 'alert', text: view.errors[card.id] }) : null,
      actions(card, buttons),
    ]);
    // A Submit that is not ready stays focusable but does nothing, so a keyboard user hears why.
    const submit = panel.querySelector('[data-action="submit"]');
    if (submit && !ready) submit.addEventListener('click', event => { event.stopImmediatePropagation(); view.errors[card.id] = 'Answer every question first.'; rerender(); }, true);
    return panel;
  }

  function typedPanel(card) {
    const titleId = nextId('bots-card-title');
    const note = card.kind === 'credential' ? 'The value goes straight into Settings. Never paste it in a chat.' : '';
    return h('section', { class: `bots-cards-panel rd-needs-card ${card.kind}`, role: 'group', 'aria-labelledby': titleId, 'data-card-id': card.id,
      'aria-busy': view.busy.has(card.id) ? 'true' : 'false' }, [
      h('div', { class: 'bots-caps', text: 'Needs you' }),
      h('h3', { class: 'bots-cards-title', id: titleId }, [icon('info', { size: 16 }), h('span', { text: card.title })]),
      card.details?.summary ? h('p', { class: 'bots-cards-summary', text: card.details.summary }) : null,
      detailList(card),
      note ? h('p', { class: 'bots-cards-hint', text: note }) : null,
      view.errors[card.id] ? h('p', { class: 'bots-cards-error', role: 'alert', text: view.errors[card.id] }) : null,
      actions(card, [['Not now', '', () => send(card, 'resume', { outcome: 'skipped' }), { 'data-action': 'not-now' }],
        ['Done', 'primary', () => send(card, 'resume', { outcome: 'done' }), { 'data-action': 'done' }]]),
    ]);
  }

  function panelFor(card) {
    const panel = card.kind === 'approval' ? approvalPanel(card) : card.kind === 'question' ? questionPanel(card) : typedPanel(card);
    // A card with a price is drawn whole, gold line and head (paidPanel).
    return document.documentElement?.classList?.contains('bots-v24') && !card.details?.paid?.price ? goldNotice(card, panel) : panel;
  }

  // 2.4.0 (bots_redesign): what waits for you in a bot's chat is Kip's gold notice card (kipPage.js renderNotice, David 2026-12-18):
  // a head with the gold tile, what it is and when, a thin gold line, then the card's own body and buttons.
  function goldNotice(card, panel) {
    const label = card.only_no ? 'Not enough credits' : card.kind === 'approval' ? 'Needs your OK' : card.kind === 'question' ? 'A question' : 'Needs you';
    const at = Number(card.created_at) || 0;
    const time = at ? new Date(at * (at < 1e12 ? 1000 : 1)).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : '';
    panel.classList.add('kn-inner');
    panel.querySelector(':scope > .bv-ok-word')?.remove();
    return h('article', { class: `kn-card bv-notice kn-${card.kind === 'question' ? 'question' : 'needs'}`, role: 'note', 'aria-label': label, 'data-notice-card': card.id }, [
      h('div', { class: 'kn-head' }, [h('span', { class: 'kn-tile', 'aria-hidden': 'true' }, [icon(card.kind === 'question' ? 'message-square' : 'shield', { size: 14 })]),
        h('span', { class: 'kn-kind', text: label }), time ? h('span', { class: 'kn-time', text: time }) : null]),
      panel]);
  }

  function render() {
    if (view.disposed) return;
    // Keep keyboard focus where it was when the panel rebuilds.
    const active = document.activeElement;
    const typing = active?.matches?.('input[type=text], input:not([type]), textarea') ? active : null;
    const hadFocus = active && root.contains(active) ? { id: active.closest('[data-card-id]')?.dataset.cardId, action: active.dataset.action || '',
      tab: active.getAttribute('role') === 'tab', option: active.matches('.bots-cards-option input') ? active.value : null,
      field: typing ? { label: typing.getAttribute('aria-label') || typing.placeholder || '', start: typing.selectionStart, end: typing.selectionEnd } : null } : null;
    const { pending, settled } = splitCards(view.cards);
    const first = firstWaiting(pending);
    ctx.onPending?.(pending.length > 0, waitingWords(view.cards, ctx.getAgent?.()?.name || 'It'), pending.length > 0 && pending.every(card => card.parked));
    const nodes = [];
    if (slot === 'composer') {
      if (first) nodes.push(panelFor(first));
      if (pending.length > 1) nodes.push(h('p', { class: 'bots-cards-more', text: `${pending.length - 1} more waiting after this one.` }));
    } else {
      for (const card of [...settled, ...pending].filter(one => shownInChat(one, ctx.newestAt?.() || 0))) {
        const row = cardRow(card);
        // The one the prompt bar shows as Kip's gold card: its grey line hides while that card shows (bots-v24.css; David 2026-12-18).
        if (card === first) row.classList.add('is-in-card');
        nodes.push(row);
      }
    }
    root.replaceChildren(...nodes);
    markArrivals();
    drawn = JSON.stringify(view.cards);
    root.dataset.pending = String(pending.length);
    if (hadFocus && hadFocus.id) {
      const scope = root.querySelector(`[data-card-id="${hadFocus.id}"]`);
      const target = !scope ? null : hadFocus.action ? scope.querySelector(`[data-action="${hadFocus.action}"]`)
        : hadFocus.tab ? scope.querySelector('[role="tab"][aria-selected="true"]')
        : hadFocus.option !== null ? [...scope.querySelectorAll('.bots-cards-option input')].find(input => input.value === hadFocus.option)
        : hadFocus.field ? [...scope.querySelectorAll('input, textarea')].find(input => (input.getAttribute('aria-label') || input.placeholder || '') === hadFocus.field.label) : null;
      target?.focus();
      if (target && hadFocus.field && typeof target.setSelectionRange === 'function') { try { target.setSelectionRange(hadFocus.field.start, hadFocus.field.end); } catch { /* not a text field */ } }
    }
    if (slot === 'transcript' && !view.change) mountChanges();
  }

  // The applied-change cards share the transcript slot (static/js/botsAutomationChangeCard.js).
  function mountChanges() {
    view.change = import('./botsAutomationChangeCard.js').then(async module => {
      if (view.disposed) return null;
      const place = h('div', { class: 'bots-cards-changes' });
      root.after(place);
      return module.mount(place, { ...ctx, signal: control.signal });
    }).catch(() => null);
  }

  const onEvent = () => refresh();
  document.addEventListener('kairos:bot-card', onEvent);
  document.addEventListener('kairos:bots-card-settled', onEvent);
  document.addEventListener('visibilitychange', onEvent);
  await refresh();

  return {
    refresh,
    redraw: () => { if (!view.disposed) render(); },
    dispose() {
      view.disposed = true;
      clearTimeout(view.timer);
      control.abort();
      ctx.signal?.removeEventListener('abort', onAbort);
      document.removeEventListener('kairos:bot-card', onEvent);
      document.removeEventListener('kairos:bots-card-settled', onEvent);
      document.removeEventListener('visibilitychange', onEvent);
      view.change?.then(handle => handle?.dispose?.());
      root.nextElementSibling?.classList.contains('bots-cards-changes') && root.nextElementSibling.remove();
      root.remove();
    },
  };
}

