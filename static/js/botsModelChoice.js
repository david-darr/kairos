// A bot picks its model for each job from a list its owner allows (Designs/Chats and bots additions, section 3; host feature
// `bot_model_choice`, off for every bot until its owner turns it on). The pieces every Bots page shares:
//   mountModelSection()  Access: the default model, the switch, the list (good for, menu), Add a model
//   modelLine()          "Opus 5.6 · long write-up", under a reply (with its card), in Last runs, Activity and reports
//   mountHold()          the card of a job that waits for one of the bot's models: in its chat, or in the Inbox
// The server decides everything (services/bot_model_choice.py, bot_model_holds.py). Every word from it is set as text, never markup.
import { api, toast } from './api.js';
import { h, openMenu, loadBotsCss } from './botsUi.js';
import { icon } from './botsIcons.js';
import { fitMenu } from './menuFit.js';
import { desktopOnlyHere, hostName } from './hostCheck.js';

const enc = encodeURIComponent;
const CSS_URL = '/static/css/bots-model-choice.css';
export const loadModelChoiceCss = () => loadBotsCss(CSS_URL);
// A routine's Model row, for a bot that picks: one model of its list, or "Pia picks" (null). onPick(key) may save at once
// (and answer false when it could not) or keep the choice for a form's own Save.
export function routineModelRow({ models, model = null, botName, onPick }) {
  loadModelChoiceCss();
  const node = h('div', { class: 'bmc bmc-routine', 'data-row': 'model' }, [h('span', { class: 'bmc-title', text: 'Model' })]);
  let now = model;
  const paint = () => {
    const mine = models.find(m => m.key === now), words = mine ? mine.name : `${botName} picks`;
    const value = h('button', { type: 'button', class: 'bmc-value rd-press', 'aria-haspopup': 'menu', 'data-action': 'model', 'aria-label': `Model: ${words}. Change` }, [mine ? markNode(mine, 15) : null, h('span', { class: 'bmc-value-name', text: words })]);
    const set = async key => {
      if (key === now) return;
      value.disabled = true;
      if (await onPick(key) !== false) now = key;
      if (!node.isConnected) return;
      paint(); node.querySelector('button')?.focus({ preventScroll: true });
    };
    value.addEventListener('click', () => openMenu(value, [{ label: `${botName} picks`, checked: !mine, onSelect: () => set(null) }, { separator: true },
      ...models.map(m => ({ label: m.name, meta: m.account, checked: m.key === now, onSelect: () => set(m.key) }))], { align: 'end', className: 'bl-menu bv-menu bmc-menu' }));
    node.querySelector('.bmc-value')?.remove(); node.append(value);
  };
  paint();
  return node;
}
export const GOOD_FOR = [['quick', 'Quick'], ['everyday', 'Everyday'], ['hard', 'Hard']];
const go = (tab, options = {}) => document.dispatchEvent(new CustomEvent('jarvis:navigate', { detail: { tab, ...options } }));
// api() refuses with "<status>: <words>"; no connection has no status.
const codeOf = error => /^(\d{3}):/.exec(String(error?.message || ''))?.[1] || '';
const said = error => String(error?.message || error || 'Something went wrong.').replace(/^\d+: /, '');
const spinner = () => h('span', { class: 'bmc-spin', 'aria-hidden': 'true' });

// A provider's mark, or the model's first letter in a ring when it has none.
export function markNode(model, size = 15) {
  const id = model?.mark;
  if (id && /^[a-z0-9-]+$/.test(id)) {
    const node = h('span', { class: 'model-mark bmc-mark', 'aria-hidden': 'true' });
    node.style.setProperty('--mark', `url('/static/img/model-marks/${id}.svg')`);
    node.style.width = node.style.height = `${size}px`;
    return node;
  }
  const node = h('span', { class: 'bmc-letter', 'aria-hidden': 'true', text: (String(model?.name || '?').trim()[0] || '?').toUpperCase() });
  node.style.width = node.style.height = `${size}px`; node.style.fontSize = `${Math.round(size * .58)}px`;
  return node;
}

// -- Connecting again ---------------------------------------------------------------------------------
// True once the connection may work again. Kairos never handles a password: a subscription signs in in its own window.
export async function reconnect(entry) {
  if (entry.kind === 'claude_cli' || entry.kind === 'codex_cli') {
    if (desktopOnlyHere()) { toast(`Sign in on ${hostName()}.`, 'info'); return false; }
    const data = await api('/api/model-sign-ins', { toast: false });
    const row = (data?.sign_ins || []).find(r => (r.endpoint_ids || []).includes(entry.endpoint_id));
    if (row) {
      const base = `/api/model-sign-ins/${enc(row.kind)}/${enc(row.id)}`;
      await api(`${base}/sign-in`, { method: 'POST', toast: false });
      toast('Finish signing in in the window that opened.', 'info');
      return !!(await api(`${base}/wait?timeout=120`, { toast: false }).catch(() => null))?.signed_in;
    }
  }
  if (entry.kind === 'local') {
    // The engine Kairos runs itself is started here; another app's model is only looked for again.
    if (entry.model) await api(`/api/cookbook/engine/start/${enc(entry.model)}`, { method: 'POST', toast: false }).catch(() => null);
    return true;
  }
  if (entry.kind === 'api') { go('settings', { section: 'models' }); return false; }
  return connectAnother(entry.kind === 'antigravity_cli' ? 'antigravity' : undefined);
}
// The connect guide. Resolves true when something was connected, false when it was closed without.
export const connectAnother = kind => new Promise(resolve => {
  import('./modelSetup.js').then(m => m.openModelSetup({ kind, onConnected: () => resolve(true), onClose: () => resolve(false) })).catch(error => { toast(said(error), 'error'); resolve(false); });
});

// A menu of models under their accounts: the marks go into the rows, which the shared menu does not draw.
function modelMenu(anchor, groups, { onPick, extra = [], label }) {
  const items = [], marks = [];
  for (const group of groups) {
    if (!group.models.length) continue;
    if (group.account) items.push({ heading: group.account });
    for (const model of group.models) { marks.push(model); items.push({ label: model.name, meta: model.listed ? 'On the list' : '', disabled: model.listed || model.ok === false, onSelect: () => onPick(model) }); }
  }
  if (extra.length) { items.push({ separator: true }); items.push(...extra); }
  const { menu } = openMenu(anchor, items, { className: 'bl-menu bv-menu bmc-menu' });
  menu.setAttribute('aria-label', label);
  const rows = [...menu.querySelectorAll('.bots-menu-row')];
  marks.forEach((model, at) => {
    rows[at].prepend(markNode(model, 15)); rows[at].dataset.key = model.key;
    if (model.listed !== undefined) { rows[at].setAttribute('role', 'menuitemcheckbox'); rows[at].setAttribute('aria-checked', String(!!model.listed)); }
  });
  fitMenu(menu, anchor, { fixed: true, gap: 6, margin: 8, align: 'start' });
  return menu;
}

// -- Access ---------------------------------------------------------------------------------------------
// ctx: { agent(), openModel(), onChanged() }. `node` is empty until the server says this bot can have the setting; `offered()`
// tells the page whether to draw its own Model row instead.
export function mountModelSection(ctx) {
  loadModelChoiceCss();
  const node = h('div', { class: 'bmc bmc-section', 'data-row': 'model-choice' });
  let view = null, busy = '', failed = '', removed = null, disposed = false, generation = 0, removedTimer = 0;
  const base = () => `/api/bots/${enc(ctx.agent().id)}/models`;

  async function load({ fresh = false } = {}) {
    const mine = ++generation;
    const next = await api(`${base()}${fresh ? '?fresh=true' : ''}`, { toast: false }).catch(() => null);
    if (disposed || mine !== generation || busy) return view;
    if (next) { view = next; draw(); }
    return view;
  }
  async function change(body, what = body.op, { quiet = false } = {}) {
    if (busy) return false;
    busy = what; failed = ''; if (!quiet) removed = null;
    draw();
    try {
      const next = await api(base(), { method: 'POST', body: JSON.stringify(body), toast: false });
      if (disposed) return true;
      ++generation; view = next; busy = '';
      draw(); ctx.onChanged?.();
      return true;
    } catch (error) {
      if (disposed) return false;
      busy = ''; failed = /^4\d\d$/.test(codeOf(error)) ? said(error) : 'Could not save. Nothing changed. Try again.';
      draw();
      return false;
    }
  }
  async function remove(model) {
    const at = view.models.findIndex(m => m.key === model.key);
    if (!await change({ op: 'remove', key: model.key }, `remove:${model.key}`)) return;
    removed = { model, at }; clearTimeout(removedTimer);
    removedTimer = setTimeout(() => { removed = null; draw(); }, 12000);
    draw();
    node.querySelector('[data-action="undo"]')?.focus({ preventScroll: true });
  }
  async function undo() {
    const { model, at } = removed;
    await change({ op: 'add', endpoint_id: model.endpoint_id, ...(model.model ? { model: model.model } : {}), ...(model.effort ? { effort: model.effort } : {}), good_for: model.good_for, at }, 'undo');
  }
  async function fix(model) {
    busy = `fix:${model.key}`; failed = ''; draw();
    let error = '';
    try { await reconnect(model); } catch (problem) { error = said(problem); }
    if (disposed) return;
    busy = ''; failed = error;
    const next = await load({ fresh: true });
    const now = next?.models.find(m => m.key === model.key);
    if (now && !now.ok && now.kind === 'local' && !error) toast(`Open the app that runs ${model.name}, then press Start again.`, 'info');
    draw();
  }
  async function connect() {
    if (await connectAnother()) { await load({ fresh: true }); ctx.onChanged?.(); }
  }
  async function add(button) {
    button.disabled = true;
    let answer = null;
    try { answer = await api(`${base()}/addable`, { toast: false }); } catch (error) { toast(said(error), 'error'); }
    button.disabled = false;
    if (!answer || disposed || !button.isConnected) return;
    modelMenu(button, answer.accounts, { label: 'Add a model', onPick: model => change({ op: 'add', endpoint_id: model.endpoint_id, ...(model.model ? { model: model.model } : {}) }, 'add'),
      extra: [{ label: 'Connect another', iconName: 'plus', onSelect: connect }] });
  }

  const row = (title, detail, right, attrs = {}, tone = '') => h('div', { class: 'bmc-row', ...attrs }, [
    h('span', { class: 'bmc-text' }, [h('span', { class: 'bmc-title', text: title }), detail ? h('span', { class: `bmc-detail${tone ? ` is-${tone}` : ''}`, role: tone === 'bad' && failed ? 'alert' : undefined, text: detail }) : null]),
    ...[].concat(right).filter(Boolean)]);
  function modelRow(model) {
    const name = ctx.agent().name;
    const all = view.usable === 0;
    const mine = busy === `fix:${model.key}`;
    const words = model.ok ? model.account : model.why === 'limit' ? `${model.why_text}${model.until ? ` until ${clock(model.until)}` : ''}` : `${model.why_text}${all ? '' : `. ${name} skips it.`}`;
    const fixer = model.ok || model.why === 'limit' || model.why === 'removed' ? null
      : h('button', { type: 'button', class: 'bmc-btn bmc-fix rd-press', disabled: busy || undefined, 'data-action': 'fix', 'aria-label': `${model.kind === 'local' ? 'Start' : 'Reconnect'} ${model.name}`, onclick: () => fix(model) },
        [mine ? spinner() : null, model.kind === 'local' ? 'Start' : 'Reconnect']);
    const seg = h('div', { class: 'bmc-seg', role: 'radiogroup', 'aria-label': `What ${model.name} is good for` }, GOOD_FOR.map(([value, label]) => h('button', { type: 'button', role: 'radio', class: 'rd-press', 'data-good': value,
      'aria-checked': String(model.good_for === value), disabled: busy || undefined, text: label, onclick: () => model.good_for !== value && change({ op: 'good_for', key: model.key, good_for: value }, `good:${model.key}:${value}`) })));
    const more = h('button', { type: 'button', class: 'bmc-more rd-press', 'aria-label': `More for ${model.name}`, 'aria-haspopup': 'menu', disabled: busy || undefined }, [icon('ellipsis', { size: 16 })]);
    more.addEventListener('click', () => openMenu(more, [
      { label: 'Make default', iconName: 'check', disabled: model.default, onSelect: () => change({ op: 'default', key: model.key }, 'default') },
      { label: 'Remove', iconName: 'x', danger: !model.default, disabled: model.default, onSelect: () => remove(model) },
      ...(model.default ? [{ note: 'Make another the default to remove it.' }] : [])], { align: 'end', className: 'bl-menu bv-menu' }));
    return h('div', { class: `bmc-row bmc-model${model.ok ? '' : ' is-lost'}`, 'data-key': model.key }, [
      h('span', { class: 'bmc-face' }, [markNode(model, 17)]),
      h('span', { class: 'bmc-text' }, [h('span', { class: 'bmc-title' }, [h('span', { text: model.name }), model.default ? h('span', { class: 'bmc-default', text: 'Default' }) : null]),
        h('span', { class: `bmc-detail${model.ok || model.why === 'limit' ? '' : ' is-bad'}`, text: words })]),
      fixer, h('span', { class: 'bmc-tools' }, [seg, more])]);
  }

  let signature = '', kept = null;   // kept: where focus was when a save switched the controls off
  function draw() {
    if (disposed || !view) return;
    const next = JSON.stringify([view, busy, failed, removed?.model.key, ctx.agent().name, ctx.agent().model_effort]);
    if (next === signature) return;
    signature = next;
    const here = node.contains(document.activeElement) ? document.activeElement : null;
    const back = !here ? (document.activeElement === document.body ? kept : null) : [here.closest('[data-key]')?.dataset.key || '', here.dataset.good ? `[data-good="${here.dataset.good}"]` : here.dataset.action ? `[data-action="${here.dataset.action}"]` : here.classList.contains('bmc-more') ? '.bmc-more' : ''];
    kept = busy ? back : null;
    node.hidden = !view.offered;
    if (!view.offered) { node.replaceChildren(); return; }
    const name = ctx.agent().name;
    if (!view.connected) {
      node.replaceChildren(row('Model', `${name} needs one to work. Any one will do.`, h('button', { type: 'button', class: 'bmc-btn is-gold rd-press', 'data-action': 'connect', text: 'Connect a model', onclick: connect }), { 'data-part': 'model' }));
      return;
    }
    const first = view.default;
    const turning = busy === 'on' || busy === 'off';
    const shown = turning ? busy === 'on' : view.on;
    const effort = first?.effort ? first.effort[0].toUpperCase() + first.effort.slice(1) : '';
    const value = h('button', { type: 'button', class: 'bmc-value rd-press', 'data-action': 'default', 'aria-label': `${view.on ? 'Default model' : 'Model'}: ${[first?.name, effort].filter(Boolean).join(' ')}. Change`, onclick: () => ctx.openModel() },
      first ? [markNode(first, 15), h('span', { class: 'bmc-value-name', text: first.name }), effort ? h('span', { class: 'bmc-value-eff', text: effort }) : null] : [h('span', { class: 'bmc-value-name', text: 'Choose model' })]);
    const lost = view.on && view.models.length && !view.usable && view.models.every(m => m.why !== 'limit');
    const detail = failed ? failed : !shown ? `Off. ${name} always uses the model above.` : lost ? `None of these is connected. ${name}’s jobs wait.` : `${name} only uses the models below.`;
    const toggle = h('button', { type: 'button', role: 'switch', class: 'bmc-switch rd-press', 'aria-checked': String(shown), 'aria-label': 'Pick a model for each job', disabled: busy || undefined, 'data-action': 'toggle',
      onclick: () => change({ op: view.on ? 'off' : 'on' }) }, [h('i')]);
    const rows = [row(shown ? 'Default model' : 'Model', '', value, { 'data-part': 'model' }),
      row('Pick a model for each job', detail, [turning ? h('span', { class: 'bmc-saving', role: 'status' }, [spinner(), h('span', { text: 'Saving' })]) : null, toggle], { 'data-part': 'switch' }, failed || (shown && lost) ? 'bad' : '')];
    if (view.on && busy !== 'off') {
      rows.push(...view.models.map(modelRow));
      const adder = h('button', { type: 'button', class: 'bmc-add rd-press', 'data-action': 'add', 'aria-haspopup': 'menu', disabled: busy || view.models.length >= view.max || undefined }, [icon('plus', { size: 14 }), h('span', { text: 'Add a model' })]);
      adder.addEventListener('click', () => add(adder));
      rows.push(h('div', { class: 'bmc-foot' }, [adder, view.models.length === 1 ? h('span', { class: 'bmc-note', text: `Add one more and ${name} can choose.` }) : null,
        removed ? h('span', { class: 'bmc-removed', role: 'status' }, [h('span', { text: `${removed.model.name} removed` }), h('button', { type: 'button', class: 'bmc-add', 'data-action': 'undo', disabled: busy || undefined, text: 'Undo', onclick: undo })]) : null]));
    }
    node.replaceChildren(...rows);
    if (back?.[1]) (back[0] ? node.querySelector(`[data-key="${CSS.escape(back[0])}"] ${back[1]}`) : node.querySelector(back[1]))?.focus({ preventScroll: true });
  }
  return { node, load, offered: () => !!view?.offered, dispose() { disposed = true; ++generation; clearTimeout(removedTimer); } };
}
const clock = at => new Date(at * 1000).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });

// -- The line under a reply -------------------------------------------------------------------------------
// The plain form: Last runs, Activity, reports. Null when the bot does not pick, so nothing shows while the setting is off.
export function modelLine(pick, { size = 13 } = {}) {
  if (!pick?.name) return null;
  loadModelChoiceCss();
  return h('span', { class: 'bmc bmc-line' }, [markNode(pick, size), h('span', { class: 'bmc-line-name', text: pick.name }), h('span', { 'aria-hidden': 'true', text: '·' }), h('span', { class: 'bmc-line-why', text: pick.reason || 'default' })]);
}
const spell = seconds => {
  if (!Number.isFinite(seconds) || seconds < 0) return '';
  const s = Math.round(seconds), m = Math.floor(s / 60), hours = Math.floor(m / 60);
  return hours ? `${hours} h ${m % 60} min` : m ? `${m} min${s % 60 ? ` ${s % 60} s` : ''}` : `${Math.max(1, s)} s`;
};
const cents = usd => (usd > 0 && usd < 0.01 ? 'Under $0.01' : `$${Number(usd).toFixed(2)}`);
const WHY_NOT = { signed_out: 'signed out', limit: 'at its limit', not_running: 'not running', unreachable: 'did not answer', removed: 'removed' };

let openCard = null;
// opts: { agentId, latest(message) -> this is the newest reply, runAgain(key) }
export function modelLineButton(message, opts = {}) {
  const pick = message?.model_pick, line = modelLine(pick);
  if (!line) return null;
  const button = h('button', { type: 'button', class: 'bmc bmc-line-btn rd-press', 'aria-haspopup': 'dialog', 'aria-expanded': 'false', 'aria-label': `Used ${pick.name}: ${pick.reason || 'default'}` }, [...line.childNodes]);
  button.addEventListener('click', () => { if (openCard?.anchor === button) openCard.close(true); else showWhy(button, message, opts); });
  return button;
}
function showWhy(anchor, message, opts) {
  openCard?.close(false);
  const pick = message.model_pick;
  const fact = (label, value) => h('div', { class: 'bmc-fact' }, [h('span', { class: 'bmc-fact-label', text: label }), h('span', { class: 'bmc-fact-value', text: value })]);
  const facts = h('div', { class: 'bmc-facts' });
  const unused = (pick.not_used || []).map(m => m.name + (WHY_NOT[m.why] ? ` (${WHY_NOT[m.why]})` : ''));
  const paint = run => {
    const time = run?.ended_at && run?.started_at ? spell(run.ended_at - run.started_at) : '';
    facts.replaceChildren(...[time ? fact('Time', time) : null, run && run.cost_usd != null ? fact('Cost', cents(run.cost_usd)) : null, unused.length ? fact('Not used', unused.join(', ')) : null].filter(Boolean));
    facts.hidden = !facts.childElementCount;
  };
  paint(null);
  const reason = pick.detail || `${(pick.reason || 'default')[0].toUpperCase()}${(pick.reason || 'default').slice(1)}.`;
  const again = opts.runAgain && opts.latest?.(message) !== false ? h('button', { type: 'button', class: 'bmc-btn rd-press', 'data-action': 'again', 'aria-haspopup': 'menu', text: 'Run again with…' }) : null;
  const card = h('div', { class: 'bmc bmc-why', role: 'dialog', 'aria-label': 'Why this model', tabindex: '-1' }, [
    h('div', { class: 'bmc-why-head' }, [h('div', { class: 'bmc-why-name' }, [markNode(pick, 15), h('span', { text: pick.name })]), h('p', { text: reason })]), facts,
    h('div', { class: 'bmc-why-foot' }, [h('button', { type: 'button', class: 'bmc-btn is-quiet rd-press', 'data-action': 'edit', text: 'Edit list', onclick: () => { close(false); go('botsShell', { agentId: opts.agentId, section: 'access' }); } }), again])]);
  again?.addEventListener('click', async () => {
    again.disabled = true;
    const view = await api(`/api/bots/${enc(opts.agentId)}/models`, { toast: false }).catch(error => { toast(said(error), 'error'); return null; });
    again.disabled = false;
    if (!view || !again.isConnected) return;
    if (!view.on) { toast('This bot no longer picks its model.', 'info'); return; }
    const menu = modelMenu(again, [{ models: view.models.map(m => ({ key: m.key, name: m.name, mark: m.mark, ok: m.ok })) }], { label: 'Run again with', onPick: model => { close(false); opts.runAgain(model.key); } });
    menu.classList.add('is-short');
  });
  const outside = event => { if (!card.contains(event.target) && !anchor.contains(event.target) && !event.target.closest?.('.bots-menu')) close(false); };
  const onKey = event => { if (event.key === 'Escape' && !document.querySelector('.bots-menu:not([data-closing])')) { event.preventDefault(); event.stopPropagation(); close(true); } };
  const place = () => (anchor.isConnected ? fitMenu(card, anchor, { fixed: true, gap: 6, margin: 8, align: 'start' }) : close(false));
  function close(refocus) {
    if (openCard?.card !== card) return;
    openCard = null; card.remove(); anchor.setAttribute('aria-expanded', 'false');
    document.removeEventListener('pointerdown', outside, true); document.removeEventListener('keydown', onKey, true); removeEventListener('resize', place); document.removeEventListener('scroll', onScroll, true);
    if (refocus && anchor.isConnected) anchor.focus({ preventScroll: true });
  }
  const onScroll = event => { if (!card.contains(event.target)) place(); };
  document.body.append(card);
  openCard = { anchor, card, close }; anchor.setAttribute('aria-expanded', 'true'); place(); card.focus({ preventScroll: true });
  document.addEventListener('pointerdown', outside, true); document.addEventListener('keydown', onKey, true); addEventListener('resize', place); document.addEventListener('scroll', onScroll, true);
  if (message.run_id) api(`/api/runs/${enc(message.run_id)}`, { toast: false }).then(run => { if (openCard?.card === card) { paint(run?.run || run); place(); } }).catch(() => {});
}

// -- A job that waits ---------------------------------------------------------------------------------------
// host shows `hold` (services/bot_model_holds.py view) and nothing when it is null. onChanged(hold|null): after an answer.
// In an ordinary chat (chatBot.js) nothing can queue behind it, so the job can always be cancelled (`cancel`) or done
// another way: `more` { label, action, run }.
// wake(): what turns a bot that is off, or archived, back on: { label, run }, or null for someone who may not.
export function mountHold(host, { onChanged, cancel = false, more = null, open = null, wake = null } = {}) {
  let hold = null, face = 'main', busy = '', error = '', choices = null, disposed = false, signature = '', gone = 0;
  const path = tail => `/api/bot-model-holds/${enc(hold.id)}/${tail}`;
  async function act(what, run) {
    if (busy || !hold) return;
    const id = hold.id;
    busy = what; error = ''; draw();
    try {
      const answer = await run();
      if (disposed || hold?.id !== id) return;
      if (what === more?.action || answer && 'cancelled' in answer) { hold = null; onChanged?.(null); } else if (answer && 'hold' in answer) { face = 'main'; take(answer.hold); onChanged?.(answer.hold); }
    } catch (problem) {
      if (disposed) return;
      error = said(problem);
      if (codeOf(problem) === '404') onChanged?.(null);
    } finally { if (!disposed) { busy = ''; draw(); } }
  }
  const retry = () => api(path('retry'), { method: 'POST', body: '{}', toast: false });
  const signIn = entry => act('fix', async () => { await reconnect(entry); return retry(); });
  const connect = () => act('connect', async () => {
    if (!await connectAnother()) return null;
    // The first model connected becomes everyone's default; if the bot's own list is still empty of it, the person adds it here.
    const answer = await retry();
    return answer;
  });
  async function others() {
    if (busy) return;
    busy = 'others'; error = ''; draw();
    try {
      const data = await api(`/api/bots/${enc(hold.bot_id)}/models/addable`, { toast: false });
      choices = data.accounts.flatMap(a => a.models.map(m => ({ ...m, account: a.account }))).filter(m => !m.listed);
      face = 'others';
    } catch (problem) { error = said(problem); }
    if (!disposed) { busy = ''; draw(); host.querySelector('.bmc-other')?.focus({ preventScroll: true }); }
  }
  const button = (label, onclick, { gold = false, quiet = false, action = '', key = '' } = {}) => h('button', { type: 'button', class: `bmc-btn rd-press${gold ? ' is-gold' : ''}${quiet ? ' is-quiet' : ''}`, disabled: busy || undefined, 'data-action': action || undefined, onclick },
    [key && busy === key ? spinner() : null, label]);
  function draw() {
    if (disposed) return;
    const next = JSON.stringify([wake?.()?.label, hold, face, busy, error, choices?.length]);
    if (next === signature) return;
    signature = next;
    if (!hold) { host.replaceChildren(); host.hidden = true; return; }
    loadModelChoiceCss(); host.hidden = false;
    const name = hold.bot_name, first = hold.fix?.[0];
    let mark = icon(['limit', 'spend', 'busy'].includes(hold.reason) ? 'clock' : hold.reason === 'off' ? 'circle-alert' : 'plug', { size: 17 }), title = hold.title, body = hold.body, buttons = [];
    const giveUp = () => button('Cancel the job', () => act('cancel', () => api(path('cancel'), { method: 'POST', body: '{}', toast: false })), { quiet: true, action: 'cancel', key: 'cancel' });
    const another = () => button('Use another model', others, { action: 'another', key: 'others' });
    if (face === 'others') {
      mark = icon('repeat', { size: 17 }); title = `Use a model that is not on ${name}’s list?`; body = 'It is added to the list. You can take it off in Access.';
      const some = (choices || []).slice(0, 4), rest = (choices || []).slice(4);
      if (!some.length) { title = 'No other model is connected'; body = `Connect one and add it to ${name}’s list.`; }
      buttons = [...some.map(model => h('button', { type: 'button', class: 'bmc-btn bmc-other rd-press', disabled: busy || undefined, 'data-key': model.key, title: model.account, onclick: () => use(model) }, [busy === `use:${model.key}` ? spinner() : markNode(model, 14), model.name])),
        rest.length ? h('button', { type: 'button', class: 'bmc-btn bmc-other rd-press', disabled: busy || undefined, 'data-action': 'more', text: 'More', onclick: event => modelMenu(event.currentTarget, group(choices), { label: 'More models', onPick: use }) }) : null,
        some.length ? null : button('Connect a model', connect, { gold: true, action: 'connect', key: 'connect' }),
        button('Back', () => { face = 'main'; draw(); }, { quiet: true, action: 'back' })];
    } else if (hold.state === 'going') { mark = spinner(); }
    else if (hold.state === 'failed') { mark = icon('circle-alert', { size: 17 }); buttons = [button('Try again', () => act('retry', retry), { action: 'retry', key: 'retry' }), another()]; }
    else if (hold.reason === 'none') buttons = [button('Connect a model', connect, { gold: true, action: 'connect', key: 'connect' })];
    else if (['spend', 'busy', 'off'].includes(hold.reason)) {   // no other model would help
      const on = hold.reason === 'off' && wake?.();
      buttons = [on ? button(on.label, () => act('wake', async () => { await on.run(); return retry(); }), { gold: true, action: 'wake', key: 'wake' }) : null, cancel ? null : giveUp()];
    }
    else if (hold.reason === 'limit') buttons = [another(), cancel ? null : giveUp()];
    else buttons = [first && first.why !== 'removed' ? button(first.kind === 'local' ? `Start ${first.name}` : /_cli$/.test(first.kind || '') ? `Sign in to ${first.provider}` : `Reconnect ${first.provider}`, () => signIn(first), { gold: true, action: 'fix', key: 'fix' }) : null, another()];
    if (face !== 'others' && hold.state !== 'going') buttons.push(more ? button(more.label, () => act(more.action, more.run), { action: more.action, key: more.action }) : null, cancel ? giveUp() : null);
    if (open && hold.kind === 'chat' && face !== 'others') buttons.unshift(button('Open chat', open, { action: 'open-chat' }));   // read away from its chat
    host.replaceChildren(h('section', { class: `bmc bmc-hold is-${face === 'others' ? 'waiting' : hold.state}`, role: 'group', 'aria-label': title, 'data-hold': hold.id }, [
      h('span', { class: 'bmc-hold-mark', 'aria-hidden': 'true' }, [mark]),
      h('div', { class: 'bmc-hold-main' }, [h('div', { class: 'bmc-hold-title', role: 'status', text: title }), body ? h('p', { class: 'bmc-hold-body', text: body }) : null,
        error ? h('p', { class: 'bmc-hold-body is-bad', role: 'alert', text: error }) : null, buttons.filter(Boolean).length ? h('div', { class: 'bmc-hold-actions' }, buttons.filter(Boolean)) : null])]));
  }
  const group = list => { const by = new Map(); for (const m of list) by.set(m.account, [...(by.get(m.account) || []), m]); return [...by].map(([account, models]) => ({ account, models: models.map(({ listed, ...m }) => m) })); };
  const use = model => act(`use:${model.key}`, () => api(path('use'), { method: 'POST', body: JSON.stringify({ endpoint_id: model.endpoint_id, ...(model.model ? { model: model.model } : {}) }), toast: false }));
  function take(next) {
    clearTimeout(gone);
    if (hold?.state === 'going' && !next) { hold = null; return; }
    if (next?.id !== hold?.id) { face = 'main'; error = ''; choices = null; }
    hold = next || null;
    // "Starting with …" is said once; the reply itself takes over.
    if (hold?.state === 'going') gone = setTimeout(() => { hold = null; draw(); }, 6000);
  }
  host.hidden = true;
  return {
    update(next) { if (busy || (!next && hold?.state === 'going')) return; take(next); draw(); },
    clear() { clearTimeout(gone); hold = null; draw(); },
    showing: () => !!hold,
    dispose() { disposed = true; clearTimeout(gone); host.replaceChildren(); },
  };
}
