// Studio's Compare cuts (2.4.0, Studio change set E, host feature studio_compare; designed on the Studio 2.4 canvas):
// a change Kairos proposed and is waiting for the person's yes, beside the saved cut. Each changed shot is drawn at its
// own middle in both cuts (core/video_compare.py), so a shot that moved is still compared with itself. Nothing is
// saved here: "Use the new cut" applies the proposal, "Keep the old cut" discards it, and both stay in the history.
import { api, el, toast } from './api.js';
import { button, call, clock, dataPicture, page, row, secondsText } from './studioPages.js';

/** ctx: { videoId, runId, aspect, openProject(id) }. Returns a cleanup. */
export async function mountCompare(host, ctx) {
  let disposed = false, result, run, project, history = [], picked = 0;
  const endpoint = `/api/videos/${ctx.videoId}`;
  const frame = page({ crumb: 'Compare cuts', title: 'Compare cuts', label: 'Compare cuts',
    actions: [button('Timeline', () => ctx.openProject(ctx.videoId), { glyph: 'back' })], side: { title: 'Change' } });
  const body = el('div', { class: 'stu-compare-body' });
  frame.main.append(body);
  host.replaceChildren(frame.node);
  frame.setMeta('Drawing both cuts...');

  try {
    [project, result] = await Promise.all([api(endpoint, { toast: false }), call(`${endpoint}/agent/runs/${ctx.runId}/compare?aspect=${encodeURIComponent(ctx.aspect || '16:9')}`)]);
    const review = await api(`${endpoint}/review`, { toast: false }).catch(() => ({ runs: [] }));
    run = (review.runs || []).find(r => r.id === ctx.runId) || { id: ctx.runId, request: '', changes: [] };
    history = await api(`${endpoint}/history`, { toast: false }).then(h => Array.isArray(h) ? h : h.versions || []).catch(() => []);
  } catch (error) {
    if (!disposed) { frame.setMeta(''); body.replaceChildren(el('p', { role: 'alert', text: error.status === 404 ? 'Comparing cuts is not turned on in this Kairos.' : error.message })); }
    return () => { disposed = true; };
  }
  if (disposed) return () => {};

  const pairs = result.pairs || [];
  const label = p => p.kind === 'film' ? 'Whole film' : p.kind === 'clip' ? `Clip ${p.id}` : (() => {
    const at = project.beats.findIndex(b => b.id === p.id);
    return at >= 0 ? `${String(at + 1).padStart(2, '0')} ${project.beats[at].text || project.beats[at].kind}` : `New shot ${p.id}`;
  })();
  async function decide(action) {
    try {
      await call(`${endpoint}/agent/runs/${ctx.runId}/${action}`, 'POST', {});
      toast(action === 'apply' ? 'The new cut is saved.' : 'The old cut stays. The proposal is in the history.');
      ctx.openProject(ctx.videoId);
    } catch (error) { toast(error.message, 'error'); }
  }

  function cut(side) {
    const pair = pairs[picked] || {}, picture = side === 'before' ? pair.before_frame : pair.after_frame, when = side === 'before' ? pair.before : pair.after;
    const media = el('div', { class: 'stu-media', 'data-aspect': result.aspect }, picture
      ? [el('img', { src: dataPicture(picture), alt: `${side === 'before' ? 'Old' : 'New'} cut, ${label(pair)}` }), el('span', { class: 'stu-badge stu-badge-right', text: clock(when) })]
      : [el('span', { class: 'stu-media-kind', text: side === 'before' ? 'Not in the old cut' : 'Not in the new cut' })]);
    const strip = el('div', { class: 'stu-strip', role: 'group', 'aria-label': `${side === 'before' ? 'Old' : 'New'} cut, changed moments` }, pairs.map((p, i) => {
      const b = el('button', { type: 'button', 'aria-pressed': String(i === picked), 'aria-label': label(p), text: p.kind === 'film' ? 'Film' : label(p).split(' ')[0] });
      b.addEventListener('click', () => { picked = i; draw(); body.querySelector(`.stu-strip[aria-label^="${side === 'before' ? 'Old' : 'New'}"] [aria-pressed=true]`)?.focus(); });
      return b;
    }));
    return el('section', { class: 'stu-cut', 'aria-label': side === 'before' ? 'Old cut' : 'New cut' }, [
      el('div', { class: 'stu-cut-head' }, [el('strong', { text: side === 'before' ? 'Old cut' : 'New cut' }),
        el('span', { text: side === 'before' ? `Cut ${result.version} · saved` : 'Proposed · not saved yet' })]),
      media, strip,
      el('span', { class: 'stu-tag', 'data-tone': side === 'after' ? 'new' : 'old', text: side === 'before' ? `${label(pair)} as it is` : `${label(pair)} changed` })]);
  }
  function draw() {
    const changed = pairs.length;
    frame.setMeta(changed ? `${changed === 1 ? 'One moment is' : `${changed} moments are`} different. Both are drawn at the same place in the shot.` : 'Nothing to compare.');
    const sec = result.seconds || {};
    body.replaceChildren(
      ...(result.notes?.length ? [el('div', { class: 'stu-callout', 'data-tone': result.would_apply ? '' : 'problem', role: 'status' }, [el('strong', { text: 'Before you choose' }), el('ul', {}, result.notes.map(n => el('li', { text: n })))])] : []),
      el('div', { class: 'stu-cuts' }, [cut('before'), cut('after')]),
      el('h2', { class: 'stu-h2', text: 'What is different' }),
      el('ul', { class: 'stu-table' }, [
        ...(result.changes || []).map(words => el('li', {}, [el('strong', { text: 'Change' }), el('span', { text: words }), el('b', { text: 'Changed' })])),
        ...(Number.isFinite(sec.before) ? [el('li', {}, [el('strong', { text: 'Whole film' }),
          el('span', { text: Math.abs(sec.after - sec.before) < .05 ? 'The same length.' : `${secondsText(Math.abs(sec.after - sec.before))} ${sec.after > sec.before ? 'longer' : 'shorter'}.` }),
          el('b', { text: `${clock(sec.before)} to ${clock(sec.after)}` })])] : [])]));
    const pair = pairs[picked];
    frame.drawSide({
      title: pair ? label(pair) : 'Change',
      rows: [
        ...(run.request ? [el('div', { class: 'stu-callout' }, [el('strong', { text: 'Direction asked for' }), el('p', { text: run.request })])] : []),
        [row('history', 'Version history', `${history.length || result.version} saved ${history.length === 1 ? 'cut' : 'cuts'}. The new one would be cut ${result.version + 1}.`),
          row('sliders', 'Look and fix', 'Not run on the new cut yet')],
      ],
      note: result.would_apply ? 'The old cut stays until you use the new one, and stays in the history after.' : 'Kairos would refuse to save this now. Keep the old cut and ask again.',
      foot: [button('Keep the old cut', () => decide('discard')), button('Use the new cut', () => decide('apply'), { primary: true, disabled: !result.would_apply })],
    });
  }
  draw();
  return () => { disposed = true; };
}
