// Keeps an app a chat made (a "make", Makes unit B fix pass, 2026-11-29) inside its own frame route.
//
// The app runs in an iframe sandboxed allow-scripts allow-forms under a policy with connect-src 'none', but a policy
// cannot stop a frame from navigating ITSELF (location=, <meta http-equiv=refresh>, a link, a form target): the page's
// frame-src governs that, and it allows https and loopback for the side browser and app previews. Left alone, an app
// could carry data out in a URL, or reach a localhost service, with no click (review H1). So, in the desktop shell:
//
//   - a frame that shows /api/makes/<id>/frame (or sits inside one) may navigate only to that same make's frame route on
//     the backend's origin; everything else is refused (will-frame-navigate, will-redirect);
//   - WebRTC may not use UDP without a proxy (there is none), so an app cannot reach a STUN/TURN server either. Kairos's
//     own interface does not use WebRTC.
//
// The browser-only client has neither guard; there an app waits for a click on Run (static/js/makesViewer.js).
const MAKE_FRAME = /^\/api\/makes\/([a-f0-9]{12})\/frame$/;

// The make id a URL's frame route names, when it is on `origin`; otherwise null.
function makeFrameId(url, origin) {
  try {
    const parsed = new URL(url);
    if (parsed.origin !== origin) return null;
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

// May a frame whose make is `owner` (null: not an app's frame) go to `target`? An app's frame: only to its own route.
function allowed(owner, target, origin) {
  if (!owner) return true;
  return makeFrameId(target, origin) === owner;
}

function installMakesFrameGuard(webContents, { origin }) {
  const check = (details) => {
    const frame = details?.frame;
    if (!frame || details.isMainFrame) return;
    let owner = null;
    try { owner = enclosingMake(frame, origin); } catch { owner = null; }
    if (!allowed(owner, details.url, origin)) details.preventDefault();
  };
  webContents.on('will-frame-navigate', check);
  webContents.on('will-redirect', check);
  try { webContents.setWebRTCIPHandlingPolicy('disable_non_proxied_udp'); } catch { /* an older shell: the guard above still holds */ }
  return { check };
}

module.exports = { MAKE_FRAME, makeFrameId, enclosingMake, allowed, installMakesFrameGuard };
