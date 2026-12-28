import { api, el, unlockForge } from './api.js';
import { openInBrowse } from './browserPane.js';
import { forgeVendor } from './forgeEditor.js';

// `options` is for a terminal outside Forge (a chat's Workspace card, chatWorkspaceTerminal.js): its own routes (`base`),
// no toolbar of its own (`toolbar: false`), its own colours (`theme(panel)`), and a word when its shell ends (`onClosed`).
export async function mountForgeTerminal(panel, tab, onNew, options = {}) {
  let disposed = false, terminal, fit, retry, visible = true, resizing, pending = '', sending = Promise.resolve(), flushTimer;
  let cursor = 0, closed = false, locked = false;
  const base = options.base || `/api/forge/sessions/${encodeURIComponent(tab.sessionId)}/terminals/${encodeURIComponent(tab.terminalId)}`;
  const controller = new AbortController();
  const status = el('p', { class: 'meta', role: 'status' });
  const host = el('div', { class: 'forge-terminal-host' });
  const toolbar = el('div', { class: 'forge-terminal-toolbar' }, [
    el('button', { class: 'btn quiet', text: 'New terminal', onclick: () => onNew(tab.sessionId) }),
    el('button', { class: 'btn quiet', text: 'Copy', onclick: async () => { try { await navigator.clipboard.writeText(terminal?.getSelection() || ''); } catch (error) { status.textContent = error.message; } } }),
    el('button', { class: 'btn quiet', text: 'Paste', onclick: async () => { try { terminal?.paste(await navigator.clipboard.readText()); } catch (error) { status.textContent = error.message; } } }),
    el('span', { class: 'meta forge-terminal-phone-note', text: 'A keyboard helps on a phone.' }),
  ]);
  panel.replaceChildren(...(options.toolbar === false ? [status, host] : [toolbar, status, host]));
  panel._cleanup = () => { disposed = true; controller.abort(); clearTimeout(retry); clearTimeout(resizing); clearTimeout(flushTimer); cancelAnimationFrame(themeFrame); observer?.disconnect(); themeObserver?.disconnect(); terminal?.dispose(); };
  panel._closeTerminal = () => api(base, { method: 'DELETE' }).catch(error => { status.textContent = error.message; throw error; });
  let observer, themeObserver, themeFrame = 0;
  if (!document.querySelector('[data-forge-xterm-style]')) document.head.append(el('link', { rel: 'stylesheet', href: '/static/js/vendor/xterm.css', 'data-forge-xterm-style': '' }));
  const { Terminal, FitAddon, WebLinksAddon } = await forgeVendor();
  if (disposed) return;
  function theme() {
    if (options.theme) return options.theme(panel);
    const css = getComputedStyle(panel), color = key => css.getPropertyValue(key).trim();
    return { background: color('--bg-panel-solid'), foreground: color('--text'),
      cursor: color('--text'), cursorAccent: color('--bg-panel-solid'), selectionBackground: color('--accent-dim') };
  }
  terminal = new Terminal({ cursorBlink: true, fontSize: options.fontSize || 13, lineHeight: options.lineHeight || 1, fontFamily: getComputedStyle(panel).getPropertyValue('--font-mono').trim() || 'monospace', theme: theme(), allowProposedApi: false });
  fit = new FitAddon(); terminal.loadAddon(fit);
  terminal.loadAddon(new WebLinksAddon((_event, url) => {
    if (!/^https?:\/\//i.test(url)) return;
    // In the desktop app a terminal link opens a Browse tab (David, 2026-11-03).
    if (window.jarvis?.browse) { openInBrowse(url).then(r => { if (r && !r.ok) status.textContent = r.reason || "That address can't be opened in Browse."; }); return; }
    if (window.jarvis?.forgeTerminal) window.jarvis.forgeTerminal.openExternal(url).catch(error => { status.textContent = error.message; });
    else window.open(url, '_blank', 'noopener,noreferrer');
  }));
  terminal.open(host); panel._terminal = terminal;
  function resize() {
    if (disposed || !visible || !host.clientWidth || !host.clientHeight) return;
    fit.fit(); clearTimeout(resizing);
    resizing = setTimeout(() => {
      if (closed || disposed) return;
      api(`${base}/resize`, { method: 'POST', body: JSON.stringify({ rows: Math.max(2, Math.min(300, terminal.rows)), cols: Math.max(2, Math.min(500, terminal.cols)) }) }).catch(error => { if (!disposed) status.textContent = error.message; });
    }, 100);
  }
  observer = new ResizeObserver(resize); observer.observe(host);
  // The colours are read once a frame, and only for a visible terminal; the terminal is refitted only when they changed (an unrelated
  // class or style change on the page, such as a fade, leaves them as they were). A parked terminal catches up when it shows again.
  let themeKey = JSON.stringify(theme()), themeStale = false;
  const syncTheme = () => {
    themeFrame = 0;
    if (disposed) return;
    if (!visible) { themeStale = true; return; }
    themeStale = false;
    const next = theme(), key = JSON.stringify(next);
    if (key === themeKey) return;
    themeKey = key; terminal.options.theme = next; resize();
  };
  themeObserver = new MutationObserver(() => { if (!themeFrame) themeFrame = requestAnimationFrame(syncTheme); });
  themeObserver.observe(document.documentElement, { attributes: true });
  themeObserver.observe(document.body, { attributes: true });
  panel._setVisible = value => { visible = value; if (value) { requestAnimationFrame(resize); if (themeStale) requestAnimationFrame(syncTheme); } };
  terminal.onData(data => {
    if (closed || disposed) return;
    pending += data;
    clearTimeout(flushTimer);
    flushTimer = setTimeout(() => {
      const data = pending; pending = '';
      // Keep input POSTs ordered. A paste is chunked to the server's byte cap.
      const chunks = []; let pendingChunk = '';
      for (const char of data) { pendingChunk += char; if (pendingChunk.length >= 8192) { chunks.push(pendingChunk); pendingChunk = ''; } }
      if (pendingChunk) chunks.push(pendingChunk);
      for (const chunk of chunks) {
        sending = sending.then(() => disposed ? null : api(`${base}/input`, { method: 'POST', body: JSON.stringify({ data: chunk }) }))
          .catch(error => { if (!disposed) status.textContent = error.message; });
      }
    }, 16);
  });
  resize(); terminal.focus(); connect();
  async function connect() {
    if (disposed || closed) return;
    let reader;
    try {
      const response = await fetch(`${base}/output?after=${cursor}`, { signal: controller.signal });
      if (!response.ok && response.headers.get('x-kairos-locked') === 'forge') { locked = true; throw new Error('locked'); }
      if (!response.ok) { closed = true; throw new Error((await response.json()).detail || 'Terminal unavailable.'); }
      reader = response.body.getReader(); const decoder = new TextDecoder(); let buffer = '';
      status.textContent = '';
      while (!disposed) {
        const { done, value } = await reader.read();
        buffer += decoder.decode(value || new Uint8Array(), { stream: !done });
        let at;
        while ((at = buffer.indexOf('\n\n')) >= 0) {
          const packet = buffer.slice(0, at); buffer = buffer.slice(at + 2);
          const lines = packet.split('\n');
          const event = lines.find(l => l.startsWith('event: '))?.slice(7);
          if (event === 'reset') terminal.reset();
          if (event === 'closed') { closed = true; status.textContent = 'Terminal closed.'; options.onClosed?.(); }
          if (event === 'locked') locked = true;
          const data = lines.find(l => l.startsWith('data: '));
          if (data && !event) {
            const id = Number(lines.find(l => l.startsWith('id: '))?.slice(4));
            if (id > cursor) { terminal.write(JSON.parse(data.slice(6)).output); cursor = id; }
          }
        }
        if (done || closed || locked) break;
      }
    } catch (error) { if (!disposed && !locked) status.textContent = closed ? error.message : 'Connection interrupted. Reconnecting...'; }
    finally { await reader?.cancel().catch(() => {}); reader?.releaseLock(); }
    if (locked && !disposed) {
      // Forge locked on the public address (30 minutes without a change): the shell is still running. Confirm, then
      // read on from the same cursor; after a Cancel, a click on the pane asks again.
      locked = false;
      status.textContent = 'Forge is locked here. Confirm it is you to keep using the terminal.';
      if (await unlockForge()) { status.textContent = ''; connect(); }
      else panel.addEventListener('pointerdown', () => { if (!disposed) connect(); }, { once: true });
      return;
    }
    if (!disposed && !closed) retry = setTimeout(connect, 1000);
  }
}
