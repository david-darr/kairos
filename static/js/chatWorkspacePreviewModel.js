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
