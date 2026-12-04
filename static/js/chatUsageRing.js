// The usage ring under the prompt (chat workspace unit U1, 2026-12-03): a small two-ring meter for the model this chat
// runs on, drawn like Home's Model usage card (outer ring weekly, inner ring 5-hour), with "5h 34% · Week 61%" beside
// it. It opens a popover listing every model group as Home does, and a Chat details button (the existing usage
// meter). A model with no quota shows what Kairos recorded through it, never a made-up percent.
// Pure helpers first (tested by scripts/test_chat_usage_ring.cjs), then the control. It reads /api/models/quotas once
// when it mounts, when the chat's model changes and when a reply ends; it never polls.
import { el, api } from './api.js';
import { modelGroups, PROVIDERS, pctText } from './quotaReadings.js';
import { usageRows, ringDash } from './homeCardsModel.js';

export const MODEL_EVENT = 'kairos:chat-model';        // detail: { endpointId } (the chat's model, or null)
export const REPLY_EVENT = 'kairos:chat-reply-ended';  // a reply finished: the readings moved

// The model group a chat's endpoint belongs to: Claude, Codex and Antigravity endpoints share their provider's quota,
// every other model is its own group (quotaReadings.modelGroups).
export function groupIdFor(models = [], endpointId) {
  const endpoint = models.find(model => model.id === endpointId);
  if (!endpoint) return null;
  return PROVIDERS.some(provider => provider.id === endpoint.provider) ? endpoint.provider : 'model:' + endpoint.id;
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

// mountUsageRing({ onDetails }) -> { button, popover, refresh(), setEndpoint(id), dispose() }
// `button` goes under the prompt (and in the phone's header); the popover lives beside it, inside `host`.
export function mountUsageRing({ onDetails, placement = 'foot' } = {}) {
  let models = [], endpointId = null, loaded = false, failed = false, disposed = false, generation = 0;
  const label = el('span', { class: 'usage-ring-label' });
  const ringHost = el('span', { class: 'usage-ring-glyph', 'aria-hidden': 'true' });
  const button = el('button', { type: 'button', class: `usage-ring usage-ring-${placement}`, 'aria-haspopup': 'dialog', 'aria-expanded': 'false', hidden: true }, [ringHost, label]);
  const popover = el('div', { class: `usage-ring-pop usage-ring-pop-${placement}`, role: 'dialog', 'aria-label': 'Model usage', hidden: true });
  const root = el('span', { class: 'usage-ring-root' }, [button, popover]);

  const draw = () => {
    const { here } = rowsFor(models, endpointId);
    if (!loaded || failed || !here) { button.hidden = true; if (popover.hidden === false) close(false); return; }
    button.hidden = false;
    ringHost.replaceChildren(ringSvg(here, placement === 'header' ? 28 : 26));
    label.textContent = ringLabel(here);
    button.setAttribute('aria-label', `Model usage. ${here.aria}`);
    button.title = hasQuota(here) ? `${here.name}: 5-hour and weekly usage` : `${here.name}: ${ringLabel(here)}`;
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
    const details = el('button', { type: 'button', class: 'usage-ring-details', text: 'Chat details', onclick: () => { close(false); onDetails?.(button); } });
    popover.replaceChildren(el('div', { class: 'usage-ring-title', text: 'Model usage' }), ...list, el('div', { class: 'usage-ring-foot' }, [details]));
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
  document.addEventListener(MODEL_EVENT, onModel);
  document.addEventListener(REPLY_EVENT, onReply);
  const dispose = () => {
    disposed = true; document.removeEventListener(MODEL_EVENT, onModel); document.removeEventListener(REPLY_EVENT, onReply);
    document.removeEventListener('pointerdown', onDocument, true); root.remove();
  };
  return { button: root, popover, refresh, setEndpoint, dispose };
}
