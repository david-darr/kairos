// The running-site preview inside the workspace's Website view (chat workspace W5 UI, 2026-12-06). One chat, one app: the suggested
// command, Start (Forge's own approval dialog, through permissionAction), Stop, Restart, Reload, logs, "Reload after changes" and the
// Desktop / Tablet / Phone widths with a device frame at Phone. The viewer is forgeAppPreview.js `mountAppPreview` with the chat's base
// address; it needs the Electron viewer, so a plain browser is told so. A plain HTML file with no server opens as a page instead (the
// pane's still page). With no folder pinned the view says "Pin a folder to preview a site"; a member sees why it is off.
// Data: /api/sessions/{id}/workspace/app (services/forge_apps.py, routes/chat_workspace_routes.py). Pure helpers: chatWorkspacePreviewModel.js.
// When the status read says `website_card` (host feature workspace_website, on by default), the same states are drawn as the
// Workspace card's Website section instead (chatWorkspaceSite.js): one line, the framed view, the foot line.
import { api, el } from './api.js';
import { mountAppPreview, permissionAction } from './forgeAppPreview.js';
import { createSiteCard } from './chatWorkspaceSite.js';
import { launchFailure, NEEDS_DESKTOP, STATIC_NOTE, RELOAD_MS, refusal, reasonOf, wantsReload, runningLine, cleanCommand, commandChoices, readPref, writePref } from './chatWorkspacePreviewModel.js';

/**
 * @param sessionId  the chat
 * @param onPage     (path) open this HTML file as a page (the Website view's still page)
 * @param pageHint   () => the path of an HTML file the chat wrote, or '' (the suggest request's `path`)
 * @param onDrawn    (on) the section is drawn as on the Workspace card (the pane then draws its still page the same way)
 */
export function createWebsitePreview({ sessionId, onPage, pageHint = () => '', onDrawn }) {
  const base = `/api/sessions/${encodeURIComponent(sessionId)}/workspace/app`;
  const read = (route, options = {}) => api(base + route, { cache: 'no-store', toast: false, ...options });
  const native = () => !!window.jarvis?.forgePreview;
  const note = el('p', { class: 'cw-app-note', role: 'status', hidden: true });
  const setup = el('div', { class: 'cw-app-setup', hidden: true });
  const host = el('div', { class: 'cw-app-host' });
  const bar = el('div', { class: 'cw-app-bar', hidden: true });
  const running = el('div', { class: 'cw-app-running', hidden: true }, [bar, host]);
  // The section as drawn (chatWorkspaceSite.js). `drawn` follows the server's answer; until it says so the view is as before.
  const card = createSiteCard({ sessionId, base, onStart: command => launch('start', command), onStop: () => control('stop'), onPage: file => onPage?.(file),
    onStopped: () => refresh(true), logs: () => read('/logs?limit=200'),
    onRestart: () => control('restart'), onShow: () => read('/show-window', { method: 'POST' }) });
  const node = el('div', { class: 'cw-app', hidden: true }, [note, setup, running, card.node]);
  let ticket = 0, visible = false, loaded = false, jumped = false, disposed = false, mounted = false, last = null, timer = 0, busy = false;
  let preferFile = true, drawn = false, failure = '', failed = null, idleNow = null, watch = 0, seen = null;
  // A desktop app has no viewer reading the server: while it is shown, its status and output are read every few seconds.
  const WATCH_MS = 3000;
  function watchDesktop(on) {
    clearTimeout(watch); watch = 0;
    if (on && visible && !disposed) watch = setTimeout(() => refresh(true), WATCH_MS);
  }
  function setDrawn(on) {
    if (on === drawn) return;
    drawn = on; node.classList.toggle('is-drawn', on); onDrawn?.(on);
    if (on) { unmount(); note.hidden = setup.hidden = running.hidden = true; if (visible) card.show(); } else card.hide();
  }
  const paintIdle = () => card.idle({ ...idleNow, busy, note: failure, failed });

  const say = (text, kind = '') => { note.textContent = text || ''; note.hidden = !text; note.dataset.kind = kind; };
  const refuse = problem => { const found = refusal(problem); setup.hidden = running.hidden = true; unmount(); say(found.text, found.kind); node.dataset.state = found.kind; };
  function unmount() { if (mounted) { host._cleanup?.(); host._cleanup = null; host._reload = null; host._setVisible = null; host.replaceChildren(); mounted = false; } }

  // -- Not running: the command, the suggestions and Start ------------------------------------------------------------------
  function paintSetup(suggest, status) {
    unmount(); running.hidden = true; setup.hidden = false; node.dataset.state = 'idle';
    const choices = commandChoices(suggest);
    const input = el('input', { type: 'text', class: 'cw-app-command', 'aria-label': 'Command to start the site', spellcheck: 'false', autocomplete: 'off', placeholder: 'npm run dev -- --port {port}', value: choices[0] || '' });
    const start = el('button', { type: 'button', class: 'btn primary cw-app-start', text: 'Start', disabled: !cleanCommand(input.value) || busy });
    input.addEventListener('input', () => { start.disabled = !cleanCommand(input.value) || busy; });
    input.addEventListener('keydown', event => { if (event.key === 'Enter' && !start.disabled) { event.preventDefault(); start.click(); } });
    start.addEventListener('click', () => launch('start', cleanCommand(input.value)));
    const chips = choices.slice(0, 4).map(text => el('button', { type: 'button', class: 'cw-chip', text, title: text, onclick: () => { input.value = text; start.disabled = !!busy; input.focus(); } }));
    const parts = [];
    if (suggest?.static_only && suggest.static_path) parts.push(el('p', { class: 'cw-app-hint' }, [`${STATIC_NOTE} `, el('button', { type: 'button', class: 'cw-link', text: `Open ${suggest.static_path}`, onclick: () => onPage?.(suggest.static_path) })]));
    if (!native() && !status?.fixture) {  // `fixture`: the site demo and the UI check show the page in a frame instead
      parts.push(el('p', { class: 'cw-app-hint', text: NEEDS_DESKTOP }));
      setup.replaceChildren(...parts); node.dataset.state = 'browser'; return;
    }
    if (status?.exit_code != null && status.started_at) parts.push(el('p', { class: 'cw-app-hint', text: runningLine(status) }), el('button', { type: 'button', class: 'cw-link cw-app-showlogs', text: 'Show the last logs', onclick: showLogs }));
    parts.push(el('label', { class: 'cw-app-label', for: 'cw-app-command' , text: 'Command to start the site' }), input,
      ...(chips.length > 1 ? [el('div', { class: 'cw-app-chips', role: 'group', 'aria-label': 'Suggested commands' }, chips)] : []),
      el('div', { class: 'cw-app-actions' }, [start]),
      el('p', { class: 'cw-app-hint', text: 'Kairos asks before it runs this, every time. The command runs in this chat\'s pinned folder and uses the port Kairos picks ({port}).' }));
    input.id = 'cw-app-command';
    setup.replaceChildren(...parts);
  }
  async function showLogs(event) {
    const button = event.currentTarget; button.disabled = true;
    try { const logs = await read('/logs?limit=200'); const pre = el('pre', { class: 'cw-app-logs', 'aria-label': 'Site logs', text: (logs.lines || []).join('\n') || 'No output yet.' }); button.replaceWith(pre); }
    catch (problem) { button.disabled = false; say(reasonOf(problem).text); }
  }

  // -- Running: controls over the viewer ------------------------------------------------------------------------------------
  function paintRunning(status) {
    last = status; setup.hidden = true; running.hidden = false; node.dataset.state = 'running'; say('');
    if (mounted) return;
    if (!native() && !status.fixture) { running.hidden = true; setup.hidden = false; setup.replaceChildren(el('p', { class: 'cw-app-hint', text: NEEDS_DESKTOP })); node.dataset.state = 'browser'; return; }
    bar.hidden = false;
    const auto = el('input', { type: 'checkbox', id: 'cw-app-auto', checked: readPref(localStorage) });
    auto.addEventListener('change', () => writePref(localStorage, auto.checked));
    const line = el('span', { class: 'cw-app-line', role: 'status' });
    const restart = el('button', { type: 'button', class: 'btn quiet cw-app-restart', text: 'Restart', onclick: () => control('restart') });
    const stop = el('button', { type: 'button', class: 'btn quiet cw-app-stop', text: 'Stop', onclick: () => control('stop') });
    bar.replaceChildren(el('div', { class: 'cw-app-buttons' }, [restart, stop]), el('label', { class: 'cw-app-auto', for: 'cw-app-auto' }, [auto, el('span', { text: 'Reload after changes' })]), line);
    mounted = true;
    mountAppPreview(host, sessionId, { baseAddress: base, fixture: !!status.fixture, onStatus: next => {
      last = next; line.textContent = runningLine(next);
      if (!next.running && mounted && !disposed) refresh(true);
    } }).then(() => { if (!disposed && mounted) host._setVisible?.(visible); });
  }
  async function control(action) {
    bar.querySelectorAll('button').forEach(b => { b.disabled = true; });
    failure = ''; failed = null;
    try {
      if (action === 'stop') await read('/stop', { method: 'POST' });
      else await permissionAction(`${base}/restart`, { owner: node });
    } catch (problem) { if (drawn) failure = reasonOf(problem).text; else say(reasonOf(problem).text); }
    finally { bar.querySelectorAll('button').forEach(b => { b.disabled = false; }); }
    await refresh(true);
  }
  async function launch(action, command) {
    if (busy || !command) return;
    busy = true; failure = '';   // a failed launch's screen stays, dimmed, while Start again waits for the approval
    if (drawn) paintIdle(); else { say('Waiting for your approval…'); setup.querySelectorAll('button, input').forEach(n => { n.disabled = true; }); }
    try { await permissionAction(`${base}/${action}`, { owner: node, body: { command } }); failed = null; say(''); }
    catch (problem) {
      const launched = launchFailure(problem), reason = launched?.text || reasonOf(problem).text || 'Could not start the site.';
      failed = launched;
      if (drawn) failure = launched ? '' : reason; else say(reason);
    }
    finally { busy = false; }
    await refresh(true);
  }

  // -- Reading the state ----------------------------------------------------------------------------------------------------
  async function refresh(again = false) {
    const mine = ++ticket;
    try {
      const status = await read('/status');
      if (disposed || mine !== ticket) return;
      loaded = true; seen = { status };
      setDrawn(!!status.website_card);
      if (drawn && status.running && status.desktop) {
        failure = '';
        const logs = await read('/logs?limit=200').catch(() => null);
        if (disposed || mine !== ticket) return;
        card.desktop(status, logs?.lines || []); watchDesktop(true); return;
      }
      watchDesktop(false);
      if (status.running) { if (drawn) { failure = ''; card.running(status); } else paintRunning(status); return; }
      const hint = pageHint();
      const suggest = await read(hint ? `/suggest?${new URLSearchParams({ path: hint })}` : '/suggest');
      if (disposed || mine !== ticket) return;
      seen = { status, suggest };
      if (drawn) {
        idleNow = { suggest, status, fixture: !!status.fixture }; paintIdle();
        if (suggest.static_only && suggest.static_path && preferFile && !jumped && !again) { jumped = true; onPage?.(suggest.static_path); }
        return;
      }
      if (suggest.static_only && suggest.static_path && preferFile && !jumped && !again) { jumped = true; paintSetup(suggest, status); onPage?.(suggest.static_path); return; }
      say(''); paintSetup(suggest, status);
    } catch (problem) { if (!disposed && mine === ticket) { loaded = true; if (drawn) card.refused(refusal(problem)); else refuse(problem); } }
  }

  // -- Reload after changes -------------------------------------------------------------------------------------------------
  const onChanged = event => {
    // Drawn as the card, the preference has no box of its own: the one kept in this browser decides (on until turned off).
    const up = drawn ? card.mounted : mounted;
    if (!up || !wantsReload({ detail: event.detail, sessionId, enabled: bar.querySelector('#cw-app-auto')?.checked ?? readPref(localStorage), status: drawn ? card.status : last })) return;
    clearTimeout(timer); timer = setTimeout(() => { if (disposed) return; if (drawn) card.reload(); else if (mounted) host._reload?.(); }, RELOAD_MS);
  };
  document.addEventListener('kairos:workspace-changed', onChanged);

  return {
    node,
    /** Show the view (the Website view is up). The first time it reads the server. */
    show({ rerun = false } = {}) {
      visible = true; node.hidden = false;
      if (rerun) { preferFile = false; refresh(true); }
      else if (!loaded) refresh();
      else { host._setVisible?.(true); if (drawn && card.status?.desktop && card.node.dataset.state === 'desktop') refresh(true); }
      if (drawn) card.show();
    },
    /** The view went away (another view, another pane): the native viewer must not stay over it. */
    hide() { visible = false; watchDesktop(false); host._setVisible?.(false); card.hide(); node.hidden = true; },
    /** Whether the page the chat wrote should open instead (a plain HTML file, no server). */
    refresh: () => refresh(true),
    /** Start app from Code or Changes (host feature workspace_launch_app): the view is up (show() first). Reads the server
     *  like the view does, then presses the section's own Start with the command it found, so the approval, "Waiting for
     *  your approval…" and the running site (or "Running in its own window") are the Website section's. With nothing found,
     *  or already running, the section is shown as it is. */
    async startFound() {
      if (busy) return;
      preferFile = false;
      await refresh(true);
      if (disposed || !seen?.suggest || seen.status?.running) return;
      const command = commandChoices(seen.suggest)[0];
      if (command) await launch('start', command);
    },
    dispose() { disposed = true; clearTimeout(timer); watchDesktop(false); document.removeEventListener('kairos:workspace-changed', onChanged); unmount(); card.dispose(); node.remove(); },
  };
}
