// Studio's Shot plan (2.4.0, Studio change set E, host feature studio_storyboard; designed on the Studio 2.4 canvas):
// a started draft's brief planned into shots by the model the person chose. The plan saves nothing: the person keeps
// the shots they like (Keep), plans the rest again, and only "Use this plan" writes the shots into the project, and
// only if the project is still at the version the plan was made for (tabs/studio/drafts.py, core/video_storyboard.py).
// The plan's request id is kept per draft on this device, so a reload while it is planning finds the same plan.
import { api, el, toast } from './api.js';
import { createMascot } from './mascot.js';
import { drawTimeWords } from './studioEditorModel.js';
import { button, call, clock, icon, page, pad2, row, secondsText } from './studioPages.js';

const BASE = '/api/tab-studio';
const KIND = { title: 'Title', statement: 'Statement', 'big-number': 'Big number', list: 'List', image: 'Picture', quote: 'Quote', logo: 'Logo', end: 'End card', drawn: 'Drawn by Kairos', filmed: 'Filmed by AI, costs credits', screen: 'Screen' };
const STALE_MS = 10 * 60 * 1000;   // a plan still "planning" after this was cut off (the app closed); plan again
const THUMBS = 12;                  // the first shots draw a real frame; the rest show their kind

export const planKey = (user, draftId) => `kairos:studio-plan:v1:${user}:${draftId}`;

/**
 * ctx: { user, draftId, planId (a plan already being made, as the job drawer's Retry starts), thumbBeat(project, beat, host), openProject(id), openCreate(draft): with the draft when its plan failed, so its idea is there again }. Returns a cleanup.
 */
export async function mountShotPlan(host, ctx) {
  let disposed = false, pollTimer = 0, record = null, draft, project, connections = [], kept = new Set(), problem = '';
  const remembered = () => { try { return localStorage.getItem(planKey(ctx.user, ctx.draftId)); } catch { return null; } };
  const remember = id => { try { localStorage.setItem(planKey(ctx.user, ctx.draftId), id); } catch { /* this visit only */ } };
  const fail = error => host.replaceChildren(page({ crumb: 'Shot plan', actions: [button('Create', ctx.openCreate, { glyph: 'back' })], title: 'Shot plan',
    main: [el('p', { role: 'alert', text: error.message || String(error) })] }).node);

  try {
    draft = await call(`${BASE}/drafts/${ctx.draftId}`);
    if (!draft.video_id) throw new Error('This draft has not been made into a film yet. Send it from Create first.');
    [project] = await Promise.all([api(`/api/videos/${draft.video_id}`, { toast: false })]);
    try { connections = (await call(`${BASE}/capabilities`)).connections || []; } catch { /* the model's name is optional */ }
  } catch (error) { if (!disposed) fail(error); return () => { disposed = true; }; }
  if (disposed) return () => {};

  const frame = page({ crumb: 'Shot plan', title: 'Shot plan', label: 'Shot plan',
    actions: [button('Create', () => ctx.openCreate(record?.status === 'failed' ? draft : undefined), { glyph: 'back' }), button('Timeline', () => ctx.openProject(draft.video_id), { glyph: 'shots' })],
    side: { title: 'Project' } });
  const body = el('div', { class: 'stu-plan-body' });
  frame.main.append(body);
  host.replaceChildren(frame.node);

  const target = draft.targets?.[0] || { aspect: '16:9' };
  const model = connections.find(c => c.id === draft.binding?.endpoint_id);
  const bpm = project.bpm || 120;
  const beatSeconds = b => Number.isFinite(b.seconds) && b.seconds > 0 ? b.seconds : Number(b.bars) * 240 / bpm;

  async function planNew(keep = []) {
    problem = '';
    const previous = record?.status === 'proposed' || record?.status === 'applied' ? record.request_id : null;
    const id = `plan-${ctx.draftId}-${Date.now().toString(36)}`;
    remember(id);
    record = { request_id: id, status: 'planning', at: Date.now() / 1000, kept: keep };
    draw();
    try {
      record = await call(`${BASE}/drafts/${ctx.draftId}/plan`, 'POST', { request_id: id, ...(keep.length && previous ? { keep_from: previous, keep } : {}) });
    } catch (error) {
      record = { request_id: id, status: 'failed', error: error.message };
    }
    kept = new Set(record.kept || []);
    if (!disposed) { draw(); poll(); }
  }
  async function poll() {
    clearTimeout(pollTimer);
    if (disposed || record?.status !== 'planning') return;
    if (Date.now() - record.at * 1000 > STALE_MS) { record = { ...record, status: 'failed', error: 'Planning stopped before it finished. Plan again.' }; draw(); return; }
    pollTimer = setTimeout(async () => {
      try { record = await call(`${BASE}/drafts/${ctx.draftId}/plans/${record.request_id}`); kept = new Set(record.kept || []); } catch { /* try again */ }
      if (!disposed) { draw(); poll(); }
    }, 2000);
  }
  async function use() {
    problem = '';
    try {
      record = await call(`${BASE}/drafts/${ctx.draftId}/plans/${record.request_id}/apply`, 'POST');
      toast('The shots are in the project.');
      ctx.openProject(draft.video_id);
    } catch (error) {
      problem = error.status === 409 ? 'The project changed since this plan was made, so nothing was saved. Plan again, or open the timeline as it is.' : error.message;
      try { project = await api(`/api/videos/${draft.video_id}`, { toast: false }); } catch { /* keep the old line */ }
      draw();
    }
  }

  function ruler(shots, beats, total) {
    const ticks = Math.max(2, Math.min(8, Math.round(total / 4) + 1));
    return el('div', { class: 'stu-ruler', 'aria-label': 'Shots along the film' }, [
      el('div', { class: 'stu-ruler-ticks', 'aria-hidden': 'true' }, Array.from({ length: ticks }, (_, i) => el('span', { text: clock(total * i / (ticks - 1)) }))),
      el('div', { class: 'stu-ruler-bar' }, shots.map((s, i) => el('span', { class: 'stu-ruler-seg', 'data-kept': String(kept.has(s.id)), style: `flex: ${beatSeconds(beats[i])} 1 0`,
        'aria-label': `Shot ${pad2(i + 1)}, ${secondsText(beatSeconds(beats[i]))}${kept.has(s.id) ? ', kept' : ''}` },
        [pad2(i + 1), ...(kept.has(s.id) ? [icon('lock')] : [])])))]);
  }
  function card(shot, beat, i) {
    const media = el('div', { class: 'stu-media', 'data-aspect': target.aspect }, [el('span', { class: 'stu-media-kind', text: KIND[shot.kind] || shot.kind })]);
    if (i < THUMBS) ctx.thumbBeat(project, beat, media, target.aspect);
    media.append(el('span', { class: 'stu-badge stu-badge-left', text: pad2(i + 1) }), el('span', { class: 'stu-badge stu-badge-right', text: secondsText(beatSeconds(beat)) }));
    const on = kept.has(shot.id), title = shot.text || shot.takeaway || `Shot ${i + 1}`;
    const keep = el('button', { type: 'button', class: 'stu-btn stu-keep', 'aria-pressed': String(on), 'aria-label': `Keep shot ${pad2(i + 1)}, ${title}` },
      [icon(on ? 'lock' : 'unlock'), on ? 'Kept' : 'Keep']);
    keep.addEventListener('click', () => { if (kept.has(shot.id)) kept.delete(shot.id); else kept.add(shot.id); draw(); frame.main.querySelector(`[data-shot="${CSS.escape(shot.id)}"] .stu-keep`)?.focus(); });
    return el('article', { class: 'stu-shot', 'data-shot': shot.id, 'data-kept': String(on) }, [media, el('h3', { text: title, title }),
      el('p', { text: shot.takeaway && shot.takeaway !== title ? shot.takeaway : shot.sub || shot.say || '' }),
      el('div', { class: 'stu-shot-foot' }, [el('span', { text: KIND[shot.kind] || shot.kind }), keep])]);
  }

  function draw() {
    const status = record?.status;
    const shots = status === 'proposed' || status === 'applied' ? record.shots || [] : [];
    const beats = record?.beats || [];
    const total = beats.reduce((s, b) => s + beatSeconds(b), 0);
    if (status === 'planning') frame.setMeta(`Planning a ${target.seconds ? `${target.seconds} s ` : ''}film...`);
    else if (shots.length) frame.setMeta(`${shots.length} shots · ${secondsText(total)} of a ${target.seconds ? `${target.seconds} s` : 'free'} target · ${kept.size} kept`);
    else frame.setMeta(status === 'failed' ? 'No plan yet' : '');
    const notes = [...(record?.question ? [`A question first: ${record.question}`] : []), ...(record?.warnings || [])];
    body.replaceChildren(...(status === 'planning' ? [el('div', { class: 'stu-status-box', role: 'status' }, [createMascot({ state: 'thinking', size: 44 }),
      el('div', {}, [el('strong', { text: 'Planning the shots' }), el('p', { text: `${model ? model.name : 'Your model'} is turning the brief into shots. Nothing is saved while it works.` })])])] : []),
    ...(status === 'failed' ? [el('div', { class: 'stu-callout', 'data-tone': 'problem', role: 'alert' }, [el('strong', { text: 'The plan did not work' }),
      el('p', { text: record.error || 'Try again.' }), ...(record.errors?.length ? [el('ul', {}, record.errors.slice(0, 6).map(e => el('li', { text: e })))] : [])])] : []),
    ...(problem ? [el('div', { class: 'stu-callout', 'data-tone': 'problem', role: 'alert' }, [el('strong', { text: 'Not saved' }), el('p', { text: problem })])] : []),
    ...(shots.length ? [ruler(shots, beats, total)] : []),
    ...(notes.length ? [el('div', { class: 'stu-callout' }, [el('strong', { text: 'What the plan changed or could not do' }), el('ul', {}, notes.map(n => el('li', { text: n })))])] : []),
    ...(shots.length ? [el('div', { class: 'stu-shots' }, shots.map((s, i) => card(s, beats[i] || { bars: 1 }, i)))] : []));
    drawSide(shots, total);
  }
  function drawSide(shots, total) {
    const status = record?.status, changed = record?.base_version != null && project.version !== record.base_version;
    const applied = status === 'applied', drawing = shots.length ? drawTimeWords(record.drawing) : null;
    frame.drawSide({
      title: 'Project',
      rows: [
        [row('film', project.title || 'Untitled video', `Version ${project.version}${record?.base_version == null ? '' : changed && !applied ? ' · Changed since this plan' : applied ? ' · Plan in the project' : ' · Not changed yet'}`)],
        [row('sliders', 'Format', `${target.aspect}${target.seconds ? ` · ${target.seconds} s target` : ''}`),
          row('shots', 'Shots', shots.length ? `${shots.length} shots · ${secondsText(total)}` : status === 'planning' ? 'Planning...' : 'None yet'),
          ...(drawing ? [row('brush', 'Drawing them', drawing.time, null, { 'data-draw-time': '' })] : []),
          row('lock', 'Kept shots', shots.length ? `${kept.size} of ${shots.length} · Plan again leaves them alone` : 'Keep a shot to hold it when you plan again')],
        [row('model', model ? (model.model || model.name) : 'Account default', status === 'planning' ? 'Planning these shots' : shots.length ? 'Planned these shots' : 'Plans the shots', null,
          { 'data-model': model?.id || '' })],
      ],
      note: applied ? 'This plan is in the project. Open the timeline to keep going.'
        : drawing ? `Nothing changes until you use this plan. Then Kairos draws the shots; you can work elsewhere meanwhile. ${drawing.from}.` : 'Nothing changes until you use this plan.',
      foot: applied ? [button('Open the timeline', () => ctx.openProject(draft.video_id), { primary: true })] : [
        button('Plan again', () => planNew(shots.length ? [...kept] : []), { glyph: 'redo', disabled: status === 'planning' }),
        button('Use this plan', use, { primary: true, disabled: status !== 'proposed' || changed })],
    });
  }

  if (ctx.planId) remember(ctx.planId);
  const known = remembered();
  // Only a plan that is really gone (404) is made again: any other failure keeps the one remembered here, and says so.
  async function openPlan() {
    if (known) {
      try { record = await call(`${BASE}/drafts/${ctx.draftId}/plans/${known}`); kept = new Set(record.kept || []); }
      catch (error) {
        record = null;
        if (disposed) return;
        if (error.status !== 404) {
          body.replaceChildren(el('div', { class: 'stu-callout', 'data-tone': 'problem', role: 'alert' }, [el('strong', { text: 'The plan could not be read' }),
            el('p', { text: error.message }), button('Try again', openPlan)]));
          return;
        }
      }
    }
    if (disposed) return;
    if (!record) planNew(); else { draw(); poll(); }
  }
  await openPlan();
  return () => { disposed = true; clearTimeout(pollTimer); };
}
