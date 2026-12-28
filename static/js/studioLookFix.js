// Look and fix's question, with who looks (2.4.0 Studio, host feature studio_model_probes): each model connection, whether it
// can look at the frames and why not, a Test for one that opens pictures as files (Codex, Antigravity), and the estimate for
// the one picked. Start quotes that estimate; if the video, the model or the price moved since, the new one shows and nothing
// starts (studio_binding). A failure says what to do next (studio_states). The last look says whether it still stands for the
// file on disk (studio_evidence). Reads: GET /api/tab-studio/capabilities; the person's Test: POST .../capabilities/test.
// Look: css/drawn-states.css (.slf).
import { el, openPanelDialog } from './api.js';
import { drawnMessage } from './drawnIcons.js';

const HOME = '/api/tab-studio';
const plain = error => String(error?.message || 'That did not work.').replace(/^\d{3}: /, '');

/** One connection's row: can it look, what the row says, and whether Test is offered. */
export function looker(connection) {
  const task = connection?.tasks?.frame_review || {};
  const status = task.status || (task.supported ? 'supported' : 'unavailable');
  const tested = task.source === 'probe';
  const words = status === 'supported' ? (tested ? task.reason : 'Can look at the frames.')
    : tested ? task.reason
      : task.testable ? 'Opens pictures as files. Not tested on this computer yet.'
        : ['local', 'api'].includes(connection?.kind) ? 'Not marked as taking pictures. If its model can see, turn that on in Settings, Models.'
          : 'Cannot be sent pictures.';
  return { id: connection?.id, name: connection?.name || 'Model connection', mark: connection?.mark || '', ok: status === 'supported', words, test: !!task.testable && status !== 'supported' };
}

/** What a failed start offers: 'refresh' (a new estimate), 'models' (Settings, Models) or '' (its words are enough). */
export const nextStep = error => ({ refresh_estimate: 'refresh', reconnect_or_switch: 'models' })[error?.detail?.action] || '';

/** The newest look's line, from the evidence records (newest first), or ''. */
export function lastLook(records) {
  const last = Array.isArray(records) ? records[0] : null;
  if (!last) return '';
  return last.current ? 'The last look still stands for the workprint on this computer.' : 'The video changed since the last look, so that one no longer counts.';
}

function markOf(id) {
  if (!/^[a-z0-9-]+$/.test(id || '')) return null;
  const node = el('span', { class: 'model-mark slf-mark', 'aria-hidden': 'true' });
  node.style.setProperty('--mark', `url('/static/img/model-marks/${id}.svg')`);
  return node;
}

/**
 * Asks, and starts the run on Start. read(path) and write(path, body) are the page's own calls. `pick` is the model chosen in
 * the prompt bar ({ endpoint_id, model?, effort? }), used when it can look. Resolves to the job, or null when nothing started.
 */
export function askLookFix({ read, write, endpoint, aspect, features = {}, pick = null, openModels }) {
  return new Promise(resolve => {
    let people = [], chosen = null, estimate = null, turn = 0, job = null, busy = false;
    const list = el('div', { class: 'slf-list', role: 'radiogroup', 'aria-label': 'Who looks' });
    const hint = el('p', { class: 'slf-hint', hidden: true, text: 'Test sends three small made-up pictures on that sign-in.' });
    const cost = el('p', { class: 'slf-cost', role: 'status', text: 'Working out what it takes...' });
    const last = el('p', { class: 'slf-hint', hidden: true });
    const said = el('div', { class: 'slf-said' });
    const cancel = el('button', { type: 'button', class: 'ds-btn', text: 'Cancel' });
    const start = el('button', { type: 'button', class: 'ds-btn is-gold', text: 'Start', disabled: true });
    const say = (text, kind = 'bad') => said.replaceChildren(...(text ? [drawnMessage(text, { kind })] : []));
    const binding = () => (chosen ? { endpoint_id: chosen, ...(features.studio_binding && pick?.endpoint_id === chosen ? { ...(pick.model ? { model_id: pick.model } : {}), ...(pick.effort ? { effort: pick.effort } : {}) } : {}) } : {});

    function draw() {
      const focused = document.activeElement?.closest?.('.slf-row')?.dataset.id;
      list.replaceChildren(...people.map(row => {
        const radio = el('input', { type: 'radio', name: 'slf-who', value: row.id, checked: row.id === chosen, disabled: !row.ok || busy, 'aria-label': `${row.name}: ${row.words}` });
        radio.addEventListener('change', () => { if (radio.checked) { chosen = row.id; say(''); price(); } });
        const test = row.test ? el('button', { type: 'button', class: 'ds-btn', text: row.testing ? 'Testing...' : 'Test', 'aria-label': `Test ${row.name}`, disabled: busy }) : null;
        test?.addEventListener('click', () => tryOut(row));
        return el('div', { class: `slf-row${row.ok ? '' : ' is-off'}`, 'data-id': row.id }, [el('label', {}, [radio, markOf(row.mark),
          el('span', { class: 'slf-who' }, [el('span', { class: 'slf-name', text: row.name }), el('span', { class: 'slf-why', text: row.words })])].filter(Boolean)), ...(test ? [test] : [])]);
      }));
      hint.hidden = !people.some(row => row.test);
      start.disabled = busy || !estimate;
      start.textContent = people.some(row => row.ok) ? 'Start' : 'Run the checks only';
      if (focused) list.querySelector(`[data-id="${CSS.escape(focused)}"] :is(input:not(:disabled), button:not(:disabled))`)?.focus();
    }
    async function price() {
      const mine = ++turn, who = binding();
      estimate = null; start.disabled = true; cost.textContent = 'Working out what it takes...';
      try {
        const query = new URLSearchParams({ aspect, ...who });
        const found = (await read(`${endpoint}/lookfix?${query}`)).estimate;
        if (mine !== turn) return;
        estimate = found;
        if (!chosen && found?.connection?.ok && people.some(row => row.ok && row.id === found.connection.id)) chosen = found.connection.id;
        cost.textContent = `${found.text} Nothing is published and no master is made.`;
      } catch (error) { if (mine !== turn) return; cost.textContent = ''; say(plain(error)); }
      draw();
    }
    async function load() {
      const found = await read(`${HOME}/capabilities`);
      people = (found.connections || []).map(looker);
      if (chosen && !people.some(row => row.ok && row.id === chosen)) chosen = null;
    }
    async function tryOut(row) {
      busy = row.testing = true; say(''); draw();
      try {
        const found = await write(`${HOME}/capabilities/test`, { endpoint_id: row.id });
        await load();
        if (found.status === 'supported') { chosen = row.id; }
      } catch (error) { say(plain(error)); }
      busy = row.testing = false;
      if (dialog.panel.isConnected) await price();
    }
    async function begin() {
      if (busy || !estimate) return;
      busy = true; say(''); draw();
      try {
        const who = binding();
        job = await write(`${endpoint}/lookfix`, { aspect, ...who, ...(features.studio_binding && estimate.estimate_id ? { estimate_id: estimate.estimate_id } : {}) });
        dialog.close(); return;
      } catch (error) {
        busy = false;
        const next = nextStep(error);
        if (next === 'refresh') { await price(); say('The video, the model or the price changed since. This is the new estimate; press Start again.', ''); return; }
        draw(); say(plain(error));
        if (next === 'models' && openModels) {
          const open = el('button', { type: 'button', class: 'ds-btn', text: 'Open Models' });
          open.addEventListener('click', () => { dialog.close(); openModels(); });
          said.append(open);
        }
      }
    }
    const dialog = openPanelDialog({ title: 'Look and fix', body: el('div', { class: 'slf' }, [el('h5', { class: 'slf-head', text: 'Who looks' }), list, hint, cost, last, said]),
      footer: el('div', {}, [cancel, start]), className: 'confirm-panel ds-confirm slf-panel', initialFocus: cancel, onClose: () => resolve(job) });
    cancel.addEventListener('click', () => dialog.close());
    start.addEventListener('click', begin);
    chosen = pick?.endpoint_id || null;
    load().catch(error => say(plain(error))).then(async () => {
      draw();
      if (features.studio_evidence) read(`${endpoint}/evidence`).then(found => { last.textContent = lastLook(found.records); last.hidden = !last.textContent; }, () => {});
      await price();
    });
  });
}
