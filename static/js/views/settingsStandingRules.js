import { api, el, toast } from '../api.js';
import { group, row, note, empty } from '../settingsKit.js';
import { undoToast } from '../fieldUndo.js';

// Settings > General > Standing rules (2.4.0 field reports, host feature standing_rules; Designs/Field reports/spec.md,
// section 2). The person's own rules and corrections, one list, newest last: edit a rule's text in place, remove it at
// once with Undo, or add one. The server answers 404 while the feature is off; Settings shows the page only while it
// is on (fieldFeatures.js). Every chat and call starts with these (services/standing_rules.py).

const errorText = (error) => String((error && error.message) || 'That could not be saved.').replace(/^\d+: /, '');
// "3 Dec", as drawn, whatever the locale's order.
const day = (at) => { if (!at) return ''; const d = new Date(at * 1000); return `${d.getDate()} ${d.toLocaleDateString([], { month: 'short' })}`; };
const SOURCE = { chat: 'added in a chat', here: 'added here', other: 'added by Kairos' };

export function ruleMeta(rule) {
  const kind = rule.kind === 'correction' ? 'Correction' : 'Rule';
  const where = rule.kind === 'correction' ? 'from a correction' : (SOURCE[rule.source] || SOURCE.other);
  const when = day(rule.at);
  return `${kind} · ${where}${when ? `, ${when}` : ''}`;
}

export async function renderStandingRulesPanel(content) {
  const root = el('section', { class: 'standing-rules-panel' });
  content.replaceChildren(root);
  const status = el('p', { class: 'set-note set-error', role: 'status', 'aria-live': 'polite' });
  let rules = [];
  let max = 40;
  try { ({ rules, max } = await api('/api/field/standing-rules', { toast: false })); }
  catch (error) { root.append(note(errorText(error), 'set-error')); return; }
  if (!root.isConnected) return;

  const call = async (url, method, body) => {
    status.textContent = '';
    try { return await api(url, { method, toast: false, body: body === undefined ? undefined : JSON.stringify(body) }); }
    catch (error) { status.textContent = errorText(error); throw error; }
  };

  async function remove(rule) {
    const removed = await call(`/api/field/standing-rules/${encodeURIComponent(rule.id)}`, 'DELETE');
    rules = rules.filter(item => item.id !== rule.id);
    draw();
    undoToast('Rule removed', async () => {
      const back = await call('/api/field/standing-rules/restore', 'POST',
        { id: removed.id, kind: removed.kind, text: removed.text, at: removed.at, source: removed.source });
      rules = [...rules, back].sort((a, b) => (a.at || 0) - (b.at || 0));
      draw();
    });
  }

  function editInPlace(rule, textNode) {
    const input = el('input', { type: 'text', class: 'standing-rule-edit', value: rule.text, maxlength: '400',
      'aria-label': 'Rule text', spellcheck: 'true' });
    let done = false;
    const finish = async (save) => {
      if (done) return;
      done = true;
      const text = input.value.trim();
      if (save && text && text !== rule.text) {
        try {
          const next = await call(`/api/field/standing-rules/${encodeURIComponent(rule.id)}`, 'PATCH', { text });
          rules = rules.map(item => item.id === rule.id ? next : item);
        } catch { /* the status line says why; the old text stays */ }
      }
      draw();
      root.querySelector(`[data-rule-id="${CSS.escape(rule.id)}"] .standing-rule-text`)?.focus();
    };
    input.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') { event.preventDefault(); finish(true); }
      else if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); finish(false); }
    });
    input.addEventListener('blur', () => finish(true));
    textNode.replaceWith(input);
    input.focus();
    input.select();
  }

  function removeButton(rule) {
    const button = el('button', { type: 'button', class: 'standing-rule-remove', 'aria-label': `Remove "${rule.text}"`, title: 'Remove',
      onclick: () => remove(rule).catch(() => {}) });
    button.innerHTML = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>';
    return button;
  }

  function ruleRow(rule) {
    const text = el('button', { type: 'button', class: 'standing-rule-text', text: rule.text, title: 'Click to edit' });
    text.addEventListener('click', () => editInPlace(rule, text));
    return row({
      title: text, description: ruleMeta(rule), cls: 'standing-rule-row',
      attrs: { 'data-rule-id': rule.id, 'data-kind': rule.kind },
      control: removeButton(rule),
    });
  }

  function addRow() {
    const input = el('input', { type: 'text', class: 'standing-rule-input', maxlength: '400',
      placeholder: 'Add a rule, like “Use metric units”', 'aria-label': 'Add a rule', autocomplete: 'off' });
    const add = async () => {
      const text = input.value.trim();
      if (!text) return;
      if (rules.length >= max) { status.textContent = `You can keep up to ${max} rules. Remove one first.`; return; }
      const rule = await call('/api/field/standing-rules', 'POST', { text });
      rules = [...rules, rule];
      draw();
      root.querySelector('.standing-rule-input')?.focus();
      toast('Rule added', 'success');
    };
    input.addEventListener('keydown', (event) => { if (event.key === 'Enter') { event.preventDefault(); add().catch(() => {}); } });
    return el('div', { class: 'set-row standing-rule-add' }, [input,
      el('button', { type: 'button', class: 'btn primary standing-rule-add-btn', text: 'Add', onclick: () => add().catch(() => {}) })]);
  }

  function draw() {
    const list = rules.length ? rules.map(ruleRow) : [empty('No standing rules yet. Say “from now on…” in a chat, or add one here.')];
    root.replaceChildren(
      group({ title: 'Standing rules', cls: 'standing-rules-group' }, [...list, addRow()]),
      note('Every chat and call starts with these. You can also say “from now on…” in any chat.'),
      status,
    );
  }
  draw();
}
