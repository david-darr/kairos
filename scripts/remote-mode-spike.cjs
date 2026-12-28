// The R1 spike (Mac plan v2, decision E3): does Electron's main process, adding "Authorization: Bearer kph_..." in
// session.webRequest.onBeforeSendHeaders, reach every kind of request the Kairos page makes to its host: fetch,
// EventSource and a wss websocket upgrade? Run inside this repo's Electron against a real backend with accounts on,
// over TLS (scripts/fixtures/remote-host-backend.cjs). Run it under the Electron lock:
//
//   node scripts/run-electron-test.cjs remote-mode-spike
//
// It prints one line per request kind and exits 0 only if all three carry the token, and a control window in another
// session (no header rule) is refused on the same three.
const { app, BrowserWindow, session } = require('electron');
require('./electron-exit.cjs');   // an uncaught error fails the run instead of opening an error box
const fixture = require('./fixtures/remote-host-backend.cjs');

app.commandLine.appendSwitch('disable-gpu');
// The probe windows come and go; the run ends only when the checks are done.
app.on('window-all-closed', () => {});
const results = [];
const record = (name, ok, detail) => { results.push({ name, ok }); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}: ${detail}`); };

// In the page: one fetch, one EventSource (first message) and one websocket (open, or its close code).
const PROBE = `(async () => {
  const out = {};
  const r = await fetch('/api/phone/session'); out.fetch = { status: r.status, body: (await r.text()).slice(0, 160) };
  out.sse = await new Promise(resolve => {
    const s = new EventSource('/api/chat/live/events');
    const t = setTimeout(() => { s.close(); resolve({ ok: false, why: 'no message in 15 s' }); }, 15000);
    s.onmessage = e => { clearTimeout(t); s.close(); resolve({ ok: true, first: String(e.data).slice(0, 80) }); };
    s.onerror = () => { clearTimeout(t); s.close(); resolve({ ok: false, why: 'error event (refused)' }); };
  });
  out.ws = await new Promise(resolve => {
    const w = new WebSocket(location.origin.replace('https:', 'wss:') + '/api/devices/tools');
    const t = setTimeout(() => resolve({ open: false, why: 'timeout' }), 15000);
    w.onopen = () => { clearTimeout(t); w.close(1000); resolve({ open: true }); };
    w.onclose = e => { clearTimeout(t); resolve({ open: false, code: e.code, reason: e.reason }); };
  });
  return out;
})()`;

async function probe(host, partition, inject) {
  const ses = session.fromPartition(partition);
  // Trust exactly the fixture's certificate, nothing else.
  ses.setCertificateVerifyProc((request, callback) => {
    callback(request.hostname === '127.0.0.1' && request.certificate.fingerprint === host.fingerprint ? 0 : -3);
  });
  const seen = { http: 0, ws: 0 };
  if (inject) {
    ses.webRequest.onBeforeSendHeaders({ urls: [`${host.origin}/*`, `wss://127.0.0.1:${host.port}/*`] }, (details, callback) => {
      if (details.url.startsWith('wss:')) seen.ws += 1; else seen.http += 1;
      callback({ requestHeaders: { ...details.requestHeaders, Authorization: `Bearer ${host.token}` } });
    });
  }
  const win = new BrowserWindow({ show: false, webPreferences: { session: ses, contextIsolation: true, nodeIntegration: false } });
  // A plain static file of the host's origin, so the app itself does not start talking while we probe.
  await win.loadURL(`${host.origin}/static/manifest.webmanifest`).catch(() => win.loadURL(`${host.origin}/api/health`));
  const out = await win.webContents.executeJavaScript(PROBE);
  win.destroy();
  return { out, seen };
}

app.whenReady().then(async () => {
  let host;
  try {
    host = await fixture.start();
    const claim = await host.claimAsMac(await host.pairingCode());
    if (claim.status !== 200) throw new Error(`claim failed ${claim.status}`);
    host.token = claim.json.token;
    console.log(`Electron ${process.versions.electron}, Chromium ${process.versions.chrome}; host ${host.origin}`);

    const { out, seen } = await probe(host, 'spike-injected', true);
    record('fetch carries the token', out.fetch.status === 200 && out.fetch.body.includes('"device_id":"d_'), JSON.stringify(out.fetch));
    record('EventSource carries the token', out.sse.ok === true, JSON.stringify(out.sse));
    record('wss upgrade carries the token (a mac-only websocket opens)', out.ws.open === true, JSON.stringify(out.ws));
    record('the header rule saw both http and websocket requests', seen.http > 0 && seen.ws > 0, JSON.stringify(seen));

    const control = await probe(host, 'spike-control', false);
    record('control: fetch without the rule is refused', control.out.fetch.status === 401, JSON.stringify(control.out.fetch));
    record('control: EventSource without the rule is refused', control.out.sse.ok === false, JSON.stringify(control.out.sse));
    record('control: websocket without the rule is refused', control.out.ws.open === false, JSON.stringify(control.out.ws));
  } catch (error) {
    record('spike ran', false, error.stack || error.message);
  } finally {
    if (host) fixture.stop(host);
  }
  const failed = results.filter(r => !r.ok).length;
  console.log(failed ? `SPIKE FAILED: ${failed} of ${results.length}` : `SPIKE PASSED: ${results.length} of ${results.length}`);
  app.exit(failed ? 1 : 0);
});
