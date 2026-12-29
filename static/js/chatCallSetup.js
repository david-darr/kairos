// The call setup card (2.4.0; Designs/Call setup/spec.md): what a call in a chat shows, right above the prompt bar,
// when pressing Voice chat cannot start the call without the person: the one-time voice download, a blocked
// microphone, missing speech recognition, a voice that does not answer. It is not modal and nothing takes over the
// page; the old call screen never comes forward for a Chats call. The need comes from the call engine's snapshot
// (agentCall.js `setup`), and the buttons go back through its controls.setup().
import { el } from './api.js';
import { CALL_ICONS } from './chatCallIcons.js';

export const DOWNLOAD_PAGE = 'https://www.kairos-agents.com/#download';
const MB = bytes => Math.round(bytes / 1048576);
const MIC_LINES = {
  win32: 'Settings › Privacy & security › Microphone › Let desktop apps access your microphone',
  darwin: 'System Settings › Privacy & Security › Microphone › Kairos',
  browser: 'The icon left of the address › Microphone › Allow',
  other: "Allow the microphone for Kairos in your system's sound or privacy settings.",
};
const CANCEL = { id: 'cancel', label: 'Cancel' }, CLOSE = { id: 'cancel', label: 'Close' };
const gold = (id, label) => ({ id, label, gold: true });

/** Where the page runs, for the card's words: 'win32', 'darwin', 'browser' (no desktop shell) or 'other'. Pure. */
export function setupPlace(shell) {
  if (!shell?.callSetup) return 'browser';
  return ['win32', 'darwin'].includes(shell.callSetup.platform) ? shell.callSetup.platform : 'other';
}

/**
 * What the card shows for a need. Pure. `need` is the engine's `setup` ({ kind, ... }); `place` is setupPlace().
 * Returns { tone: 'plain' | 'gold', tile: 'gold' | 'red', icon, title, text, inset, progress, link, buttons, focus }.
 * At most one gold button, always last.
 */
export function setupCard(need, place = 'browser') {
  const base = { tone: 'gold', tile: 'red', icon: 'warning', title: '', text: '', inset: '', progress: null, link: false, buttons: [CANCEL], focus: '' };
  const card = patch => { const made = { ...base, ...patch }; made.focus ||= made.buttons.find(b => b.gold)?.id || made.buttons.at(-1).id; return made; };
  switch (need?.kind) {
    case 'download': {
      const total = Number(need.total) || 0, completed = Math.min(Number(need.completed) || 0, total || Infinity);
      const percent = total ? Math.min(100, Math.floor(completed / total * 100)) : 0;
      return card({ tone: 'plain', tile: 'gold', icon: 'download', title: 'Getting voice ready',
        text: 'A one-time download so Kairos can hear you. Your speech stays on this computer. The call starts when it finishes.',
        progress: { percent, known: !!total, left: total ? `${MB(completed)} of ${MB(total)} MB` : 'Starting…', right: total ? `${percent}%` : '' },
        link: !!need.gpuLink, buttons: [{ id: 'stopDownload', label: 'Stop download', quiet: true }, CANCEL], focus: 'cancel' });
    }
    // The voice is not here and this account may not download it (David, 2026-12-17): the words only, no Download
    // and no Stop download.
    case 'need-admin':
      return card({ tile: 'gold', icon: 'info', title: 'The voice is not downloaded yet', text: 'Ask an administrator for this computer to download the voice.', buttons: [CLOSE] });
    // No microphone at all (David, 2026-12-17).
    case 'no-mic':
      return card({ icon: 'micOff', title: "Kairos can't find a microphone", text: 'Plug one in or choose one in Settings, then try again.', buttons: [CANCEL, gold('retry', 'Try again')] });
    case 'download-failed':
      return card({ title: 'The voice download stopped', text: 'Check your internet connection.', buttons: [CANCEL, gold('retry', 'Try again')] });
    case 'mic-blocked': {
      const browser = place === 'browser', settings = place === 'win32' || place === 'darwin';
      return card({ icon: 'micOff', title: 'The microphone is blocked',
        text: browser ? 'This browser is not allowed to use it on this page. Allow it, then try again.' : 'Kairos is not allowed to use it. Turn it on in your system settings, then try again.',
        inset: MIC_LINES[place] || MIC_LINES.other,
        buttons: settings ? [CANCEL, { id: 'retry', label: 'Try again' }, gold('micSettings', 'Open settings')] : [CANCEL, gold('retry', 'Try again')] });
    }
    case 'speech-missing':
      return card({ tile: 'gold', icon: 'info', title: 'Calls are not available in this copy of Kairos',
        text: place === 'browser' ? 'Voice recognition is missing on the computer that runs Kairos. Update Kairos there to call.' : 'Voice recognition is missing. Update Kairos to call.',
        buttons: [CLOSE, gold('update', 'Update Kairos')] });
    case 'voice':
      return card({ icon: 'voiceOff', title: 'The voice is not connected',
        text: 'Kairos cannot reach the voice server it speaks with. Start it, or call with the built-in voice.',
        inset: [need.where, need.what].filter(Boolean).join(' · '), link: !!need.gpuLink,
        buttons: [CANCEL, { id: 'voiceSettings', label: 'Voice settings' }, gold('retry', 'Use the built-in voice')] });
    // The Kairos voices are not on this computer yet: asked once, before a call, and only on the person's press.
    case 'voice-offer':
      return card({ tone: 'plain', tile: 'gold', icon: 'voice', title: 'Kairos has better voices',
        text: `Eight natural voices that speak on this computer. One download, ${need.sizeMb} MB.`,
        buttons: [CANCEL, { id: 'skip', label: 'Call without them' }, gold('retry', 'Download')] });
    case 'voice-download': {
      const total = Number(need.total) || 0, completed = Math.min(Number(need.completed) || 0, total || Infinity), percent = total ? Math.min(100, Math.floor(completed / total * 100)) : 0;
      return card({ tone: 'plain', tile: 'gold', icon: 'download', title: 'Getting the Kairos voices', text: 'The call starts when they are here.',
        progress: { percent, known: !!total, left: total ? `${MB(completed)} of ${MB(total)} MB` : 'Starting…', right: total ? `${percent}%` : '' },
        buttons: [CANCEL, { id: 'skip', label: 'Call now' }], focus: 'cancel' });
    }
    case 'voice-download-failed':
      return card({ title: 'The voice download stopped', text: 'Check your internet connection. You can get the voices later in Settings › Speech and voice.', buttons: [CANCEL, gold('retry', 'Call without them')] });
    // The other blocks in today's code: the same card, words only (the spec's second table).
    case 'no-model':
      return card({ tile: 'gold', icon: 'info', title: 'Calls need a model', text: 'Add one, then call again.', buttons: [CANCEL, gold('retry', 'Add a model')] });
    case 'no-mic-window':
      return card({ icon: 'micOff', title: 'This window cannot use a microphone', text: 'Open Kairos in the desktop app to call.', buttons: [CLOSE] });
    case 'no-voice':
      return card({ icon: 'voiceOff', title: 'This device has no voice', text: 'Add one in your system speech settings, then call again.', buttons: [CANCEL, gold('voiceSettings', 'Voice settings')] });
    case 'not-answering':
      return card({ title: 'The call could not get ready', text: 'Check that Kairos is running, then try again.', buttons: [CANCEL, gold('retry', 'Try again')] });
    case 'realtime': {
      const [first, ...rest] = String(need.text || '').split(/(?<=\.)\s+/);
      return card({ tile: 'gold', icon: 'info', title: (first || 'Realtime voice').replace(/\.$/, ''), text: rest.join(' '), buttons: [CANCEL, gold('retry', 'Continue')] });
    }
    case 'tap':
      return card({ tile: 'gold', icon: 'mic', title: 'Tap to start the call', text: 'One tap lets Kairos use your microphone and speaker.', buttons: [CANCEL, gold('retry', 'Start')] });
    default:
      // Anything else the engine could not get past (a refused start): its own sentence.
      return card({ title: 'The call could not start', text: String(need?.text || ''), buttons: [CANCEL, gold('retry', 'Try again')] });
  }
}

/**
 * Can the microphone be opened now, without asking the person anything? Used when the Kairos window gets focus back
 * with "The microphone is blocked" open. In a browser it only tries once the browser says access is granted (it would
 * ask again otherwise); the desktop app never asks, so it just tries.
 */
export async function microphoneOpens(place, media = navigator.mediaDevices, permissions = navigator.permissions) {
  try {
    const said = await permissions?.query?.({ name: 'microphone' }).then(result => result.state, () => '');
    if (said === 'denied' || (place === 'browser' && said !== 'granted')) return false;
    const stream = await media.getUserMedia({ audio: true });
    for (const track of stream.getTracks()) track.stop();
    return true;
  } catch { return false; }
}

const goSettings = section => document.dispatchEvent(new CustomEvent('jarvis:navigate', { detail: { tab: 'settings', section } }));
// Settings > Models and voice > Speech and voice, at the graphics card row (inside More options > Advanced today).
export function openGraphicsRow(doc = document, tries = 30) {
  goSettings('speech');
  const look = left => {
    const row = doc.querySelector('.speech-runtime');
    if (!row) { if (left > 0) setTimeout(() => look(left - 1), 150); return; }
    for (let node = row.parentElement; node; node = node.parentElement) if (node.tagName === 'DETAILS') node.open = true;
    row.scrollIntoView({ block: 'center' });
    (row.querySelector('input, button') || row).focus?.({ preventScroll: true });
  };
  look(tries);
}

/**
 * The card on a chat's prompt bar. `bar` is the prompt bar, `button` the Voice chat button (gold while the card is
 * open; focus goes back to it), `actions`: cancel() ends the attempt, setup(name) presses an engine action,
 * `shell` is window.jarvis (the desktop app) or nothing.
 */
export function mountCallSetup({ bar, button, actions, shell = typeof window !== 'undefined' ? window.jarvis : null }) {
  const place = setupPlace(shell);
  const tile = el('span', { class: 'chat-call-setup-tile', 'aria-hidden': 'true' });
  const title = el('h3', { class: 'chat-call-setup-title' }), text = el('p', { class: 'chat-call-setup-text' });
  const close = el('button', { type: 'button', class: 'chat-call-setup-close', 'aria-label': 'Close', title: 'Close', onclick: () => actions.cancel() });
  close.innerHTML = CALL_ICONS.close;
  const fill = el('span', { class: 'chat-call-setup-fill' });
  const track = el('div', { class: 'chat-call-setup-track', role: 'progressbar', 'aria-label': 'Voice download', 'aria-valuemin': '0', 'aria-valuemax': '100' }, [fill]);
  const left = el('span', {}), right = el('span', {});
  const progress = el('div', { class: 'chat-call-setup-progress', hidden: true }, [track, el('div', { class: 'chat-call-setup-amount' }, [left, right])]);
  const inset = el('p', { class: 'chat-call-setup-inset', hidden: true });
  const link = el('button', { type: 'button', class: 'chat-call-setup-link', hidden: true, onclick: () => press('graphics') });
  link.innerHTML = CALL_ICONS.chip; link.append(el('span', { text: 'Faster speech on your graphics card' }));
  const buttons = el('div', { class: 'chat-call-setup-buttons' });
  const foot = el('div', { class: 'chat-call-setup-foot' }, [buttons]);
  const said = el('span', { class: 'chat-call-setup-said', role: 'status', 'aria-live': 'polite' });
  const root = el('section', { class: 'chat-call-setup', role: 'group', 'aria-label': 'Call setup', hidden: true }, [
    el('div', { class: 'chat-call-setup-top' }, [tile, el('div', { class: 'chat-call-setup-words' }, [title, text]), close]), progress, inset, foot, said]);
  bar.append(root);
  let shown = '', busy = false;

  async function press(id) {
    if (busy) return;
    if (id === 'cancel') { actions.cancel(); return; }
    if (id === 'retry' || id === 'stopDownload' || id === 'skip') { busy = true; try { await actions.setup(id); } finally { busy = false; } return; }
    // The system's microphone page; the card stays open and checks again when the window has focus back.
    if (id === 'micSettings') { shell?.callSetup?.openMicSettings?.(); return; }
    if (id === 'update') {
      // The built-in updater; where there is none (a browser, Remote Access, a development copy), the download page.
      const started = await Promise.resolve(shell?.callSetup?.update?.()).catch(() => null);
      if (!started?.ok) window.open(DOWNLOAD_PAGE, '_blank', 'noopener');
      actions.cancel(); return;
    }
    // Settings: the card closes and the attempt ends; a download in progress carries on in the background.
    if (id === 'voiceSettings') { actions.cancel(); goSettings('speech'); return; }
    if (id === 'graphics') { actions.cancel(); openGraphicsRow(); }
  }
  root.addEventListener('keydown', event => { if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); actions.cancel(); } });
  const onButtonKey = event => { if (event.key === 'Escape' && shown) { event.preventDefault(); actions.cancel(); } };
  button?.addEventListener('keydown', onButtonKey);
  // Back from the system's settings: if the microphone opens now, the call starts by itself.
  const onFocus = async () => { if (shown === 'mic-blocked' && !busy && await microphoneOpens(place) && shown === 'mic-blocked') press('retry'); };
  window.addEventListener('focus', onFocus);

  function show(need) {
    const card = setupCard(need, place), opening = !shown, changed = shown !== need.kind;
    shown = need.kind;
    root.dataset.kind = need.kind; root.dataset.tone = card.tone; tile.dataset.tone = card.tile; tile.innerHTML = CALL_ICONS[card.icon] || CALL_ICONS.warning;
    title.textContent = card.title; text.textContent = card.text; text.hidden = !card.text;
    progress.hidden = !card.progress;
    if (card.progress) {
      fill.style.width = `${card.progress.percent}%`; left.textContent = card.progress.left; right.textContent = card.progress.right;
      if (card.progress.known) track.setAttribute('aria-valuenow', String(card.progress.percent)); else track.removeAttribute('aria-valuenow');
    }
    inset.hidden = !card.inset; inset.textContent = card.inset;
    link.hidden = !card.link;
    // The link: at the left of the download card's buttons; on its own line above the voice card's.
    if (need.kind === 'download') foot.prepend(link); else root.insertBefore(link, foot);
    if (changed) {
      buttons.replaceChildren(...card.buttons.map(b => el('button', { type: 'button', class: `chat-call-setup-button${b.gold ? ' is-gold' : b.quiet ? ' is-quiet' : ''}`, 'data-action': b.id, text: b.label, onclick: () => press(b.id) })));
      said.textContent = card.title;   // a change of state is announced once
    }
    root.hidden = false; bar.classList.add('has-call-setup'); button?.classList.add('is-call-setup');
    if (opening || changed) buttons.querySelector(`[data-action="${card.focus}"]`)?.focus({ preventScroll: true });
  }
  function hide() {
    if (!shown) return;
    const inside = root.contains(document.activeElement);
    shown = ''; root.hidden = true; bar.classList.remove('has-call-setup'); button?.classList.remove('is-call-setup'); said.textContent = '';
    if (inside) button?.focus({ preventScroll: true });
  }
  return {
    root, isOpen: () => !!shown,
    /** Follow the engine's snapshot: its `setup` need, or none. */
    update(snap) { if (snap?.setup && !snap.active) show(snap.setup); else hide(); },
    remove() { hide(); window.removeEventListener('focus', onFocus); button?.removeEventListener('keydown', onButtonKey); root.remove(); },
  };
}
