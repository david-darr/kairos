// A connector's tools on Settings > Connectors (feat/connectors-page, 2026-12-02): each tool set to Allowed, Ask or Off,
// and Refresh tools. The page (botsSectionConnections.js) keeps one state per open connector, so a redraw of the page
// keeps what was loaded; this module only reads and writes /api/mcp-connectors/{id}/tools.
// Defaults come from the server (core/connector_modes.py): a tool whose name opens with a looking verb is Allowed,
// anything else Ask. Off means no model is offered it. When a tool that makes or sends something is Allowed in an app that never
// speaks of cost, the server's answers bring one sentence (`notice`) with the tools it is about, until this page says that it was
// seen (core/app_spend.py). It stands under the first of them that is Allowed, for as long as the panel is open.
import { api, el } from './api.js';
import { Button, Segmented } from './botsUi.js';

export const MODE_LABELS = [['allow', 'Allowed'], ['ask', 'Ask'], ['off', 'Off']];
const errorText = problem => (problem?.message || String(problem)).replace(/^\d+: /, '');

// `saved`: called after a mode was set.
export function toolsState(saved = null) { return { rows: null, loading: false, error: '', saving: '', notice: null, counts: false, saved }; }

/** The tool the sentence stands under; '' while there is none, or once the whole app asks. */
export function noticeAt(state) {
  if (!state.notice || state.counts) return '';
  return (state.rows || []).find(tool => tool.mode === 'allow' && state.notice.tools.includes(tool.name))?.name || '';
}

// Said to be seen only when it was in sight: the list is long, and an answer can come while the page is closed.
function tellSeen(id, state, node) {
  if (state.notice.seen) return;
  const watch = new IntersectionObserver(entries => {
    if (!node.isConnected) { watch.disconnect(); return; }
    if (state.notice.seen || document.hidden || !entries.some(entry => entry.isIntersecting)) return;
    watch.disconnect();
    state.notice.seen = true;
    api(`/api/mcp-connectors/${encodeURIComponent(id)}/tools`, { method: 'PUT', toast: false, body: JSON.stringify({ notice_shown: true }) })
      .catch(() => { state.notice.seen = false; });   // said again the next time it is drawn
  }, { threshold: 0.9 });
  watch.observe(node);
}

async function act(state, redraw, call) {
  state.error = '';
  redraw();
  try { const answer = await call(); state.rows = answer.tools || []; if (answer.notice) state.notice = { text: answer.notice, tools: answer.notice_tools || [], seen: !!state.notice?.seen }; state.counts = !!answer.counts_credits; return true; }
  catch (problem) { state.error = errorText(problem); }
  finally { state.loading = false; state.saving = ''; redraw(); }
}

export function loadTools(id, state, redraw) {
  state.loading = true;
  return act(state, redraw, () => api(`/api/mcp-connectors/${encodeURIComponent(id)}/tools`, { toast: false }));
}

export function refreshTools(id, state, redraw) {
  state.loading = true;
  return act(state, redraw, () => api(`/api/mcp-connectors/${encodeURIComponent(id)}/refresh`, { method: 'POST', toast: false }));
}

async function setMode(id, state, redraw, name, mode) {
  state.saving = name;
  const done = await act(state, redraw, () => api(`/api/mcp-connectors/${encodeURIComponent(id)}/tools`,
    { method: 'PUT', toast: false, body: JSON.stringify({ modes: { [name]: mode } }) }));
  if (done) state.saved?.();
}

// The panel under a connector's row. `server` is the masked record ({id, name}).
export function toolsPanel(server, state, redraw) {
  const box = el('div', { class: 'conn-tools', 'data-tools': server.name });
  const refresh = Button({ label: state.loading ? 'Refreshing...' : 'Refresh tools', iconName: 'refresh-cw', disabled: state.loading || !!state.saving,
    onClick: () => refreshTools(server.id, state, redraw) });
  refresh.setAttribute('data-act', 'refresh-tools');
  box.append(el('div', { class: 'conn-tools-head' }, [
    el('span', { class: 'bots-row-hint', text: 'Allowed runs without asking in your chats. Ask asks each time. Off hides the tool from every model. A bot ignores Allowed and Ask and follows its own approval level; only Off applies to it. Scheduled runs keep their own approvals.' }),
    refresh]));
  if (state.error) box.append(el('div', { class: 'bots-conn-status error', role: 'alert', text: state.error }));
  if (state.rows === null) {
    box.append(el('div', { class: 'bots-row-hint', role: 'status', text: state.loading ? 'Loading tools...' : '' }));
    return box;
  }
  if (!state.rows.length) {
    box.append(el('div', { class: 'bots-row-hint', text: 'No tools found yet. Refresh once it is connected.' }));
    return box;
  }
  const list = el('div', { class: 'conn-tools-list', role: 'list' }), noticed = noticeAt(state);
  const notice = noticed ? el('span', { class: 'bots-row-hint conn-tool-desc conn-tool-notice', role: 'status', text: state.notice.text }) : null;
  if (notice) tellSeen(server.id, state, notice);
  for (const tool of state.rows) {
    const control = Segmented({ label: `${tool.name} mode`, value: tool.mode,
      options: MODE_LABELS.map(([value, label]) => ({ value, label })),
      onChange: mode => setMode(server.id, state, redraw, tool.name, mode) });
    if (state.saving) control.querySelectorAll('button').forEach(b => { b.disabled = true; });
    list.append(el('div', { class: 'conn-tool', role: 'listitem', 'data-tool': tool.name, 'data-mode': tool.mode }, [
      el('div', { class: 'conn-tool-main' }, [
        el('span', { class: 'conn-tool-name', text: tool.name }),
        el('span', { class: `bots-conn-chip ${tool.kind === 'read' ? 'good' : 'warn'}`, text: tool.kind === 'read' ? 'Reads' : 'Changes' }),
        tool.held ? el('span', { class: 'bots-conn-chip warn', text: 'Waiting for review' }) : null,
        tool.description ? el('span', { class: 'bots-row-hint conn-tool-desc', text: tool.description }) : null,
        tool.name === noticed ? notice : null,
      ]),
      control,
    ]));
  }
  box.append(list);
  return box;
}
