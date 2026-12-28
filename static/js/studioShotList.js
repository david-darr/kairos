// Studio's shot list (Studio Film and Video Upgrade plan, S7): the video as a storyboard, one card per shot (every beat
// kind) with a thumbnail drawn from that shot, its timing, its camera and how it hands to the next shot. A card opens
// the shot in the Beat form; Earlier and Later (or a drag, or Alt + Up and Down) reorder; Regenerate redraws its
// thumbnail and makes the shot's own short video (core/video_shots.py) with its stretch of the real soundtrack.
// Thumbnails are cached by what they show (studioShotListModel.thumbKey) and drawn one at a time, so a changed shot is
// drawn again and the others are not. The words and keys are in studioShotListModel.js.
import { el } from './api.js';
import * as S from './studioShotListModel.js';
import { renderOver } from './studioEditorModel.js';

const THUMBS = new Map();   // thumbnail key -> data URL, kept for this app session (a reopened video draws nothing twice)
const LIMIT = 240;
const clock = t => `${Math.floor(t / 60)}:${(t % 60).toFixed(1).padStart(4, '0')}`;

// actions: open(index), move(from, to), regenerate(index), thumbnail(beat, aspect) -> Promise<data URL>
export function createShotList(actions) {
  const head = el('div', { class: 'ste-shots-head' });
  const grid = el('div', { class: 'ste-shot-grid', role: 'list', 'aria-label': 'Shot list' });
  const node = el('div', { class: 'ste-shots-body' }, [head, grid]);
  let routeOpen = false, queue = [], drawing = false, wanted = new Set(), last = null, playing = -1, generation = 0;

  async function pump() {
    if (drawing) return;
    drawing = true;
    try {
      while (queue.length) {
        const job = queue.shift();
        if (!wanted.has(job.key) || THUMBS.has(job.key)) { fill(job.key); continue; }
        try {
          const url = await actions.thumbnail(job.beat, job.aspect);
          THUMBS.set(job.key, url);
          if (THUMBS.size > LIMIT) THUMBS.delete(THUMBS.keys().next().value);
        } catch (error) {
          for (const box of grid.querySelectorAll(`[data-thumb-key="${job.key}"]`)) { box.dataset.thumb = 'failed'; box.replaceChildren(el('span', { class: 'meta', text: 'No thumbnail: ' + error.message })); }
          continue;
        }
        fill(job.key);
      }
    } finally { drawing = false; }
  }
  function fill(key) {
    const url = THUMBS.get(key);
    if (!url) return;
    for (const box of grid.querySelectorAll(`[data-thumb-key="${key}"]`)) {
      if (box.dataset.thumb === 'ready' && box.querySelector('img')?.src === url) continue;
      box.dataset.thumb = 'ready';
      box.replaceChildren(el('img', { src: url, alt: box.dataset.alt || '' }));
    }
  }

  // state: {p, clips, selected, aspect, segments, jobs, routeLine, note}
  function draw(state) {
    last = state; generation++;
    const { p, clips, selected, aspect } = state;
    const sum = clips.length ? clips.at(-1).end : 0;
    head.replaceChildren(el('p', { class: 'ste-shots-count' }, [el('strong', { text: `${p.beats.length} ${p.beats.length === 1 ? 'shot' : 'shots'}` }),
      el('span', { class: 'meta', text: ` · ${clock(sum)} · ${aspect}` })]),
    el('details', { class: 'ste-shots-route', open: routeOpen }, [el('summary', { text: "How a shot's own video is made" }),
      el('p', { class: 'meta', 'data-shots-route': '', text: state.routeLine || '' })]));
    head.querySelector('details').addEventListener('toggle', event => { routeOpen = event.target.open; });
    if (state.note) head.append(el('p', { class: 'meta', role: 'status', text: state.note }));
    wanted = new Set();
    grid.style.setProperty('--ste-thumb-w', { '9:16': '78px', '1:1': '112px' }[aspect] || '144px');
    const cards = p.beats.map((beat, index) => card(beat, index, p.beats[index + 1], clips[index], index === selected, state));
    // The cards are drawn again after each save: keep the keyboard on the same control of the same shot.
    const active = grid.contains(document.activeElement) ? document.activeElement : null;
    const heldId = active?.closest('.ste-shot')?.dataset.beatId;
    const heldAt = active ? [...active.closest('.ste-shot')?.querySelectorAll('button') || []].indexOf(active) : -1;
    grid.replaceChildren(...cards);
    if (heldId && heldAt >= 0) {
      const again = cards.find(node => node.dataset.beatId === heldId)?.querySelectorAll('button')[heldAt];
      (again && !again.disabled ? again : cards.find(node => node.dataset.beatId === heldId)?.querySelector('.ste-shot-pick'))?.focus({ preventScroll: true });
    }
    queue = queue.filter(job => wanted.has(job.key));
    pump();
    setPlaying(playing, true);
  }

  function card(beat, index, next, clip, on, state) {
    const n = index + 1, label = S.KIND_WORDS[beat.kind] || beat.kind, title = clip.label;
    const key = S.thumbKey(state.p, beat, state.aspect);
    wanted.add(key);
    const thumb = el('div', { class: 'ste-shot-thumb', 'data-thumb-key': key, 'data-thumb': THUMBS.has(key) ? 'ready' : 'drawing', 'data-alt': `Shot ${n}: ${title}` },
      [THUMBS.has(key) ? el('img', { src: THUMBS.get(key), alt: `Shot ${n}: ${title}` }) : el('span', { class: 'meta', text: 'Drawing the thumbnail...' })]);
    thumb.style.aspectRatio = state.aspect.replace(':', ' / ');
    if (!THUMBS.has(key) && !queue.some(job => job.key === key)) queue.push({ key, beat: structuredClone(beat), aspect: state.aspect });
    const pick = el('button', { type: 'button', class: 'ste-shot-pick', 'aria-pressed': String(on), 'aria-label': `Open shot ${n}, ${label}: ${title}` }, [thumb, el('span', { class: 'ste-shot-n', 'aria-hidden': 'true', text: String(n) })]);
    pick.addEventListener('click', () => actions.open(index));
    const facts = el('dl', { class: 'ste-shot-facts' }, [
      el('dt', { text: 'Time' }), el('dd', { 'data-fact': 'time', text: `${clock(clip.start)} to ${clock(clip.end)} (${clip.seconds.toFixed(1)} s${clip.narrated ? ', its line' : ''})` }),
      el('dt', { text: 'Camera' }), el('dd', { 'data-fact': 'camera', text: S.cameraWords(beat) }),
      el('dt', { text: 'Into next' }), el('dd', { 'data-fact': 'into', text: S.intoWords(beat, next) })]);
    const segment = segmentRow(beat, index, state);
    const buttons = el('div', { class: 'studio-actions ste-shot-actions' }, [
      el('button', { type: 'button', class: 'btn', text: 'Open', 'aria-label': `Open shot ${n} in the Beat form`, onclick: () => actions.open(index) }),
      el('button', { type: 'button', class: 'btn', text: 'Regenerate', 'aria-label': `Regenerate shot ${n}: its thumbnail and its own video`, 'data-regenerate': beat.id,
        disabled: !!(state.jobs?.[beat.id] && !renderOver(state.jobs[beat.id])), onclick: () => actions.regenerate(index) }),
      el('button', { type: 'button', class: 'btn quiet', text: 'Earlier', 'aria-label': `Move shot ${n} earlier`, disabled: index === 0, onclick: () => actions.move(index, index - 1) }),
      el('button', { type: 'button', class: 'btn quiet', text: 'Later', 'aria-label': `Move shot ${n} later`, disabled: index === state.p.beats.length - 1, onclick: () => actions.move(index, index + 1) })]);
    const node = el('article', { class: 'ste-shot' + (on ? ' selected' : ''), role: 'listitem', draggable: 'true', 'data-index': index, 'data-beat-id': beat.id, 'data-kind': beat.kind,
      'aria-label': `Shot ${n} of ${state.p.beats.length}` }, [pick, el('div', { class: 'ste-shot-body' }, [
        el('div', { class: 'ste-shot-head' }, [el('strong', { text: `${n}. ${label}` }), el('span', { class: 'ste-shot-title', text: title })]), facts, segment, buttons])]);
    node.addEventListener('dragstart', event => event.dataTransfer.setData('text/plain', String(index)));
    node.addEventListener('dragover', event => event.preventDefault());
    node.addEventListener('drop', event => { event.preventDefault(); const from = Number(event.dataTransfer.getData('text/plain')); if (Number.isInteger(from) && from !== index) actions.move(from, index); });
    node.addEventListener('keydown', event => {
      if (event.altKey && ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(event.key)) {
        event.preventDefault(); event.stopPropagation(); actions.move(index, index + (['ArrowUp', 'ArrowLeft'].includes(event.key) ? -1 : 1));
      }
    });
    return node;
  }

  // The shot's own video: being made, made (still showing this shot, or out of date), or failed with why.
  function segmentRow(beat, index, state) {
    const job = state.jobs?.[beat.id], made = state.segments?.[beat.id], row = el('div', { class: 'ste-shot-video', 'data-segment': '' });
    const n = index + 1;
    if (job && !renderOver(job)) {
      const frames = /^rendering (\d+)\/(\d+)/.exec(job.status);
      row.dataset.segment = 'making';
      row.append(el('span', { class: 'meta', role: 'status', text: frames ? `Making the shot's video: ${Math.round(frames[1] / frames[2] * 100)}%` : `Making the shot's video: ${job.status}` }));
      if (frames) row.append(el('progress', { max: frames[2], value: frames[1], 'aria-label': `Frames made for shot ${n}` }));
      return row;
    }
    if (job?.status?.startsWith('failed:') || job?.error) {
      row.dataset.segment = 'failed';
      row.append(el('span', { class: 'studio-error', role: 'alert', text: `The shot's video could not be made: ${job.error || job.status.slice(8)}` }));
      return row;
    }
    if (!made) { row.dataset.segment = 'none'; row.append(el('span', { class: 'meta', text: 'No video of this shot yet.' })); return row; }
    row.dataset.segment = made.current ? 'current' : 'stale';
    const player = el('video', { class: 'ste-shot-player', src: made.url, controls: true, preload: 'metadata', playsinline: true, 'aria-label': `Video of shot ${n}` });
    player.hidden = !state.open?.has(beat.id);
    const toggle = el('button', { type: 'button', class: 'btn quiet', text: player.hidden ? 'Play its video' : 'Hide its video', 'aria-label': `${player.hidden ? 'Play' : 'Hide'} the video of shot ${n}`,
      onclick: () => {
        player.hidden = !player.hidden;
        if (player.hidden) { state.open?.delete(beat.id); player.pause(); } else { state.open?.add(beat.id); player.play().catch(() => {}); }
        toggle.textContent = player.hidden ? 'Play its video' : 'Hide its video';
        toggle.setAttribute('aria-label', `${player.hidden ? 'Play' : 'Hide'} the video of shot ${n}`);
      } });
    row.append(el('span', { class: 'meta', text: made.current ? `Its video is up to date (${Number(made.seconds || 0).toFixed(1)} s, with sound).` : 'Its video is out of date: the shot or a neighbour changed.' }), toggle, player);
    return row;
  }

  // The card under the playhead gets a mark while the preview plays.
  function setPlaying(index, force = false) {
    if (index === playing && !force) return;
    playing = index;
    for (const node of grid.children) node.classList.toggle('playing', Number(node.dataset.index) === index);
  }
  return { node, draw, setPlaying, forget: key => THUMBS.delete(key), redraw: () => last && draw(last), get generation() { return generation; } };
}
