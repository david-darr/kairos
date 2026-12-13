// A real Kairos backend acting as another computer's Kairos (Mac plan v2 R1 spike; remote accounts, 2026-12-10):
// accounts on, served over TLS with a self-signed certificate made for this run, on 127.0.0.1 and a free port, with its
// own temp data folder. It makes the first account and signs in; a check can then make a pairing code and claim it as a
// Mac, or allow sign-in from other Kairos desktops, to get a real kph_ token. Used by scripts/remote-mode-spike.cjs and
// scripts/remote-accounts-checks.cjs.
//
// Nothing here touches the person's own data or ports: every folder is under the system temp folder and removed by stop().
const { spawn, spawnSync } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const https = require('node:https');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..', '..');
const PYTHON = process.platform === 'win32' ? path.join(ROOT, '.venv', 'Scripts', 'python.exe') : path.join(ROOT, '.venv', 'bin', 'python');
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const freePort = () => new Promise(resolve => { const s = net.createServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); }); });

const MAKE_CERT = `
import sys, datetime, ipaddress
from cryptography import x509
from cryptography.x509.oid import NameOID
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec
key = ec.generate_private_key(ec.SECP256R1())
name = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, "127.0.0.1")])
now = datetime.datetime.now(datetime.timezone.utc)
cert = (x509.CertificateBuilder().subject_name(name).issuer_name(name).public_key(key.public_key())
        .serial_number(x509.random_serial_number()).not_valid_before(now - datetime.timedelta(minutes=5))
        .not_valid_after(now + datetime.timedelta(days=1))
        .add_extension(x509.SubjectAlternativeName([x509.IPAddress(ipaddress.ip_address("127.0.0.1"))]), critical=False)
        .sign(key, hashes.SHA256()))
open(sys.argv[1], "wb").write(cert.public_bytes(serialization.Encoding.PEM))
open(sys.argv[2], "wb").write(key.private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption()))
`;

// One HTTPS request to the fixture, trusting only its own certificate.
function request(host, method, route, { body, cookie, token, headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? null : Buffer.from(JSON.stringify(body));
    const req = https.request({ host: '127.0.0.1', port: host.port, method, path: route, ca: host.certPem, servername: '127.0.0.1',
      headers: { ...(data ? { 'Content-Type': 'application/json', 'Content-Length': data.length } : {}),
        ...(cookie ? { Cookie: cookie } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}), ...headers } }, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let json = null; try { json = JSON.parse(text); } catch { /* not JSON */ }
        resolve({ status: res.statusCode, headers: res.headers, text, json });
      });
    });
    req.on('error', reject);
    req.setTimeout(15000, () => req.destroy(new Error(`${method} ${route} timed out`)));
    if (data) req.write(data);
    req.end();
  });
}

async function start({ username = 'remoteowner', password = 'remote-pass-123' } = {}) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'kairos-remote-host-'));
  const certFile = path.join(folder, 'cert.pem'), keyFile = path.join(folder, 'key.pem');
  const made = spawnSync(PYTHON, ['-I', '-c', MAKE_CERT, certFile, keyFile], { encoding: 'utf8' });
  if (made.status !== 0) throw new Error(`could not make the test certificate: ${made.stderr}`);
  const certPem = fs.readFileSync(certFile, 'utf8');
  // Chromium's certificate fingerprint: "sha256/" plus the base64 SHA-256 of the DER certificate.
  const der = Buffer.from(certPem.replace(/-----[^-]+-----/g, '').replace(/\s+/g, ''), 'base64');
  const fingerprint = 'sha256/' + crypto.createHash('sha256').update(der).digest('base64');
  const port = await freePort();
  const env = { ...process.env, JARVIS_DATA_DIR: path.join(folder, 'data'), JARVIS_BROWSE_DIR: path.join(folder, 'browser'),
    AUTH_ENABLED: 'true', APP_PORT: String(port), PYTHONDONTWRITEBYTECODE: '1' };
  for (const key of ['JARVIS_UI_SECRET', 'JARVIS_DESKTOP_SECRET', 'KAIROS_RENDER_TOKEN', 'JARVIS_INSTANCE']) delete env[key];
  const child = spawn(PYTHON, ['-B', '-m', 'uvicorn', 'app:app', '--host', '127.0.0.1', '--port', String(port),
    '--ssl-certfile', certFile, '--ssl-keyfile', keyFile], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  child.log = '';
  child.stdout.on('data', d => { child.log += d; });
  child.stderr.on('data', d => { child.log += d; });
  const host = { port, origin: `https://127.0.0.1:${port}`, certPem, fingerprint, folder, child, username, password };
  host.request = (method, route, options) => request(host, method, route, options);
  host.signIn = () => signIn(host);
  host.pairingCode = () => pairingCode(host);
  host.claimAsMac = (code, extra) => claimAsMac(host, code, extra);
  host.allowDesktops = (enabled = true) => allowDesktops(host, enabled);
  host.proof = () => proof(host);
  host.devices = async () => (await host.request('GET', '/api/phone/devices', { cookie: host.cookie })).json.devices;
  const end = Date.now() + 180000;
  for (;;) {
    const ok = await host.request('GET', '/api/health').then(r => r.status === 200).catch(() => false);
    if (ok) break;
    if (child.exitCode !== null || Date.now() > end) throw new Error(`the remote host backend did not start:\n${child.log.slice(-3000)}`);
    await sleep(500);
  }
  const setup = await host.request('POST', '/api/auth/setup', { body: { username, password } });
  if (setup.status !== 200) throw new Error(`setup failed: ${setup.status} ${setup.text}`);
  await host.signIn();
  return host;
}

// Sign in as the account and keep its session cookie (a browser on the host, as the person making a pairing code).
async function signIn(host) {
  const login = await host.request('POST', '/api/auth/login', { body: { username: host.username, password: host.password } });
  if (login.status !== 200) throw new Error(`login failed: ${login.status} ${login.text}`);
  const cookie = [].concat(login.headers['set-cookie'] || []).map(c => c.split(';')[0]).find(c => c.startsWith('jarvis_session='));
  if (!cookie) throw new Error('login gave no session cookie');
  host.cookie = cookie;
}

// A one-use recent-sign-in proof, as the app's password dialog gets from /api/auth/reauth: the header that pairing,
// removing a device and the other sensitive changes demand (security review H4).
async function proof(host) {
  const answer = await host.request('POST', '/api/auth/reauth', { cookie: host.cookie, body: { password: host.password } });
  if (answer.status !== 200) throw new Error(`reauth failed: ${answer.status} ${answer.text}`);
  return { 'X-Kairos-Reauth': answer.json.proof };
}

// A fresh six-digit code, as the host's Settings, Paired devices makes one.
async function pairingCode(host) {
  const made = await host.request('POST', '/api/phone/pair/start', { cookie: host.cookie, headers: await proof(host) });
  if (made.status !== 200) throw new Error(`pair/start failed: ${made.status} ${made.text}`);
  return made.json.code;
}

// Claim a code as a Mac: { status, json } (the token is json.token on success).
function claimAsMac(host, code, extra = {}) {
  return host.request('POST', '/api/phone/pair/claim', { body: { code, device_name: 'Test Mac', device_model: 'Mac', app_version: 'test',
    device_kind: 'mac', ...extra } });
}

// "Allow sign-in from other Kairos desktops" in the account's settings, as its own window turns it on (password asked).
async function allowDesktops(host, enabled) {
  const answer = await host.request('PUT', '/api/auth/account/desktop-sign-in', { cookie: host.cookie, headers: { 'X-Kairos-Switch': '1' },
    body: enabled ? { enabled: true, password: host.password } : { enabled: false } });
  if (answer.status !== 200) throw new Error(`desktop-sign-in failed: ${answer.status} ${answer.text}`);
  return answer.json;
}

function stop(host) {
  try { host.child.kill(); } catch { /* gone */ }
  const end = Date.now() + 10000;
  while (host.child.exitCode === null && Date.now() < end) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 200);
  try { fs.rmSync(host.folder, { recursive: true, force: true }); } catch { /* a file still open: the temp folder is cleaned later */ }
}

module.exports = { start, stop, freePort, request, signIn, proof, pairingCode, claimAsMac, allowDesktops };
