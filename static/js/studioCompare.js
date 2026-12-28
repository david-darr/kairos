// Studio's Compare cuts (2.4.0, Studio change set E, host feature studio_compare; designed on the Studio 2.4 canvas):
// a change Kairos proposed and is waiting for the person's yes, beside the saved cut. Each changed shot is drawn at its
// own middle in both cuts (core/video_compare.py), so a shot that moved is still compared with itself. Nothing is
// saved here: "Use the new cut" applies the proposal, "Keep the old cut" discards it, and both stay in the history.
import { api, el, toast } from './api.js';
import { button, call, clock, dataPicture, page, row, secondsText } from './studioPages.js';
import { chip, videoPage } from './studioVideo.js';
import { calledKip } from './kipCompanion.js';

/** ctx: { videoId, runId, aspect, openProject(id) }. Returns a cleanup. */
export async function mountCompare(host, ctx) {
  if (ctx.v2) return mountCompareV2(host, ctx);     // studio_editor_v2: the page as drawn with the editor's boards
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

// Compare cuts in the editor's look (Designs/Studio - Editor/spec.md, "Compare cuts"): the top line, one switch of the changed
// moments for both cuts, the old cut ("Cut 4 · Saved") beside the new one ("Proposed", in gold), what is different, and a side
// card with the request, what the new cut would be, the history, Look and fix and the two decisions. Nothing is saved here.
async function mountCompareV2(host, ctx) {
  let disposed = false, picked = 0;
  const endpoint = `/api/videos/${ctx.videoId}`;
  const page = videoPage({ title: 'Compare cuts', label: 'Compare cuts', back: { label: 'Back to the timeline', action: () => ctx.openProject(ctx.videoId) } });
  host.replaceChildren(page.root); page.fit();
  page.main.append(el('p', { class: 'stv-meta', role: 'status', text: 'Drawing both cuts...' }));
  let project, result, run, history = [];
  try {
    [project, result] = await Promise.all([api(endpoint, { toast: false }), call(`${endpoint}/agent/runs/${ctx.runId}/compare?aspect=${encodeURIComponent(ctx.aspect || '16:9')}`)]);
    const review = await api(`${endpoint}/review`, { toast: false }).catch(() => ({ runs: [] }));
    run = (review.runs || []).find(r => r.id === ctx.runId) || { id: ctx.runId, request: '', changes: [] };
    history = await api(`${endpoint}/history`, { toast: false }).then(h => Array.isArray(h) ? h : h.versions || []).catch(() => []);
  } catch (error) {
    if (!disposed) page.main.replaceChildren(el('p', { role: 'alert', text: error.status === 404 ? 'Comparing cuts is not turned on in this Kairos.' : error.message }));
    return () => { disposed = true; page.dispose(); };
  }
  if (disposed) return () => {};
  page.nameNode.textContent = project.title || '';
  const pairs = result.pairs || [];
  const number = p => { const at = project.beats.findIndex(b => b.id === p.id); return at >= 0 ? String(at + 1).padStart(2, '0') : ''; };
  const short = p => p.kind === 'film' ? 'Film' : p.kind === 'clip' ? 'Clip' : number(p) || 'New';
  const label = p => p.kind === 'film' ? 'Whole film' : p.kind === 'clip' ? `Clip ${p.id}` : (() => {
    const at = project.beats.findIndex(b => b.id === p.id);
    return at >= 0 ? (project.beats[at].name || project.beats[at].text || project.beats[at].kind) : `New shot ${p.id}`;
  })();
  async function decide(action) {
    try {
      await call(`${endpoint}/agent/runs/${ctx.runId}/${action}`, 'POST', {});
      toast(action === 'apply' ? 'The new cut is saved.' : 'The old cut stays. The proposal is in the history.');
      ctx.openProject(ctx.videoId);
    } catch (error) { toast(error.message, 'error'); }
  }
  function cut(side) {
    const pair = pairs[picked] || {}, picture = side === 'before' ? pair.before_frame : pair.after_frame, when = side === 'before' ? pair.before : pair.after, old = side === 'before';
    const media = el('div', { class: 'stu-media stv-cmp-media', 'data-aspect': result.aspect }, picture
      ? [el('img', { src: dataPicture(picture), alt: `${old ? 'Old' : 'New'} cut, ${label(pair)}` }), el('span', { class: 'stv-badge', text: clock(when) })]
      : [el('span', { class: 'stv-cmp-missing', text: old ? 'Not in the old cut' : 'Not in the new cut' })]);
    return el('section', { class: 'stv-cmp-cut', 'data-side': side, 'aria-label': old ? 'Old cut' : 'New cut' }, [
      el('div', { class: 'stv-cmp-head' }, [el('strong', { text: old ? 'Old cut' : 'New cut' }), el('span', { class: old ? 'stv-dim' : 'stv-gold-text', text: old ? `Cut ${result.version} · Saved` : 'Proposed' })]), media]);
  }
  function draw() {
    const sec = result.seconds || {}, count = pairs.filter(p => p.kind !== 'film').length;
    page.main.replaceChildren(
      el('div', { class: 'stv-cmp-line' }, [el('span', { class: 'stv-cmp-count', text: count ? `${count} ${count === 1 ? 'shot differs' : 'shots differ'}` : 'Nothing differs yet' }),
        el('div', { class: 'stv-cmp-switch', role: 'group', 'aria-label': 'Changed moments' }, pairs.map((p, i) => {
          const b = el('button', { type: 'button', class: 'stv-pill', 'aria-pressed': String(i === picked), 'aria-label': label(p), text: short(p) });
          b.addEventListener('click', () => { picked = i; draw(); page.main.querySelector('.stv-cmp-switch [aria-pressed=true]')?.focus(); });
          return b;
        }))]),
      ...(result.notes?.length ? [el('div', { class: 'stv-cmp-notes', 'data-tone': result.would_apply ? '' : 'problem', role: 'status' }, [el('strong', { text: 'Before you choose' }), el('ul', {}, result.notes.map(n => el('li', { text: n })))])] : []),
      el('div', { class: 'stv-cmp-cuts' }, [cut('before'), cut('after')]),
      el('h2', { class: 'stv-cmp-h', text: 'What is different' }),
      el('ul', { class: 'stv-cmp-rows', 'aria-label': 'What is different' }, [
        ...(result.changes || []).map(words => el('li', {}, [el('span', { class: 'stv-ell', text: words }), chip('Changed', 'note')])),
        ...(Number.isFinite(sec.before) ? [el('li', {}, [el('span', { class: 'stv-ell', text: 'Whole film' }),
          el('span', { class: 'stv-dim', text: Math.abs(sec.after - sec.before) < .05 ? 'The same length' : `${secondsText(Math.abs(sec.after - sec.before))} ${sec.after > sec.before ? 'longer' : 'shorter'}` }),
          el('span', { class: 'stv-faint', text: `${clock(sec.before)} to ${clock(sec.after)}` })])] : [])]));
    const pair = pairs[picked];
    const sideRow = (name, ...value) => el('div', { class: 'stv-row' }, [el('span', { class: 'stv-row-label', text: name }), el('span', { class: 'stv-row-value' }, value)]);
    page.drawSide({ title: 'Details',
      body: [el('div', { class: 'stv-shot-head' }, [el('strong', { class: 'stv-ell', text: pair ? label(pair) : 'The change' })]),
        ...(run.request ? [el('div', { class: 'stv-asked' }, [el('span', { class: 'stv-row-label', text: 'Asked for' }), el('p', { text: run.request })])] : []),
        sideRow('Would be', el('span', { text: `Cut ${result.version + 1}` })),
        sideRow('History', el('span', { text: `${history.length || result.version} ${(history.length || result.version) === 1 ? 'cut' : 'cuts'}` })),
        sideRow('Look and fix', el('span', { class: 'stv-dim', text: 'Not run' }),
          el('button', { type: 'button', class: 'stv-btn stv-small', disabled: true, title: 'Use the new cut first, then run Look and fix from the timeline', text: 'Run' })),
        ...(result.would_apply ? [] : [el('p', { class: 'stv-meta', role: 'status', text: `${calledKip()} would refuse to save this now. Keep the old cut and ask again.` })])],
      foot: [el('button', { type: 'button', class: 'stv-wide', 'data-act': 'keep', text: 'Keep the old cut', onclick: () => decide('discard') }),
        el('button', { type: 'button', class: 'stv-wide stv-gold', 'data-act': 'use', disabled: !result.would_apply, text: 'Use the new cut', onclick: () => decide('apply') })] });
  }
  draw();
  return () => { disposed = true; page.dispose(); };
}
