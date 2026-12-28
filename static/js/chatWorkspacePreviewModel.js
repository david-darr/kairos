// The Website view's running-app preview (chat workspace W5 UI, 2026-12-06), as data. Pure: no DOM, no network, no storage;
// tested by scripts/test_chat_workspace_preview_model.cjs. chatWorkspacePreview.js draws it.

export const PREF_KEY = 'kairos:workspace-reload-after-changes';
export const RELOAD_MS = 500;
export const NEEDS_DESKTOP = 'Running sites show in the Kairos desktop app. Open this chat there to start the site and see it here.';
export const STATIC_NOTE = 'This looks like a plain web page. It needs no server, so it opens as a page.';

// An api() failure reads "403: the server's reason". Split it.
export function reasonOf(error) {
  const found = /^(\d{3}):\s*([\s\S]*)$/.exec(String(error?.message || ''));
  return found ? { status: Number(found[1]), text: found[2].trim() } : { status: 0, text: String(error?.message || '').trim() };
}

// A launch that failed (host feature workspace_launch_recovery): the plain failure and the one next step, e.g. a port clash
// says "Something else is using the app's port..." Never one generic "failed". Without a kind the server's own words stand.
export function launchFailure(error) {
  const found = error?.launch;
  if (!found || !found.recovery) return null;
  const title = { port_clash: 'The port was already taken', network: 'The app could not reach the network', timeout: 'The app did not answer in time', exited: 'The app stopped by itself' }[found.kind] || 'The app did not start';
  return { kind: found.kind, title, recovery: String(found.recovery), text: `${title}. ${found.recovery}`, again: found.kind !== 'exited' };
}

// What the view says when the server refuses: no folder pinned, a member (disabled, with the server's own reason), or anything else.
export function refusal(error) {
  const { status, text } = reasonOf(error);
  if (status === 400 && /pin a folder/i.test(text)) return { kind: 'unpinned', text: 'Pin a folder to preview a site.' };
  if (status === 403) return { kind: 'member', text: text || 'Running a site is for admins of this Kairos.' };
  if (status === 404) return { kind: 'gone', text: 'This chat is not available here.' };
  return { kind: 'error', text: text || 'Could not reach the preview. Try again.' };
}

// A write inside the pinned folder, from the chat stream's `kairos:workspace-changed` event. A turn-end event has `finished: true`
// and no paths: it is not a write.
export const folderWrite = (detail, sessionId) => !!detail && detail.sessionId === sessionId && Array.isArray(detail.paths) && detail.paths.some(item => item && item.root === 'folder');

// Reload only when the person wants it, the app is up, and the dev server does not reload itself (`auto_reload`).
export const wantsReload = ({ detail, sessionId, enabled, status }) => !!enabled && folderWrite(detail, sessionId) && !!status?.ready && status.auto_reload === false;

// The words on the line under the controls.
export function runningLine(status) {
  if (!status) return '';
  if (!status.running) return status.exit_code != null ? `The site stopped (exit code ${status.exit_code}).` : 'The site is stopped.';
  if (!status.ready) return 'Starting the site…';
  return status.auto_reload ? 'This server reloads the page itself when files change.' : '';
}

// A command, trimmed for display (the server substitutes {port}); null when there is nothing to run.
export const cleanCommand = value => { const text = String(value ?? '').trim(); return text && text.length <= 4000 ? text : null; };

// The suggested command first, then the other suggestions, each once.
export function commandChoices(suggest) {
  const seen = new Set(), list = [];
  for (const value of [suggest?.command, ...(Array.isArray(suggest?.suggestions) ? suggest.suggestions : [])]) {
    const text = cleanCommand(value);
    if (text && !seen.has(text)) { seen.add(text); list.push(text); }
  }
  return list;
}

export const readPref = storage => { try { return storage?.getItem(PREF_KEY) !== 'off'; } catch { return true; } };
export const writePref = (storage, on) => { try { storage?.setItem(PREF_KEY, on ? 'on' : 'off'); } catch { /* kept for this window only */ } };

// -- The Website section as drawn on the Workspace card (2.4.0, Designs/Chats "Website"; chatWorkspaceSite.js draws it) ------
export const PHONE_WIDTH = 390;   // the Phone size, as the desktop app's viewer cuts it (electron/forgePreview.js WIDTHS)
export const OUTPUT_LINES = 6;    // the last lines of output under a site that stopped by itself

// The command as the card names it: a package script without the host and port Kairos adds ("npm run dev").
export function shownCommand(command) {
  const text = String(command ?? '').trim();
  const script = /^((?:npm|pnpm|yarn|bun) run \S+)(?:\s|$)/.exec(text);
  return script ? script[1] : text;
}

// Where the command came from, for the foot line of a site that is not running ("Found in package.json"); '' when unknown.
export function foundIn(command) {
  const text = String(command ?? '').trim();
  if (/^(?:npm|pnpm|yarn|bun) run \S/.test(text) || /^node node_modules\//.test(text)) return 'package.json';
  if (/^python manage\.py /.test(text)) return 'manage.py';
  const module = /^python -m (?:flask --app|uvicorn) (\w+)/.exec(text);
  if (module) return `${module[1]}.py`;
  return /^ruby bin\/rails /.test(text) ? 'bin/rails' : '';
}
export const foundLine = command => { const file = foundIn(command); return file ? `Found in ${file}` : ''; };

// "started 4 min ago". The server sends seconds.
export function startedLine(startedAt, now = Date.now()) {
  const value = Number(startedAt);
  if (!value) return '';
  const minutes = Math.max(0, Math.floor((now - (value < 1e12 ? value * 1000 : value)) / 60000));
  if (minutes < 1) return 'started just now';
  if (minutes < 60) return `started ${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? `started ${hours} h ago` : `started ${Math.floor(hours / 24)} d ago`;
}

// The foot line of a running site: the command and how long it has run.
export const footLine = (status, now = Date.now()) => [shownCommand(status?.command), startedLine(status?.started_at, now)].filter(Boolean).join(' · ');

// The address line: the site's own address as the person would type it ("localhost:5173", then the page's path when it is not the first page).
export function addressLine(status, path = '/') {
  if (!status?.running) return 'Not running';
  if (!status.ready) return 'Starting…';
  let host = '';
  try { const url = new URL(status.url); host = `localhost${url.port ? `:${url.port}` : ''}`; } catch { host = status.port ? `localhost:${status.port}` : 'localhost'; }
  const page = String(path || '/');
  return page === '/' || !page.startsWith('/') ? host : host + page;
}

// A desktop app's address line: its name and "desktop app" ("Orbit · desktop app"); starting, the same as a site.
export function desktopAddress(status) {
  if (!status?.running) return 'Not running';
  if (!status.ready) return 'Starting…';
  const name = String(status.app_name ?? '').trim();
  return name ? `${name} · desktop app` : 'Desktop app';
}

// The view's size, as the foot line reads it: "1280 × 800".
export const viewSize = (width, height) => (width > 0 && height > 0 ? `${Math.round(width)} × ${Math.round(height)}` : '');

// The last lines a stopped site printed, without the empty ones at the end.
export function lastLines(lines, count = OUTPUT_LINES) {
  const kept = (Array.isArray(lines) ? lines : []).map(line => String(line ?? '').replace(/\s+$/, ''));
  while (kept.length && !kept[kept.length - 1]) kept.pop();
  return kept.slice(-count);
}
