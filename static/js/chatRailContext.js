// The Session Rail's Context section (chat workspace R2, 2026-12-05), after Claude Code's /context: how full this chat's
// context is (percent, and used of the window), one bar by part, a row per part, the room kept for compaction, what is free,
// "N until it compacts itself", and Compact (views/chat.js runCompact, the same one the + menu and /compact use).
// Local and API chats show their parts (core/context_breakdown.py, estimated, summing to the measured total). Claude Code
// and Codex build their own requests: Claude Code shows the parts it reports itself (`engine_parts`), Codex reports none;
// both show the measured total, the parts Kairos itself sends (`kairos_parts`, core/context_report.py) and say so. Unknown
// is never shown as 0: a figure the server did not send is left out. `contextModel` is pure (checked through the rail, scripts/chat-rail-checks.cjs); `drawContext` is the section.
//
// The reading is the /rail answer's `context` (routes/session_routes.py): used_tokens, capacity_tokens, percent, parts,
// kind, compact_at_tokens, reserved_tokens, until_compact_tokens.
import { el } from './api.js';
import { contextParts } from './usageMeter.js';
import { railSection, registerRailSection, shortTokens } from './chatRailSections.js';

// Connections that build their own requests: Kairos cannot split their window by part (usageMeter.js has the same list).
const SELF_BUILT = ['claude_cli', 'codex_cli', 'antigravity_cli'];
export const HONEST_LINE = 'This model builds its own requests, so only the total is known.';
export const SENT_LINE = 'This model builds its own requests, so only the total and what Kairos sends are known.';
export const ENGINE_LINE = 'Parts as the engine reports them; the total is from the last request.';
const num = value => (typeof value === 'number' && Number.isFinite(value) ? value : null);

/** What the section shows, or null when the chat has no reading. Every figure is the server's or worked out from two of its figures. */
export function contextModel(reading) {
  const used = num(reading?.used_tokens);
  if (used === null) return null;
  const capacity = num(reading.capacity_tokens) > 0 ? reading.capacity_tokens : null;
  const rawPercent = num(reading.percent) ?? (capacity ? used / capacity * 100 : null);
  const percent = rawPercent === null ? null : Math.min(100, Math.max(0, rawPercent));
  const selfBuilt = SELF_BUILT.includes(reading.kind);
  // Parts only when the server or the engine split the window; else the measured total as one row.
  const engineParts = selfBuilt && Array.isArray(reading.engine_parts) ? reading.engine_parts.filter(p => num(p?.tokens) !== null) : [];
  const sent = Array.isArray(reading.kairos_parts) ? reading.kairos_parts.filter(p => p?.label && num(p.tokens) !== null) : [];
  const parts = contextParts(selfBuilt ? { ...reading, parts: engineParts.length ? engineParts : null } : reading).map(([key, label, tokens, estimated]) => ({ key, label, tokens, estimated }));
  const reserved = capacity && num(reading.reserved_tokens) !== null ? Math.min(reading.reserved_tokens, Math.max(0, capacity - used)) : null;
  const free = capacity ? Math.max(0, capacity - used - (reserved || 0)) : null;
  const until = num(reading.until_compact_tokens);
  return {
    used, capacity, percent, parts, sent, reserved, free, until,
    percentText: percent === null ? '' : `${percent >= 10 ? Math.round(percent) : +percent.toFixed(1)}%`,
    level: percent === null ? '' : percent >= 90 ? 'full' : percent >= 70 ? 'high' : '',
    // "29.5k until it compacts itself", "Compacts itself on the next turn" at the point, nothing when unknown.
    untilText: until === null ? '' : until > 0 ? `${shortTokens(until)} until it compacts itself` : 'Compacts itself on the next turn',
    note: selfBuilt ? (engineParts.length ? ENGINE_LINE : sent.length ? SENT_LINE : HONEST_LINE) : parts.length > 1 ? 'Parts are estimated from what Kairos sends; the total is measured.' : '',
  };
}

const segment = (cls, tokens, scale, attrs = {}) => {
  const node = el('i', { class: cls, ...attrs });
  node.style.width = `${Math.max(0, Math.min(100, tokens / scale * 100))}%`;
  return node;
};

function drawContext(ctx) {
  const model = contextModel(ctx.data?.context);
  if (!model) return null;
  const { used, capacity, percent, parts, sent, reserved, free } = model;
  const content = [el('div', { class: 'csr-ctx-head' }, [
    el('span', { class: 'csr-ctx-used', text: percent === null ? `${shortTokens(used)} used` : `${model.percentText} used` }),
    capacity ? el('span', { class: 'csr-ctx-of', text: `${shortTokens(used)} / ${shortTokens(capacity)}` }) : null].filter(Boolean))];
  if (capacity) {
    // One bar by part, the room kept for compaction at its far end.
    const bar = el('div', { class: `csr-ctx-bar${model.level ? ` is-${model.level}` : ''}`, role: 'img',
      'aria-label': `Context ${model.percentText} used${reserved ? `, ${shortTokens(reserved)} kept for compaction` : ''}` });
    parts.forEach((part, index) => bar.append(segment('csr-ctx-seg', part.tokens, capacity, { 'data-part': part.key, 'data-index': String(index), title: `${part.label}: ${shortTokens(part.tokens)}` })));
    if (reserved) bar.append(segment('csr-ctx-seg is-reserved', reserved, capacity, { title: `Kept for compaction: ${shortTokens(reserved)}` }));
    content.push(bar);
  }
  const rows = parts.map((part, index) => ({ key: part.key, index, label: part.label, value: `${part.estimated ? '~' : ''}${shortTokens(part.tokens)}` }));
  // What Kairos itself sends is inside the total above, not added to it.
  sent.forEach(part => rows.push({ key: `sent-${part.key}`, label: part.label, value: `${part.estimated ? '~' : ''}${shortTokens(part.tokens)}` }));
  if (reserved) rows.push({ key: 'reserved', label: 'Kept for compaction', value: shortTokens(reserved) });
  if (free !== null) rows.push({ key: 'free', label: 'Free space', value: shortTokens(free) });
  content.push(el('div', { class: 'csr-ctx-parts', role: 'list' }, rows.map(row => el('div', { class: `csr-ctx-part${row.key === 'free' ? ' csr-ctx-free' : ''}`, role: 'listitem', 'data-part': row.key }, [
    el('span', { class: 'csr-ctx-dot', 'data-part': row.key, 'data-index': row.index == null ? '' : String(row.index), 'aria-hidden': 'true' }),
    el('span', { class: 'csr-ctx-label', text: row.label }), el('span', { class: 'csr-ctx-value', text: row.value })]))));
  if (model.note) content.push(el('p', { class: 'csr-ctx-note', text: model.note }));
  // The point it compacts itself at, and Compact now.
  const compact = ctx.compact ? el('button', { type: 'button', class: 'csr-pill csr-compact', title: 'Summarise older turns so later messages send less. Nothing is deleted.',
    'aria-label': 'Compact this chat now', onclick: event => ctx.compact(event.currentTarget) }, [el('span', { text: 'Compact' })]) : null;
  if (model.untilText || compact) content.push(el('div', { class: 'csr-env-row csr-ctx-compact' }, [
    el('span', { class: 'csr-env-text csr-ctx-until', text: model.untilText }), compact].filter(Boolean)));
  return railSection('context', 'Context', content);
}

registerRailSection({ id: 'context', order: 20, draw: drawContext });
