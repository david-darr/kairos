import { api } from './api.js';
import { h, Button, loadBotsCss } from './botsUi.js';

export function renderVoiceNoteRow(message, ctx = {}) {
  loadBotsCss('/static/css/bots-voice.css');
  const note = message.voice_note || {};
  const safe = value => typeof value === 'string' && /^\/api\/bot-voice\/notes\/[a-f0-9]{32}\/(audio|transcript)$/.test(value);
  const root = h('section', { class: 'bots-voice-note', 'data-section': 'voice-note', 'aria-label': 'Voice note' });
  if (!safe(note.url)) {
    if (document.documentElement?.classList?.contains('bots-v24')) { root.classList.add('bv-vn', 'is-gone'); root.append(waveIcon(), h('span', { text: 'This voice note is unavailable.' })); }
    else root.append(h('p', { text: 'This voice note is unavailable.' }));
    return root;
  }
  const audio = h('audio', { controls: true, preload: 'metadata', src: note.url, 'aria-label': 'Play voice note' });
  const transcript = h('p', { hidden: true, class: 'bots-voice-transcript' });
  let dead = false, loaded = false;
  const abort = new AbortController();
  const toggle = Button({ label: 'Show transcript', onClick: async () => {
    const open = transcript.hidden; transcript.hidden = !open;
    toggle.textContent = open ? 'Hide transcript' : 'Show transcript'; toggle.setAttribute('aria-expanded', String(open));
    if (!open || loaded) return;
    transcript.textContent = 'Loading transcript...';
    try {
      if (!safe(note.transcript_url)) throw new Error('Unavailable');
      const data = await api(note.transcript_url, { signal: abort.signal, toast: false });
      if (!dead) { transcript.textContent = data.transcript; loaded = true; }
    } catch { if (!dead) transcript.textContent = 'Transcript could not load. Close and try again.'; }
  } });
  toggle.setAttribute('aria-expanded', 'false');
  if (document.documentElement?.classList?.contains('bots-v24')) drawn(root, audio, toggle, transcript, note);
  else root.append(audio, toggle, transcript);
  root.destroy = () => { if (dead) return; dead = true; abort.abort(); audio.pause(); audio.removeAttribute('src'); audio.load(); };
  ctx.signal?.addEventListener('abort', root.destroy, { once: true });
  return root;
}

// 2.4.0 as drawn (bots_redesign; Designs/Bots spec "Seventh set", voice notes): a tile with a gold play button, the waveform
// (bars from the note's address, so a note always draws the same; the played part in gold), the length, and Show / Hide
// transcript; the transcript opens under a line in the same tile.
function waveIcon() {
  const ns = 'http://www.w3.org/2000/svg', svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 16 16'); svg.setAttribute('width', '14'); svg.setAttribute('height', '14'); svg.setAttribute('aria-hidden', 'true');
  svg.innerHTML = '<path d="M3 6v4M6 4v8M9 6v4M12 7v2" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" fill="none"/>';
  return svg;
}
function drawn(root, audio, toggle, transcript, note) {
  root.classList.add('bv-vn');
  audio.removeAttribute('controls'); audio.hidden = true;
  let seed = 0;
  for (const ch of String(note.url)) seed = (seed * 31 + ch.charCodeAt(0)) >>> 0;
  const bars = Array.from({ length: 40 }, () => { seed = (seed * 1103515245 + 12345) >>> 0; return 4 + (seed >>> 16) % 17; });
  const wave = h('span', { class: 'bv-vn-wave', 'aria-hidden': 'true' }, bars.map(px => { const bar = h('i'); bar.style.height = `${px}px`; return bar; }));
  const play = h('button', { type: 'button', class: 'bv-vn-play rd-press', 'aria-label': 'Play voice note' });
  const paintPlay = () => { const on = !audio.paused; play.setAttribute('aria-label', on ? 'Pause voice note' : 'Play voice note');
    play.innerHTML = on ? '<svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true"><path d="M5 3.5v9M11 3.5v9" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>'
      : '<svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true"><path d="M5.5 3.8v8.4L12 8z" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"/></svg>'; };
  play.addEventListener('click', () => { if (audio.paused) audio.play().catch(() => {}); else audio.pause(); });
  const time = h('span', { class: 'bv-vn-time' });
  const clock = s => (Number.isFinite(s) ? `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}` : '');
  const known = Number(note.seconds ?? note.duration_s ?? note.duration) || 0;   // the voice tool stores `seconds` (services/bot_voice.py)
  time.textContent = clock(known);
  audio.addEventListener('loadedmetadata', () => { if (!known && Number.isFinite(audio.duration)) time.textContent = clock(audio.duration); });
  audio.addEventListener('timeupdate', () => { const at = audio.duration ? audio.currentTime / audio.duration : 0; [...wave.children].forEach((bar, i) => bar.classList.toggle('is-played', i / bars.length < at)); });
  ['play', 'pause', 'ended'].forEach(event => audio.addEventListener(event, paintPlay));
  paintPlay();
  toggle.className = 'bv-quiet-link rd-press';
  transcript.classList.add('bv-vn-text');
  root.append(h('div', { class: 'bv-vn-row' }, [play, wave, time, toggle]), transcript, audio);
}
