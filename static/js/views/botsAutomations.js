// Bots Automations page (Agents 3.0 Phase 3, unit U3). Spec: phase-3-design.md sections 6, 7 and 8 (U3); OMB F55, F56, 3.8.
// Styled by static/css/bots-automations.css and static/css/bots-automation-calendar.css (scoped to [data-app-mode="bots"]).
//
// One page for every way a bot starts work on its own: routines (on a schedule), webhooks (when another app calls) and
// app events (when something happens in a connected app). View contract: render(container, tabId, options) returns a cleanup
// function. Options: botId (filter to one bot), select (a routine id or a row key to open), mode ('list' | 'calendar').
//
// Data comes from the Phase 3 API (design section 6): GET /api/bot-automations is the unified list; the calendar asks
// GET /api/bot-routines?from&to for its range; the editors and buttons write through /api/bot-routines*,
// /api/triggers, /api/bot-app-triggers, /api/bot-webhooks. The page never works out when anything runs.
// Needs-you rows offer exactly one fix. A new automation is either a plain message to the chosen bot or a manual editor.
import { api, toast, confirmDialog, openPanelDialog } from '../api.js';
import { agentAvatar } from '../agentAvatar.js';
import { loadBotsCss, applyBotsInterface, Segmented, openMenu, withBotColor } from '../botsUi.js';
import { icon } from '../botsIcons.js';
import { visibleBots } from '../botsRail.js';
import { modelLine, mountHold, routineModelRow } from '../botsModelChoice.js';
import { buildItems, filterItems, showBotFilter, needsYouCount, normalizeRoutine, normalizeRun, whenText, whenMid, relative, firstLine, refusalOf,
  RECENT_RUNS, RUN_WORDS, toMs, describeSchedule, checkedAgain } from '../botsAutomationModel.js';
import { mountWebhookDetails, mountAppEventDetails, runFix } from '../botsAutomationEvents.js';
import { mountWarnings, currentReading } from '../botsLimitReset.js';
import { pageHead, faceOf } from '../botsRestPages.js';
import { createComposerBar } from '../chatComposerBar.js';
import { attachBarDictate } from '../barDictate.js';
import { fieldFeatureOn } from '../fieldFeatures.js';
import { accessPausedCard, pausedWord } from '../fieldRunCards.js';

// A routine that could not reach what it needs when it was turned on waits paused (2.4.0 field reports, host feature
// routine_access_check; services/routine_access.py). Only the server sets these, so with the feature off they never are.
const accessPaused = item => item.kind === 'routine' && !!item.raw?.routine?.access_paused && !item.enabled;
const accessCheck = item => item.raw?.routine?.access_check || null;

const SHEET = '/static/css/bots-automations.css';
const CAL_CSS = '/static/css/bots-automation-calendar.css';
const MODE_KEY = 'kairos:bots-automations-view';
const POLL_MS = 10000;

function h(tag, attrs = {}, children = []) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (value === undefined || value === null || value === false) continue;
    if (key === 'text') node.textContent = value;
    else if (key.startsWith('on') && typeof value === 'function') node.addEventListener(key.slice(2), value);
    else node.setAttribute(key, value === true ? '' : value);
  }
  for (const child of [].concat(children)) if (child) node.append(child);
  return node;
}
const go = (tab, options = {}) => document.dispatchEvent(new CustomEvent('jarvis:navigate', { detail: { tab, ...options } }));
const stored = () => { try { return localStorage.getItem(MODE_KEY) || ''; } catch { return ''; } };
const store = value => { try { localStorage.setItem(MODE_KEY, value); } catch { /* a per-device nicety */ } };
const isPhone = () => matchMedia('(max-width: 767px)').matches;
const send = (path, method, body) => api(path, { method, body: body === undefined ? undefined : JSON.stringify(body), toast: false });

export async function render(container, tabId, options = {}) {
  // Scheduled emails is the switch's third section only while host feature email_batches is on (2.4.0 field reports).
  const [, emailsOn] = await Promise.all([Promise.all([loadBotsCss(SHEET), loadBotsCss(CAL_CSS)]), fieldFeatureOn('email_batches')]);
  applyBotsInterface();
  container.classList.add('bots-auto-view');
  const control = new AbortController();
  const state = {
    bots: [], raw: [], items: [], mode: options.mode || stored() || 'list', botId: options.botId || '', selected: options.select || '', version: 0, disposed: false,
    loaded: false, failed: false, composerOpen: false, restore: null, signature: '', details: null, calendar: null, previewCache: new Map(),
  };
  if (!['list', 'calendar', ...(emailsOn ? ['emails'] : [])].includes(state.mode)) state.mode = 'list';
  const botName = id => state.bots.find(b => b.id === id)?.name || '';
  const botById = id => state.bots.find(b => b.id === id);

  // ---- shell
  const title = h('h1', { class: 'bots-auto-title', text: 'Automations' });
  const count = h('span', { class: 'bots-auto-count', 'aria-live': 'polite' });
  const botFilter = h('select', { class: 'bots-auto-filter', 'aria-label': 'Show automations for', hidden: '' });
  const modeSwitch = Segmented({ label: 'View', value: state.mode, options: [{ value: 'list', label: 'List' }, { value: 'calendar', label: 'Calendar' },
    ...(emailsOn ? [{ value: 'emails', label: 'Scheduled emails' }] : [])], onChange: setMode });
  modeSwitch.classList.add('bots-auto-mode');
  const newButton = h('button', { type: 'button', class: 'bots-btn primary bots-auto-new', 'aria-expanded': 'false' }, [icon('plus', { size: 16 }), 'New automation']);
  const head = h('header', { class: 'bots-auto-head' }, [h('div', { class: 'bots-auto-heading' }, [title, count]), h('div', { class: 'bots-auto-tools' }, [botFilter, modeSwitch, newButton])]);
  const limitHost = h('div', { class: 'bots-auto-limit' });
  const composer = h('section', { class: 'bots-auto-composer', 'aria-label': 'New automation', hidden: '' });
  const banner = h('div', { class: 'bots-auto-banner', role: 'status', hidden: '' });
  const main = h('div', { class: 'bots-auto-main' });
  const details = h('aside', { class: 'bots-auto-details', 'aria-label': 'Automation details', hidden: '' });
  const body = h('div', { class: 'bots-auto-body', 'data-mode': state.mode }, [main, details]);
  // 2.4.0 as drawn (bots_redesign; Designs/Bots spec "Sixth set", Automations): the page head, then List / Calendar on the
  // left and the "All bots" filter on the right; the list as a bot's Routines with the bot's face on each line.
  const drawn = document.documentElement?.classList?.contains('bots-v24');
  let page = null;
  const filterChip = h('button', { type: 'button', class: 'bv-chip bv-auto-filter rd-press', 'aria-haspopup': 'menu' });
  if (drawn) {
    page = pageHead('Automations');
    newButton.className = 'bv-btn is-gold rd-press bots-auto-new';
    page.tools.append(newButton);
    filterChip.addEventListener('click', () => openMenu(filterChip, [{ id: '', name: 'All bots' }, ...state.bots].map(b => ({ label: b.name, checked: state.botId === b.id ? true : undefined,
      onSelect: () => { state.botId = b.id; state.signature = ''; state.calendar?.refresh(); load(); } })), { className: 'bl-menu bv-menu' }));
    container.classList.add('bv-rest', 'bv-auto');
    container.replaceChildren(page.node, h('div', { class: 'bv-rest-col' }, [composer, limitHost, banner, h('div', { class: 'bv-auto-bar' }, [modeSwitch, filterChip]), body]));
    details.classList.add('bv-auto-side');
    container.append(details);
  } else container.replaceChildren(h('div', { class: 'bots-auto' }, [head, limitHost, composer, banner, body]));

  // ---- data
  async function load() {
    const at = ++state.version;
    const query = state.botId ? `?bot_id=${encodeURIComponent(state.botId)}` : '';
    try {
      const [bots, data] = await Promise.all([
        api('/api/agents', { toast: false }).then(visibleBots).catch(() => state.bots),
        api(`/api/bot-automations${query}`, { signal: control.signal, toast: false }),
      ]);
      if (state.disposed || at !== state.version) return;
      state.bots = bots;
      state.raw = Array.isArray(data) ? data : data?.items || data?.automations || [];
      state.failed = false;
    } catch (error) {
      if (state.disposed || at !== state.version || error?.name === 'AbortError') return;
      if (!state.loaded) state.failed = true;
    }
    state.loaded = true;
    state.items = buildItems(state.raw, { botName });
    draw();
  }

  const signatureOf = () => JSON.stringify([state.mode, state.botId, state.selected, state.items.map(i => [i.key, i.status, i.enabled, i.sentence, i.timing, i.trouble?.reason, i.routine?.revision, i.routine?.runs.map(r => [r.id, r.status, r.seen])]), state.bots.map(b => [b.id, b.name])]);

  function draw() {
    if (state.disposed) return;
    const shown = filterItems(state.items, state.botId);
    const next = signatureOf();
    drawHead(shown);
    drawFilter();
    if (state.mode === 'list') {
      if (next !== state.signature || !main.querySelector('.bots-auto-list, .bots-auto-empty, .bots-auto-message')) drawList(shown);
    } else if (state.mode === 'emails') drawEmails();
    else if (!state.calendar) drawCalendar();
    state.signature = next;
    drawDetails();
    state.warnings?.refresh();
  }

  function drawHead(shown) {
    const needs = needsYouCount(shown);
    count.textContent = !state.loaded ? '' : shown.length ? `${shown.length} ${shown.length === 1 ? 'automation' : 'automations'}${needs ? `, ${needs} need${needs === 1 ? 's' : ''} you` : ''}` : '';
    modeSwitch.querySelectorAll('button').forEach(b => { const on = b.dataset.value === state.mode; b.setAttribute('aria-checked', on ? 'true' : 'false'); b.tabIndex = on ? 0 : -1; });
    body.dataset.mode = state.mode;
  }

  function drawFilter() {
    if (drawn) {
      const picked = state.bots.find(b => b.id === state.botId);
      filterChip.replaceChildren(h('span', { class: 'bv-auto-faces', 'aria-hidden': 'true' }, (picked ? [picked] : state.bots.slice(0, 3)).map(b => faceOf(b, 16))), picked ? picked.name : 'All bots');
      filterChip.setAttribute('aria-label', `Show automations for ${picked ? picked.name : 'all bots'}`);
      filterChip.hidden = state.bots.length < 2;
      return;
    }
    const show = showBotFilter(state.items.length, state.bots.length) || !!state.botId;
    botFilter.hidden = !show || state.bots.length < 2;
    if (botFilter.hidden) return;
    const options = [{ value: '', label: 'All bots' }, ...state.bots.map(b => ({ value: b.id, label: b.name }))];
    const signature = JSON.stringify(options);
    if (botFilter.dataset.signature !== signature) {
      botFilter.dataset.signature = signature;
      botFilter.replaceChildren(...options.map(o => h('option', { value: o.value, text: o.label })));
    }
    botFilter.value = state.botId;
  }
  botFilter.addEventListener('change', () => { state.botId = botFilter.value; state.signature = ''; state.calendar?.refresh(); load(); });

  // ---- list
  function row(item) {
    if (drawn) return row24(item);
    const bot = botById(item.botId) || { id: item.botId, name: item.botName };
    const selected = state.selected === item.key;
    const sw = h('button', { type: 'button', role: 'switch', class: 'bots-switch', 'aria-checked': item.enabled ? 'true' : 'false', 'aria-label': `${item.name} on` });
    sw.addEventListener('click', event => { event.stopPropagation(); toggle(item, sw); });
    const fix = item.status === 'needs_you' && item.trouble?.fix
      ? h('button', { type: 'button', class: 'bots-btn bots-auto-fix', text: item.trouble.fix.label, 'aria-label': `${item.trouble.fix.label}: ${item.name}`, onclick: event => { event.stopPropagation(); runFix(item, fixContext()); } })
      : null;
    const open = h('button', { type: 'button', class: 'bots-auto-row-main', 'aria-pressed': selected ? 'true' : 'false', onclick: () => select(item.key) }, [
      agentAvatar(bot, 28),
      h('span', { class: 'bots-auto-row-text' }, [
        h('span', { class: 'bots-auto-row-sentence', text: item.sentence }),
        h('span', { class: 'bots-auto-row-timing', text: item.timing }),
      ]),
    ]);
    const paused = accessPaused(item);
    const status = h('span', { class: 'bots-auto-status', 'data-status': item.status, 'data-access-paused': paused ? '' : undefined },
      [h('span', { class: 'bots-auto-dot', 'aria-hidden': 'true' }), paused ? pausedWord(accessCheck(item)) : item.statusWord]);
    const node = h('li', { class: 'bots-auto-row', 'data-key': item.key, 'data-kind': item.kind, 'data-status': item.status, 'data-access-paused': paused ? '' : undefined,
      'aria-current': selected ? 'true' : undefined }, [open, status, fix, sw]);
    return withBotColor(node, bot.color);
  }

  // A drawn line: face, name, "bot · when", the last result's dot and the next time (or Missed, Waiting, Paused), a missed
  // run's "Bring it back" (run it now) and "Mark seen", the switch. A paused one is dimmed; one that could not reach what it needs
  // says so in gold (Designs/Field reports, section 4).
  function row24(item) {
    const bot = botById(item.botId) || { id: item.botId, name: item.botName };
    const selected = state.selected === item.key;
    const r = item.routine;
    const last = r?.lastRun;
    const missed = last && ['missed', 'failed'].includes(last.status) && !last.seen;
    // As drawn: "Every day · 9:00 pm" (a dot for "at", lower-case am and pm).
    const drawnTime = text => String(text).replace(/ at (\d)/, ' · $1').replace(/\b(AM|PM)\b/g, m => m.toLowerCase());
    const when = r ? drawnTime(describeSchedule(r.schedule)) : item.kind === 'app' ? `When something happens in ${item.trigger?.app_name || item.trigger?.app || 'an app'}` : 'When another app calls';
    const noAccess = accessPaused(item);
    const nextWord = noAccess ? pausedWord(accessCheck(item)) : !item.enabled ? 'Paused' : missed ? `Missed ${new Date(last.scheduledAt || last.startedAt || Date.now()).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }).replace(/\s?[AP]M$/i, '')}`
      : item.nextAt ? whenMid(item.nextAt).replace(/^./, c => c.toUpperCase()).replace(' at ', ' ') : r ? '' : 'Waiting';
    const dot = !item.enabled || (!r && !missed) ? '' : missed ? 'is-review' : last && last.status !== 'completed' ? 'is-review' : 'is-working';
    const sw = h('button', { type: 'button', role: 'switch', class: 'bv-switch rd-press', 'aria-checked': item.enabled ? 'true' : 'false', 'aria-label': `${item.name} on` }, [h('i')]);
    sw.addEventListener('click', event => { event.stopPropagation(); toggle(item, sw); });
    const open = h('button', { type: 'button', class: 'bv-rt-open rd-press', 'aria-pressed': selected ? 'true' : 'false', onclick: () => select(item.key) }, [
      faceOf(bot, 26), h('span', { class: 'bv-row-text' }, [h('span', { class: 'bv-row-title', text: item.name }), h('span', { class: 'bv-row-detail', text: `${bot.name || item.botName} · ${when}` })])]);
    const fixes = missed ? [
      h('button', { type: 'button', class: 'bv-btn rd-press', 'data-action': 'bring-back', text: 'Bring it back', onclick: event => { event.stopPropagation(); runNow(item); } }),
      h('button', { type: 'button', class: 'bv-btn rd-press', 'data-action': 'mark-seen', text: 'Mark seen', onclick: event => { event.stopPropagation(); markSeen(last); } })]
      : item.status === 'needs_you' && item.trouble?.fix ? [h('button', { type: 'button', class: 'bv-btn rd-press', text: item.trouble.fix.label, onclick: event => { event.stopPropagation(); runFix(item, fixContext()); } })] : [];
    const right = h('span', { class: 'bv-rt-next' }, [dot ? h('span', { class: `bv-dot ${dot}`, 'aria-hidden': 'true' }) : null, h('span', { text: noAccess ? nextWord : drawnTime(nextWord) })]);
    return h('li', { class: `bv-rt bots-auto-row${item.enabled ? '' : ' is-paused'}${selected ? ' is-selected' : ''}`, 'data-key': item.key, 'data-kind': item.kind, 'data-status': item.status, 'data-access-paused': noAccess ? '' : undefined }, [open, h('span', { class: 'bv-auto-fixes' }, fixes), right, sw]);
  }

  function drawList(shown) {
    if (state.failed) { main.replaceChildren(h('p', { class: 'bots-auto-message', role: 'alert', text: 'Automations could not load. Try opening this page again.' })); return; }
    if (!state.loaded) { main.replaceChildren(h('p', { class: 'bots-auto-message', role: 'status', text: 'Loading…' })); return; }
    const focused = document.activeElement?.closest?.('.bots-auto-row')?.dataset.key;
    const focusedSwitch = document.activeElement?.matches?.('.bots-switch, .bv-switch') && !!focused;
    if (!shown.length) {
      main.replaceChildren(h('div', { class: 'bots-auto-empty' }, [
        h('h2', { text: state.botId ? 'Nothing yet for this bot' : 'No automations yet' }),
        h('p', { text: 'An automation lets a bot work on its own: on a schedule, when an app calls, or when something happens in a connected app.' }),
        h('button', { type: 'button', class: 'bots-btn primary', text: 'New automation', onclick: () => toggleComposer(true) }),
      ]));
      return;
    }
    main.replaceChildren(h('ul', { class: 'bots-auto-list', role: 'list', 'aria-label': 'Automations' }, shown.map(row)));
    if (focused) {
      const target = main.querySelector(`.bots-auto-row[data-key="${CSS.escape(focused)}"]`);
      (focusedSwitch ? target?.querySelector('.bots-switch, .bv-switch') : target?.querySelector('.bots-auto-row-main, .bv-rt-open'))?.focus({ preventScroll: true });
    }
  }

  async function allowKey(item) {
    try { await send(`/api/tasks/${encodeURIComponent(item.id)}/allow-key`, 'POST'); }
    catch (error) { toast(refusalOf(error).message, 'error'); }
    state.signature = '';
    await refreshAll();
  }

  async function toggle(item, sw) {
    const next = sw.getAttribute('aria-checked') !== 'true';
    sw.setAttribute('aria-checked', next ? 'true' : 'false');
    try {
      if (item.kind === 'routine') {
        const saved = await send(`/api/bot-routines/${encodeURIComponent(item.id)}`, 'PATCH', { enabled: next, expected_revision: String(item.routine.revision) });
        // Turned on but it cannot reach what it needs: it stays off (the switch springs back) and its sheet opens on why.
        if (next && saved?.access_paused) { sw.setAttribute('aria-checked', 'false'); state.selected = item.key; state.signature = ''; }
      }
      else if (item.kind === 'webhook') await send(`/api/triggers/${encodeURIComponent(item.id)}`, 'PATCH', { enabled: next });
      else await send(`/api/bot-app-triggers/${encodeURIComponent(item.id)}`, 'PATCH', { enabled: next });
    } catch (error) {
      sw.setAttribute('aria-checked', next ? 'false' : 'true');
      toast(refusalOf(error).status === 409 ? 'That changed somewhere else. Reloaded.' : refusalOf(error).message, 'error');
    }
    await refreshAll();
  }

  // ---- selection and the details panel
  function select(key) {
    state.selected = key;
    state.signature = '';
    state.details = null;
    draw();
    state.calendar?.selectionChanged();
    if (isPhone()) details.querySelector('.bots-auto-details-back')?.focus();
  }
  const selectedItem = () => state.items.find(i => i.key === state.selected) || null;

  function drawDetails() {
    const item = selectedItem();
    if (!item) {
      details.hidden = true; details.dataset.open = 'false';
      if (state.details) { state.details.dispose?.(); state.details = null; }
      return;
    }
    const signature = JSON.stringify([item.key, item.status, item.enabled, accessCheck(item)?.checked_at, item.sentence, item.timing, item.trouble?.reason, item.routine?.revision, item.routine?.runs.map(r => [r.id, r.status, r.seen]), item.trigger?.revision]);
    if (state.details?.signature === signature) return;
    const hadFocus = details.contains(document.activeElement) ? document.activeElement.dataset.action : '';
    state.details?.dispose?.();
    details.hidden = false; details.dataset.open = 'true';
    state.details = buildDetails(item);
    state.details.signature = signature;
    if (hadFocus) details.querySelector(`[data-action="${hadFocus}"]`)?.focus({ preventScroll: true });
  }

  function buildDetails(item) {
    const bot = botById(item.botId) || { id: item.botId, name: item.botName };
    const children = [], disposers = [];
    const close = h('button', { type: 'button', class: 'bots-icon-btn bots-auto-details-back', 'aria-label': 'Close details', onclick: () => { state.selected = ''; state.signature = ''; draw(); state.calendar?.selectionChanged(); } }, [icon(isPhone() ? 'arrow-left' : 'x', { size: 18 })]);
    const mark = h('span', { class: 'bots-auto-status', 'data-status': item.status }, [h('span', { class: 'bots-auto-dot', 'aria-hidden': 'true' }), item.statusWord]);
    children.push(h('div', { class: 'bots-auto-details-head' }, [close, agentAvatar(bot, 32), h('div', { class: 'bots-auto-details-title' }, [h('h2', { text: item.name }), h('p', { text: bot.name })]), mark]));
    if (accessPaused(item)) children.push(accessPausedCard(accessCheck(item), { onFix: problem => problem.fix_kind === 'key' ? allowKey(item) : import('./settings.js').then(m => m.openSettingsWindow('connections')) }));
    if (item.trouble) {
      children.push(h('div', { class: 'bots-auto-trouble', role: 'status' }, [
        h('span', { text: item.trouble.reason }),
        item.trouble.fix ? h('button', { type: 'button', class: 'bots-btn', 'data-action': 'fix', text: item.trouble.fix.label, onclick: () => runFix(item, fixContext()) }) : null,
      ]));
    }
    children.push(h('p', { class: 'bots-auto-details-sentence', text: item.sentence }));
    const live = h('p', { class: 'bots-auto-details-live', 'aria-live': 'polite', text: item.timing });
    children.push(live);
    const slot = h('div', { class: 'bots-auto-details-slot' });
    if (item.kind === 'webhook') disposers.push(mountWebhookDetails(slot, item, { refresh: refreshAll, signal: control.signal }));
    if (item.kind === 'app') disposers.push(mountAppEventDetails(slot, item, { refresh: refreshAll, signal: control.signal }));
    const prompt = item.routine?.prompt || item.trigger?.prompt_template || item.trigger?.instructions || '';
    if (prompt) children.push(h('section', { class: 'bots-auto-block' }, [h('h3', { class: 'bots-caps', text: 'Instructions' }), h('p', { class: 'bots-auto-instructions', text: prompt })]));
    if (item.routine?.modelHold) {   // a run waits for one of the bot's models
      const waiting = h('div', { class: 'bmc-hold-slot' }), card = mountHold(waiting, { onChanged: refreshAll });
      card.update(item.routine.modelHold); disposers.push(card); children.push(waiting);
    }
    if (item.routine?.models) children.push(routineModelRow({ models: item.routine.models, model: item.routine.model, botName: bot.name, onPick: async key => {
      try { await send(`/api/bot-routines/${encodeURIComponent(item.id)}`, 'PATCH', { model: key, expected_revision: String(item.routine.revision) }); }
      catch (error) { toast(refusalOf(error).message, 'error'); refreshAll(); return false; }
      refreshAll();
      return true;
    } }));
    if (item.routine) {
      const next = h('ul', { class: 'bots-auto-next', 'aria-label': 'Next times' });
      children.push(h('section', { class: 'bots-auto-block' }, [h('h3', { class: 'bots-caps', text: 'Next times' }), next]));
      loadNext(item, next);
      children.push(runsBlock(item));
    }
    children.push(slot);
    children.push(h('div', { class: 'bots-auto-actions' }, buttonsFor(item)));
    const node = h('div', { class: 'bots-auto-details-body' }, children);
    details.replaceChildren(node);
    return { dispose() { disposers.forEach(d => d?.dispose?.()); } };
  }

  async function loadNext(item, list) {
    const r = item.routine;
    const key = `${r.id}:${r.revision}:${r.nextRunAt}`;
    let times = state.previewCache.get(key);
    if (!times) {
      try {
        const result = await send('/api/bot-routines/preview', 'POST', { schedule: r.schedule });
        times = (result.next || result.next_runs || []).map(toMs).filter(v => v !== null).slice(0, 3);
        state.previewCache.set(key, times);
      } catch { times = r.nextRunAt ? [r.nextRunAt] : []; }
    }
    if (state.disposed || !list.isConnected) return;
    list.replaceChildren(...(times.length ? times.map(ms => h('li', { text: whenText(ms) })) : [h('li', { class: 'bots-auto-none', text: r.enabled ? 'Nothing is scheduled.' : 'Paused.' })]));
  }

  function runsBlock(item) {
    const runs = item.routine.runs.slice(0, RECENT_RUNS);
    const list = h('ul', { class: 'bots-auto-runs', 'aria-label': 'Recent runs' });
    if (!runs.length) list.append(h('li', { class: 'bots-auto-none', text: 'No runs yet.' }));
    for (const run of runs) {
      const open = h('button', { type: 'button', class: 'bots-auto-run-open', 'data-run-id': run.id, 'data-status': run.status, disabled: !run.threadId || undefined,
        'aria-label': `${RUN_WORDS[run.status] || run.status}, ${relative(run.startedAt ?? run.scheduledAt)}. Open the conversation.`,
        onclick: () => openThread(item.botId, run.threadId) }, [
        h('span', { class: 'bots-auto-run-word', text: RUN_WORDS[run.status] || run.status }),
        h('span', { class: 'bots-auto-run-when', text: relative(run.startedAt ?? run.scheduledAt) }),
        modelLine(run.modelPick),
        run.summary || run.error ? h('span', { class: 'bots-auto-run-summary', text: firstLine(run.error || run.summary, 140) }) : null,
      ]);
      const actions = [];
      if (['running', 'waiting', 'queued'].includes(run.status)) actions.push(h('button', { type: 'button', class: 'bots-btn', text: run.status === 'waiting' ? 'Review' : 'Cancel run', 'data-action': `run-${run.id}`,
        onclick: () => run.status === 'waiting' ? openThread(item.botId, run.threadId) : cancelRun(run) }));
      else if (run.attention) actions.push(h('button', { type: 'button', class: 'bots-btn', text: 'Mark seen', 'data-action': `seen-${run.id}`, onclick: () => markSeen(run) }));
      list.append(h('li', { class: 'bots-auto-run', 'data-status': run.status }, [open, ...actions]));
    }
    return h('section', { class: 'bots-auto-block' }, [h('h3', { class: 'bots-caps', text: 'Recent runs' }), list]);
  }

  function buttonsFor(item) {
    const out = [];
    out.push(h('button', { type: 'button', class: 'bots-btn primary', 'data-action': 'run', onclick: () => runNow(item) }, [icon('zap', { size: 16 }), 'Run now']));
    out.push(h('button', { type: 'button', class: 'bots-btn', 'data-action': 'pause', text: item.enabled ? 'Pause' : 'Resume', onclick: () => setEnabled(item, !item.enabled) }));
    if (accessPaused(item)) out.push(h('button', { type: 'button', class: 'bots-btn', 'data-action': 'check-again', text: 'Check again', onclick: () => checkAgain(item) }));
    out.push(h('button', { type: 'button', class: 'bots-btn', 'data-action': 'edit', onclick: () => edit(item) }, [icon('pencil', { size: 16 }), 'Edit']));
    out.push(h('button', { type: 'button', class: 'bots-btn danger', 'data-action': 'delete', onclick: () => remove(item) }, [icon('trash-2', { size: 16 }), 'Delete']));
    return out;
  }

  // ---- actions
  async function refreshAll() { await load(); state.calendar?.refresh(); }

  async function checkAgain(item) {
    try {
      const result = await send(`/api/tasks/${encodeURIComponent(item.id)}/access-check`, 'POST');
      toast(...checkedAgain(item.name, result));
    } catch (error) { toast(refusalOf(error).message, 'error'); }
    state.signature = '';
    await refreshAll();
  }

  function fixContext() { return { openThread, go, edit, refresh: refreshAll }; }

  function openThread(botId, threadId) {
    if (!threadId) { toast('That run has no conversation to open.', 'error'); return; }
    go('botsShell', { agentId: botId, sessionId: threadId });
  }

  async function runNow(item) {
    try {
      if (item.kind === 'routine') await send(`/api/bot-routines/${encodeURIComponent(item.id)}/run`, 'POST', { request_id: crypto.randomUUID() });
      else if (item.kind === 'webhook') await send(`/api/bot-webhooks/${encodeURIComponent(item.id)}/test`, 'POST');
      else await send(`/api/bot-app-triggers/${encodeURIComponent(item.id)}/test`, 'POST');
      toast('Started', 'success');
    } catch (error) { toast(refusalOf(error).message, 'error'); }
    await refreshAll();
  }

  async function setEnabled(item, enabled) {
    try {
      if (item.kind === 'routine') await send(`/api/bot-routines/${encodeURIComponent(item.id)}`, 'PATCH', { enabled, expected_revision: String(item.routine.revision) });
      else if (item.kind === 'webhook') await send(`/api/triggers/${encodeURIComponent(item.id)}`, 'PATCH', { enabled });
      else await send(`/api/bot-app-triggers/${encodeURIComponent(item.id)}`, 'PATCH', { enabled });
    } catch (error) { toast(refusalOf(error).status === 409 ? 'That changed somewhere else. Reloaded.' : refusalOf(error).message, 'error'); }
    await refreshAll();
  }

  async function edit(item, opener = document.activeElement) {
    const editor = await import('../botsAutomationEditor.js');
    const onSaved = () => refreshAll();
    if (item.kind === 'routine') editor.openRoutineEditor({ id: item.id, agentId: item.botId, routine: item.routine, onSaved, opener });
    else if (item.kind === 'webhook') editor.openTriggerEditor({ id: item.id, agentId: item.botId, onSaved, opener });
    else editor.openAppEventEditor({ id: item.id, agentId: item.botId, onSaved, opener });
  }

  async function remove(item) {
    const noun = item.kind === 'routine' ? 'routine' : item.kind === 'webhook' ? 'webhook' : 'app automation';
    const opener = document.activeElement;
    if (!await confirmDialog({ title: `Delete this ${noun}?`, message: `"${item.name}" will stop. You can bring it back for a little while.`, confirmLabel: 'Delete' })) { opener?.focus?.(); return; }
    try {
      const path = item.kind === 'routine' ? `/api/bot-routines/${encodeURIComponent(item.id)}`
        : item.kind === 'webhook' ? `/api/triggers/${encodeURIComponent(item.id)}` : `/api/bot-app-triggers/${encodeURIComponent(item.id)}`;
      const result = await send(path, 'DELETE', item.kind === 'routine' ? { expected_revision: String(item.routine.revision) } : undefined);
      state.selected = '';
      showRestore({ item, receiptId: result?.receipt_id || '' });
    } catch (error) { toast(refusalOf(error).message, 'error'); }
    await refreshAll();
  }

  function showRestore({ item, receiptId }) {
    state.restore = { item, receiptId };
    clearTimeout(state.restoreTimer);
    banner.hidden = false;
    banner.replaceChildren(h('span', { text: `Deleted "${item.name}".` }), h('button', { type: 'button', class: 'bots-btn', text: 'Bring it back', 'data-action': 'restore', onclick: restore }));
    state.restoreTimer = setTimeout(hideRestore, 30000);
  }
  function hideRestore() { state.restore = null; banner.hidden = true; banner.replaceChildren(); }
  async function restore() {
    const { item, receiptId } = state.restore || {};
    if (!item) return;
    try {
      if (item.kind === 'routine' && receiptId) await send(`/api/bot-automation-changes/${encodeURIComponent(receiptId)}/undo`, 'POST');
      else if (item.kind === 'routine') await send(`/api/bot-routines/${encodeURIComponent(item.id)}/restore`, 'POST');
      else if (item.kind === 'app') await send(`/api/bot-app-triggers/${encodeURIComponent(item.id)}/restore`, 'POST');
      else if (item.kind === 'webhook') await send(`/api/bot-webhooks/${encodeURIComponent(item.id)}/restore`, 'POST');
      else throw new Error('There is nothing to bring back.');
      toast('Brought back', 'success');
      hideRestore();
    } catch (error) { toast(refusalOf(error).message || 'That could not be brought back.', 'error'); }
    await refreshAll();
  }

  async function cancelRun(run) {
    try { await send(`/api/bot-routine-runs/${encodeURIComponent(run.id)}/cancel`, 'POST'); toast('Cancelled', 'success'); }
    catch (error) { toast(refusalOf(error).message, 'error'); }
    await refreshAll();
  }
  async function markSeen(run) {
    try { await send(`/api/bot-routine-runs/${encodeURIComponent(run.id)}/seen`, 'POST'); } catch (error) { toast(refusalOf(error).message, 'error'); }
    await refreshAll();
  }

  // ---- new automation
  function toggleComposer(open) {
    state.composerOpen = open ?? !state.composerOpen;
    newButton.setAttribute('aria-expanded', state.composerOpen ? 'true' : 'false');
    composer.hidden = !state.composerOpen;
    if (!state.composerOpen) { state.stopDictate?.(); return; }   // its Stop button is folded away with it
    if (!composer.childElementCount) buildComposer();
    (composer.querySelector('#bv-auto-say') || composer.querySelector('textarea'))?.focus();
  }
  newButton.addEventListener('click', () => toggleComposer());

  function buildComposer() {
    const text = h('textarea', { rows: '3', class: 'bots-auto-say', 'aria-label': 'Say what should happen', placeholder: 'Say what should happen, like "Every weekday at 9, summarize my inbox".' });
    const who = h('select', { class: 'bots-auto-who', 'aria-label': 'Which bot' }, state.bots.map(b => h('option', { value: b.id, text: b.name })));
    if (state.botId && state.bots.some(b => b.id === state.botId)) who.value = state.botId;
    const problem = h('p', { class: 'bots-ed-error', role: 'alert', hidden: '' });
    const sendButton = h('button', { type: 'button', class: 'bots-btn primary', 'data-action': 'say' }, [icon('send', { size: 16 }), 'Send']);
    const manual = h('button', { type: 'button', class: 'bots-btn bots-auto-manual', text: 'Set it up yourself', 'aria-haspopup': 'menu' });
    async function say() {
      const message = text.value.trim();
      if (!message) { problem.hidden = false; problem.textContent = 'Say what should happen first.'; text.setAttribute('aria-invalid', 'true'); text.focus(); return; }
      text.removeAttribute('aria-invalid'); problem.hidden = true; sendButton.disabled = true;
      try {
        const data = await api(`/api/agents/${encodeURIComponent(who.value)}/threads`, { toast: false });
        // A bot that has never been talked to has no conversation yet: start its first one.
        const sessionId = data?.main_id || data?.threads?.[0]?.id
          || (await send(`/api/agents/${encodeURIComponent(who.value)}/threads`, 'POST', {}))?.id;
        if (!sessionId) throw new Error('That bot has no conversation to message.');
        const { startTurn } = await import('../chatStream.js');
        startTurn(sessionId, 'Chat', message, []);
        go('botsShell', { agentId: who.value, sessionId });
      } catch (error) { problem.hidden = false; problem.textContent = refusalOf(error).message; sendButton.disabled = false; }
    }
    sendButton.addEventListener('click', say);
    text.addEventListener('keydown', event => { if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) { event.preventDefault(); say(); } });
    manual.addEventListener('click', () => openMenu(manual, [
      { label: 'On a schedule', iconName: 'calendar-clock', onSelect: () => newManual('routine') },
      { label: 'When something happens in an app', iconName: 'plug', onSelect: () => newManual('app') },
      { label: 'When another app calls', iconName: 'zap', onSelect: () => newManual('webhook') },
    ]));
    if (drawn) {
      const bar = createComposerBar({ placeholder: 'Say what should happen, like "Every weekday at 9, summarize my inbox".', label: 'Say what should happen' });
      bar.input.id = 'bv-auto-say';
      bar.input.addEventListener('keydown', event => { if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); text.value = bar.input.value; say(); } });
      bar.send.addEventListener('click', () => { text.value = bar.input.value; say(); });
      const whoChip = h('button', { type: 'button', class: 'bv-chip bv-auto-who rd-press', 'aria-haspopup': 'menu' });
      const paintWho = () => { const b = state.bots.find(x => x.id === who.value); whoChip.replaceChildren(...(b ? [faceOf(b, 16), b.name] : ['Pick a bot'])); whoChip.setAttribute('aria-label', `Which bot: ${b?.name || 'none'}`); };
      whoChip.addEventListener('click', () => openMenu(whoChip, state.bots.map(b => ({ label: b.name, checked: who.value === b.id ? true : undefined, onSelect: () => { who.value = b.id; paintWho(); } })), { className: 'bl-menu bv-menu' }));
      paintWho();
      bar.plusWrap.replaceChildren(whoChip);
      state.stopDictate = attachBarDictate(bar.mic, bar.input);
      manual.className = 'bv-quiet-link rd-press bots-auto-manual';
      composer.replaceChildren(h('div', { class: 'bv-make-barhost' }, [bar.bar]), h('div', { class: 'bv-auto-manual' }, [manual]), problem);
      return;
    }
    composer.replaceChildren(text, h('div', { class: 'bots-auto-composer-row' }, [who, manual, sendButton]), problem);
  }

  async function newManual(kind, prefill = null) {
    const editor = await import('../botsAutomationEditor.js');
    const onSaved = ({ id, kind: saved }) => { state.selected = `${saved}:${id}`; state.signature = ''; toggleComposer(false); refreshAll(); };
    const agentId = state.botId || state.bots[0]?.id || '';
    const opener = newButton;
    if (kind === 'routine') editor.openRoutineEditor({ agentId, onSaved, prefill, opener });
    else if (kind === 'app') editor.openAppEventEditor({ agentId, onSaved, opener });
    else editor.openTriggerEditor({ agentId, onSaved, opener });
  }

  // ---- calendar
  function setMode(value) {
    state.mode = value; store(value); state.signature = '';
    if (value !== 'calendar') { state.calendar?.dispose(); state.calendar = null; }
    if (value !== 'emails') { state.emails?.dispose?.(); state.emails = null; }
    if (value !== 'calendar') main.replaceChildren();
    draw();
  }

  async function fetchRange(from, to, botId) {
    const query = `start=${from / 1000}&end=${to / 1000}${botId ? `&bot_id=${encodeURIComponent(botId)}` : ''}`;
    const data = await api(`/api/bot-routines?${query}`, { signal: control.signal, toast: false });
    const list = (Array.isArray(data) ? data : data?.routines || []).map(normalizeRoutine).filter(Boolean);
    const runs = [...(data?.runs || []).map(normalizeRun), ...list.flatMap(r => r.runs.map(run => ({ ...run, routineId: run.routineId || r.id })))].filter(Boolean);
    const seen = new Set();
    const unique = runs.filter(run => { const key = run.id || `${run.routineId}:${run.startedAt}`; if (seen.has(key)) return false; seen.add(key); return true; });
    return { routines: list, occurrences: Array.isArray(data?.occurrences) ? data.occurrences : (data?.routines || []).flatMap(r => (r.occurrences || []).map(o => ({ ...(typeof o === 'string' ? { at: o } : o), routine_id: r.id }))), runs: unique };
  }

  async function patchRoutine(routine, patch) {
    try { await send(`/api/bot-routines/${encodeURIComponent(routine.id)}`, 'PATCH', { ...patch, expected_revision: String(routine.revision) }); }
    catch (error) { toast(refusalOf(error).status === 409 ? 'That changed somewhere else. Reloaded.' : refusalOf(error).message, 'error'); throw error; }
    await load();
  }
  async function deferRoutine(routine, until) {
    try { await send(`/api/bot-routines/${encodeURIComponent(routine.id)}/defer`, 'POST', { until, expected_revision: String(routine.revision) }); }
    catch (error) { toast(refusalOf(error).message, 'error'); throw error; }
    await load();
  }

  // A small dialog with named choices; resolves to the chosen value or null.
  function choose({ title: heading, message, choices, opener }) {
    return new Promise(resolve => {
      let settled = false;
      const done = value => { if (settled) return; settled = true; dialog.close(); resolve(value); };
      const buttons = choices.map(c => h('button', { type: 'button', class: `bots-btn${c.primary ? ' primary' : ''}`, 'data-choice': c.value, disabled: c.disabled || undefined, text: c.label, onclick: () => done(c.value) }));
      const cancel = h('button', { type: 'button', class: 'bots-btn', 'data-choice': 'cancel', text: 'Cancel', onclick: () => done(null) });
      const dialog = openPanelDialog({ title: heading, body: h('p', { class: 'bots-ed-hint', text: message }), footer: h('div', { class: 'bots-dialog-footer bots-choose' }, [cancel, ...buttons]),
        className: 'bots-auto-dialog bots-choose-dialog', opener, initialFocus: buttons.find(b => !b.disabled), onClose: () => { if (!settled) { settled = true; resolve(null); } } });
    });
  }

  const confirmScope = (routine, { next }) => choose({ title: 'Move every time it repeats?', message: `"${routine.name}" repeats. Move all of its runs, or only the next one.`,
    choices: [{ value: 'all', label: 'Every time', primary: true }, { value: 'next', label: 'Only the next time', disabled: !next }], opener: document.activeElement });

  async function resetChoice(routine, marker, opener) {
    const reading = currentReading().endpoints.find(e => e.endpoint_id === marker.endpoint_id);
    const name = reading?.name || 'your AI';
    const pick = await choose({ title: 'Run after the reset?', message: `${name} resets ${whenMid(marker.at)}.`, opener,
      choices: [{ value: 'move', label: 'Move the next run to after it', primary: true }, { value: 'once', label: 'Run once after the next reset' }, { value: 'every', label: 'Run after every reset' }] });
    if (!pick) return;
    try {
      if (pick === 'move') await send('/api/bot-limit-resets/after-reset', 'POST', { routine_id: routine.id });
      else await send(`/api/bot-routines/${encodeURIComponent(routine.id)}`, 'PATCH', { schedule: { kind: 'limit_reset', endpoint_id: marker.endpoint_id, repeat: pick === 'every' ? 'every_reset' : 'once' }, expected_revision: String(routine.revision) });
      toast('Updated', 'success');
    } catch (error) { toast(refusalOf(error).message, 'error'); }
    await refreshAll();
  }

  // Bots > Automations > Scheduled emails (botsScheduledEmails.js; Designs/Field reports/spec.md, section 5).
  async function drawEmails() {
    if (state.emails) return;
    const host = h('div', { class: 'bots-auto-emails' });
    state.emails = { dispose() {} };
    main.replaceChildren(host);
    const { mountScheduledEmails } = await import('../botsScheduledEmails.js');
    if (state.disposed || state.mode !== 'emails' || !host.isConnected) return;
    const mounted = await mountScheduledEmails(host, { bots: () => state.bots });
    if (state.disposed || state.mode !== 'emails' || !host.isConnected) { mounted.dispose(); return; }
    state.emails = mounted;
  }

  async function drawCalendar() {
    const { mountCalendar } = await import('../botsAutomationCalendar.js');
    if (state.disposed || state.mode !== 'calendar' || state.calendar) return;
    const host = h('div', { class: 'bots-auto-calendar' });
    main.replaceChildren(host);
    state.calendar = mountCalendar(host, {
      bots: () => state.bots, botId: () => state.botId, fetchRange,
      limitResets: () => currentReading().endpoints.filter(e => e.resets_at),
      selectedKey: () => state.calendarKey || '',
      onSelect: event => { state.calendarKey = event.key; select(`routine:${event.routineId}`); },
      onEmptySlot: ({ date, time }) => newManual('routine', { date, time, repeat: 'once' }),
      patchRoutine, deferRoutine, confirmScope, resetChoice, say: message => toast(message, 'error'),
      openEditor: routine => edit({ kind: 'routine', id: routine.id, botId: routine.botId, routine }),
      avatar: (bot, size, pose) => agentAvatar(bot, size, pose), signal: control.signal,
    });
  }

  // ---- go
  const timer = setInterval(() => { if (!document.hidden && !document.querySelector('.bots-auto-dialog')) refreshAll(); }, POLL_MS);
  const onChanged = () => refreshAll();
  document.addEventListener('kairos:bots-automation-changed', onChanged);
  document.addEventListener('jarvis:agents-changed', onChanged);
  const warnings = state.warnings = await mountWarnings(limitHost, { routines: () => state.items.filter(i => i.routine).map(i => i.routine), onChanged: refreshAll, signal: control.signal });
  await load();
  if (options.select && !state.items.some(i => i.key === options.select)) {
    const byId = state.items.find(i => i.id === options.select);
    state.selected = byId ? byId.key : '';
    draw();
  }

  return () => {
    state.disposed = true; ++state.version; clearInterval(timer); clearTimeout(state.restoreTimer);
    state.stopDictate?.(); control.abort();
    document.removeEventListener('kairos:bots-automation-changed', onChanged);
    document.removeEventListener('jarvis:agents-changed', onChanged);
    state.calendar?.dispose(); state.emails?.dispose?.(); state.details?.dispose?.(); warnings?.dispose?.(); page?.dispose();
  };
}

