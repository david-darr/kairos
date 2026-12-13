import { api, el, modelMark } from './api.js';
import { createMascot } from './mascot.js';
import { SIGN_IN, toneOf, pctText, resetCopy, staleOf, ago, usedCopy, modelGroups, tokensCopy, TOKENS_TITLE } from './quotaReadings.js';
import { speedLine, statsTitle } from './modelStats.js';

// The segmented control (WAI-ARIA radio group): one choice of a few, a thumb that slides to it.
// Library Redesign, phase 1 (2026-12-10): an option may carry `icon` (SVG markup from icons.js; give it
// `text` too, or `label` for an icon-only segment) and `disabled`; arrow keys skip disabled options.
// The returned node has setValue(value) and setBusy(on) (aria-busy, and no choosing while busy).
export function segmented({ label, options, value, onChange, className = '' }) {
  const track = el('div', { class: `rd-segmented${className ? ` ${className}` : ''}`, role: 'radiogroup', 'aria-label': label });
  const thumb = el('span', { class: 'rd-segmented-thumb', 'aria-hidden': 'true' });
  track.style.setProperty('--rd-segments', Math.max(1, options.length));
  let selected = Math.max(0, options.findIndex(option => option.value === value));
  const busy = () => track.getAttribute('aria-busy') === 'true';
  const select = (index, notify = false) => {
    selected = index;
    track.style.setProperty('--rd-selected', index);
    buttons.forEach((button, i) => {
      button.setAttribute('aria-checked', String(i === index));
      button.tabIndex = i === index ? 0 : -1;
    });
    if (notify) onChange?.(options[index].value);
  };
  const usable = index => !options[index].disabled;
  const buttons = options.map((option, index) => {
    const button = el('button', {
      type: 'button', role: 'radio',
      onclick: () => { if (usable(index) && !busy()) select(index, true); },
      onkeydown: event => {
        const keys = ['ArrowLeft', 'ArrowUp', 'ArrowRight', 'ArrowDown', 'Home', 'End'];
        if (!keys.includes(event.key)) return;
        event.preventDefault();
        if (busy()) return;
        const back = ['ArrowLeft', 'ArrowUp', 'End'].includes(event.key);
        let next = event.key === 'Home' ? 0 : event.key === 'End' ? options.length - 1
          : (selected + (back ? -1 : 1) + options.length) % options.length;
        for (let tries = 0; !usable(next) && tries < options.length; tries += 1) next = (next + (back ? -1 : 1) + options.length) % options.length;
        if (!usable(next)) return;
        select(next, true);
        buttons[next].focus();
      },
    });
    if (option.disabled) { button.disabled = true; button.setAttribute('aria-disabled', 'true'); }
    if (option.icon) button.insertAdjacentHTML('beforeend', `<span class="rd-segmented-icon" aria-hidden="true">${option.icon}</span>`);
    // Text alone stays the button's own text, as before (callers and tests read button.textContent).
    if (option.text && option.icon) button.append(el('span', { text: option.text }));
    else if (option.text) button.textContent = option.text;
    else if (option.label) button.setAttribute('aria-label', option.label);
    return button;
  });
  track.append(thumb, ...buttons);
  select(selected);
  track.setValue = next => { const index = options.findIndex(option => option.value === next); if (index >= 0) select(index); };
  track.setBusy = on => { if (on) track.setAttribute('aria-busy', 'true'); else track.removeAttribute('aria-busy'); };
  return track;
}

export function pill({ text, kind = 'primary', onClick, href }) {
  return el(href ? 'a' : 'button', {
    class: `rd-pill rd-pill-${kind}`, text,
    ...(href ? { href } : { type: 'button' }), ...(onClick ? { onclick: onClick } : {}),
  });
}

export function dotMatrix({ rows, cols, cells = [], label }) {
  const matrix = el('div', { class: 'rd-dot-matrix', role: 'img', 'aria-label': label });
  matrix.style.setProperty('--rd-cols', Math.max(1, cols));
  for (let i = 0; i < rows * cols; i++) {
    const state = ['a', 'b', 'dim'].includes(cells[i]) ? cells[i] : 'empty';
    matrix.append(el('span', { class: `rd-dot rd-dot-${state}`, 'aria-hidden': 'true' }));
  }
  return matrix;
}

export function emptyState({ mascotState = 'idle', mascotSize = 84, title, text, action }) {
  const node = el('section', { class: 'rd-empty-state' });
  if (document.documentElement.dataset.mascot !== 'off') {
    node.append(el('div', { class: 'rd-empty-mascot', 'aria-hidden': 'true' }, [
      createMascot({ state: mascotState, size: mascotSize, decorative: true }),
    ]));
  }
  node.append(el('h2', { text: title }), el('p', { text }));
  if (action) node.append(pill(action));
  return node;
}

// One row group per connected model (David, 2026-10-25), from the quotas
// response's `models`: a subscription keeps its dot-matrix windows; a model
// without a provider quota shows the tokens Kairos counted through it.
// compact (Home): one line per meter. The reset times and the age of the reading move into each meter's tooltip.
export function usageCard({ models = [], compact = false }) {
  const card = el('section', { class: 'rd-usage-card', 'aria-label': 'Model usage' }, [el('h2', { text: 'Model usage' })]);
  for (const group of modelGroups(models)) {
    const mark = modelMark(group.mark, group.name) || el('span', { class: 'rd-dot rd-dot-dim rd-usage-glyph', 'aria-hidden': 'true' });
    const section = el('div', { class: 'rd-usage-provider', 'data-status': group.status,
      ...(group.provider ? { 'data-provider': group.provider } : { 'data-model': group.id.slice('model:'.length) }) },
    [el('h3', {}, [mark, group.name, group.detail ? el('span', { class: 'rd-usage-detail', text: group.detail }) : null])]);
    const snap = group.snap;
    if (group.status === 'needs_sign_in') section.append(el('p', { class: 'rd-usage-note', text: [SIGN_IN[group.provider], snap?.note].filter(Boolean).join(' ') }));
    else if (snap?.windows.length) {
      const nameOf = w => w.id === 'session' ? '5-hour' : w.id === 'weekly' ? 'Weekly' : w.label;
      const resets = snap.windows.map(w => `${nameOf(w)}: ${resetCopy(w.resets_at)}`).filter(s => !s.endsWith(': '));
      if (staleOf(snap)) resets.push(snap.fetched_at ? 'Updated ' + ago(snap.fetched_at) : 'Usage may be out of date.');
      for (const window of snap.windows) {
        const label = nameOf(window);
        const reading = compact ? [usedCopy(window), resetCopy(window.resets_at), ...(staleOf(snap) ? [resets.at(-1)] : [])].filter(Boolean).join(' · ') : usedCopy(window);
        const bar = dotMatrix({ rows: 1, cols: 24,
          cells: Array.from({ length: 24 }, (_, i) => i < Math.round(Math.min(1, window.used) * 24) ? 'a' : 'empty'),
          label: `${label}: ${pctText(window.used)}% used` });
        bar.classList.add('rd-usage-bar', `rd-tone-${toneOf(window.used)}`);
        bar.setAttribute('role', 'meter');
        bar.setAttribute('aria-label', `${label}: ${reading}`);
        bar.setAttribute('aria-valuemin', '0');
        bar.setAttribute('aria-valuemax', '100');
        bar.setAttribute('aria-valuenow', String(Math.min(100, window.used * 100)));
        section.append(el('div', { class: 'rd-usage-window', 'data-quota-tone': toneOf(window.used), title: reading }, [el('span', { class: 'rd-part-label', text: label }), bar,
          el('span', { class: 'rd-usage-percent', text: `${pctText(window.used)}%`, 'aria-hidden': 'true' })]));
      }
      if (!compact || !resets.length) section.append(el('p', { class: 'rd-usage-note', text: resets.join(' · ') || snap.note || 'Waiting for usage.' }));
    } else {
      section.append(el('p', { class: 'rd-usage-tokens', title: TOKENS_TITLE, text: tokensCopy(group.recorded) }));
      if (group.status === 'unavailable') section.append(el('p', { class: 'rd-usage-note', text: snap?.note || 'Usage could not be read right now.' }));
    }
    const speed = speedLine(group.stats);
    if (speed) section.append(el('p', { class: 'rd-usage-note rd-usage-speed', title: statsTitle(group.stats), text: speed }));
    card.append(section);
  }
  return card;
}

// No timer or document listeners: callers own when their card refreshes.
export async function loadUsageCard(container) {
  let revision = 0;
  const refresh = async () => {
    const current = ++revision;
    try {
      const data = await loadQuotas();
      if (current === revision) container.replaceChildren(usageCard({ models: data.models }));
    } catch {
      if (current === revision) container.replaceChildren(el('p', { class: 'rd-part-note', role: 'status', text: 'Could not load model usage.' }));
    }
  };
  await refresh();
  return refresh;
}

// Home and the shared card use one request contract.
export function loadQuotas() { return api('/api/models/quotas'); }
