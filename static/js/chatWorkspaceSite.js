// The Website section as drawn on the Workspace card (2.4.0, Designs/Chats "Website"; host feature workspace_website, on by
// default). chatWorkspacePreview.js reads the server and decides what is shown; this file draws it:
//   the line   Reload, the address with a running dot, the Desktop / Phone size switch, Open in the browser, and Stop while
//              the site runs (44 px);
//   the view   the site in a framed view (12 px clear, a 12 px corner), the desktop app's viewer or, in the site demo and the
//              UI checks, the fixture's page in a frame (forgeAppPreview.js `mountAppPreview`, bare);
//   not running   "Nothing is running yet", the command that was found, gold Start and "Open a file instead"; under a site
//              that stopped by itself, the last lines it printed ("Output", the box the desktop-app board draws);
//   the foot   the command and how long it has run, and the view's size; not running, where the command was found.
// Start still goes through Forge's approval (chatWorkspacePreview.js `launch`); nothing here runs anything.
// Open in the browser (host feature workspace_open_browser, the status says `open_browser`): the desktop app opens the system
// browser on the site's own 127.0.0.1 address through its existing bridge (electron/forgePreview.js openExternal). With the
// feature off the button is drawn and off, as before.
// A desktop app (host feature workspace_desktop_app, Designs/Chats "Website: a desktop app") runs in its own window, never
// here: the line reads its name and "desktop app" with Restart and Stop; the middle says "Running in its own window" with the
// command, gold Show window and Restart, and its last lines of output; the foot names where the command was found.
// Pure helpers: chatWorkspacePreviewModel.js. Styles: ../css/chat-workspace-site.css.
import { el } from './api.js';
import { drawnIcon } from './drawnIcons.js';
import { mountAppPreview } from './forgeAppPreview.js';
import { NEEDS_DESKTOP, addressLine, desktopAddress, footLine, foundLine, lastLines, runningLine, shownCommand, viewSize } from './chatWorkspacePreviewModel.js';

// The boards' icons: 1.7 stroke, 16 px for the line's round buttons, 14 px inside a worded button.
const svg = (size, body) => `<svg aria-hidden="true" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">${body}</svg>`;
const RELOAD = svg(16, '<path d="M4 12a8 8 0 0 1 13.7-5.6L20 9M20 4v5h-5M20 12a8 8 0 0 1-13.7 5.6L4 15M4 20v-5h5"/>');
const OPEN = svg(16, '<path d="M8 16L16 8M10 8h6v6"/>');
const STOP = svg(14, '<rect x="7" y="7" width="10" height="10" rx="2"/>');
const START = svg(14, '<path d="M8 5l11 7-11 7z"/>');
const SHOW = svg(14, '<path d="M8 16L16 8M10 8h6v6"/>');
const RESTART = svg(14, '<path d="M4 12a8 8 0 0 1 13.7-5.6L20 9M20 4v5h-5M20 12a8 8 0 0 1-13.7 5.6L4 15M4 20v-5h5"/>');
const SIZES = [['desktop', 'Desktop'], ['phone', 'Phone']];
export const OPEN_OFF = 'Open in the browser is not available for a chat\'s site yet';

const mark = (text, cls) => { const node = el('span', { class: cls, 'aria-hidden': 'true' }); node.innerHTML = text; return node; };
const iconButton = (cls, label, text) => { const button = el('button', { type: 'button', class: `cw-icon-btn ${cls}`, 'aria-label': label, title: label }); button.innerHTML = text; return button; };
const worded = (cls, text, glyph) => el('button', { type: 'button', class: `cws-btn ${cls}` }, [glyph ? mark(glyph, 'cws-btn-icon') : null, el('span', { text })].filter(Boolean));

/**
 * @param sessionId  the chat
 * @param base       the chat's app routes (/api/sessions/{id}/workspace/app)
 * @param onStart    (command) the person pressed Start
 * @param onStop     () the person pressed Stop
 * @param onPage     (path) open this HTML file as a page instead
 * @param onStopped  () the running site is no longer running (it ended by itself, or was stopped elsewhere)
 * @param logs       () => Promise<{ lines }> the last lines the site printed
 * @param onRestart  () a desktop app's Restart
 * @param onShow     () => Promise<{ shown, reason }> a desktop app's Show window
 */
export function createSiteCard({ sessionId, base, onStart, onStop, onPage, onStopped, logs, onRestart, onShow }) {
  const reload = iconButton('cws-reload', 'Reload', RELOAD);
  const dot = el('span', { class: 'cws-dot', 'aria-hidden': 'true' });
  const addressText = el('span', { class: 'cws-addr-text' });
  const address = el('span', { class: 'cws-addr', role: 'status', 'aria-label': 'Address' }, [dot, addressText]);
  const sizes = el('div', { class: 'cws-sizes', role: 'group', 'aria-label': 'Page size' },
    SIZES.map(([id, text]) => el('button', { type: 'button', 'data-id': id, 'aria-pressed': String(id === 'desktop'), text, onclick: () => setSize(id) })));
  const open = iconButton('cws-open', 'Open in the browser', OPEN);
  open.disabled = true;
  const stop = worded('cws-stop', 'Stop', STOP);
  stop.hidden = true;
  const line = el('div', { class: 'cws-line' }, [reload, address, sizes, open, stop]);
  const host = el('div', { class: 'cws-host' });
  const frame = el('div', { class: 'cws-frame' }, [host]);
  const stage = el('div', { class: 'cws-stage', 'data-size': 'desktop', hidden: true }, [frame]);
  const empty = el('div', { class: 'cws-empty', hidden: true });
  const footText = el('span', { class: 'cws-foot-text', role: 'status' });
  const footSize = el('span', { class: 'cws-foot-size' });
  const foot = el('div', { class: 'cws-foot' }, [footText, footSize]);
  const node = el('div', { class: 'cws', hidden: true }, [line, stage, empty, foot]);
  let size = 'desktop', mounted = false, disposed = false, visible = false, last = null, path = '/', logTicket = 0;

  const native = () => !!window.jarvis?.forgePreview;
  const measure = () => { footSize.textContent = mounted && !stage.hidden ? viewSize(frame.clientWidth, frame.clientHeight) : ''; };
  const sized = new ResizeObserver(measure);
  sized.observe(frame);
  function setSize(id) {
    size = id; stage.dataset.size = id;
    for (const button of sizes.children) button.setAttribute('aria-pressed', String(button.dataset.id === id));
    host._setWidth?.(id); measure();
  }
  function unmount() {
    if (!mounted) return;
    host._cleanup?.(); host._cleanup = null; host._reload = null; host._setVisible = null; host._setWidth = null; host.replaceChildren(); mounted = false;
  }
  // A repaint can take away the control the person was on (Start becomes Stop): the focus stays in the section.
  function keepFocus(paint) {
    const inside = node.contains(document.activeElement);
    paint();
    if (inside && !node.contains(document.activeElement)) [stop, ...empty.querySelectorAll('button'), ...sizes.children].find(item => !item.hidden && !item.disabled && item.getClientRects().length)?.focus({ preventScroll: true });
  }
  function head(status) {
    const up = !!status?.running, ready = up && !!status.ready, app = up && !!status.desktop;
    // A desktop app: the left button restarts it, and there is no page to size or open.
    reload.setAttribute('aria-label', app ? 'Restart' : 'Reload'); reload.title = app ? 'Restart' : 'Reload';
    sizes.hidden = open.hidden = app; node.dataset.kind = app ? 'desktop' : 'site';
    reload.disabled = !ready; stop.hidden = !up;
    address.dataset.state = ready ? 'running' : up ? 'starting' : 'off';
    addressText.textContent = app ? desktopAddress(status) : addressLine(status, path); address.title = ready ? addressText.textContent : '';
    const canOpen = ready && !!status?.open_browser && native() && typeof window.jarvis.forgePreview.openExternal === 'function';
    open.disabled = !canOpen; open.title = canOpen || !ready ? 'Open in the browser' : OPEN_OFF;
  }
  open.onclick = () => { if (!open.disabled) window.jarvis.forgePreview.openExternal().catch?.(() => {}); };
  reload.onclick = () => (node.dataset.kind === 'desktop' ? onRestart?.() : host._reload?.());
  stop.onclick = () => onStop?.();

  /** Not running: the command that was found, Start, and a plain page to open instead. `note` is a line for the foot (a refused start). */
  function idle({ suggest, status, busy = false, note = '', failed = null, fixture = false } = {}) {
    keepFocus(() => {
      unmount(); last = status || null; path = '/';
      node.dataset.state = 'idle'; stage.hidden = true; empty.hidden = false;
      empty.classList.toggle('is-failed', !!failed);
      head(null);
      const command = suggest?.command || '', page = suggest?.page_path || suggest?.static_path || '';
      const can = native() || fixture, parts = [el('span', { class: 'cws-title', text: failed?.title || 'Nothing is running yet' })];
      // A launch that failed (Designs/Undrawn screens §4): what went wrong as the title, then the one thing to do.
      const hint = failed ? el('span', { class: 'cws-hint cws-launch-failure', 'data-kind': failed.kind, role: 'alert', text: failed.recovery }) : null;
      if (hint) parts.push(hint);
      if (!can) { parts.push(el('span', { class: 'cws-hint', text: NEEDS_DESKTOP })); node.dataset.state = 'browser'; }
      else if (command) parts.push(el('span', { class: 'cws-command', text: shownCommand(command), title: command }));
      const buttons = [];
      if (can && command) {
        const start = worded('cws-start', failed ? 'Start again' : 'Start', START);
        start.disabled = busy; start.onclick = () => onStart?.(command);
        buttons.push(start);
      }
      // A site that was only slow may still have printed something: its own launch's lines, secrets masked by the server.
      const late = failed?.kind === 'timeout' && logs ? worded('cws-show-log', 'Show the log') : null;
      if (late) buttons.push(late);
      if (page) { const other = worded('cws-open-file', 'Open a file instead'); other.title = page; other.onclick = () => onPage?.(page); buttons.push(other); }
      if (failed) for (const button of buttons) button.disabled = busy;
      if (buttons.length) parts.push(el('span', { class: 'cws-actions' }, buttons));
      const output = el('div', { class: 'cws-output', hidden: true, role: 'log', 'aria-label': 'Output' });
      parts.push(output);
      empty.replaceChildren(...(failed ? [el('div', { class: 'cws-fail' }, [el('span', { class: 'cws-fail-tile', 'aria-hidden': 'true' }, [drawnIcon('alert', 20)]), ...parts])] : parts));
      const ended = status?.exit_code != null && !!status.started_at;
      footText.textContent = busy ? 'Waiting for your approval…' : failed ? (can ? foundLine(command) : '') : note || (ended ? runningLine(status) : can ? foundLine(command) : '');
      footSize.textContent = '';
      // A site that stopped by itself: its last lines, so the person can see why.
      const ticket = ++logTicket;
      const print = lines => {
        output.replaceChildren(el('div', { class: 'cws-output-head', text: 'Output' }), el('div', { class: 'cws-output-lines' }, lines.map(text => el('div', { class: 'cws-output-line', text }))));
        output.hidden = false;
      };
      const read = () => logs().then(found => (disposed || ticket !== logTicket || !empty.contains(output) ? null : found), () => null);
      if (late) late.onclick = async () => {
        late.disabled = true;
        const found = await read();
        if (!found) { late.disabled = false; return; }
        const lines = lastLines(found.lines, 200);
        print(lines.length ? lines : ['It printed nothing.']); late.remove();
        const box = output.querySelector('.cws-output-lines'); box.tabIndex = 0; box.scrollTop = box.scrollHeight;
      };
      else if (logs && (failed || ended)) {
        // With nothing printed there are no lines to point at.
        const none = () => { if (hint && failed.kind === 'exited') hint.textContent = 'Start it again.'; };
        read().then(found => { const lines = lastLines(found?.lines); if (lines.length) print(lines); else if (found) none(); });
      }
    });
  }

  /** The server refused (no folder pinned, a member, the chat is gone): its reason, and nothing to press. */
  function refused(found) {
    keepFocus(() => {
      unmount(); last = null; ++logTicket;
      node.dataset.state = found.kind; stage.hidden = true; empty.hidden = false;
      head(null);
      empty.replaceChildren(el('span', { class: 'cws-hint', 'data-kind': found.kind, role: 'status', text: found.text }));
      footText.textContent = ''; footSize.textContent = '';
    });
  }

  /** Running (or starting): the line, the framed view and the foot. The viewer is mounted once and then follows the server itself. */
  function running(status) {
    keepFocus(() => {
      last = status; ++logTicket;
      node.dataset.state = 'running'; empty.hidden = true; stage.hidden = false;
      head(status); footText.textContent = footLine(status);
    });
    if (mounted) { measure(); return; }
    mounted = true;
    mountAppPreview(host, sessionId, { baseAddress: base, fixture: !!status.fixture, bare: true,
      onAddress: value => { path = value || '/'; if (mounted) head(last); },
      onStatus: next => {
        if (disposed || !mounted) return;
        if (!next.running) { onStopped?.(); return; }
        last = next; head(next); footText.textContent = footLine(next); measure();
      } }).then(() => { if (disposed || !mounted) return; host._setWidth?.(size); host._setVisible?.(visible); measure(); });
  }

  /** A desktop app running in its own window: its status here, Show window and Restart, and its last lines. */
  let shownNote = '';
  function desktop(status, lines = null) {
    keepFocus(() => {
      unmount(); last = status;
      const fresh = node.dataset.state !== 'desktop';
      node.dataset.state = 'desktop'; stage.hidden = true; empty.hidden = false;
      head(status);
      if (fresh) {
        ++logTicket; shownNote = '';
        const show = worded('cws-start cws-show', 'Show window', SHOW);
        show.onclick = async () => {
          show.disabled = true;
          try { const found = await onShow?.(); shownNote = found && !found.shown ? found.reason || '' : ''; }
          catch (problem) { shownNote = String(problem?.message || '').replace(/^\d{3}:\s*/, ''); }
          finally { show.disabled = false; paintFoot(); }
        };
        const again = worded('cws-restart', 'Restart', RESTART);
        again.onclick = () => onRestart?.();
        empty.replaceChildren(el('span', { class: 'cws-title', text: 'Running in its own window' }),
          el('span', { class: 'cws-command cws-desktop-line' }),
          el('span', { class: 'cws-actions' }, [show, again]),
          el('div', { class: 'cws-output', hidden: true, role: 'log', 'aria-label': 'Output' }));
      }
      empty.querySelector('.cws-desktop-line').textContent = footLine(status);
      for (const button of empty.querySelectorAll('.cws-actions button')) button.hidden = !status.ready && button.classList.contains('cws-show');
      if (lines) {
        const output = empty.querySelector('.cws-output'), kept = lastLines(lines);
        output.replaceChildren(...(kept.length ? [el('div', { class: 'cws-output-head', text: 'Output' }), ...kept.map(text => el('div', { class: 'cws-output-line', text }))] : []));
        output.hidden = !kept.length;
      }
      paintFoot();
    });
  }
  function paintFoot() {
    if (node.dataset.state !== 'desktop') return;
    footText.textContent = shownNote || foundLine(last?.command); footSize.textContent = 'Desktop app';
  }

  return {
    node,
    idle, refused, running, desktop,
    get mounted() { return mounted; },
    get status() { return last; },
    show() { visible = true; node.hidden = false; host._setVisible?.(true); measure(); },
    hide() { visible = false; host._setVisible?.(false); node.hidden = true; },
    reload() { host._reload?.(); },
    dispose() { disposed = true; sized.disconnect(); unmount(); node.remove(); },
  };
}
