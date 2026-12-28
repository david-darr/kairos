// The usage ring under the prompt (chat workspace unit U1, 2026-12-03): a small two-ring meter for the model this chat
// runs on, drawn like Home's Model usage card (outer ring weekly, inner ring 5-hour), with "5h 34% · Week 61%" beside
// it. It opens a popover listing every model group as Home does, and a Chat details button (the existing usage
// meter). A model with no quota shows what Kairos recorded through it, never a made-up percent; in a chat on one (API,
// local) the button is the context meter instead, the usage board's own way to Chat details (meterFor; F104).
// Pure helpers first (tested by scripts/test_chat_usage_ring.cjs), then the control. It reads /api/models/quotas once
// when it mounts, when the chat's model changes and when a reply ends; it never polls.
import { el, api } from './api.js';
import { groupKey, pctText } from './quotaReadings.js';
import { usageRows, ringDash } from './homeCardsModel.js';

export const MODEL_EVENT = 'kairos:chat-model';        // detail: { endpointId } (the chat's model, or null)
export const REPLY_EVENT = 'kairos:chat-reply-ended';  // a reply finished: the readings moved
export const CONTEXT_EVENT = 'kairos:chat-context';    // detail: { reading } (contextReading's answer for this chat, or null)

// How full this chat's context is, as one line of the popover (the old Context pill's job, 2026-12-04). `state` is
// /api/sessions/<id>/context; `hasRuns` says the chat has recorded usage even when no context reading exists. A number is
// only shown when the server measured one, and a percent only when the window is known. Null shows nothing.
export function tokensText(n) {
  if (!Number.isFinite(n)) return '';
  if (n >= 1000000) return `${(n / 1000000).toFixed(n >= 10000000 ? 0 : 1)}M`;
  if (n >= 1000) return `${(n / 1000).toFixed(n >= 100000 ? 0 : 1)}k`;
  return String(n);
}
export function contextReading(state, hasRuns = false) {
  if (!state || !state.available || !Number.isFinite(state.used_tokens)) {
    return hasRuns ? { value: 'n/a', detail: 'Not reported for this chat', percent: null, level: null,
      title: 'Context unavailable. Open Chat details for recorded usage.' } : null;
  }
  const used = state.used_tokens;
  const capacity = Number.isFinite(state.capacity_tokens) ? state.capacity_tokens : null;
  const percent = Number.isFinite(state.percent) ? state.percent : null;
  let reading;
  if (percent !== null && capacity) {
    const basis = state.estimated_capacity ? 'estimated capacity' : 'reported by the provider';
    reading = { value: `${percent}%`, detail: `${used.toLocaleString()} of ${capacity.toLocaleString()} tokens`, percent: Math.min(percent, 100),
      level: percent >= 90 ? 'high' : percent >= 70 ? 'warn' : 'ok', title: `Context: ${used.toLocaleString()} of ${capacity.toLocaleString()} tokens (${basis}).` };
    if (state.estimated_occupancy) reading.title += ' Context use estimated by the provider after compaction.';
  } else {
    reading = { value: tokensText(used), detail: 'tokens, window not published', percent: null, level: null,
      title: `Context: ${used.toLocaleString()} tokens. No context capacity is published for this model.` };
  }
  if (Number.isFinite(state.updated_at)) reading.title += `
Measured ${new Date(state.updated_at * 1000).toLocaleString()}.`;
  return reading;
}

// The model group a chat's endpoint belongs to: Claude, Codex and Antigravity endpoints on one account share its quota
// (a second sign-in is its own group, 'claude:<sign_in>'), every other model is its own group (quotaReadings.groupKey).
export function groupIdFor(models = [], endpointId) {
  const endpoint = models.find(model => model.id === endpointId);
  if (!endpoint) return null;
  return groupKey(endpoint);
}

// Every group's row (Home's card caps its list at five; the popover lists them all) and the chat's own row, or null.
export function rowsFor(models = [], endpointId, now = Date.now(), locale) {
  const rows = usageRows(models, now, locale, Infinity);
  const id = groupIdFor(models, endpointId);
  return { rows, here: rows.find(row => row.id === id) || null };
}

// The words beside the ring: "5h 34% · Week 61%", or what the model has instead (its recorded tokens, a sign-in note).
export function ringLabel(row) {
  if (!row) return '';
  const parts = [];
  if (row.hour !== null && row.hour !== undefined) parts.push(`5h ${pctText(row.hour)}%`);
  if (row.week !== null && row.week !== undefined) parts.push(`Week ${pctText(row.week)}%`);
  if (parts.length) return parts.join(' · ');
  return row.lines[0]?.text || '';
}
// Whether the label is a measured percent (and so the ring has something to fill).
export const hasQuota = row => !!row && (row.hour !== null && row.hour !== undefined || row.week !== null && row.week !== undefined);

// What the button is, for the chat's model group and its context reading:
//   'limits'  the two rings of a plan;
//   'context' one ring, how full this chat is: a model with no plan limit whose context window is known;
//   'word'    the quiet word Context: something was recorded but no window is known, and an empty ring would say "0%";
//   'none'    nothing to show (a new chat; Studio and the bots, which have no Chat details). The prompt bar hides it.
export function meterFor(row, context, inChat = true) {
  if (hasQuota(row)) return { kind: 'limits', name: `Model usage. ${row.aria}`, title: `${row.name}: 5-hour and weekly usage` };
  const plain = { kind: 'none', name: `Model usage. ${row.aria}`, title: `${row.name}: ${ringLabel(row)}` };
  if (!inChat || !context) return plain;
  const ring = Number.isFinite(context.percent);
  const said = ring ? `Context ${context.value} used` : context.value === 'n/a' ? 'Context not reported' : `Context ${context.value} tokens`;
  return { kind: ring ? 'context' : 'word', fill: ring ? context.percent / 100 : null, name: `Model usage. ${said}. ${row.aria}`, title: context.title.split('\n')[0] };
}

const NS = 'http://www.w3.org/2000/svg';
const svg = (tag, attrs = {}) => { const node = document.createElementNS(NS, tag); for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, String(v)); return node; };
// The two rings at a size. Stroke widths follow the mock: 3 px under 30 px, 4 px above.
export function ringSvg(row, size) {
  const stroke = size > 30 ? 4 : 3, outer = size / 2 - 2.5, inner = outer - (size > 30 ? 6 : 4.5), c = size / 2;
  const node = svg('svg', { class: 'usage-ring-svg', width: size, height: size, viewBox: `0 0 ${size} ${size}`, 'aria-hidden': 'true' });
  const circle = (cls, r, dash) => node.append(svg('circle', { class: cls, cx: c, cy: c, r, 'stroke-width': stroke, ...(dash ? { 'stroke-dasharray': dash, transform: `rotate(-90 ${c} ${c})` } : {}) }));
  circle('usage-ring-track', outer); if (hasQuota(row) && row.week !== null) circle('usage-ring-week', outer, ringDash(outer, row.week));
  circle('usage-ring-track', inner); if (hasQuota(row) && row.hour !== null) circle('usage-ring-hour', inner, ringDash(inner, row.hour));
  return node;
}
// How full the chat is, as one ring of the same size and weight; amber from 70% and red from 90%, as the chip beside it.
function contextSvg(fill, level, size) {
  const r = size / 2 - 2.5, c = size / 2;
  const node = svg('svg', { class: 'usage-ring-svg', width: size, height: size, viewBox: `0 0 ${size} ${size}`, 'data-level': level || '', 'aria-hidden': 'true' });
  node.append(svg('circle', { class: 'usage-ring-track', cx: c, cy: c, r, 'stroke-width': 3 }),
    svg('circle', { class: 'usage-ring-full', cx: c, cy: c, r, 'stroke-width': 3, 'stroke-dasharray': ringDash(r, fill), transform: `rotate(-90 ${c} ${c})` }));
  return node;
}

// mountUsageRing({ onDetails }) -> { button, popover, refresh(), setEndpoint(id), setContext(reading), dispose() }
// `ownContext`: the surface has no Session rail and says its own reading through setContext (a bot's chat); a press on the chip then
// calls onContext(chip), and the popover has no Chat details without an onDetails.
// `button` goes under the prompt (and in the phone's header); the popover lives beside it, inside `host`.
export function mountUsageRing({ onDetails, onContext, placement = 'foot', ownContext = false } = {}) {
  let models = [], endpointId = null, context = null, loaded = false, failed = false, disposed = false, generation = 0;
  const label = el('span', { class: 'usage-ring-label' });
  const ringHost = el('span', { class: 'usage-ring-glyph', 'aria-hidden': 'true' });
  const button = el('button', { type: 'button', class: `usage-ring usage-ring-at-${placement}`, 'aria-label': 'Model usage', 'aria-haspopup': 'dialog', 'aria-expanded': 'false', hidden: true }, [ringHost, label]);
  const popover = el('div', { class: `usage-ring-pop usage-ring-pop-${placement}`, role: 'dialog', 'aria-label': 'Model usage', hidden: true });
  // The context chip (R2, 2026-12-05): context moved to the Session Rail, so beside the ring only a chat that is getting full
  // says so, from 70% (amber) and 90% (red). It opens the rail at Context.
  const chip = el('button', { type: 'button', class: 'usage-ring-ctx-chip', 'aria-label': 'Context', hidden: true, onclick: () => onContext?.(chip) });
  const root = el('span', { class: 'usage-ring-root' }, [chip, button, popover]);
  const paintChip = () => {
    const show = !!context && (context.level === 'warn' || context.level === 'high');
    chip.hidden = !show;
    if (!show) return;
    chip.dataset.level = context.level;
    chip.replaceChildren(el('span', { class: 'usage-ring-ctx-word', text: 'Context' }), el('b', { text: context.value }));
    chip.title = ownContext ? context.title : `${context.title.split(String.fromCharCode(10))[0]} Open the Session rail's Context.`;
    chip.setAttribute('aria-label', ownContext ? `Context ${context.value} used. Compact` : `Context ${context.value} used. Open the Session rail's Context section`);
  };

  const draw = () => {
    const { here } = rowsFor(models, endpointId);
    if (!loaded || failed || !here) { button.hidden = true; if (popover.hidden === false) close(false); return; }
    button.hidden = false;
    const meter = meterFor(here, context, !!onDetails), size = placement === 'header' ? 28 : 26;
    button.dataset.meter = meter.kind;  // prompt-bar.css: what shows under the prompt
    ringHost.replaceChildren(meter.kind === 'context' ? contextSvg(meter.fill, context.level, size) : ringSvg(here, size));
    label.textContent = meter.kind === 'word' ? 'Context' : ringLabel(here);
    button.setAttribute('aria-label', meter.name);
    button.title = meter.title;
    if (!popover.hidden) drawPopover();
  };
  const drawPopover = () => {
    const { rows, here } = rowsFor(models, endpointId);
    const list = rows.map(row => el('div', { class: `usage-ring-row${row === here ? ' is-here' : ''}`, 'data-model': row.id }, [
      el('span', { class: 'usage-ring-rowglyph', 'aria-hidden': 'true' }, [ringSvg(row, 44)]),
      el('div', { class: 'usage-ring-rowtext' }, [
        el('b', {}, [row.name, row === here ? el('small', { text: ' · this chat' }) : null]),
        ...row.lines.map(line => el('span', { class: `usage-ring-line usage-ring-line-${line.kind}` }, [
          line.kind === 'hour' || line.kind === 'week' ? el('i', { class: `usage-ring-key usage-ring-key-${line.kind}`, 'aria-hidden': 'true' }) : null, line.text]))])]));
    // Only a chat has Chat details: a bot's chat, a room and Studio give no onDetails, so they have no button for it.
    const details = onDetails && el('button', { type: 'button', class: 'usage-ring-details', text: 'Chat details', onclick: () => { close(false); onDetails(button); } });
    // One line for how full this chat's context is (it used to be its own pill beside this button).
    const fill = el('i'); if (context?.percent !== null && context) fill.style.width = `${context.percent}%`;
    const ctx = context ? el('div', { class: 'usage-ring-context', 'data-level': context.level || '', title: context.title }, [
      el('span', { class: 'usage-ring-ctx-label', text: 'Context' }), el('b', { class: 'usage-ring-ctx-value', text: context.value }),
      el('span', { class: 'usage-ring-ctx-detail', text: context.detail }),
      context.percent !== null ? el('span', { class: 'usage-ring-ctx-bar', 'aria-hidden': 'true' }, [fill]) : null]) : null;
    popover.replaceChildren(el('div', { class: 'usage-ring-title', text: 'Model usage' }), ...[...list, ctx, details && el('div', { class: 'usage-ring-actions' }, [details])].filter(Boolean));
  };
  const onDocument = event => { if (!root.contains(event.target)) close(false); };
  const onKey = event => { if (event.key === 'Escape') { event.stopPropagation(); close(true); } };
  function open() {
    drawPopover(); popover.hidden = false; button.setAttribute('aria-expanded', 'true');
    document.addEventListener('pointerdown', onDocument, true); root.addEventListener('keydown', onKey);
  }
  function close(refocus) {
    popover.hidden = true; button.setAttribute('aria-expanded', 'false');
    document.removeEventListener('pointerdown', onDocument, true); root.removeEventListener('keydown', onKey);
    if (refocus) button.focus();
  }
  button.addEventListener('click', () => { if (popover.hidden) open(); else close(false); });

  const refresh = async () => {
    const mine = ++generation;
    try {
      const data = await api('/api/models/quotas');
      if (disposed || mine !== generation) return;
      models = Array.isArray(data?.models) ? data.models : []; loaded = true; failed = false;
    } catch { if (disposed || mine !== generation) return; failed = !loaded; }
    draw();
  };
  const setEndpoint = id => { const changed = id !== endpointId; endpointId = id || null; draw(); if (changed && endpointId) refresh(); };
  const onModel = event => setEndpoint(event.detail?.endpointId);
  const onReply = () => { if (endpointId) refresh(); };
  const setContext = reading => { context = reading || null; paintChip(); draw(); };
  const onContextReading = event => setContext(event.detail?.reading);
  if (!ownContext) document.addEventListener(CONTEXT_EVENT, onContextReading);
  document.addEventListener(MODEL_EVENT, onModel);
  document.addEventListener(REPLY_EVENT, onReply);
  const dispose = () => {
    disposed = true; document.removeEventListener(CONTEXT_EVENT, onContextReading); document.removeEventListener(MODEL_EVENT, onModel); document.removeEventListener(REPLY_EVENT, onReply);
    document.removeEventListener('pointerdown', onDocument, true); root.remove();
  };
  return { button: root, popover, refresh, setEndpoint, setContext, dispose };
}
