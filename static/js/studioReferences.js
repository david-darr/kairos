// Studio's reference videos (2.4.0 gaps, hosts features studio_references and studio_style_traits, both off): reading one
// with its progress and a Cancel (POST /api/tab-studio/references, GET and POST .../cancel), its traits each on or off with what
// it rests on (GET /api/style-references/{id}/traits, POST .../select), and a style's sample beside its reference at matched
// points (GET /api/style-references/{id}/compare). Create's Reference popup and the style page draw these; studioContentModel.js
// has the words and the sums. A link is context only and never reaches any of these routes.
import { el } from './api.js';
import { call } from './studioPages.js';
import * as M from './studioContentModel.js';

const BASE = '/api/tab-studio';
export const POLL = { ms: 1200 };

let styles;
export function loadReferenceStyles() {
  styles ||= new Promise(resolve => {
    const link = el('link', { rel: 'stylesheet', href: '/static/css/studio-references.css' });
    link.addEventListener('load', () => resolve(), { once: true }); link.addEventListener('error', () => resolve(), { once: true });
    document.head.append(link);
  });
  return styles;
}

// One reading of an uploaded video: starts it, follows it until it ends, can be cancelled. listeners get the latest record.
export function startReading(attachmentId, { onStart, startAt = 0 } = {}) {
  const listeners = new Set();
  let ref = { status: 'queued', progress: 0 }, stopped = false, timer = 0;
  const publish = next => { ref = { ...ref, ...next }; for (const fn of [...listeners]) fn(ref); };
  const follow = async () => {
    if (stopped || M.referenceEnded(ref)) return;
    try {
      const read = await call(`${BASE}/references/${ref.reference_id}`);
      if (M.referenceEnded(ref)) return;   // cancelled while this read was on its way: its older answer changes nothing
      publish(read);
    } catch (error) { if (!stopped && !M.referenceEnded(ref)) publish({ status: 'failed', error: error.message || 'Could not read this video' }); return; }
    if (!stopped && !M.referenceEnded(ref)) timer = setTimeout(follow, POLL.ms);
  };
  const begin = (async () => {
    try {
      const started = await call(`${BASE}/references`, 'POST', { attachment_id: attachmentId, ...(startAt ? { start_at: startAt } : {}) });
      publish(started); onStart?.(started);
      if (started.reference_id && !M.referenceEnded(started)) timer = setTimeout(follow, POLL.ms);
      else if (started.reference_id) await follow();
    } catch (error) { publish({ status: 'failed', error: error.message || 'Could not read this video' }); }
  })();
  return {
    get ref() { return ref; }, begin, startAt,
    subscribe(fn) { listeners.add(fn); fn(ref); return () => listeners.delete(fn); },
    async cancel() {
      if (!ref.reference_id || M.referenceEnded(ref)) return;
      clearTimeout(timer);
      try { publish(await call(`${BASE}/references/${ref.reference_id}/cancel`, 'POST', {})); }
      catch (error) { publish({ status: 'failed', error: error.message }); }
    },
    stop() { stopped = true; clearTimeout(timer); listeners.clear(); },
  };
}

// Where the reading starts (host feature studio_reference_start): a time typed as 1:30, and Read from here, which reads again.
function startAtRow(name, reading, onStartAt) {
  const input = el('input', { type: 'text', class: 'sref-at', inputmode: 'numeric', autocomplete: 'off', maxlength: '9', placeholder: '0:00', 'aria-label': `Start reading ${name} at` });
  if (reading.ref.start_at || reading.startAt) input.value = M.moment(reading.ref.start_at || reading.startAt);
  const go = el('button', { type: 'button', class: 'sref-btn', text: 'Read from here', 'aria-label': `Read ${name} from this time` });
  const error = el('p', { class: 'sref-note', role: 'alert', hidden: true });
  const read = () => {
    const at = M.parseMoment(input.value), length = Number(reading.ref.duration) || 0;
    error.textContent = at == null ? 'Write a time, for example 1:30.' : length && at > length - 0.5 ? `The video ends at ${M.moment(length)}.` : '';
    error.hidden = !error.textContent;
    if (error.textContent) { input.focus(); return; }
    if (at !== (reading.ref.start_at || reading.startAt || 0) || !['queued', 'analyzing', 'ready'].includes(reading.ref.status)) onStartAt(at);
  };
  go.addEventListener('click', read);
  input.addEventListener('keydown', event => { if (event.key === 'Enter') { event.preventDefault(); read(); } });
  return el('div', { class: 'sref-start' }, [el('div', { class: 'sref-start-row' }, [el('span', { class: 'sref-start-label', text: 'Start at' }), input, go]), error]);
}

// The row of one reading: the file's name, its state in words, a bar, what it covered, Cancel while it runs, Traits when ready.
export function readingRow(name, reading, { traits = false, locks = [], take, onTraits, onStartAt = null } = {}) {
  const bar = el('span', { class: 'sref-bar', role: 'progressbar', 'aria-label': `Reading ${name}`, 'aria-valuemin': '0', 'aria-valuemax': '100' }, [el('span', { class: 'sref-fill' })]);
  const state = el('span', { class: 'sref-state', role: 'status' });
  const range = el('p', { class: 'sref-range' });
  const actions = el('span', { class: 'sref-actions' });
  const node = el('div', { class: 'sref-row', 'data-reading': name }, [
    el('div', { class: 'sref-top' }, [el('span', { class: 'sref-name', text: name, title: name }), actions]), bar, state, range, onStartAt ? startAtRow(name, reading, onStartAt) : null].filter(Boolean));
  let panel = null;
  const paint = ref => {
    const p = M.referenceProgress(ref);
    node.dataset.status = ref.status || 'queued';
    bar.hidden = !p.live; bar.setAttribute('aria-valuenow', String(p.pct)); bar.firstElementChild.style.width = `${p.pct}%`;
    state.textContent = p.text; state.dataset.tone = p.tone;
    const note = M.referenceRange(ref); range.textContent = note; range.hidden = !note;
    const buttons = [];
    if (p.live) buttons.push(el('button', { type: 'button', class: 'sref-btn', text: 'Cancel', 'aria-label': `Cancel reading ${name}`, onclick: () => reading.cancel() }));
    if (ref.status === 'ready' && traits && ref.report_id) {
      buttons.push(el('button', { type: 'button', class: 'sref-btn', 'data-traits-open': '', 'aria-expanded': String(!!panel?.isConnected), text: 'Traits',
        'aria-label': `Choose what to take from ${name}`, onclick: async event => {
          if (panel?.isConnected) { panel.remove(); event.currentTarget.setAttribute('aria-expanded', 'false'); return; }
          panel = await traitsPanel(ref.report_id, { locks, take: take?.(), onChange: onTraits }); node.append(panel); event.currentTarget.setAttribute('aria-expanded', 'true');
        } }));
    }
    actions.replaceChildren(...buttons);
  };
  // The popup is rebuilt each time it opens: a row that was shown and is gone stops listening.
  let shown = false;
  const off = reading.subscribe(ref => { if (node.isConnected) shown = true; else if (shown) { off?.(); return; } paint(ref); });
  return node;
}

// The six traits of a read video: the person's own choices first, then each trait on or off with what it rests on.
// Turning one off keeps it out of the style; one that could not be read stays off. `take`: the switches as they were left.
// onChange(select answer, the switches) after each one.
export async function traitsPanel(reportId, { locks = [], take, onChange } = {}) {
  const on = { ...take };
  const box = el('div', { class: 'sref-traits', role: 'group', 'aria-label': 'What to take from this video' });
  const answer = await call(`/api/style-references/${encodeURIComponent(reportId)}/traits`).catch(error => ({ error: error.message }));
  if (answer.error) { box.append(el('p', { class: 'sref-note', role: 'alert', text: answer.error })); return box; }
  const rows = M.traitRows(answer.traits, on);
  for (const r of rows) on[r.key] = r.on;
  const yours = el('div', { class: 'sref-yours', 'data-yours': '' });
  const cannot = el('p', { class: 'sref-note', 'data-cannot': '' });
  const list = el('div', { class: 'sref-trait-list' });
  const draw = (chosen = null) => {
    const lines = M.lockLines(locks, chosen?.locked);
    yours.hidden = !lines.length;
    yours.replaceChildren(el('h4', { class: 'sref-h', text: 'Yours' }), ...lines.map(text => el('p', { class: 'sref-lock', text })));
    cannot.hidden = !chosen?.cannot_match?.length; cannot.textContent = (chosen?.cannot_match || []).join(' ');
  };
  const choose = async () => {
    try { const chosen = await call('/api/style-references/' + encodeURIComponent(reportId) + '/select', 'POST', { on, locks: {} }); draw(chosen); onChange?.(chosen, { ...on }); }
    catch (error) { cannot.hidden = false; cannot.textContent = error.message; }
  };
  for (const r of M.traitRows(answer.traits, on)) {
    const sw = el('button', { type: 'button', class: 'sref-switch', role: 'switch', 'aria-checked': String(r.on), 'aria-label': `${r.label} from this video`, 'data-trait': r.key, disabled: r.unknown });
    sw.addEventListener('click', () => { on[r.key] = !on[r.key]; sw.setAttribute('aria-checked', String(on[r.key])); choose(); });
    list.append(el('div', { class: 'sref-trait', 'data-basis': r.basis }, [
      el('span', { class: 'sref-trait-text' }, [el('strong', { text: r.label }), el('span', { class: 'sref-trait-line', text: r.text })]),
      el('span', { class: 'sref-basis', text: r.basisLabel }), sw]));
  }
  draw();
  box.append(yours, el('h4', { class: 'sref-h', text: 'From this video' }), list, cannot);
  return box;
}

// The matched points of a style's sample and its reference: at each, the reference frame and the sample frame side by side,
// what was measured on both and Close or Not close; an uncertain one says so and why. Frames are temporary.
export function comparePanel(result) {
  const pairs = M.comparePairs(result);
  const box = el('div', { class: 'sref-compare', 'data-compare': '' });
  if (!pairs.length) { box.append(el('p', { class: 'sref-note', text: 'No matched points yet.' })); return box; }
  for (const p of pairs) {
    const frame = (src, label) => src ? el('img', { class: 'sref-frame', src, alt: `${label} at ${p.at}`, loading: 'lazy' }) : el('span', { class: 'sref-frame is-none', text: 'No frame' });
    box.append(el('section', { class: 'sref-pair', 'data-point': p.at, 'aria-label': `Matched point at ${p.at}` }, [
      el('header', { class: 'sref-pair-head' }, [el('strong', { text: p.at }), p.uncertain ? el('span', { class: 'sref-uncertain', text: 'Uncertain' }) : null]),
      el('div', { class: 'sref-frames' }, [
        el('figure', { class: 'sref-fig' }, [frame(p.sourceFrame, 'Reference'), el('figcaption', { text: `Reference ${p.sourceTime}` })]),
        el('figure', { class: 'sref-fig' }, [frame(p.sampleFrame, 'Sample'), el('figcaption', { text: `Sample ${p.sampleTime}` })])]),
      ...p.measures.map(m => el('div', { class: 'sref-measure' }, [el('span', { class: 'sref-m-name', text: m.label }),
        el('span', { class: 'sref-m-val', text: `${m.source} | ${m.sample}` }), el('span', { class: `sref-m-word${m.close ? ' is-close' : ''}`, text: m.word })])),
      ...p.why.map(text => el('p', { class: 'sref-why', text }))]));
  }
  if (result.note) box.append(el('p', { class: 'sref-note', text: result.note }));
  return box;
}
// The sample's scorecard with what each line rests on; a guess says so.
export function scorePanel(result) {
  const rows = M.scoreLabels(result?.scorecard);
  if (!rows.length) return null;
  return el('div', { class: 'sref-score', 'data-score': '' }, rows.map(r => el('div', { class: 'sref-measure' }, [el('span', { class: 'sref-m-name', text: r.measure }),
    el('span', { class: 'sref-m-val', text: `${r.reference} | ${r.sample}` }), el('span', { class: `sref-m-word${r.close ? ' is-close' : ''}`, text: r.close ? 'Close' : 'Not close' }),
    r.label ? el('span', { class: `sref-basis${r.uncertain ? ' is-uncertain' : ''}`, text: r.uncertain && !/uncertain/i.test(r.label) ? `${r.label}, uncertain` : r.label }) : null])));
}
export const readCompare = (referenceId, packId, version) => call(`/api/style-references/${encodeURIComponent(referenceId)}/compare?pack_id=${encodeURIComponent(packId)}&version=${encodeURIComponent(version)}`);
