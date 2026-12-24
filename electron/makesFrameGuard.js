// Runs an app a chat made (a "make") in the desktop shell (Makes unit B; fix pass 2026-11-29, review H1; fix pass 2
// 2026-11-30, review N1 and N6; fix pass 3 2026-11-30, re-review 2 R1).
//
// An app's page carries a policy with connect-src 'none' and a sandbox without same-origin, but neither stops WebRTC: a
// child frame the app creates (srcdoc above all) gets a fresh RTCPeerConnection, and TURN over TCP goes straight out
// whatever the window's WebRTC policy says (review N1). A page-level shim cannot close that. So in the desktop shell an
// app does not run in the Kairos window's own session at all:
//
//   - The Makes pane shows it in a <webview> in the in-memory partition PARTITION. Every guest in that partition gets
//     the same treatment from the main process, whichever window holds it (installMakesHost, app-wide):
//       * a proxy that sends every connection into a dead end (a local listener that drops it), except plain http to
//         Kairos's own origin, which is how the page and its vendored scripts load. WebRTC's TCP (TURN) goes through
//         the proxy too, and its UDP is refused outright (disable_non_proxied_udp: UDP cannot be proxied), so a peer
//         connection reaches nothing, from any frame;
//       * a request filter that lets through only the app's frame route and the vendored scripts on Kairos's origin;
//       * no permissions, no downloads, no popups, and the navigation guard below on every frame;
//       * webPreferences forced at attach time (will-attach-webview): sandbox, contextIsolation, no Node, no nested
//         webviews, and electron/makes-guest-preload.js in every frame, which removes WebRTC before the page's code
//         runs (so not even the DNS lookup of a TURN host name happens) and gives the page its bridge to the pane;
//       * no DNS prefetch in the guest's renderers (GUEST_ARGUMENTS), so no <link rel=dns-prefetch> sends a name out.
//   - A frame that shows /api/makes/<id>/frame (or sits inside one) may navigate only to that same make's frame route
//     on the backend's origin; everything else is refused (will-navigate, will-frame-navigate, will-redirect). This
//     guard is also installed on the Kairos windows themselves (installMakesFrameGuard), for any app frame there.
//
// Whether a window can host apps this way is a fact about that window, not a flag: only a window created with
// webviewTag (main.js's and chat-windows.js's) has the <webview> element the pane looks for (review N6). Without it, as
// in a plain browser, the pane falls back to a sandboxed iframe that runs only after a click on Run, per version.
const path = require('node:path');
const net = require('node:net');

const MAKE_FRAME = /^\/api\/makes\/([a-f0-9]{12})\/frame$/;
const VENDOR_FILE = /^\/static\/vendor\/makes\/[a-z0-9][a-z0-9.-]*\.js$/;
const PARTITION = 'kairos-makes';
const GUEST_PRELOAD = path.join(__dirname, 'makes-guest-preload.js');
const WEBRTC_POLICY = 'disable_non_proxied_udp';

// The make id a URL's frame route names, when it is on `origin`; otherwise null.
function makeFrameId(url, origin) {
  try {
    const parsed = new URL(url);
    if (parsed.origin !== origin || parsed.username || parsed.password) return null;
    const match = MAKE_FRAME.exec(parsed.pathname);
    return match ? match[1] : null;
  } catch { return null; }
}

// The make whose frame `frame` is, or sits inside (its own URL or any ancestor's); null when it is not an app's frame.
function enclosingMake(frame, origin) {
  for (let current = frame; current; current = current.parent) {
    const id = makeFrameId(current.url, origin);
    if (id) return id;
  }
  return null;
}

// A frame that has just loaded can navigate before Electron knows its own address (`url` is still ''): six of 25 apps that
// left at once got through that way (2026-12-22). `remember` holds which make each frame was last sent to, for that moment.
function rememberMakes() {
  const sent = new Map();   // frameTreeNodeId -> make id
  return {
    owner: (frame, origin) => enclosingMake(frame, origin) || (frame && !frame.url && sent.get(frame.frameTreeNodeId)) || null,
    note(frame, make) { if (frame?.frameTreeNodeId === undefined) return; if (make) sent.set(frame.frameTreeNodeId, make); else sent.delete(frame.frameTreeNodeId); },
  };
}

// May a frame whose make is `owner` (null: not an app's frame) go to `target`? An app's frame: only to its own route.
function allowed(owner, target, origin) {
  if (!owner) return true;
  return makeFrameId(target, origin) === owner;
}

// A Kairos window: any app frame inside it stays on its own route. The window's own main frame is main.js's business.
function installMakesFrameGuard(webContents, { origin }) {
  const makes = rememberMakes();
  const check = (details) => {
    const frame = details?.frame;
    if (!frame || details.isMainFrame) return;
    let owner = null;
    try { owner = makes.owner(frame, origin); } catch { owner = null; }
    if (!allowed(owner, details.url, origin)) { details.preventDefault(); return; }
    makes.note(frame, makeFrameId(details.url, origin));
  };
  webContents.on('will-frame-navigate', check);
  webContents.on('will-redirect', check);
  try { webContents.setWebRTCIPHandlingPolicy(WEBRTC_POLICY); } catch { /* an older shell: the guard above still holds */ }
  return { check };
}

// -- the make guests ------------------------------------------------------------------------------------------------

// The only requests a make guest may make: its frame route (GET) and the vendored scripts, on Kairos's origin, with
// nothing encoded in the path (an encoded ..%2F would leave the vendored folder, review L1).
function guestRequestAllowed(details, origin) {
  try {
    const url = new URL(details.url);
    if (url.origin !== origin || url.username || url.password || (details.method && details.method !== 'GET')) return false;
    if (url.pathname.includes('%') || url.pathname.includes('\\')) return false;
    return MAKE_FRAME.test(url.pathname) || VENDOR_FILE.test(url.pathname);
  } catch { return false; }
}

// Every connection into the dead end except plain http to Kairos's own origin (the page and its scripts). `<-loopback>`
// removes Chromium's implicit loopback bypass, so another local port (Ollama, a dev server, a local TURN) is not direct
// either; WebRTC's TCP asks for an https:// address, so even Kairos's own port is never direct for it. `<-loopback>` must
// come first: written after the origin's rule it also cancels that rule, and the page itself goes into the dead end
// (measured on Electron 43, 2026-11-30).
function proxyConfig(origin, sinkPort) {
  const { protocol, host } = new URL(origin);
  return { mode: 'fixed_servers', proxyRules: `127.0.0.1:${sinkPort}`, proxyBypassRules: `<-loopback>;${protocol}//${host}` };
}

// The navigation guard of a make guest: its frames go only to the make they show (the main frame included). The pane's own
// load of a guest never comes through here, so a frame whose make is not known yet is an app leaving early: refused.
function guardGuest(webContents, origin) {
  const check = (details) => {
    const frame = details?.frame;
    let owner = null;
    try { owner = frame ? enclosingMake(frame, origin) : makeFrameId(webContents.getURL(), origin); } catch { owner = null; }
    const target = makeFrameId(details.url, origin);
    if (!target || owner !== target) details.preventDefault();
  };
  for (const name of ['will-navigate', 'will-frame-navigate', 'will-redirect']) webContents.on(name, check);
  webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  webContents.on('will-attach-webview', event => event.preventDefault());
  webContents.setWebRTCIPHandlingPolicy(WEBRTC_POLICY);
  return { check };
}

// No DNS prefetch in a make guest's renderers (re-review 2 R1, fix pass 3, 2026-11-30). A <link rel="dns-prefetch"> (static
// or added by script, in the app's page or in a srcdoc child) makes the browser look the name up with the system resolver:
// not a request, so neither the policy, the dead-end proxy nor the request filter sees it, and the name itself carries data
// to whoever runs that domain's name server. Blink's own setting turns it off for every frame in the process; the guest's
// renderers are the only processes that get it (additionalArguments), so Kairos's windows and Browse are untouched.
// Measured on Electron 43 with the net log: x-dns-prefetch-control alone stops only a link's href (the frame route sends
// it too, core/chat_makes.py); this setting alone stops every <link rel=dns-prefetch> in every frame, also after the
// guest's preferences are recomputed (a theme or zoom change). Together no app-chosen name is looked up.
const GUEST_ARGUMENTS = ['--blink-settings=dnsPrefetchingEnabled=false'];

// Forced on every make guest, whatever the page asked for.
function guestPreferences(webPreferences) {
  for (const key of Object.keys(webPreferences)) delete webPreferences[key];
  return Object.assign(webPreferences, {
    preload: GUEST_PRELOAD, sandbox: true, contextIsolation: true, nodeIntegration: false, nodeIntegrationInWorker: false,
    nodeIntegrationInSubFrames: true, webviewTag: false, webSecurity: true, allowRunningInsecureContent: false,
    plugins: false, experimentalFeatures: false, javascript: true, spellcheck: false, partition: PARTITION,
    additionalArguments: [...GUEST_ARGUMENTS],
  });
}

// A <webview> may attach only as a make guest: in PARTITION, showing a make's frame route on Kairos's origin.
function attachCheck(origin) {
  return (event, webPreferences, params) => {
    if (params?.partition !== PARTITION || !makeFrameId(params?.src, origin)) { event.preventDefault(); return; }
    guestPreferences(webPreferences);
  };
}

const hosts = new WeakMap();  // electron app -> the installed host
let installed = null;         // the host this process installed (the render worker's app pictures use its session)

// App-wide, once, before any window loads: the partition's session, and every guest in it guarded as it is created.
// `cookiesFrom` (the Kairos window's session) lends the guest the sign-in cookies for Kairos's origin, kept in step,
// because the frame route serves only the signed-in owner; the guest can send them nowhere but its own frame route.
// `onRequest(details)` lets the UI checks see what a guest loaded.
async function installMakesHost({ app, session, origin, cookiesFrom = null, onRequest = null }) {
  if (hosts.has(app)) return hosts.get(app);
  const sink = net.createServer(socket => socket.destroy());
  await new Promise((resolve, reject) => { sink.once('error', reject); sink.listen(0, '127.0.0.1', resolve); });
  sink.unref();
  const guestSession = session.fromPartition(PARTITION);
  await guestSession.setProxy(proxyConfig(origin, sink.address().port));
  guestSession.webRequest.onBeforeRequest((details, callback) => {
    try { onRequest?.(details); } catch { /* a test hook only */ }
    callback({ cancel: !guestRequestAllowed(details, origin) });
  });
  guestSession.setPermissionRequestHandler((_wc, _permission, callback) => callback(false));
  guestSession.setPermissionCheckHandler(() => false);
  guestSession.setDevicePermissionHandler(() => false);
  guestSession.on('will-download', event => event.preventDefault());
  if (cookiesFrom) await mirrorCookies(cookiesFrom, guestSession, origin);
  const onAttach = attachCheck(origin);
  app.on('web-contents-created', (_event, webContents) => {
    if (webContents.session === guestSession) { guardGuest(webContents, origin); return; }
    webContents.on('will-attach-webview', onAttach);
  });
  const host = { partition: PARTITION, session: guestSession, sinkPort: sink.address().port };
  hosts.set(app, host);
  installed = host;
  return host;
}

// The installed host, or null before installMakesHost has run (Makes unit D: the render worker draws an app's card
// picture only in this session, so with every guard above; without it, it refuses).
function installedHost() { return installed; }

// The sign-in cookies for Kairos's origin, copied into the guest's session and kept in step (set and removed).
async function mirrorCookies(from, to, origin) {
  const host = new URL(origin).hostname;
  const mine = cookie => (cookie.domain || '').replace(/^\./, '') === host;
  const put = cookie => to.cookies.set({ url: origin, name: cookie.name, value: cookie.value, path: cookie.path, secure: cookie.secure,
    httpOnly: cookie.httpOnly, sameSite: cookie.sameSite, ...(cookie.expirationDate ? { expirationDate: cookie.expirationDate } : {}) }).catch(() => {});
  for (const cookie of await from.cookies.get({ url: origin }).catch(() => [])) await put(cookie);
  from.cookies.on('changed', (_event, cookie, _cause, removed) => {
    if (!mine(cookie)) return;
    if (removed) to.cookies.remove(origin, cookie.name).catch(() => {});
    else put(cookie);
  });
}

module.exports = { MAKE_FRAME, PARTITION, GUEST_PRELOAD, GUEST_ARGUMENTS, WEBRTC_POLICY, makeFrameId, enclosingMake, allowed, installMakesFrameGuard,
  guestRequestAllowed, proxyConfig, guardGuest, guestPreferences, attachCheck, installMakesHost, installedHost, mirrorCookies };
