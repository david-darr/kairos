// The web capture's network rules, for real (design-quality follow-up 24, security fix pass 2026-12-06, review M1 and the
// two runtime tests it asked for). Run: node scripts/run-electron-test.cjs web-capture-checks
//
// Part A drives electron/webCaptureProxy.js from plain sockets: a name is looked up once, every answer must be public,
// and the connection goes to the checked address (so a name that answers differently the second time cannot matter).
// Part B runs the real render worker (electron/designRender.js renderWeb) in Electron against local servers standing in
// for a public site: the proxy's lookup says the site's name is a public address, and its connect hook delivers every
// "public" connection to the local server. A page that redirects to http://127.0.0.1:8080/ must never reach the local
// secret route, and a service worker the page registers must never run or fetch.
const { app } = require('electron');
require('./electron-exit.cjs');   // an uncaught error fails the run instead of opening an error box
const http = require('node:http');
const net = require('node:net');
const path = require('node:path');

app.commandLine.appendSwitch('unsafely-treat-insecure-origin-as-secure', 'http://pub.test:8080');   // so a service worker can register
app.on('window-all-closed', () => {});

const { createWebProxy, checkedAddresses, publicAddress } = require(path.join(__dirname, '..', 'electron', 'webCaptureProxy.js'));
const { renderWeb } = require(path.join(__dirname, '..', 'electron', 'designRender.js'));

let failures = 0;
const check = (name, ok, detail = '') => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : ' ' + detail}`); if (!ok) failures++; };

function listen(server) { return new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(server.address().port))); }
// An HTTP CONNECT request to the proxy: resolves with the status line the proxy answered, and the socket.
function connectVia(proxyPort, target) {
  return new Promise((resolve, reject) => {
    const socket = net.connect({ host: '127.0.0.1', port: proxyPort }, () => socket.write(`CONNECT ${target} HTTP/1.1\r\nHost: ${target}\r\n\r\n`));
    let buffer = '';
    socket.on('data', chunk => { buffer += chunk; if (buffer.includes('\r\n\r\n')) resolve({ status: buffer.split('\r\n')[0], socket, rest: buffer.split('\r\n\r\n')[1] }); });
    socket.on('error', reject);
    socket.setTimeout(8000, () => reject(new Error('proxy timeout')));
  });
}
const literal = name => net.isIP(name) ? [{ address: name, family: net.isIP(name) }] : null;

async function partA() {
  // 1. DNS rebinding: the name answers public once, then private. The proxy asks once and connects to what it checked.
  let lookups = 0; const connected = [];
  const rebinding = createWebProxy({
    lookup: async name => literal(name) || (++lookups === 1 ? [{ address: '93.184.216.34', family: 4 }] : [{ address: '127.0.0.1', family: 4 }]),
    connect: (address, port) => { connected.push(`${address}:${port}`); return net.connect({ host: '127.0.0.1', port: echoPort }); },
  });
  const echo = net.createServer(socket => socket.end('hello'));
  const echoPort = await listen(echo);
  const port = await rebinding.listen();
  const ok = await connectVia(port, 'rebind.example:443');
  check('a name that answers public is connected, to the checked address', ok.status.includes('200') && connected[0] === '93.184.216.34:443', `${ok.status} ${connected}`);
  check('the name was looked up once', lookups === 1, String(lookups));
  ok.socket.destroy();
  const second = await connectVia(port, 'rebind.example:443');
  check('a name that now answers private is refused', second.status.includes('403'), second.status);
  second.socket.destroy();

  // 2. Every answer counts, whatever the order.
  const mixed = createWebProxy({ lookup: async () => [{ address: '93.184.216.34', family: 4 }, { address: '10.0.0.5', family: 4 }], connect: () => { throw new Error('must not connect'); } });
  const mixedPort = await mixed.listen();
  const refusedMixed = await connectVia(mixedPort, 'both.example:443');
  check('one private answer among public ones refuses the name', refusedMixed.status.includes('403'), refusedMixed.status);
  refusedMixed.socket.destroy();

  // 3. The plain refusals, through the real lookup (no network needed for literals and reserved names).
  const real = createWebProxy({ connect: () => { throw new Error('must not connect'); } });
  const realPort = await real.listen();
  for (const target of ['127.0.0.1:8080', '[::1]:8080', '169.254.169.254:80', '10.1.2.3:443', '192.168.1.1:80', '[64:ff9b::7f00:1]:443', '[::ffff:127.0.0.1]:80', 'localhost:8080', 'router.local:80', 'example.com:22', '8.8.8.8:25']) {
    const answer = await connectVia(realPort, target);
    check(`refused: ${target}`, answer.status.includes('403'), answer.status);
    answer.socket.destroy();
  }
  check('the refusals are recorded', real.stats.refused.length === 11, String(real.stats.refused.length));
  check('NAT64 and Teredo are not public', !publicAddress('64:ff9b::808:808') && !publicAddress('2001:0:4136:e378:8000:63bf:3fff:fdd2'));
  let threw = false; try { await checkedAddresses('example.com', 22, { lookup: async () => [], isPublic: () => true }); } catch { threw = true; }
  check('an unusual port is refused before any lookup', threw);

  // 4. The byte cap counts what passes, not what a header says.
  const flood = net.createServer(socket => { const timer = setInterval(() => socket.write(Buffer.alloc(64 * 1024, 1)), 5); socket.on('close', () => clearInterval(timer)); socket.on('error', () => {}); });
  const floodPort = await listen(flood);
  const capped = createWebProxy({ lookup: async () => [{ address: '93.184.216.34', family: 4 }], connect: () => net.connect({ host: '127.0.0.1', port: floodPort }) });
  const cappedPort = await capped.listen();
  capped.begin(512 * 1024);
  const stream = await connectVia(cappedPort, 'big.example:443');
  await new Promise(resolve => { stream.socket.on('close', resolve); stream.socket.on('error', resolve); stream.socket.resume(); setTimeout(resolve, 6000); });
  check('a flood of bytes stops at the cap', capped.stats.exceeded && capped.stats.bytes < 4 * 1024 * 1024, JSON.stringify({ e: capped.stats.exceeded, b: capped.stats.bytes }));
  for (const proxy of [rebinding, mixed, real, capped]) proxy.close();
  for (const server of [echo, flood]) server.close();
}

async function partB() {
  const hits = [];
  let server;
  const page = (res, body, type = 'text/html') => { res.writeHead(200, { 'content-type': type }); res.end(body); };
  server = http.createServer((req, res) => {
    hits.push(`${req.headers.host} ${req.url}`);
    const url = req.url.split('?')[0];
    if (url === '/') return page(res, '<!doctype html><title>pub</title><body style="margin:0;background:#fff"><h1>public page</h1>');
    if (url === '/redir') { res.writeHead(302, { location: 'http://127.0.0.1:8080/secret' }); return res.end(); }
    if (url === '/redir-name') { res.writeHead(302, { location: 'http://rebound.test:8080/secret-name' }); return res.end(); }
    if (url === '/redir-sub') return page(res, '<!doctype html><body><img src="http://127.0.0.1:8080/secret-img"><script src="http://localhost:8080/secret-script"></script><h1>sub</h1>');
    if (url === '/sw') return page(res, '<!doctype html><body><h1>sw</h1><script>' +
      'const say = t => fetch("/report?" + encodeURIComponent(t)).catch(() => {});' +
      'if (!navigator.serviceWorker) say("no-sw-api");' +
      'else navigator.serviceWorker.register("/sw.js").then(() => say("registered"), e => say("blocked:" + (e && e.name)));</script>');
    if (url === '/sw.js') return page(res, 'self.addEventListener("install", e => { fetch("http://127.0.0.1:8080/sw-secret").catch(() => {}); }); self.addEventListener("fetch", e => { e.respondWith(fetch("http://127.0.0.1:8080/sw-fetch-secret")); });', 'text/javascript');
    if (url === '/report') return page(res, 'ok', 'text/plain');
    res.writeHead(200, { 'content-type': 'text/plain' }); res.end('secret');
  });
  const localPort = await listen(server);
  // Every connection the proxy makes to a "public" address lands on the local server, so a request that got past the proxy's
  // rule would show in `hits` with a loopback host.
  const proxy = createWebProxy({
    lookup: async name => literal(name) || (name === 'pub.test' ? [{ address: '93.184.216.34', family: 4 }] : name === 'rebound.test' ? [{ address: '127.0.0.1', family: 4 }] : []),
    connect: () => net.connect({ host: '127.0.0.1', port: localPort }),
  });
  const job = (path, id) => ({ id, kind: 'web', url: `http://pub.test:8080${path}`, w: 800, h: 500, max_h: 800, deadline_ms: 20000 });
  const secret = () => hits.filter(line => /secret/.test(line));

  const fine = await renderWeb(job('/', 'fine'), proxy).then(r => r.body.length > 1000, () => false);
  check('a public page renders', fine);
  check('...through the checked address only', proxy.stats.connected.every(address => address === '93.184.216.34') && proxy.stats.connected.length > 0, String(proxy.stats.connected));

  let error = '';
  await renderWeb(job('/redir', 'redir'), proxy).catch(e => { error = e.message; });
  check('a public URL that redirects to http://127.0.0.1/ is blocked', error !== '' && secret().length === 0, `${error} ${hits.join('|')}`);
  check('...by the request filter, before any connection', proxy.stats.refused.length === 0, JSON.stringify(proxy.stats.refused));

  // The same redirect to a NAME that answers a private address (the DNS rebinding shape): only the proxy can catch it.
  let nameError = '';
  await renderWeb(job('/redir-name', 'redir-name'), proxy).catch(e => { nameError = e.message; });
  check('a redirect to a name that resolves to 127.0.0.1 is blocked', nameError !== '' && secret().length === 0, `${nameError} ${hits.join('|')}`);
  check('...by the proxy, after its one lookup', proxy.stats.refused.some(item => /rebound\.test/.test(item.what) && /address refused/.test(item.why)), JSON.stringify(proxy.stats.refused));

  await renderWeb(job('/redir-sub', 'sub'), proxy).catch(() => {});
  check('a public page cannot load a loopback image or script', secret().length === 0, hits.join('|'));

  await renderWeb(job('/sw', 'sw'), proxy).catch(() => {});
  await new Promise(resolve => setTimeout(resolve, 1500));
  const swHits = hits.filter(line => /sw\.js|sw-secret|sw-fetch-secret/.test(line));
  const reported = hits.filter(line => /\/report/.test(line)).map(line => decodeURIComponent(line.split('?')[1] || ''));
  check('a service worker cannot register or fetch from the capture', swHits.length === 0 && reported.length > 0 && !reported.includes('registered'), `${swHits} reported=${reported}`);
  console.log(`     (service worker outcome in the page: ${reported.join(', ') || 'no report'})`);

  proxy.close(); server.close();
}

app.whenReady().then(async () => {
  await partA();
  await partB();
  console.log(failures ? `web-capture-checks: ${failures} FAILED` : 'web-capture-checks: all passed');
}).catch(error => { console.error(error); failures++; }).finally(() => setTimeout(() => app.exit(failures ? 1 : 0), 500));
