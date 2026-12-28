// The row under a team room's prompt bar (Bots spec, 2.4.0 step A): on the left "To Nora", who gets the message (the lead
// unless you pick or @mention someone; botsRoomToModel.js mirrors the server's choice), on the right the usage ring for the
// lead's model. No model button: each bot has its own. The chip opens a menu of the room's members and Everyone; a pick
// starts the draft with that @mention, which is how the server routes it.
import { el } from './api.js';
import { mountUsageRing } from './chatUsageRing.js';
import { recipient, addressTo } from './botsRoomToModel.js';

// options: room() -> the room as the view holds it; text() -> the draft's text; setText(text); readState(sessionId) -> the
//   seat's /api/bot-chat state (for the lead's model connection)
export function mountRoomTo({ room, text, setText, readState }) {
  const ring = mountUsageRing({ placement: 'foot' });
  const label = el('span', { class: 'bots-room-to-label' });
  const chip = el('button', { type: 'button', class: 'chat-prompt-chip bots-room-to', 'aria-haspopup': 'menu', 'aria-expanded': 'false' }, [label]);
  const menu = el('div', { class: 'bots-room-to-menu', role: 'menu', 'aria-label': 'Send to', hidden: true });
  const root = el('div', { class: 'chat-under bots-room-under', role: 'group', 'aria-label': 'Who gets the message, and usage' }, [
    el('div', { class: 'chat-under-start' }, [chip, menu]), el('div', { class: 'chat-under-end' }, [ring.button])]);
  let leadSeat = null, disposed = false, generation = 0;

  function paint() {
    const now = recipient(text(), room());
    label.textContent = now.label;
    chip.dataset.how = now.how;
    chip.setAttribute('aria-label', `${now.label}. Choose who gets the message`);
  }
  async function readLead() {
    const r = room();
    const leadId = r?.default_responder?.kind === 'member' ? r.default_responder.bot_id : null;
    const seat = (r?.members || []).find(m => m.bot_id === leadId)?.seat_session_id || null;
    if (seat === leadSeat) return;
    leadSeat = seat;
    const mine = ++generation;
    const state = seat ? await readState(seat).catch(() => null) : null;
    if (disposed || mine !== generation) return;
    ring.setEndpoint(state?.model?.endpoint_id || null);
  }
  const close = () => { menu.hidden = true; chip.setAttribute('aria-expanded', 'false'); document.removeEventListener('pointerdown', outside, true); };
  const outside = event => { if (!root.contains(event.target)) close(); };
  function open() {
    const r = room(), members = r?.members || [], now = recipient(text(), r);
    const row = (name, who, current) => el('button', { type: 'button', role: 'menuitemradio', class: 'bots-room-to-row', 'aria-checked': String(current),
      onclick: () => { setText(addressTo(text(), who, members)); close(); paint(); } }, [el('span', { text: name })]);
    menu.replaceChildren(...members.map(m => row(m.name, m, now.how !== 'everyone' && now.ids.length === 1 && now.ids[0] === m.bot_id)),
      row('Everyone', 'everyone', now.how === 'everyone'));
    menu.hidden = false; chip.setAttribute('aria-expanded', 'true');
    document.addEventListener('pointerdown', outside, true);
    menu.querySelector('[aria-checked="true"], button')?.focus();
  }
  chip.addEventListener('click', () => (menu.hidden ? open() : close()));
  menu.addEventListener('keydown', event => {
    const rows = [...menu.querySelectorAll('button')], at = rows.indexOf(document.activeElement);
    if (event.key === 'Escape') { event.preventDefault(); close(); chip.focus(); }
    else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') { event.preventDefault(); rows[(at + (event.key === 'ArrowDown' ? 1 : -1) + rows.length) % rows.length]?.focus(); }
  });
  return {
    root,
    // The draft or the room changed.
    update() { paint(); readLead(); },
    replied: () => ring.refresh(),
    dispose() { disposed = true; close(); ring.dispose(); },
  };
}
