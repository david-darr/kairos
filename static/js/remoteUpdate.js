// Restart to update, from a signed-in browser or phone (host feature remote_update; routes/remote_update_routes.py),
// as drawn in Designs/Undrawn screens §1. Draws nothing unless an admin's computer has an update downloaded. After the
// restart it waits for Kairos to answer again and says which version is running. Styles: ../css/drawn-states.css.
import { api, el } from './api.js';
import { drawnIcon, drawnMessage } from './drawnIcons.js';
import { requestRecentAuth } from './recentAuth.js';

// Never the shared, briefly remembered read: after the restart the answer must be the new one.
const ask = () => api('/api/update/status', { cache: 'no-store' }).catch(() => null);
const busyIcon = line => (/repl/.test(line) ? 'chat' : /video/.test(line) ? 'video' : /call/.test(line) ? 'call' : 'tasks');

export function mountRemoteUpdate(host, { every = 3000, giveUp = 300000, status = ask, reload = () => location.reload() } = {}) {
  const card = el('div', { class: 'ru-card' });
  const section = el('section', { class: 'ru', 'aria-label': 'Update' }, [el('h2', { class: 'ru-head', text: 'Update' }), card]);

  // The one row: an icon tile, the title and its note, and at most one button. `extra` sits under it.
  function show({ icon = 'download', tone = '', title, note, button = null, extra = null }) {
    const tile = el('span', { class: `ru-tile${tone ? ` is-${tone}` : ''}`, 'aria-hidden': 'true' },
      [icon === 'ring' ? el('span', { class: 'ds-ring' }) : drawnIcon(icon)]);
    card.classList.toggle('is-bad', tone === 'bad');
    card.replaceChildren(...[el('div', { class: 'ru-row' }, [tile,
      el('div', { class: 'ru-text', role: 'status' }, [el('span', { class: 'ru-title', text: title }), el('span', { class: 'ru-note', text: note })]),
      button].filter(Boolean)), extra].filter(Boolean));
  }
  const action = (text, onclick) => el('button', { type: 'button', class: 'ds-btn is-gold', text, onclick });

  function back(version) {
    show({ icon: 'check', tone: 'good', title: `Kairos ${version} is running`, note: 'Reload to use the new version here.', button: action('Reload this page', reload) });
  }
  function lost(version) {
    const again = el('button', { type: 'button', class: 'ds-btn', text: 'Check again' });
    // Looks again; never asks for another restart.
    again.onclick = async () => {
      again.disabled = true;
      const now = await status();
      if (now?.current === version) back(version); else again.disabled = false;
    };
    show({ icon: 'alert', tone: 'bad', title: 'Kairos has not come back yet', note: 'The new version is not answering. Check the computer it runs on.', button: again });
  }
  async function wait(version) {
    show({ icon: 'ring', title: `Restarting into ${version}`, note: 'This page will say when Kairos is back.' });
    const until = Date.now() + giveUp;
    while (Date.now() < until && section.isConnected) {
      await new Promise(resolve => setTimeout(resolve, every));
      const now = await status();   // fails while Kairos is closed: that is the restart
      if (now?.current === version) { back(version); return; }
    }
    lost(version);
  }

  const busyBox = lines => {
    const one = lines.length === 1 && /^1 /.test(lines[0]);
    return el('div', { class: 'ru-busy', role: 'status' }, [
      el('p', { class: 'ru-busy-title', text: 'Not restarting yet' }),
      el('ul', {}, lines.map(line => el('li', {}, [drawnIcon(busyIcon(line), 15), el('span', { text: line })]))),
      el('p', { class: 'ru-busy-after', text: `Try again when ${one ? 'that is' : 'these are'} done.` })]);
  };

  function ready(state, extra = null) {
    // One question: what happens, the password, and the button (David, 2026-12-22).
    const button = action('Restart to update', async () => {
      button.disabled = true;
      try {
        const proof = await requestRecentAuth(`Restart into ${state.ready}?`, {
          message: `Kairos closes on its computer, installs ${state.ready} and opens again. This page loses its connection for a few minutes.`,
          confirmLabel: 'Restart to update' });
        if (!proof) { button.disabled = false; return; }
        await api('/api/update/restart', { method: 'POST', toast: false, headers: { 'Content-Type': 'application/json', ...proof }, body: JSON.stringify({ version: state.ready }) });
      } catch (error) {
        await refused(state, String(error.message).replace(/^\d+:\s*/, ''));
        return;
      }
      wait(state.ready);
    });
    show({ title: `Kairos ${state.ready} is ready`, note: `Downloaded on the computer Kairos runs on. It is running ${state.current}.`, button, extra });
  }

  // A refusal keeps the card and says why under it. The status is read again, so a newer download is what the card
  // then names (and what the next press asks for).
  async function refused(state, why) {
    const now = await status();
    const next = now?.ready ? { ...state, ready: now.ready, current: now.current || state.current } : state;
    if (/^Not restarting yet/.test(why) && now?.busy?.length) ready(next, busyBox(now.busy));
    else ready(next, drawnMessage(why || 'That did not work. Try again.', { kind: '' }));
  }

  return status().then(state => {
    if (!state?.enabled || !state.ready) return host.replaceChildren();
    host.replaceChildren(section);
    if (state.requested === state.ready) wait(state.ready); else ready(state);
  });
}
