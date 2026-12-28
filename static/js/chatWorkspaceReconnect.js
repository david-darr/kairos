// The Workspace card when the chat's pinned folder is gone (2.4.0 Workspace §2, host feature workspace_reconnect), as
// drawn in Designs/Undrawn screens §3: say which folder, and offer Reconnect. The desktop app uses its folder picker; a
// browser types the path. "Check again" looks at the old place once more (a drive plugged back in). The server vets the
// folder as pinning does, and only an admin may. Styles: ../css/drawn-states.css (.cw-gone).
import { api, el } from './api.js';
import { drawnIcon, drawnMessage } from './drawnIcons.js';

const clean = error => String(error?.message || '').replace(/^\d{3}:\s*/, '').trim();

/**
 * @param base    the chat's workspace address
 * @param name    the folder's last name (never its path)
 * @param onDone  the folder is back: draw the Workspace again
 */
export function reconnectCard({ base, name, onDone }) {
  const again = el('button', { type: 'button', class: 'ds-btn cw-gone-check', text: 'Check again' });
  const pick = el('button', { type: 'button', class: 'ds-btn is-gold cw-gone-pick' }, [drawnIcon('folder', 14), el('span', { text: 'Reconnect' })]);
  const field = el('input', { type: 'text', class: 'cw-gone-path', 'aria-label': 'Folder path', placeholder: 'C:\\Users\\you\\Projects\\site', spellcheck: 'false', autocomplete: 'off' });
  const go = el('button', { type: 'button', class: 'ds-btn is-gold cw-gone-go', text: 'Use this folder' });
  const form = el('div', { class: 'cw-gone-form', hidden: true }, [el('span', { class: 'cw-gone-label', text: 'Folder path', 'aria-hidden': 'true' }),
    el('div', { class: 'cw-gone-line' }, [field, go])]);
  const actions = el('div', { class: 'cw-gone-actions' }, [pick, again]);
  const looking = el('span', { class: 'cw-gone-looking', role: 'status', hidden: true }, [el('span', { class: 'ds-ring' }), el('span', { text: 'Looking for the folder' })]);
  const buttons = [again, pick, go];
  const group = el('div', { class: 'cw-gone', role: 'group', 'aria-label': 'Folder missing' }, [
    el('span', { class: 'cw-gone-tile', 'aria-hidden': 'true' }, [drawnIcon('folder', 20)]),
    el('h2', { class: 'cw-gone-title', text: 'This chat\u2019s folder is gone' }),
    el('p', { class: 'cw-gone-text', text: `${name ? `\u201c${name}\u201d` : 'It'} was moved, renamed or deleted. Choose where it is now. Nothing else in the chat changes.` }),
    form, actions, looking]);

  // A refused path is said under its field (which turns red); everything else under the buttons.
  let note = null;
  const say = (text, { atField = false } = {}) => {
    note?.remove(); note = null;
    field.removeAttribute('aria-invalid');
    if (!text) return;
    note = drawnMessage(text, { kind: 'bad' });
    note.classList.add('cw-gone-note');
    if (atField) { field.setAttribute('aria-invalid', 'true'); form.append(note); }
    else { note.classList.add('is-center'); group.append(note); }
  };

  async function send(path, { typed = false } = {}) {
    say(''); buttons.forEach(button => { button.disabled = true; });
    looking.hidden = typed;
    try {
      const found = await api(`${base}/reconnect`, { method: 'POST', toast: false, body: JSON.stringify(path ? { path } : {}) });
      if (found?.state === 'ok') { onDone?.(); return; }
      say('That folder cannot be used.', { atField: typed });
    } catch (error) {
      const why = clean(error) || 'Could not reconnect. Try again.';
      // An answer that is not the server's own words (Kairos could not be reached) gets the plain line.
      const reached = !(error instanceof TypeError) && !/failed to fetch/i.test(why);
      say(reached ? why : 'Could not reconnect. Try again.', { atField: typed && why === 'That folder cannot be used.' });
    }
    finally { buttons.forEach(button => { button.disabled = false; }); looking.hidden = true; }
  }
  again.onclick = () => send(null);
  pick.onclick = async () => {
    if (!window.jarvis?.pickVaultFolder) {
      // The browser: the field takes Reconnect's place, and Check again goes quiet under it.
      say(''); form.hidden = false; pick.hidden = true; again.classList.add('is-quiet'); field.focus(); return;
    }
    const folder = await window.jarvis.pickVaultFolder().catch(() => null);
    if (folder) send(folder);
  };
  go.onclick = () => { if (field.value.trim()) send(field.value.trim(), { typed: true }); else field.focus(); };
  field.addEventListener('keydown', event => { if (event.key === 'Enter') { event.preventDefault(); go.click(); } });
  field.addEventListener('input', () => say(''));

  return group;
}
