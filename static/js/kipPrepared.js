// "Prepared for you" in Kip's Today (2.4.0, host feature kip_private_prep): what Kip got ready on its own and kept private: two
// open times for a clash, a one-page brief for a meeting, a reply drafted for an email. A row opens to the whole thing, read one
// at a time behind the person's sign-in; Copy takes the words, Done puts it away. Nothing here sends anything, and it says so.
// With kip_shadow on, one line says why Kip would have kept quiet (a dry run). GET /api/front-desk/prepared, /prepared/{id},
// POST /prepared/{id}/done. Styles: ../css/drawn-states.css (.kt-ask, .kt-prep).
import { h } from './botsUi.js';
import { drawnMessage } from './drawnIcons.js';

const NOTES = { slots: 'Two open times', brief: 'One-page brief', reply: 'A reply, drafted' };

/** The rows worth showing: ready ones and reminders whose time has not passed (seconds), soonest first. */
export const openPrepared = (items, now) => (Array.isArray(items) ? items : [])
  .filter(item => ['ready', 'reminder'].includes(item?.state) && !(Number(item.due_at) <= now && Number(item.due_at) > 0))
  .sort((a, b) => (a.due_at || 9e15) - (b.due_at || 9e15));

/** "Two open times · by Thu 10:00": what it is, and by when. */
export function preparedNote(item, now) {
  const what = item.state === 'reminder' ? 'Needs you: nothing could be prepared' : NOTES[item.kind] || 'Prepared';
  if (!Number(item.due_at)) return what;
  const at = new Date(item.due_at * 1000), today = new Date(now * 1000);
  const time = at.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  return `${what} · by ${at.toDateString() === today.toDateString() ? '' : `${at.toLocaleDateString([], { weekday: 'short' })} `}${time}`;
}

/** What opens: { lines: [{ text, unsure }], draft }. A brief's lines say which are unsure; a reply's draft stands alone. */
export function preparedBody(item) {
  if (item.draft) return { lines: item.summary ? [{ text: item.summary, unsure: false }] : [], draft: String(item.draft) };
  if (item.kind === 'slots' && item.slots?.length && item.state === 'ready') return { lines: item.slots.map(slot => ({ text: slot.label, unsure: false })), draft: '' };
  return { lines: (item.lines || []).map(line => (typeof line === 'string' ? { text: line, unsure: false } : { text: String(line?.text || ''), unsure: !!line?.uncertain })), draft: '' };
}

/** Why Kip would have kept quiet, from the dry run, or ''. "Nothing was sent." already says the rest. */
export const dryRunLine = (run, name = 'Kip') => (run?.held ? `${name} would not have written: ${run.held.charAt(0).toLowerCase()}${run.held.slice(1)}` : '');

/** One row, and the card it opens into. read(id) and done(id) are the page's calls; `onDone(id)` after it is put away. */
export function preparedRow(item, { read, done, onDone, name = 'Kip', now = Date.now() / 1000, copy = text => navigator.clipboard.writeText(text) }) {
  const host = h('div', { class: 'kt-prep-host', 'data-prepared-id': item.id });
  const button = (text, gold) => h('button', { type: 'button', class: `ds-btn${gold ? ' is-gold' : ''}`, text });
  const row = () => {
    const open = h('button', { type: 'button', class: 'kt-btn', text: 'Open', 'aria-label': `Open: ${item.title}` });
    const node = h('div', { class: 'kt-row' }, [h('div', { class: 'kt-row-text' }, [h('span', { class: 'kt-row-title', text: item.title || `Something ${name} prepared` }),
      h('span', { class: 'kt-row-note', text: preparedNote(item, now) })]), open]);
    open.onclick = async () => {
      open.disabled = true;
      try { const found = await read(item.id); if (host.isConnected) { host.replaceChildren(card(found.item, found.dry_run)); host.querySelector('.ds-btn')?.focus(); } }
      catch (error) { open.disabled = false; host.replaceChildren(node, drawnMessage(plain(error), { kind: 'bad' })); }
    };
    return node;
  };
  const plain = error => String(error?.message || '').replace(/^\d+:\s*/, '') || 'That did not work. Try again.';
  function card(full, run) {
    const { lines, draft } = preparedBody(full), dry = dryRunLine(run, name);
    const close = button('Close'), take = button('Copy'), away = button('Done', true);
    const foot = h('div', { class: 'kt-ask-foot' }, [h('span', { class: 'kt-ask-until', role: 'status', text: 'Nothing was sent.' }), h('span', { class: 'kt-ask-actions' }, [close, take, away])]);
    const node = h('article', { class: 'kt-ask kt-prep', 'aria-label': full.title }, [
      h('div', { class: 'kt-ask-who' }, [h('h4', { class: 'kt-ask-title', text: full.title }), h('p', { class: 'kt-ask-to', text: preparedNote(full, now) })]),
      lines.length ? h('ul', { class: 'kt-ask-effects' }, lines.map(line => h('li', { class: line.unsure ? 'is-unsure' : '' }, [line.text, line.unsure ? h('span', { class: 'kt-prep-unsure', text: ' (not certain)' }) : null]))) : null,
      draft ? h('div', { class: 'kt-ask-preview', tabindex: '0', 'aria-label': 'The drafted reply', text: draft }) : null,
      dry ? h('p', { class: 'kt-ask-to', text: dry }) : null, foot]);
    close.onclick = () => { host.replaceChildren(row()); host.querySelector('.kt-btn').focus(); };
    take.onclick = async () => {
      const said = foot.querySelector('.kt-ask-until');
      try { await copy(draft || lines.map(line => line.text).join('\n')); said.textContent = 'Copied. Nothing was sent.'; } catch { said.textContent = 'Could not copy. Select the words instead.'; }
    };
    away.onclick = async () => {
      away.disabled = true;
      try { await done(item.id); onDone?.(item.id); } catch (error) { away.disabled = false; node.querySelector('.ds-msg')?.remove(); foot.before(drawnMessage(plain(error), { kind: 'bad' })); }
    };
    return node;
  }
  host.append(row());
  return host;
}
