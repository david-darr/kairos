// The network half of design_reference url= (design-quality follow-up 24, security fix pass 2026-12-06, review M1).
//
// The web-capture window runs in a session whose only way out is this proxy, in the main process. The proxy resolves a
// name ONCE (dns.lookup, every answer), refuses the connection unless every answer is a public address, and connects
// to one of those checked addresses. Chromium never resolves a name itself in that session, so there is no second
// lookup an attacker's name server could answer differently (DNS rebinding), and a redirect, a subresource, a service
// worker, a preconnect or WebRTC's TCP all arrive here and meet the same rule. Bytes are counted here (not read from
// Content-Length), and the job ends when the cap is passed. Same shape as electron/makesFrameGuard.js (a local listener,
// `<-loopback>` first in the bypass rules, WebRTC limited to proxied traffic).
const dns = require('node:dns');
const http = require('node:http');
const net = require('node:net');

const WEB_PORTS = new Set(['', '80', '443', '8080', '8443']);
const WEB_BLOCKED_NAMES = /(^|\.)(localhost|local|internal|intranet|lan|home|corp|localdomain)$/i;

function ipv4Parts(text) {
  const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(text);
  if (!match) return null;
  const parts = match.slice(1).map(Number);
  return parts.every(n => n <= 255) ? parts : null;
}
function publicIPv4(parts) {
  const [a, b, c] = parts;
  if (a === 0 || a === 10 || a === 127 || a >= 224) return false;
  if (a === 100 && b >= 64 && b <= 127) return false;
  if (a === 169 && b === 254) return false;
  if (a === 172 && b >= 16 && b <= 31) return false;
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return false;
  if (a === 192 && b === 88 && c === 99) return false;
  if (a === 192 && b === 168) return false;
  if (a === 198 && (b === 18 || b === 19)) return false;
  if (a === 198 && b === 51 && c === 100) return false;
  if (a === 203 && b === 0 && c === 113) return false;
  return true;
}
// Eight 16-bit groups of an IPv6 address, or null when it is not one.
function ipv6Groups(text) {
  let value = text.toLowerCase().split('%')[0];
  const tail = /(\d{1,3}(?:\.\d{1,3}){3})$/.exec(value);
  if (tail) {
    const v4 = ipv4Parts(tail[1]);
    if (!v4) return null;
    value = value.slice(0, -tail[1].length) + ((v4[0] << 8) | v4[1]).toString(16) + ':' + ((v4[2] << 8) | v4[3]).toString(16);
  }
  const halves = value.split('::');
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(':') : [];
  const rest = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  const fill = halves.length === 2 ? 8 - head.length - rest.length : 0;
  if (fill < 0 || (halves.length === 1 && head.length !== 8)) return null;
  const groups = [...head, ...Array(fill).fill('0'), ...rest];
  if (groups.length !== 8 || !groups.every(g => /^[0-9a-f]{1,4}$/.test(g))) return null;
  return groups.map(g => parseInt(g, 16));
}
// True only for an address on the public internet: not this computer, its network, link-local, shared, reserved or
// multicast, and not an IPv4-mapped, 6to4 or NAT64 form of one of those.
function publicAddress(text) {
  const v4 = ipv4Parts(String(text));
  if (v4) return publicIPv4(v4);
  const g = ipv6Groups(String(text));
  if (!g) return false;
  const embedded = (hi, lo) => [hi >> 8, hi & 255, lo >> 8, lo & 255];
  if (g.slice(0, 5).every(n => n === 0) && g[5] === 0xffff) return publicIPv4(embedded(g[6], g[7]));
  if (g.slice(0, 6).every(n => n === 0)) return false;                       // ::, ::1 and the old IPv4-compatible form
  if (g[0] === 0x64 && g[1] === 0xff9b) return false;                         // NAT64
  if (g[0] === 0x2002) return publicIPv4(embedded(g[1], g[2]));                // 6to4
  if (g[0] === 0x2001 && (g[1] === 0 || g[1] === 0xdb8 || (g[1] & 0xfff0) === 0x10)) return false;   // Teredo, documentation, ORCHID
  return (g[0] & 0xe000) === 0x2000;                                          // global unicast only
}
// The cheap, synchronous part of the rule: scheme, sign-in, port and name. Resolution is checked apart (resolvedPublic).
function webTarget(raw) {
  try {
    const url = new URL(raw);
    if (url.protocol === 'data:' || url.protocol === 'blob:') return { ok: true, host: '' };
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return { ok: false };
    if (url.username || url.password || !WEB_PORTS.has(url.port)) return { ok: false };
    const host = url.hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '').toLowerCase();
    if (!host || WEB_BLOCKED_NAMES.test(host)) return { ok: false };
    return { ok: true, host };
  } catch { return { ok: false }; }
}
const HOP = new Set(['connection', 'proxy-connection', 'proxy-authorization', 'keep-alive', 'te', 'trailer', 'transfer-encoding', 'upgrade']);

// The addresses a name may be connected to: every one of its answers must be public. Throws when any is not.
async function checkedAddresses(host, port, { lookup, isPublic }) {
  if (!WEB_PORTS.has(String(port))) throw new Error('port refused');
  const name = String(host || '').replace(/^\[|\]$/g, '').replace(/\.$/, '').toLowerCase();
  if (!name || WEB_BLOCKED_NAMES.test(name)) throw new Error('name refused');
  const answers = await lookup(name);
  if (!answers.length || !answers.every(answer => isPublic(answer.address))) throw new Error('address refused');
  return answers;
}

// `host:port` of a CONNECT target or an absolute URL, for matching a refusal to the page that caused it.
function hostKey(text) {
  try {
    const raw = String(text);
    const url = /^[a-z]+:\/\//i.test(raw) ? new URL(raw) : new URL(`http://${raw}`);
    const port = url.port || (url.protocol === 'https:' ? '443' : '80');
    return `${url.hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '').toLowerCase()}:${port}`;
  } catch { return ''; }
}

// A checked proxy. `lookup(name) -> [{address, family}]`, `isPublic(address)` and `connect(address, port)` are the real
// ones unless a test stands one in (the checks in scripts/web-capture-checks.cjs).
function createWebProxy(options = {}) {
  const lookup = options.lookup || (name => dns.promises.lookup(name, { all: true, verbatim: true }));
  const isPublic = options.isPublic || publicAddress;
  const connect = options.connect || ((address, port) => net.connect({ host: address, port: Number(port) }));
  const active = new Set();
  const stats = { refused: [], bytes: 0, exceeded: false, cap: 0, connected: [] };
  const server = http.createServer();
  server.keepAliveTimeout = 5000;

  const track = socket => { active.add(socket); socket.once('close', () => active.delete(socket)); socket.on('error', () => {}); return socket; };
  const count = chunk => {
    stats.bytes += chunk.length;
    if (stats.cap && stats.bytes > stats.cap && !stats.exceeded) { stats.exceeded = true; for (const socket of [...active]) socket.destroy(); }
  };
  const refuse = (what, why) => { stats.refused.push({ what: String(what).slice(0, 200), why, key: hostKey(what) }); };
  // The first checked address that accepts a connection.
  async function open(host, port) {
    const answers = await checkedAddresses(host, port, { lookup, isPublic });
    let lastError = new Error('no address answered');
    for (const answer of answers) {
      try {
        const socket = track(connect(answer.address, port));
        await new Promise((resolve, reject) => { socket.once('connect', resolve); socket.once('error', reject); socket.setTimeout(10000, () => reject(new Error('connect timeout'))); });
        socket.setTimeout(0);
        stats.connected.push(answer.address);
        return socket;
      } catch (error) { lastError = error; }
    }
    throw lastError;
  }

  server.on('connect', async (req, client, head) => {
    track(client);
    const match = /^(\[[^\]]+\]|[^:]+):(\d{1,5})$/.exec(String(req.url || ''));
    if (!match) { client.end('HTTP/1.1 400 Bad Request\r\n\r\n'); return; }
    let upstream;
    try { upstream = await open(match[1], match[2]); }
    catch (error) { refuse(req.url, String(error.message)); client.end('HTTP/1.1 403 Forbidden\r\n\r\n'); return; }
    if (client.destroyed) { upstream.destroy(); return; }
    client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
    if (head && head.length) upstream.write(head);
    upstream.on('data', count);
    upstream.pipe(client); client.pipe(upstream);
    upstream.once('close', () => client.destroy()); client.once('close', () => upstream.destroy());
  });

  server.on('request', async (req, res) => {
    let target;
    try { target = new URL(req.url); } catch { res.writeHead(400).end(); return; }
    if (target.protocol !== 'http:' || target.username || target.password) { refuse(req.url, 'scheme refused'); res.writeHead(403).end(); return; }
    let upstream;
    try { upstream = await open(target.hostname, target.port || '80'); }
    catch (error) { refuse(req.url, String(error.message)); res.writeHead(403).end(); return; }
    const headers = {};
    for (const [name, value] of Object.entries(req.headers)) if (!HOP.has(name)) headers[name] = value;
    const out = http.request({ method: req.method, path: target.pathname + target.search, headers, createConnection: () => upstream }, response => {
      const answer = {};
      for (const [name, value] of Object.entries(response.headers)) if (!HOP.has(name)) answer[name] = value;
      res.writeHead(response.statusCode, answer);
      response.on('data', count);
      response.pipe(res);
    });
    out.on('error', error => { if (process.env.WEBPROXY_DEBUG) console.log('upstream', error.message); try { res.destroy(); } catch { /* gone */ } });
    req.on('aborted', () => out.destroy());
    req.pipe(out);
  });

  let port = 0;
  return {
    server, stats, active,
    async listen() {
      if (!port) { await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); }); server.unref(); port = server.address().port; }
      return port;
    },
    // The session's proxy settings. `<-loopback>` makes even 127.0.0.1 and localhost go through the proxy (and be refused there).
    proxyConfig() { return { mode: 'fixed_servers', proxyRules: `127.0.0.1:${port}`, proxyBypassRules: '<-loopback>' }; },
    // Did the proxy refuse a connection to any of these page addresses?
    refusedAny(urls) { const keys = new Set(urls.map(hostKey).filter(Boolean)); return stats.refused.some(item => keys.has(item.key)); },
    begin(capBytes) { stats.refused = []; stats.bytes = 0; stats.exceeded = false; stats.cap = capBytes || 0; stats.connected = []; },
    end() { for (const socket of [...active]) socket.destroy(); },
    close() { for (const socket of [...active]) socket.destroy(); try { server.close(); } catch { /* not listening */ } port = 0; },
  };
}

module.exports = { WEB_PORTS, WEB_BLOCKED_NAMES, ipv4Parts, publicIPv4, ipv6Groups, publicAddress, webTarget, checkedAddresses, createWebProxy };
