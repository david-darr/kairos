// What the video editor offers about a film's shots (board "Kairos Studio: apps in motion"; host feature studio_screen_recordings):
// the Kind grid, the notice when several shots in a row look the same, what a turn of Kairos changed, and how a title opens or an end
// closes with the film's recorded app. Offers and notices, never rules: a plain card stays one and Keep puts a notice away. The rules
// are in studioShotKinds.js, the drawing in ../motion/bookends.js. tabs/studio/view.js passes itself in as `editor`.
import { el } from './api.js';
import * as K from './studioShotKinds.js';
import * as V from './studioVideo.js';
import { ENDINGS, OPENINGS, canShow, phoneShaped } from '../motion/bookends.js';

// Every kind as a tile, four in a row: arrows, Home and End move, Escape closes. `kinds`: those this Kairos has.
export function kindMenu(anchor, kinds, now, pick) {
  document.querySelector('.stu-menu')?.remove();
  const grid = el('div', { class: 'stu-menu stv-kinds', role: 'menu', 'aria-label': 'Kind' });
  const close = () => { grid.remove(); removeEventListener('pointerdown', outside, true); anchor.setAttribute('aria-expanded', 'false'); anchor.focus(); };
  const outside = event => { if (!grid.contains(event.target) && !anchor.contains(event.target)) close(); };
  for (const [kind, name] of K.KINDS) {
    if (!kinds.includes(kind)) continue;
    const tile = el('button', { type: 'button', role: 'menuitemradio', class: 'stv-kind', 'data-kind': kind, 'aria-checked': String(kind === now) }, [V.icon(K.kindIcon(kind), 20), el('span', { text: name })]);
    tile.addEventListener('click', () => { close(); if (kind !== now) pick(kind); });
    grid.append(tile);
  }
  grid.addEventListener('keydown', event => {
    const tiles = [...grid.children], at = tiles.indexOf(document.activeElement), step = { ArrowRight: 1, ArrowLeft: -1, ArrowDown: 4, ArrowUp: -4 }[event.key];
    const to = event.key === 'Home' ? 0 : event.key === 'End' ? tiles.length - 1 : step ? at + step : null;
    event.stopPropagation();
    if (event.key === 'Escape') { event.preventDefault(); close(); } else if (to !== null) { event.preventDefault(); tiles[to]?.focus(); }
  });
  anchor.after(grid); anchor.setAttribute('aria-expanded', 'true');
  addEventListener('pointerdown', outside, true);
  return { node: grid, focus: () => (grid.querySelector('[aria-checked=true]') || grid.firstElementChild)?.focus() };
}

const HOW = { title: ['How it opens', OPENINGS, { close: 'Close in', layers: 'In layers', name: 'Through the name' }], end: ['How it ends', ENDINGS, { scenes: 'Every scene', two: 'Desk and phone', press: 'One press' }] };
const MOMENT = { close: .1, layers: .25, name: .3, scenes: .55, two: .8, press: .8 };      // the part of the shot its tile shows

// editor: { B, project(), selected(), aspect(), recording(id) => what the player draws from, changed(fn, group), draw(), plan(), ask(words, ids) => run, undo(run id), runs(), busy(),
// frame(beat, opts), store: the key this device keeps "Keep" under }
export function createShotOffers(editor) {
  const { B } = editor;
  let turn = null;                    // { run, changed: Map } of Kairos's last change to the plan, until Keep or Undo
  const read = () => { try { const keys = JSON.parse(localStorage.getItem(editor.store) || '[]'); return Array.isArray(keys) ? keys : []; } catch { return []; } };
  const keep = key => { try { localStorage.setItem(editor.store, JSON.stringify([...read(), key].slice(-20))); } catch { /* for this visit */ } kept.push(key); };
  const kept = read();

  const notice = (glyph, title, line, ...actions) => el('div', { class: 'stv-notice', role: 'status' }, [V.icon(glyph, 18), el('span', { class: 'stv-ask-words' }, [el('strong', { text: title }), ...(line ? [el('span', { text: line })] : [])]),
    el('span', { class: 'stv-ask-actions' }, actions)]);
  const beats = () => editor.project().beats;
  const same = () => K.sameShots(beats(), kept);
  const standing = () => { const run = turn && editor.runs().find(r => r.id === turn.run); if (run && run.status !== 'applied') turn = null; return turn; };   // a run the list does not have yet still stands

  async function vary(found) {
    const few = { ...found, ids: found.ids.slice(0, K.ASK_MOST) }; few.count = few.ids.length; few.to = few.from + few.count - 1;
    await editor.ask(K.varyRequest(few, beats()), few.ids);
  }
  return {
    // The plan's line above its rows: what Kairos just changed, or the first stretch that looks the same.
    notice() {
      if (standing()) {
        const done = () => { turn = null; editor.plan(); }, { run, changed } = turn;
        return notice('check', K.changedWords(changed.size), '', B.outline('Undo', async () => { await editor.undo(run); done(); }, { glyph: 'undo', 'aria-label': 'Undo what Kairos changed' }), B.gold('Keep', done));
      }
      const found = same();
      if (!found) return null;
      const { title, line } = K.sameWords(found, beats(), editor.aspect() === '9:16');
      return notice(K.kindIcon(beats()[found.from].kind), title, line, B.outline('Keep', () => { keep(found.key); editor.plan(); }, { 'aria-label': 'Keep them as they are' }),
        B.gold('Ask Kairos to vary them', () => vary(found), { glyph: 'sparkle', disabled: editor.busy() }));
    },
    // A row's kind: a quiet word with its icon, gold in a stretch that looks the same, "Split → Statement" after a change.
    marks() {
      const now = standing(), found = now ? null : same();
      return (beat, index) => {
        const change = now?.changed.get(beat.id), words = change && K.changeWords(change), on = !!change || !!found && index >= found.from && index <= found.to;
        return { on, node: el('span', { class: 'stv-plan-kind', ...(on ? { 'data-on': '' } : {}) }, words ? [el('span', { text: words })] : [V.icon(K.kindIcon(beat.kind), 15), el('span', { text: K.kindOf(beat) })]) };
      };
    },
    // Kairos changed the film: `before` is K.planBefore of the plan as it was.
    turned(run, before) { const changed = K.changedShots(before, beats()); turn = changed.size ? { run, changed } : null; },
    // The Shot tab of a title or an end in a film with a recorded app; null elsewhere. `parts` as studioScreenShot.js panel(), plus frame and words.
    panel(parts) {
      const beat = beats()[editor.selected()], how = HOW[beat.kind];
      const ids = [...new Set(beats().filter(b => b.kind === 'screen' && b.screen?.recording).map(b => b.screen.recording))];
      if (!how || (!ids.length && !beat.show)) return null;
      const [title, styles, names] = how, known = ids.map(id => [id, editor.recording(id)]).filter(([, rec]) => rec), current = beat.show?.style || '';
      const given = style => {
        const wide = known.find(([, r]) => !phoneShaped(r)), tall = known.find(([, r]) => phoneShaped(r));
        const list = style === 'two' ? [wide, tall].filter(Boolean) : style === 'scenes' ? known.slice(0, 6) : known.slice(0, 1);
        return canShow(style, list.map(([, r]) => r)) ? { style, recordings: list.map(([id]) => id) } : null;
      };
      const pick = show => { editor.changed(p => { const b = p.beats[editor.selected()]; if (show) b.show = show; else delete b.show; }, 'show'); if (show) editor.at(MOMENT[show.style]); editor.draw(); };
      const tiles = [...styles, ''].map(style => {
        const show = style === current ? beat.show : style && given(style), off = style && !show, { show: _show, ...plain } = beat;
        const picture = off ? el('span', { class: 'stv-frame', 'aria-hidden': 'true', style: `aspect-ratio:${editor.aspect().replace(':', ' / ')}` }) : editor.frame(style ? { ...plain, show } : plain, { part: MOMENT[style] });
        const tile = el('button', { type: 'button', role: 'radio', class: 'stv-tile', 'data-style': style || 'plain', 'aria-checked': String(style === current), tabindex: style === current ? '0' : '-1', disabled: !!off,
          ...(off ? { title: style === 'two' ? 'Record a shot in the phone size and one in the wide size first.' : 'Record a shot first.' } : {}) }, [picture, el('span', { text: names[style] || 'Plain card' })]);
        tile.addEventListener('click', () => { if (style !== current) pick(show || null); });
        return tile;
      });
      const group = el('div', { class: 'stv-tiles', role: 'radiogroup', 'aria-label': title }, tiles);
      group.addEventListener('keydown', event => {
        const step = { ArrowLeft: -1, ArrowUp: -1, ArrowRight: 1, ArrowDown: 1 }[event.key], on = tiles.filter(t => !t.disabled), at = on.indexOf(event.target);
        if (!step || at < 0) return;
        event.preventDefault(); event.stopPropagation();
        const next = on[(at + step + on.length) % on.length].dataset.style; on.find(t => t.dataset.style === next).click();
        requestAnimationFrame(() => document.querySelector(`.stv-tile[data-style="${next}"]`)?.focus());
      });
      const head = text => el('div', { class: 'stv-sub' }, [el('span', { text })]);
      return [...parts.frame, parts.head, parts.kind, head(title), group, head('Words'), parts.words, parts.narration, parts.more, parts.foot()];
    },
  };
}
