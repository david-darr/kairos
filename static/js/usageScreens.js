// Where did my usage go? as drawn (Fable 2.4.0 Token and Context screens 01-08; host feature usage_screens).
//   Chat details: a view of the chat's ONE right-side panel (chatSidePanel.js) with Context, Usage and Controls
//     01 the ring (occupancy) over the parts strip (distribution), a row per part; selecting a row marks its segment
//     02 the saved-result strip: counts first, then the top three groups
//     03 a labelled toggle for the projection (current against projected); it never starts a summary and claims no refund. With
//        host feature context_rebuild_queue it can be confirmed: the ring or its button opens the next context (usageRebuild.js)
//     04 the last turn's requests with Partial wherever a figure is missing
//   A team room's Usage view: 05 one shared total and the assignments behind it, 07 the task allowance, 08 the inline
//     decision when a step would pass it (one action at a time, a handled-elsewhere answer, a failure keeps the card).
// Pure rules are in usageScreensModel.js. Everything is drawn with textContent. No counters tick while a reply streams:
// each pane reads once when it opens and again only on Refresh or a finished turn; only completed usage and a new
// decision are announced (a polite live region).
import { keepTyped } from './typedKeep.js';
import { api, el } from './api.js';
import { NA, short, ringModel, partRows, segments, resultsModel, projection, receiptModel, requestText, lastTurn, teamModel, allowanceModel,
  decisionNext, DECISION_TEXT } from './usageScreensModel.js';
import { nextContext, nextView, queuedLine, readRebuild } from './usageRebuild.js';

let pending = null;
/** Which screens are on (GET /api/usage-screens/features): a Set, empty while off or when the read fails (then asked again). One read. */
export function usageFeatures({ fresh = false } = {}) {
  if (fresh || !pending) pending = api('/api/usage-screens/features', { toast: false }).then(a => new Set(a?.on || [])).catch(error => { if (!/^404\b/.test(error?.message || '')) pending = null; return new Set(); });
  return pending;
}

const read = path => api(path, { toast: false, cache: 'no-store' });
const quiet = path => read(path).catch(() => null);

function announcer() {
  return el('p', { class: 'us-live us-sr', role: 'status', 'aria-live': 'polite' });
}
const say = (node, text) => { node.textContent = ''; requestAnimationFrame(() => { node.textContent = text; }); };

function ringSvg(model) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 100 100'); svg.setAttribute('class', 'us-ring'); svg.setAttribute('role', 'img'); svg.setAttribute('aria-label', model.label);
  const track = document.createElementNS(ns, 'circle'), arc = document.createElementNS(ns, 'circle');
  for (const c of [track, arc]) { c.setAttribute('cx', '50'); c.setAttribute('cy', '50'); c.setAttribute('r', '44'); c.setAttribute('fill', 'none'); c.setAttribute('stroke-width', '7'); }
  track.setAttribute('class', 'us-ring-track'); arc.setAttribute('class', `us-ring-arc ${model.level ? 'is-' + model.level : ''}`); arc.setAttribute('stroke-linecap', 'round');
  const circumference = 2 * Math.PI * 44;
  arc.setAttribute('stroke-dasharray', `${(model.fraction || 0) * circumference} ${circumference}`); arc.setAttribute('transform', 'rotate(-90 50 50)');
  svg.append(track, arc);
  return svg;
}

const row = ({ title, detail = '', tail = '', attrs = {}, tag = 'div' }) => el(tag, { class: 'us-row', ...attrs }, [
  el('span', { class: 'us-row-main' }, [el('span', { class: 'us-row-title', text: title }), detail ? el('span', { class: 'us-row-detail', text: detail }) : null].filter(Boolean)),
  tail ? el('span', { class: 'us-row-tail', text: tail }) : null].filter(Boolean));

// -- Chat details (01-04) ----------------------------------------------------------------------------------------------------

const ringWrap = ring => el('div', { class: 'us-ring-wrap' }, [ringSvg(ring), el('span', { class: 'us-ring-pct', text: ring.percentText })]);

function contextTab(data, state, hooks) {
  const { context, inspect } = data;
  const ring = ringModel(context);
  const parts = [];
  const next = nextContext(data.rebuild), rebuild = { ...hooks, ring: ringWrap, problem: state.problem };
  if (next && state.next) return nextView(next, rebuild);
  const queued = queuedLine(next, rebuild), problem = state.problem ? el('p', { class: 'us-note us-problem', role: 'alert', text: state.problem }) : null;
  if (!ring.known) return [problem, el('p', { class: 'us-note', text: ring.label }), queued, hooks.details ? detailsLink(hooks.details) : null].filter(Boolean);
  const rows = partRows(inspect, context), strip = segments(rows, ring.used), results = resultsModel(inspect), shift = projection(inspect, context);
  const head = el('div', { class: 'us-ring-head' }, [
    ring.fraction === null ? null : !next?.can ? ringWrap(ring) : el('button', { type: 'button', class: 'us-ring-key', 'data-rebuild': 'preview', 'aria-label': `${ring.label}. Preview the next context`, onclick: () => hooks.next() }, [ringWrap(ring)]),
    el('div', {}, [el('p', { class: 'us-big', text: ring.headline }), el('p', { class: 'us-sub', text: ring.sub })])].filter(Boolean));
  parts.push(...[problem, head, queued].filter(Boolean));
  parts.push(el('h3', { class: 'us-h', text: 'What’s in this chat' }));
  const bar = el('div', { class: 'us-strip', role: 'img', 'aria-label': strip.length ? `Split by size: ${strip.map(s => `${s.label} ${short(s.tokens)}`).join(', ')}` : 'No split available' });
  for (const s of strip) { const seg = el('i', { class: 'us-seg', 'data-key': s.key }); seg.style.width = `${s.widthPercent}%`; seg.style.background = s.hue; bar.append(seg); }
  parts.push(bar, el('p', { class: 'us-sub', text: 'By size · estimated' }));
  const list = el('div', { class: 'us-card', role: 'list' });
  const resultsBox = el('div', { class: 'us-results', hidden: true });
  const select = key => {
    state.selected = state.selected === key ? '' : key;
    for (const seg of bar.children) seg.classList.toggle('is-on', seg.dataset.key === state.selected);
    for (const r of list.children) { r.classList.toggle('is-on', r.dataset.key === state.selected); r.setAttribute('aria-pressed', String(r.dataset.key === state.selected)); }
    resultsBox.hidden = state.selected !== 'results';
  };
  for (const r of rows) {
    const node = row({ tag: 'button', title: r.label, detail: r.detail, tail: r.tokens === null ? NA : short(r.tokens), attrs: { type: 'button', 'data-key': r.key, 'aria-pressed': 'false', onclick: () => select(r.key) } });
    node.setAttribute('role', 'listitem'); list.append(node);
  }
  parts.push(list);
  // 02: counts first, then the top three groups.
  if (results.known) {
    resultsBox.append(el('p', { class: 'us-big-sm', text: `${results.count} saved result${results.count === 1 ? '' : 's'}` }), el('p', { class: 'us-sub', text: results.note }));
    results.groups.forEach((g, i) => { const r = row({ title: g.label, tail: String(g.count) }); r.style.setProperty('--us-delay', `${i * 35}ms`); resultsBox.append(r); });
    parts.push(resultsBox);
  }
  // 03: projection toggle. The server's own preview where a rebuild can be queued; else the rough one, to look at only.
  if (next?.can) parts.push(el('button', { type: 'button', class: 'us-btn us-wide', 'data-rebuild': 'preview', text: 'Preview what a rebuild would drop', onclick: () => hooks.next() }));
  else if (shift && !data.rebuild) {
    const box = el('div', { class: 'us-projection', hidden: true }, [
      el('p', { class: 'us-big-sm', text: `${short(shift.current)} → about ${short(shift.projected)}` }), el('p', { class: 'us-sub', text: shift.text })]);
    const toggle = el('button', { type: 'button', class: 'us-toggle', role: 'switch', 'aria-checked': 'false', onclick: () => {
      const on = toggle.getAttribute('aria-checked') !== 'true';
      toggle.setAttribute('aria-checked', String(on)); box.hidden = !on;
    } }, [el('span', { class: 'us-toggle-knob', 'aria-hidden': 'true' }), el('span', { text: 'Preview what a rebuild would drop' })]);
    parts.push(toggle, box);
  }
  if (inspect?.estimated) parts.push(el('p', { class: 'us-note', text: 'Parts are estimated from what Kairos sends. The total is the provider’s reading when it has one.' }));
  if (hooks.details) parts.push(detailsLink(hooks.details));
  return parts;
}

// Boards 01 and 04 end in a way to what the screens do not show: the model, its window, the last compaction, the chat's totals and cost.
const detailsLink = (details, text = 'Model and compaction details', cls = 'us-link') => el('button', { type: 'button', class: cls, 'data-details': '', text, onclick: event => details(event.currentTarget) });

function usageTab(data, details) {
  const whole = details ? [detailsLink(details, 'View session usage', 'us-btn us-wide')] : [];
  const receipt = receiptModel(data.run);
  const out = [el('h3', { class: 'us-h', text: 'Last turn' }), el('p', { class: 'us-sub', text: receipt.headline || receipt.note })];
  if (!receipt.known) return [...out.slice(0, 1), el('p', { class: 'us-note', text: receipt.note }), ...whole];
  const list = el('div', { class: 'us-card' });
  for (const r of receipt.requests) {
    const figures = [r.input === null ? '' : `${short(r.input)} in`, r.output === null ? '' : `${short(r.output)} out`, r.cacheRead ? `${short(r.cacheRead)} cached` : ''].filter(Boolean).join(' · ');
    list.append(row({ title: `Request ${r.n}`, detail: requestText(r), tail: figures || 'Partial', attrs: { class: `us-row${r.failed ? ' is-failed' : ''}${r.partial ? ' is-partial' : ''}` } }));
  }
  if (!receipt.requests.length) list.append(el('p', { class: 'us-note', text: 'This turn’s requests were not recorded.' }));
  out.push(list);
  if (receipt.partial) out.push(el('span', { class: 'us-partial', text: 'Partial' }));
  out.push(el('p', { class: 'us-note', text: receipt.note }), ...whole);
  return out;
}

function controlsTab(sessionId, hooks) {
  return [el('p', { class: 'us-note', text: 'Summarise older turns so later messages send less. Nothing is deleted.' }),
    el('button', { type: 'button', class: 'us-btn us-btn-primary us-wide', text: 'Compact this chat', onclick: () => hooks?.compact?.() }),
    hooks?.details ? detailsLink(hooks.details) : null].filter(Boolean);
}

/** Registers the Usage view in the chat's side panel. Returns { open(), close(), remove() }. */
export function mountChatDetails(side, { sessionId, compact, details } = {}) {
  let wanted = false, tab = 'context', token = 0;
  const live = announcer();
  const tabs = el('div', { class: 'us-tabs', role: 'tablist', 'aria-label': 'Chat details' });
  const body = el('div', { class: 'us-body', role: 'tabpanel', tabindex: '-1' });
  const node = el('div', { class: 'us-pane' }, [tabs, body, live]);
  const state = { selected: '', next: false, problem: '' };
  let data = { id: null, context: null, inspect: null, run: null, rebuild: null };
  const view = side.register('usage', { title: 'Chat details', label: 'Chat details', node, priority: 4, wanted: () => wanted, dismiss() { wanted = false; } });
  const draw = () => {
    const at = body.contains(document.activeElement) ? document.activeElement : null, pressed = at?.matches('[data-rebuild]');
    for (const t of tabs.children) { t.setAttribute('aria-selected', String(t.dataset.tab === tab)); t.tabIndex = t.dataset.tab === tab ? 0 : -1; }
    // Screen 03 is a level of its own (board "Desktop 03 Preview"): its title, Back in the panel's header, its actions at the foot.
    const second = tab === 'context' && state.next && !!nextContext(data.rebuild);
    node.classList.toggle('is-next', second);
    view.update(second ? { title: 'Next context', back: () => { hooks.cancel(); body.focus({ preventScroll: true }); } } : { title: 'Chat details', back: null });
    body.replaceChildren(...(tab === 'context' ? contextTab(data, state, hooks) : tab === 'usage' ? usageTab(data, details) : controlsTab(sessionId(), { compact, details })));
    if (at) ((pressed && body.querySelector('[data-rebuild]')) || body).focus({ preventScroll: true });   // what had the focus is gone: keep the place
  };
  // Screen 03's own steps: show the next context, go back, and read the server's answer again after a press.
  const hooks = {
    details,
    get id() { return data.id; },
    next() { state.next = true; state.problem = ''; draw(); },
    cancel() { state.next = false; state.problem = ''; draw(); },
    async reread(problem, said) {
      const id = data.id, rebuild = await readRebuild(id);
      if (id !== data.id) return;
      data = { ...data, rebuild }; state.problem = problem; draw(); say(live, said);
    },
  };
  for (const [id, label] of [['context', 'Context'], ['usage', 'Usage'], ['controls', 'Controls']]) {
    tabs.append(el('button', { type: 'button', role: 'tab', class: 'us-tab', 'data-tab': id, text: label, onclick: () => { if (id === tab) hooks.cancel(); else { tab = id; draw(); } },
      onkeydown: event => { if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') { const ids = ['context', 'usage', 'controls']; tab = ids[(ids.indexOf(tab) + (event.key === 'ArrowRight' ? 1 : 2)) % 3]; draw(); tabs.querySelector(`[data-tab="${tab}"]`).focus(); } } }));
  }
  async function load() {
    const id = sessionId(), mine = ++token, again = id === data.id;
    if (!again) { state.next = false; state.problem = ''; body.replaceChildren(el('p', { class: 'us-note', text: 'Reading this chat…' })); }
    const queue = usageFeatures().then(on => (on.has('context_rebuild_queue') ? readRebuild(id) : null));
    const [context, inspect, runs, rebuild] = await Promise.all([quiet(`/api/sessions/${id}/context`), quiet(`/api/sessions/${id}/context/inspect`), quiet(`/api/runs?session_id=${encodeURIComponent(id)}&turns=true&limit=1`), queue]);
    const last = lastTurn(runs);
    const run = last ? await quiet(`/api/runs/${encodeURIComponent(last.id)}`) : null;
    if (mine !== token || id !== sessionId()) return;     // never paint one chat's figures onto another
    if (again && !rebuild?.queued) state.next = state.next && !data.rebuild?.queued;   // it was applied: back to what is in context now
    data = { id, context, inspect, run, rebuild }; draw();
    if (!again) say(live, 'Chat details are ready.');
  }
  return {
    open() { wanted = true; state.next = false; side.request('usage'); load(); },
    close() { if (wanted) side.dismiss('usage'); },
    refresh() { if (wanted) load(); },
    /** A reply's first words: a queued rebuild has started by then, so Undo goes. */
    async replying(id) {
      if (!wanted || data.id !== id || !data.rebuild?.queued) return;
      const rebuild = await readRebuild(id);
      if (id !== data.id || !rebuild || rebuild.queued) return;     // queued during this very reply: it waits for the next message
      data = { ...data, rebuild }; state.next = false; draw(); say(live, 'The rebuild has started.');
    },
    remove() { wanted = false; token++; view.remove(); },
  };
}

// -- A team room's Usage (05, 07, 08) -------------------------------------------------------------------------------------

function allowanceCard(budget, assignmentId, redraw, live, typed) {
  const model = allowanceModel(budget);
  const box = el('section', { class: 'us-card us-allowance', 'aria-label': 'Task allowance' });
  box.append(el('h3', { class: 'us-h', text: 'Task allowance' }));
  if (!model.on) box.append(el('p', { class: 'us-note', text: model.text + ' Off until you set one.' }));
  else {
    const meter = el('div', { class: 'us-meter', role: 'img', 'aria-label': model.text }, [el('i', { class: 'us-meter-fill' })]);
    meter.firstChild.style.width = `${Math.round(model.fraction * 100)}%`;
    box.append(el('p', { class: 'us-big-sm', text: model.text }), meter, el('p', { class: 'us-note', text: 'Estimates. The time-critical reminders are never paused by an allowance.' }));
  }
  const input = el('input', { type: 'number', min: '1000', step: '1000', class: 'us-input', 'aria-label': 'Input tokens for this task', 'data-keep': `allowance:${assignmentId}`, value: model.on ? String(model.ceiling) : '' });
  const save = async value => {
    const written = input.value;
    try { await api(`/api/bot-assignments/${encodeURIComponent(assignmentId)}/ceiling`, { method: 'PUT', toast: false, body: JSON.stringify({ input_tokens: value }) }); say(live, value ? 'Allowance saved.' : 'Allowance cleared.'); typed.sent(input, written); redraw(); }
    catch { say(live, 'The allowance could not be saved.'); }
  };
  box.append(el('div', { class: 'us-form' }, [input,
    el('button', { type: 'button', class: 'us-btn', text: 'Save', onclick: () => { const v = Math.floor(Number(input.value)); if (v >= 1000) save(v); } }),
    model.on ? el('button', { type: 'button', class: 'us-link', text: 'Turn off', onclick: () => save(null) }) : null].filter(Boolean)));
  return box;
}

function decisionCard(budget, assignmentId, redraw, live, revision) {
  const model = allowanceModel(budget);
  if (!model.on || !model.paused) return null;
  let state = 'ask';
  const text = el('p', { class: 'us-decision-text', role: 'status', 'aria-live': 'polite' });
  const close = el('button', { type: 'button', class: 'us-btn us-btn-primary', text: 'Close optional work' });
  const allow = el('button', { type: 'button', class: 'us-btn', text: 'Allow one bounded review' });
  const card = el('section', { class: 'us-card us-decision', 'aria-label': 'Decision needed' }, [text, el('div', { class: 'us-actions' }, [close, allow])]);
  const paint = () => {
    text.textContent = DECISION_TEXT[state];
    const frozen = state === 'sending' || state === 'approved' || state === 'handled';
    close.disabled = allow.disabled = frozen;
    if (state === 'failed') { allow.disabled = false; allow.textContent = 'Try again'; }
  };
  const approve = async () => {
    if (state === 'sending') return;
    state = decisionNext(state === 'failed' ? 'failed' : 'ask', state === 'failed' ? 'retry' : 'approve'); paint();
    try {
      await api(`/api/bot-assignments/${encodeURIComponent(assignmentId)}/override`, { method: 'POST', toast: false, body: JSON.stringify({ revision }) });   // the round the person looked at, never a fresher one
      state = decisionNext(state, 'ok'); paint(); say(live, DECISION_TEXT.approved); redraw();
    } catch (error) {
      state = decisionNext(state, /^409/.test(error?.message || '') ? 'conflict' : 'fail'); paint(); say(live, DECISION_TEXT[state]);
      if (state === 'handled') redraw();
    }
  };
  allow.addEventListener('click', approve);
  close.addEventListener('click', () => { say(live, 'Optional work closed here. Nothing was approved.'); card.remove(); });   // dismissal is never approval
  paint(); say(live, 'A decision is needed about this task’s allowance.');
  return card;
}

/** Fills `host` with the room job's usage. `assignmentId` is any assignment of the job. Returns { dispose, refresh }. */
export async function mountTeamUsage(host, { assignmentId, typed = keepTyped() }) {
  let disposed = false;
  const live = announcer();
  const body = el('div', { class: 'us-body' });
  host.replaceChildren(body, live);
  async function load() {
    if (!assignmentId) { body.replaceChildren(el('p', { class: 'us-note', text: 'No shared task yet. Usage shows once a job is handed out.' })); return; }
    const [work, budget] = await Promise.all([quiet(`/api/bot-assignments/${encodeURIComponent(assignmentId)}/work`), quiet(`/api/bot-assignments/${encodeURIComponent(assignmentId)}/budget`)]);
    if (disposed) return;
    const model = teamModel(work, budget);
    if (!model.known) { body.replaceChildren(el('p', { class: 'us-note', text: 'Usage for this job is not available.' })); return; }
    const list = el('div', { class: 'us-card', role: 'list' });
    for (const r of model.rows) {
      const item = row({ title: r.title, detail: [r.state, r.attempts === null ? '' : `${r.attempts} attempt${r.attempts === 1 ? '' : 's'}`].filter(Boolean).join(' · ') });
      item.style.paddingLeft = `${12 + r.depth * 12}px`; item.setAttribute('role', 'listitem'); list.append(item);
    }
    const parts = [el('h3', { class: 'us-h', text: 'Behind the reply' }), el('p', { class: 'us-sub', text: model.headline }), list,
      el('p', { class: 'us-sub', text: [model.cacheRead === null ? '' : `${short(model.cacheRead)} reused from cache`, model.output === null ? '' : `${short(model.output)} output across the team`].filter(Boolean).join(' · ') }),
      model.partial ? el('span', { class: 'us-partial', text: 'Partial' }) : null, el('p', { class: 'us-note', text: model.note })];
    const decision = decisionCard(budget, assignmentId, load, live, Number((work.rows || []).find(r => r.id === assignmentId)?.revision ?? 0));
    typed.around(body, () => body.replaceChildren(...parts.filter(Boolean), ...(decision ? [decision] : []), allowanceCard(budget, assignmentId, load, live, typed)));
  }
  await load();
  return { dispose() { disposed = true; }, refresh: load };
}
