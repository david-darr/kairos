// The host side of a connected app's own page in a chat (the public MCP Apps extension, 2026-01-26; host feature
// chat_app_pages; specs/connector-results.md). JSON-RPC 2.0 over postMessage. The page lives in an iframe with
// sandbox="allow-scripts allow-forms" (never allow-same-origin), served by routes/app_result_routes.py under
// core/app_views.py's policy. This file is its only door:
//
//   Kairos's own script in the page -> host: {kairos: 'hello' | 'press' | 'escape' | 'pulse', key} (core/app_views.py _WATCH)
//   host -> Kairos's own script: {kairos: 'pulse', ask}, which asks whether the page that Kairos served still stands in the frame
//   page -> host:  ui/initialize, ui/notifications/initialized, tools/call, ping, ui/open-link {url}, ui/message {role, content},
//                  ui/request-display-mode, ui/notifications/size-changed {width, height}, notifications/message
//   host -> page:  ui/notifications/tool-input, tool-result, tool-cancelled, host-context-changed, ui/resource-teardown
//
// Nothing passes in either direction before Kairos's own script has answered such a question, asked anew each time (`sure`): only the
// page that Kairos served holds the key. When it does not answer, something else stands in the frame, and the frame is taken down.
//
// What a page says is never the person's: a message is only offered (onMessage), a link opens only after a press in Kairos
// (onLink), and a tool call goes to the server's one door, where the permission gate asks the person (callTool). Only a call that
// follows a real press in the page may lead to a question: the press's number goes with it, and the server uses each once. A page's
// request for other resources, and its words for the model, are refused. The look is not made here.
// Pure enough for plain Node (scripts/test_app_frame.cjs); the DOM is touched only by mountAppFrame.
import { makeLimiter, httpLink, messageBytes } from './botsAppBridge.js';
import { FRAME_SCROLLBARS } from './frameScrollbars.js';

export const SANDBOX = 'allow-scripts allow-forms';
export const PROTOCOL = '2026-01-26';
export const APP_LIMITS = { maxBytes: 1_000_000, height: 4000, messageChars: 4000, calls: [{ count: 20, ms: 10_000 }, { count: 60, ms: 60_000 }],
  message: [{ count: 1, ms: 3000 }, { count: 10, ms: 600_000 }], link: [{ count: 1, ms: 2000 }], rpc: [{ count: 200, ms: 10_000 }] };
const REFUSED = -32000;
export const PRESS_MS = 5000;      // how long a press in the page stands behind what the page asks for, as in the browser
export const SILENT_MS = 20_000;   // so long may the page be busy before it is called gone: until it answers nothing passes, so waiting risks nothing
const LOOK_MS = 5000;              // and so often it is asked while nothing else is said
export const LIVE_PAGES = 2;       // so many apps' pages run at a time in one window; the others are pictures until they are pressed
// Whether an app's page may run in this window. A page may name an address with <link rel="prerender">, and Chrome and Edge fetch it whatever
// the page's policy says, with that address's own cookies: nothing on our side closes that, so there a page stays a picture. The desktop
// app does not follow such a link (scripts/app-page-checks.cjs), and engines that do not know it cannot.
export const pagesRunHere = (agent = navigator.userAgent, link = document.createElement('link')) => /\bElectron\//.test(agent) || !link.relList?.supports?.('prerender');
const number = () => Array.from(crypto.getRandomValues(new Uint32Array(4)), part => part.toString(36)).join('');

// Which pages run: a new one takes the place of the one used longest ago, of an idle one first (`busy`: the keyboard is in it, or a call
// of it is under way or waits for the person).
export function makePool(max = LIVE_PAGES) {
  let live = [];
  const drop = one => { live = live.filter(other => other !== one); };
  return {
    drop,
    touch(one) { if (live.includes(one)) { drop(one); live.push(one); } },
    add(one) {
      while (live.length >= max) { const goes = live.find(other => !other.busy()) || live[0]; drop(goes); goes.park(); }
      live.push(one);
    },
    get size() { return live.length; },
  };
}
const pool = makePool();

export function createAppHost({ getWindow, opening, version = '', theme = 'light', clock, callTool, onLink, onMessage, onSize, onReady, onEscape, onPulse, onDead, onLost, onPress, silent = SILENT_MS } = {}) {
  const limit = Object.fromEntries(['calls', 'message', 'link', 'rpc'].map(key => [key, makeLimiter(APP_LIMITS[key], clock)]));
  let alive = true, asked = false, ready = false, inputSent = false, ended = false, sent = 0, mode = theme;
  let result = opening.state === 'running' ? null : opening;
  const waiting = new Map(), checks = new Map(), now = clock || (() => Date.now());
  let key = null, press = null;
  const pressed = () => Boolean(press) && now() - press.at < PRESS_MS;
  // Kairos's own script speaks first, before anything of the app's runs; the key it brings then is the only one that counts.
  function watched(data) {
    if (data.kairos === 'hello') { if (key === null && typeof data.key === 'string' && data.key.length > 20) key = data.key; else key ??= ''; }
    else if (key && data.key === key) {
      if (data.kairos === 'press') { press = { id: number(), at: now() }; onPress?.(); }
      else if (data.kairos === 'escape') onEscape?.();
      else if (data.kairos === 'pulse') { if (data.ask) checks.get(data.ask)?.(); else onPulse?.(); }
    }
  }
  const raw = message => { try { getWindow()?.postMessage(message, '*'); } catch { /* the frame is gone */ } };
  const end = () => { alive = false; waiting.clear(); for (const [ask, done] of [...checks]) { checks.delete(ask); done(false); } };
  const lose = () => { if (alive) { end(); onLost?.(); } };
  // Whether the page that Kairos served stands in the frame at this moment. Its script answers in the order it was asked.
  function sure() {
    if (!alive) return Promise.resolve(false);
    if (!key) { lose(); return Promise.resolve(false); }
    return new Promise(done => {
      const ask = number(), at = Date.now();
      // A computer that slept in between, or a page that was frozen, is asked once more before it is called silent.
      const late = setTimeout(() => { checks.delete(ask); if (alive && Date.now() - at > silent + 1500) done(sure()); else { lose(); done(false); } }, silent);
      checks.set(ask, (there = true) => { clearTimeout(late); checks.delete(ask); done(there); });
      raw({ kairos: 'pulse', ask });
    });
  }
  const post = async message => { if (await sure()) raw({ jsonrpc: '2.0', ...message }); };
  const answer = (id, value) => { if (id !== undefined) post({ id, result: value }); };
  const refuse = (id, message, code = REFUSED) => { if (id !== undefined) post({ id, error: { code, message } }); };
  const note = (method, params) => post({ method, params });

  function tellResult() {
    if (!ready || ended || !result) return;
    if (!inputSent) { inputSent = true; note('ui/notifications/tool-input', { arguments: opening.arguments || {} }); }
    ended = true;
    if (result.state === 'stopped' || result.state === 'uncertain') note('ui/notifications/tool-cancelled', { reason: result.state === 'stopped' ? 'stopped' : 'no answer' });
    else note('ui/notifications/tool-result', result.result || { content: [] });
  }

  async function request(method, params, id) {
    if (method === 'ui/initialize') {
      asked = true;
      answer(id, { protocolVersion: PROTOCOL, hostInfo: { name: 'Kairos', version: String(version) },
        hostCapabilities: { ...(onLink ? { openLinks: {} } : {}), ...(opening.can_call && callTool ? { serverTools: {} } : {}), logging: {} },
        hostContext: { theme: mode, displayMode: 'inline', availableDisplayModes: ['inline'], platform: 'desktop' } });
    } else if (method === 'ping') answer(id, {});
    else if (!ready) refuse(id, 'Initialize first.');
    else if (method === 'tools/call') {
      if (!opening.can_call || !callTool) { refuse(id, 'This page cannot use its app from here.'); if (limit.calls.allow()) onDead?.(String(params.name || '').slice(0, 200)); }
      else if (typeof params.name !== 'string' || (params.arguments !== undefined && (typeof params.arguments !== 'object' || params.arguments === null || Array.isArray(params.arguments)))) refuse(id, 'Name the tool and its arguments.', -32602);
      else if (!limit.calls.allow()) refuse(id, 'Too many requests. Try again in a moment.');
      else {
        try { answer(id, await callTool(params.name, params.arguments || {}, { press: pressed() ? press.id : '' })); } catch (error) { refuse(id, String(error?.message || 'Not run.')); }
      }
    } else if (method === 'ui/open-link') {
      const url = httpLink(params.url);
      if (!url || !onLink) refuse(id, 'Invalid URL');
      else if (!pressed()) refuse(id, 'Link opening denied by user');       // it asks the person, so it follows a press
      else if (!limit.link.allow()) refuse(id, 'Too many links. Try again in a moment.');
      else if (press = null, await onLink(url)) answer(id, {}); else refuse(id, 'Link opening denied by user');
    } else if (method === 'ui/message') {
      const text = [params.content].flat().filter(block => block?.type === 'text').map(block => String(block.text || '')).join('\n').trim().slice(0, APP_LIMITS.messageChars);
      if (!text || !onMessage || !limit.message.allow()) refuse(id, 'Kairos did not take this message.');
      else if (await onMessage(text)) answer(id, {}); else refuse(id, 'Kairos did not take this message.');
    } else if (method === 'ui/request-display-mode') answer(id, { mode: 'inline' });
    else refuse(id, 'Kairos does not offer this to an app\'s page.', -32601);
  }

  // `known`: the caller looked itself that it comes from the page's window.
  async function handle(event, known = false) {
    const win = alive && getWindow?.();
    if (!win || (!known && event.source !== win) || event.origin !== 'null') return false;     // "null": an origin that is nobody's
    const data = event.data;
    if (data && typeof data === 'object' && typeof data.kairos === 'string') { watched(data); return true; }
    key ??= '';
    if (!data || typeof data !== 'object' || data.jsonrpc !== '2.0') return false;
    if (messageBytes(data) > APP_LIMITS.maxBytes) { refuse(data.id, 'That message is too large.', -32600); return true; }
    if (typeof data.method !== 'string') { waiting.get(data.id)?.(); return true; }
    if (!limit.rpc.allow()) { refuse(data.id, 'Too many requests. Try again in a moment.'); return true; }
    if (!await sure()) return true;
    const params = data.params && typeof data.params === 'object' ? data.params : {};
    if (data.id !== undefined) { await request(data.method, params, data.id); return true; }
    if (data.method === 'ui/notifications/initialized' && asked && !ready) {
      ready = true;
      onReady?.();
      if (!inputSent) { inputSent = true; note('ui/notifications/tool-input', { arguments: opening.arguments || {} }); }
      tellResult();
    } else if (data.method === 'ui/notifications/size-changed' && ready && Number.isFinite(params.height)) {
      onSize?.({ height: Math.min(APP_LIMITS.height, Math.max(0, Math.ceil(params.height))) });
    }
    return true;
  }

  return {
    handle,
    // The call this page stands under has ended meanwhile: `next` is a fresh reading of /view.
    ended(next) { if (!result) { result = next; tellResult(); } },
    // Asks Kairos's own script in the page whether the page still runs; onPulse is its answer, which the app cannot give. False: it
    // cannot be asked yet (the page has not opened).
    pulse() { if (!alive || !ready || !key) return false; raw({ kairos: 'pulse' }); return true; },
    // The same asked by Kairos for itself: silence takes the frame down.
    sure,
    greeted: () => key !== null,
    setTheme(next) { if (next !== mode) { mode = next; if (ready) note('ui/notifications/host-context-changed', { theme: mode }); } },
    // Say goodbye and wait a moment for the page to agree, then nothing of it is heard any more.
    async teardown(reason = 'closed', wait = 500) {
      if (alive && ready) {
        const id = `kairos-${++sent}`;
        await new Promise(done => { waiting.set(id, done); post({ id, method: 'ui/resource-teardown', params: { reason } }); setTimeout(done, wait); });
      }
      end();
    },
    destroy: end,
  };
}

// One tools/call through the server's door. `onPermission(request)` shows the gate's question (null: it was answered
// elsewhere); its answer goes to /api/permissions/{id}/answer. `press`: what callTool was given; without one, a call that would
// ask is refused. `signal` ends it: the server then drops a call that has not left, and its question. Resolves with the tool's whole result; throws with why not.
export async function callThroughKairos(sessionId, recordId, name, args, { onPermission, press = '', signal, fetcher = (...a) => fetch(...a) } = {}) {
  const response = await fetcher(`/api/app-results/${encodeURIComponent(sessionId)}/${encodeURIComponent(recordId)}/call`,
    { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name, arguments: args, press }), signal });
  if (!response.ok || !response.body) throw new Error('Not run.');
  const reader = response.body.getReader(), decoder = new TextDecoder();
  let held = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) throw new Error('The app did not answer.');
    held += decoder.decode(value, { stream: true });
    const lines = held.split('\n\n');
    held = lines.pop();
    for (const line of lines) {
      if (!line.startsWith('data: ')) continue;
      const packet = JSON.parse(line.slice(6));
      if ('result' in packet) return packet.result;
      if ('error' in packet) throw new Error(packet.error);
      if (packet.permission) onPermission?.(packet.permission);
      else if ('permission_closed' in packet) onPermission?.(null);
    }
  }
}

// Put a record's page into `parent`. The app's page stands inside a small page of Kairos's own whose rule lets its frame go to the one
// address Kairos serves it from: every other address is refused by the browser before anything is asked of it, a local service as well
// as a site. A second load, or no word from Kairos's script in it, takes the page down (onGone). A frame that Kairos itself took out of
// its page and put in again begins anew in another window: that one is taken down too, and called onMoved. Only LIVE_PAGES run at a time:
// one that must make room is told goodbye like a closed one, taken down, and called onParked (show its picture). Where no page may run
// (`pagesRunHere`) nothing is loaded and onParked is called at once. Returns {frame, page(),
// host, destroy()}: `frame` is what the screen sizes and places, `page()` the app's own frame inside it.
export function mountAppFrame(parent, opening, { title = '', onGone, onMoved, onParked, callTool, ...handlers } = {}) {
  const frame = document.createElement('iframe'), address = new URL(opening.frame, location.href);
  const only = address.hostname.includes(':') ? "'self'" : (address.origin + address.pathname).replace(/[;,\s"'<>&]/g, encodeURIComponent);
  let page = null, shell = null, loads = 0, over = false, timer = 0, calls = 0;
  const scheme = () => { if (shell) shell.document.documentElement.style.colorScheme = getComputedStyle(document.documentElement).colorScheme; };
  const stop = () => { over = true; pool.drop(mine); clearInterval(timer); host.destroy(); try { shell?.removeEventListener('message', hear); } catch { /* it is gone */ } frame.remove(); };
  const gone = tell => { if (over) return; stop(); tell?.(); };
  const mine = { busy: () => calls > 0 || document.activeElement === frame, park: () => { host.teardown('parked').then(() => gone(onParked)); } };
  const host = createAppHost({ getWindow: () => page?.contentWindow && { postMessage: message => shell.tell(message) }, opening, ...handlers, onLost: () => gone(onGone), onPress: () => pool.touch(mine),
    callTool: callTool && (async (...call) => { calls++; try { return await callTool(...call); } finally { calls--; } }) });
  const hear = event => { if (page && event.source === page.contentWindow) host.handle(event, true); };
  frame.title = title;
  frame.setAttribute('referrerpolicy', 'no-referrer');
  frame.setAttribute('allow', '');
  frame.srcdoc = `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="frame-src ${only}"><style>${FRAME_SCROLLBARS}</style>`
    + `<style>html,body{margin:0;height:100%;overflow:hidden;background:none}iframe{display:block;width:100%;height:100%;border:0}</style>`
    + `<script src="${new URL('./appShell.js', import.meta.url).href}"></script></head><body></body></html>`;
  frame.addEventListener('load', () => {
    if (over) return;
    if (shell) { gone(frame.contentWindow !== shell && onMoved ? onMoved : onGone); return; }
    shell = frame.contentWindow;
    if (typeof shell.tell !== 'function') { gone(onGone); return; }       // without it nothing could be said to the page
    scheme();
    shell.addEventListener('message', hear);
    page = shell.document.createElement('iframe');
    page.setAttribute('sandbox', SANDBOX);
    page.setAttribute('referrerpolicy', 'no-referrer');
    page.setAttribute('allow', '');
    page.title = title;
    page.addEventListener('load', () => { if (++loads > 1) gone(onGone); });
    page.src = address.href;
    shell.document.body.append(page);
    timer = setInterval(() => { scheme(); if (loads || host.greeted()) host.sure(); }, LOOK_MS);
  });
  if (pagesRunHere()) { pool.add(mine); parent.append(frame); } else setTimeout(() => gone(onParked || onGone));
  return { frame, page: () => page, host, async destroy(reason) { await host.teardown(reason); stop(); } };
}
