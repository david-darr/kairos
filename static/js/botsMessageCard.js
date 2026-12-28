// The Team map's "Message bots" side card (host feature bots_message_card; Designs/Bots/Message bots and pinned bots/spec.md):
// one message to several bots, a team or everyone, and what happened to it for each. Only a person's own press here sends: it is
// today's route for a message to one bot (POST /api/bot-chat/{id}/send), once for each bot, and no tool leads to it.
// The rules and the sending are botsMessageModel.js; the boxes and marks on the map are botsTeamCanvas.js, told through `onPicks`.
import { h, pickBox } from './botsUi.js';
import { icon } from './botsIcons.js';
import { agentAvatar } from './agentAvatar.js';
import { flushBotEdits } from './botsPatchQueue.js';
import { teamNavigate, teamRequest } from './botsTeamHost.js';
import { createChoice, createSends, chips, listRows, boxState, countWords, titleOf, rowWords, rowsInOrder, markOf, sameFailure, againLabel, settled, allSent, going } from './botsMessageModel.js';

// A half-written message, who it is for and a message that failed outlive the card, until this window is left or reloaded.
const kept = { text: '', choice: createChoice(), batches: [], sends: null, changed: null };
const tidy = () => { kept.batches = kept.batches.filter(batch => !settled(batch) || !allSent(batch)); };

export function mountMessageCard(side, { data, request = teamRequest, onPicks = () => {}, onClose = () => {} }) {
  const { choice } = kept;
  let open = false, query = '', active = -1, rows = [], shown = null, disposed = false;   // shown: the send whose marks are on the map
  const said = new Map();
  tidy();
  kept.changed = batch => { if (batch && !settled(batch)) said.delete(batch.id); if (!disposed) { announce(batch); draw(); } else tidy(); };
  kept.sends ||= createSends({ request, flush: flushBotEdits, onChange: batch => kept.changed?.(batch) });

  const close = h('button', { type: 'button', class: 'bv-icon rd-press', 'aria-label': 'Close', onclick: () => onClose() }, [icon('x', { size: 16 })]);
  const who = h('input', { type: 'text', class: 'bm-who', role: 'combobox', 'aria-label': 'To', 'aria-autocomplete': 'list', 'aria-expanded': 'false', 'aria-controls': 'bm-list', autocomplete: 'off', spellcheck: 'false' });
  const to = h('div', { class: 'bm-to' }, [h('span', { class: 'bm-to-word', 'aria-hidden': 'true', text: 'To' }), who]);
  const list = h('div', { class: 'bm-list', id: 'bm-list', role: 'listbox', 'aria-label': 'Choose who', 'aria-multiselectable': 'true', hidden: true });
  const field = h('textarea', { class: 'bm-field', rows: '3', placeholder: 'Write a message…', 'aria-label': 'Message', maxlength: '100000' });
  const number = h('span', { class: 'bm-number' });
  const send = h('button', { type: 'button', class: 'bm-send rd-press', 'aria-label': 'Send', onclick: () => submit() });
  const note = h('p', { class: 'bm-note', text: 'Each bot answers in its own chat.' });
  const results = h('div', { class: 'bm-results' });
  const live = h('p', { class: 'bm-live', role: 'status' });
  side.replaceChildren(h('div', { class: 'bm-head' }, [h('h2', { text: 'Message bots' }), close]), to, list, h('div', { class: 'bm-box' }, [field, h('div', { class: 'bm-foot' }, [number, send])]), note, results, live);
  field.value = kept.text;
  choice.setText(kept.text, data());

  const chosen = () => choice.chosen(data());
  const picked = () => { shown = null; draw(); };
  function announce(batch) {
    if (!batch || !settled(batch) || said.has(batch.id)) return;
    said.set(batch.id, true); live.textContent = titleOf(batch);
  }

  // -- To, and its list ----------------------------------------------------------------------------------------------------
  function drawTo(ids) {
    const nodes = chips(ids, data()).map(chip => h('span', { class: 'bm-chip' }, [
      chip.kind === 'bot' ? agentAvatar(chip.bot, 20) : h('span', { class: 'bm-group', 'aria-hidden': 'true' }, [icon('users', { size: 13 })]), h('span', { class: 'bm-chip-name', text: chip.name }),
      h('button', { type: 'button', class: 'bm-chip-x', 'aria-label': `Remove ${chip.name}`, onclick: () => { choice.set(chip.ids, false); picked(); who.focus(); } }, [icon('x', { size: 11 })])]));
    for (const old of to.querySelectorAll('.bm-chip')) old.remove();
    who.before(...nodes);
    // Where the card covers the map there is nothing to pick on.
    const covered = !!document.querySelector('#content.bw-860');
    who.placeholder = ids.length ? 'Add' : open || covered ? 'Type a name' : 'Pick on the map, or type a name';
  }
  function drawList(ids) {
    list.hidden = !open; to.classList.toggle('is-open', open); who.setAttribute('aria-expanded', String(open));
    if (!open) { list.replaceChildren(); who.removeAttribute('aria-activedescendant'); return; }
    const top = list.scrollTop;
    rows = listRows(data(), query);
    active = Math.min(active, rows.length - 1);
    list.classList.toggle('is-none', !rows.length);
    list.replaceChildren(...(rows.length ? rows.flatMap((row, at) => {
      const state = boxState(row.members, ids);
      const node = h('div', { class: `bm-option is-${row.kind}${at === active ? ' is-active' : ''}`, id: `bm-option-${at}`, role: 'option', 'aria-selected': String(state === 'true'),
        'aria-label': `${row.name}${row.kind === 'bot' ? '' : `, ${countWords(row.members.length)}`}${state === 'mixed' ? ', some chosen' : ''}`, onmousedown: event => event.preventDefault(), onclick: () => toggle(at) }, [
        row.kind === 'bot' ? agentAvatar(row.bot, 24) : h('span', { class: 'bm-group', 'aria-hidden': 'true' }, [icon('users', { size: 13 })]),
        h('span', { class: 'bm-option-text' }, [h('span', { text: row.name }), h('span', { class: 'bm-option-note', text: row.note })]), pickBox(state)]);
      return row.kind === 'everyone' && rows.length > 1 ? [node, h('div', { class: 'bm-line', role: 'presentation' })] : [node];
    }) : [h('span', { role: 'presentation', text: 'Nothing found' })]));
    list.scrollTop = top;
    if (active >= 0) { who.setAttribute('aria-activedescendant', `bm-option-${active}`); list.querySelector('.is-active')?.scrollIntoView({ block: 'nearest' }); }
    else who.removeAttribute('aria-activedescendant');
  }
  function toggle(at) {
    const row = rows[at];
    if (!row) return;
    choice.set(row.members.map(bot => bot.id), boxState(row.members, chosen()) !== 'true');
    if (query) { query = who.value = ''; active = -1; }
    picked();
  }
  const show = on => { if (open === on) return; open = on; active = -1; if (!on) query = who.value = ''; draw(); };
  to.addEventListener('click', event => { if (event.target.closest('.bm-chip')) return; who.focus(); show(true); });
  who.addEventListener('input', () => { query = who.value; active = query.trim() ? 0 : -1; open = true; draw(); });
  who.addEventListener('keydown', event => {
    if (event.isComposing) return;
    const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
    if (step) { event.preventDefault(); if (!open) { show(true); return; } if (rows.length) { active = active < 0 && step < 0 ? rows.length - 1 : (active + step + rows.length) % rows.length; draw(); } }
    else if (event.key === 'Enter') { event.preventDefault(); if (open && active >= 0) toggle(active); else show(true); }
    else if (event.key === 'Escape' && open) { event.preventDefault(); event.stopPropagation(); show(false); }
    else if (event.key === 'Tab') show(false);
    else if (event.key === 'Backspace' && !who.value) { const last = chips(chosen(), data()).at(-1); if (last) { choice.set(last.ids, false); picked(); } }
  });
  const outside = event => { if (open && !to.contains(event.target) && !list.contains(event.target)) show(false); };
  document.addEventListener('pointerdown', outside, true);

  // -- The message ---------------------------------------------------------------------------------------------------------
  const grow = () => { field.style.height = 'auto'; field.style.height = `${Math.min(220, Math.max(66, field.scrollHeight))}px`; };
  field.addEventListener('input', () => {
    const before = chosen().join();
    kept.text = field.value; choice.setText(field.value, data()); grow();
    if (chosen().join() !== before) picked(); else drawFoot(chosen());
  });
  field.addEventListener('keydown', event => { if (event.key === 'Enter' && (event.ctrlKey || event.metaKey) && !event.isComposing) { event.preventDefault(); submit(); } });
  const busy = () => kept.batches.some(going);
  function submit() {
    const ids = chosen(), text = field.value.trim();
    if (busy() || !ids.length || !text) return;
    const bots = data().bots.filter(bot => ids.includes(bot.id));
    choice.settle(data()); kept.text = field.value = ''; grow();
    const { batch } = kept.sends.start(bots, text);
    kept.batches.unshift(batch); shown = batch; open = false;
    draw(); side.scrollTop = 0;
  }
  function again(batch, id) { shown = batch; kept.sends.again(batch, id); draw(); }

  // -- What happened -------------------------------------------------------------------------------------------------------
  function resultRow(row, batch, own) {
    const words = rowWords(row, batch), mark = markOf(row);
    return h('div', { class: `bm-row is-${row.state}`, 'data-bot-id': row.id }, [
      h('button', { type: 'button', class: 'bm-row-main', 'data-part': 'open', 'aria-label': `${row.name}. ${words} Open its chat.`, title: row.said || null, onclick: () => teamNavigate('botsShell', { agentId: row.id, ...(row.sid ? { sessionId: row.sid } : {}) }) }, [
        agentAvatar(row.bot, 28), h('span', { class: 'bm-row-text' }, [h('span', { class: 'bm-row-name', text: row.name }), h('span', { class: 'bm-row-words', text: words })])]),
      row.state === 'failed' ? (own ? h('button', { type: 'button', class: 'bv-btn bm-again rd-press', 'data-part': 'again', 'aria-label': `Try ${row.name} again`, text: 'Try again', onclick: () => again(batch, row.id) }) : null)
        : row.state === 'sending' ? h('span', { class: 'bm-spin', 'aria-hidden': 'true' }) : h('span', { class: `bm-mark is-${mark}` }, [icon(mark, { size: 16 })])]);
  }
  function drawResults() {
    const at = results.contains(document.activeElement) ? document.activeElement : null;
    const spot = at && [at.closest('.bm-result')?.dataset.batch, at.closest('.bm-row')?.dataset.botId || '', at.dataset.part];
    results.replaceChildren(...kept.batches.map((batch, i) => {
      const same = sameFailure(batch);
      return h('section', { class: 'bm-result', 'data-batch': batch.id, 'aria-label': i ? 'Earlier message' : 'Last message' }, [
        h('div', { class: 'bm-result-head' }, [h('h3', { text: titleOf(batch) }), same ? h('button', { type: 'button', class: 'bv-btn bm-again rd-press', 'data-part': 'all', text: againLabel(batch), onclick: () => again(batch) }) : null]),
        h('p', { class: 'bm-result-text', text: batch.text }), h('div', {}, rowsInOrder(batch).map(row => resultRow(row, batch, !same)))]);
    }));
    if (spot) {
      const box = results.querySelector(`[data-batch="${CSS.escape(spot[0] || '')}"]`), row = spot[1] ? box?.querySelector(`[data-bot-id="${CSS.escape(spot[1])}"]`) : null;
      (row?.querySelector(`[data-part="${spot[2]}"]`) || row?.querySelector('button') || box?.querySelector('button'))?.focus({ preventScroll: true });
    }
  }
  function drawFoot(ids) {
    const sending = busy();
    number.textContent = countWords(ids.length); note.hidden = kept.batches.length > 0;
    send.disabled = sending || !ids.length || !field.value.trim();
    send.classList.toggle('is-sending', sending);
    send.replaceChildren(sending ? h('span', { class: 'bm-spin', 'aria-hidden': 'true' }) : icon('arrow-up', { size: 17, stroke: 2 }));
  }
  function draw() {
    if (disposed) return;
    const ids = chosen();
    drawTo(ids); drawList(ids); drawFoot(ids); drawResults();
    onPicks({ on: true, chosen: ids, marks: shown ? new Map(shown.rows.map(row => [row.id, markOf(row)])) : null });
  }
  draw(); grow();
  return {
    toggle(ids, on) { choice.set(ids, on ?? !ids.every(id => chosen().includes(id))); picked(); },
    only(ids) { choice.only(ids); choice.setText(field.value, data()); picked(); field.focus({ preventScroll: true }); },
    refresh() { choice.keep(data()); draw(); },
    destroy() { disposed = true; document.removeEventListener('pointerdown', outside, true); tidy(); side.replaceChildren(); onPicks({ on: false, chosen: [], marks: null }); },
  };
}
// Tests only: an empty card again.
export function forgetMessages() { Object.assign(kept, { text: '', choice: createChoice(), batches: [], sends: null, changed: null }); }
