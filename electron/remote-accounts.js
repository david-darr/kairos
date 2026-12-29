// Remote accounts (2026-12-10, David: "yes go"): an account on another computer's Kairos, signed in here like a Claude
// account and sitting in the account switcher beside this computer's own. Choosing one shows that computer's own app in
// the same place on screen; this computer's Kairos keeps running underneath. Windows and Mac alike.
//
// Plain functions with their inputs passed in, so scripts/test_remote_accounts.cjs checks them without Electron.
//
// - remote-accounts.json in userData: { accounts: [{ id, origin, addresses, host, username, deviceId, color, addedAt, identity, tokenAt }],
//   active, localOff }. Never a token: each account's token is in remote-tokens/<id>.bin, encrypted with Electron's safeStorage
//   (the macOS Keychain, Windows' DPAPI), and nowhere else. `localOff` is set only when someone chose, on a computer with
//   no Kairos data at all, to sign in to another Kairos without setting one up here.
// - Each account has its own session partition. Its header rule adds "Authorization: Bearer kph_..." only to that
//   account's host origin (https and its wss twin), and only for requests made by that account's own window and frames
//   on that same origin (requestIsOwn): never Browse, the side browser, another site, or a frame of another site.
// - Each account is bound to the host's stable identity (security review H7): the SHA-256 fingerprint of that Kairos
//   install's Ed25519 key, saved at sign-in as `identity`. A hostname can be reassigned to some other install, so before
//   any credential goes to a saved account's address (its token, on a page request, a reach check or a sign-out), the host
//   proves it holds that key by signing a fresh random nonce (GET /api/phone/identity). A different or missing proof sends
//   nothing, and the person is asked to pair again in this app's own screens. The token is also swapped for a new one when
//   it is a month old (POST /api/phone/token/rotate), so a host not seen for 90 days has long forgotten the old one.
// - Addresses (Cloudflare plan unit U8): an account keeps an ordered list of the origins that reach its host (`addresses`;
//   `origin` is the one in use). Each time the host answers a signed-in check (GET /api/phone/session) it announces the
//   list that is up now, best first; announced `cloudflare` entries are kept only for https://<name>.kairos-agents.com
//   (port 443), announced `tailscale` entries only when that origin is already saved, and anything else is ignored. The
//   account's header rule covers every saved address, but the token goes only to the current origin, and an address is
//   used only after it proves the saved identity (above), tried in list order (chooseAddress). So a host can add only
//   a Kairos-run name to the rule, never an arbitrary origin.
// - Sign-in sends the account's password (and two-step code) once, from this main process, to the host's
//   /api/phone/desktop/sign-in, which answers a token of kind "desktop" (core/phone_devices.py). Signing out removes it
//   here and deletes that device on the host with its own token.
const path = require("path");
const crypto = require("crypto");

const STORE_FILE = "remote-accounts.json";
const TOKEN_DIR = "remote-tokens";
const DEFAULT_REMOTE_PORT = 8422;   // core/remote_access.py's default listener port
const MAX_REMOTE_ACCOUNTS = 8;
const TOKEN_SHAPE = /^kph_[A-Za-z0-9_-]{43}$/;
const DEVICE_ID_SHAPE = /^d_[0-9a-f]{24}$/;
const ACCOUNT_ID_SHAPE = /^r_[0-9a-f]{12}$/;
const COLOR_SHAPE = /^[a-z]{2,16}$/;
const SIGN_IN_PATH = "/api/phone/desktop/sign-in";
const IDENTITY_PATH = "/api/phone/identity";
const ROTATE_PATH = "/api/phone/token/rotate";
const IDENTITY_SHAPE = /^[0-9a-f]{64}$/;
const IDENTITY_PREFIX = "kairos-identity-v1:";
const ED25519_SPKI_PREFIX = Buffer.from("302a300506032b6570032100", "hex");   // DER header of a raw Ed25519 public key
const ROTATE_AFTER_MS = 30 * 24 * 3600 * 1000;
const KAIROS_DOMAIN = "kairos-agents.com";
const MAX_ADDRESSES = 6;
const ANNOUNCED_KINDS = ["home", "cloudflare", "tailscale"];   // "home" is U9's; it is ignored until that is built

// -- the host's address --------------------------------------------------------------------------------------------

// What a person typed as the other computer's address, as the origins to try, in order. Any https host: a Tailscale
// name today, a <name>.kairos-agents.com tunnel later, a plain IP. Written with "https://" and no port, it means https's
// own port (as a browser reads it); a bare name without a port tries remote access's default port first, then 443.
// Only https; a path, query, user name or password is refused. Returns [] for anything else.
function hostCandidates(input) {
  if (typeof input !== "string") return [];
  let text = input.trim().replace(/\/+$/, "");
  if (!text || text.length > 300 || /\s/.test(text)) return [];
  const typedScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(text);
  if (!typedScheme) text = `https://${text}`;
  let url;
  try { url = new URL(text); } catch { return []; }
  if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash) return [];
  if (url.pathname && url.pathname !== "/") return [];
  if (!url.hostname || url.hostname.includes("..")) return [];
  const typedPort = /^https:\/\/(\[[^\]]+\]|[^/:]+):(\d+)$/i.exec(text);
  const host = url.hostname;
  const at = (port) => (String(port) === "443" ? `https://${host}` : `https://${host}:${port}`);
  if (typedPort) return [at(typedPort[2])];
  if (typedScheme) return [at(443)];
  return [at(DEFAULT_REMOTE_PORT), at(443)];
}

// One origin, checked: exactly what hostCandidates would make of it.
function checkedOrigin(origin) {
  const [first] = hostCandidates(origin);
  return first && first === origin ? origin : null;
}

// -- the address list ----------------------------------------------------------------------------------------------

// Whether an origin is a Kairos-run name: https, <label>.kairos-agents.com, on https's own port, nothing else in it.
function isKairosAddress(origin) {
  const checked = checkedOrigin(origin);
  if (!checked) return false;
  const { hostname, port } = new URL(checked);
  if (port) return false;
  const suffix = `.${KAIROS_DOMAIN}`;
  return hostname.length > suffix.length && hostname.endsWith(suffix) && !hostname.slice(0, -suffix.length).includes("..");
}

// The origins a host announced (its `addresses` list, best first) that this computer accepts. `known` is the origins
// already saved for the account. A `cloudflare` entry is accepted only for a Kairos-run name; a `tailscale` entry only
// when that origin is already saved (the list can reorder it, not add to it); `home` and unknown kinds are ignored.
// Duplicates drop. Returns origins in the host's order.
function acceptAddresses(announced, known) {
  const out = [];
  for (const entry of Array.isArray(announced) ? announced : []) {
    if (!entry || typeof entry !== "object" || typeof entry.url !== "string") continue;
    const origin = checkedOrigin(entry.url);
    if (!origin || out.includes(origin)) continue;
    if (entry.kind === "cloudflare" && isKairosAddress(origin)) out.push(origin);
    else if (entry.kind === "tailscale" && (known || []).includes(origin)) out.push(origin);
  }
  return out;
}

// The saved list after the host announced `accepted` origins: those first, in the host's order, then every saved address it
// did not mention (kept as a fall-back: an address that is down this minute is not gone), at most MAX_ADDRESSES.
function mergeAddresses(accepted, saved) {
  const out = [];
  for (const origin of [...(accepted || []), ...(saved || [])]) if (!out.includes(origin)) out.push(origin);
  return out.slice(0, MAX_ADDRESSES);
}

// The name shown for a host: its machine name, the first label of its address ("pc" for pc.tail1234.ts.net, "david"
// for david.kairos-agents.com), or the address itself when it is an IP.
function hostName(origin) {
  try {
    const { hostname } = new URL(origin);
    if (/^[0-9.]+$/.test(hostname) || hostname.includes(":") || hostname.startsWith("[")) return hostname;
    return hostname.split(".")[0] || hostname;
  } catch { return "the other computer"; }
}

// -- the store ------------------------------------------------------------------------------------------------------

function cleanAccount(row) {
  if (!row || typeof row !== "object") return null;
  const origin = checkedOrigin(row.origin);
  if (!ACCOUNT_ID_SHAPE.test(row.id || "") || !origin || !DEVICE_ID_SHAPE.test(row.deviceId || "")) return null;
  if (typeof row.username !== "string" || !row.username.trim() || row.username.length > 200) return null;
  const host = typeof row.host === "string" && row.host.trim() ? row.host.trim().slice(0, 60) : hostName(origin);
  // The saved addresses, checked one by one; the one in use is always among them.
  const addresses = [];
  for (const saved of Array.isArray(row.addresses) ? row.addresses : []) {
    const clean = typeof saved === "string" ? checkedOrigin(saved) : null;
    if (clean && !addresses.includes(clean)) addresses.push(clean);
  }
  if (!addresses.includes(origin)) addresses.push(origin);
  return { id: row.id, origin, addresses: addresses.slice(0, MAX_ADDRESSES), host, username: row.username, deviceId: row.deviceId,
    color: COLOR_SHAPE.test(row.color || "") ? row.color : null, addedAt: Number(row.addedAt) || 0,
    identity: IDENTITY_SHAPE.test(row.identity || "") ? row.identity : null,
    tokenAt: Number(row.tokenAt) || Number(row.addedAt) || 0 };
}

// A file's bytes, or null when there is none. One that is refused (Windows, while something else has it open) is tried again
// for up to half a second, then the refusal is thrown: it is never the same as "not there". One that stayed refused is
// tried only once at a time for ten seconds, since a page's every request may ask.
const READ_AGAIN_MS = 500;
const stayedRefused = new Map();        // file -> when
function readKept(fs, file) {
  const wait = Date.now() - (stayedRefused.get(file) || 0) < 10000 ? 0 : READ_AGAIN_MS;
  for (const end = Date.now() + wait; ;) {
    try { const bytes = fs.readFileSync(file); stayedRefused.delete(file); return bytes; } catch (error) {
      if (error.code === "ENOENT") return null;
      if (Date.now() >= end) { if (wait) stayedRefused.set(file, Date.now()); throw error; }
    }
    for (const next = Date.now() + 10; Date.now() < next;) { /* the reads are synchronous, so the wait is too */ }
  }
}

// The saved accounts, checked row by row: a damaged row is dropped, never half used; a damaged file reads as empty. A file
// that stays refused gives `unread`: remote-windows.js then never saves over it.
function readStore(fs, userData) {
  let saved = null;
  let text;
  try { text = readKept(fs, path.join(userData, STORE_FILE)); } catch { return { accounts: [], active: "local", localOff: false, unread: true }; }
  try { saved = JSON.parse(String(text)); } catch { /* damaged */ }
  const accounts = [];
  for (const row of (saved && Array.isArray(saved.accounts) ? saved.accounts : [])) {
    const clean = cleanAccount(row);
    if (clean && !accounts.some((a) => a.id === clean.id)) accounts.push(clean);
  }
  const active = saved && (saved.active === "local" || accounts.some((a) => a.id === saved.active)) ? saved.active : "local";
  return { accounts: accounts.slice(0, MAX_REMOTE_ACCOUNTS), active, localOff: !!(saved && saved.localOff === true) };
}

// Written whole, through a temp file. Only the known keys are kept, so a token can never end up here.
function writeStore(fs, userData, store) {
  const accounts = (store.accounts || []).map(cleanAccount).filter(Boolean).slice(0, MAX_REMOTE_ACCOUNTS);
  const active = store.active === "local" || accounts.some((a) => a.id === store.active) ? store.active : "local";
  const clean = { accounts, active, localOff: store.localOff === true };
  fs.mkdirSync(userData, { recursive: true });
  const file = path.join(userData, STORE_FILE);
  fs.writeFileSync(`${file}.tmp`, JSON.stringify(clean, null, 2));
  fs.renameSync(`${file}.tmp`, file);
  return clean;
}

function newAccountId() { return `r_${crypto.randomBytes(6).toString("hex")}`; }

// Each account's own browser session: its cookies, storage and the header rule, apart from everything else.
function partitionFor(id) {
  if (!ACCOUNT_ID_SHAPE.test(id || "")) throw new Error("Not a remote account id.");
  return `persist:kairos-remote-${id}`;
}

// -- the token, in the system keychain's keeping --------------------------------------------------------------------

function tokenFile(userData, id) {
  if (!ACCOUNT_ID_SHAPE.test(id || "")) throw new Error("Not a remote account id.");
  return path.join(userData, TOKEN_DIR, `${id}.bin`);
}

function saveToken({ fs, safeStorage, userData }, id, token) {
  if (!TOKEN_SHAPE.test(token || "")) throw new Error("The other computer did not answer with a sign-in token.");
  if (!safeStorage.isEncryptionAvailable()) throw new Error(safeStorage.unavailable || "This computer's keychain is not available, so the sign-in can't be kept safely.");
  const file = tokenFile(userData, id);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(`${file}.tmp`, safeStorage.encryptString(token), { mode: 0o600 });
  fs.renameSync(`${file}.tmp`, file);
}

// The token, or why there is none: { token } | { missing: true } (never saved, or forgotten) | { locked: true } (it could
// not be read, or the keychain would not open it: a locked keychain, a refused prompt, another user's file). A locked keychain is not a
// signed-out account, and is never treated as one.
function loadToken({ fs, safeStorage, userData }, id) {
  let sealed;
  try { sealed = readKept(fs, tokenFile(userData, id)); } catch { return { locked: true }; }
  if (!sealed) return { missing: true };
  try {
    if (!safeStorage.isEncryptionAvailable()) return { locked: true };
    const token = safeStorage.decryptString(sealed);
    return TOKEN_SHAPE.test(token) ? { token } : { locked: true };
  } catch { return { locked: true }; }
}

function forgetToken({ fs, userData }, id) {
  try { fs.rmSync(tokenFile(userData, id), { force: true }); } catch { /* already gone */ }
}

// -- the header rule ------------------------------------------------------------------------------------------------

// The URL patterns for session.webRequest: each saved https origin and its wss twin, nothing else. Takes one origin or a
// list. (The listener still gives the token to the account's current origin only: carriesToken.)
function headerFilter(origins) {
  const urls = [];
  for (const origin of Array.isArray(origins) ? origins : [origins]) {
    const { host } = new URL(origin);
    for (const pattern of [`https://${host}/*`, `wss://${host}/*`]) if (!urls.includes(pattern)) urls.push(pattern);
  }
  return { urls };
}

// Whether a request's address may carry the token: exactly the host's https origin, or the same host and port over
// wss. Checked again inside the listener, so a pattern quirk can never widen it.
function carriesToken(origin, url) {
  let target;
  try { target = new URL(url); } catch { return false; }
  const host = new URL(origin);
  if (target.username || target.password) return false;
  if (target.protocol === "https:") return target.origin === host.origin;
  if (target.protocol === "wss:") return target.host === host.host;
  return false;
}

const originOf = (url) => { try { return new URL(url).origin; } catch { return null; } };

// Whether the request comes from this account's own page: its window (ownIds: the webContents ids of the account's
// window), from a frame on the host's own origin whose top frame is on it too. The window's own navigation to the host
// (resourceType mainFrame) counts. A request from no page at all (the host's own service worker) counts only when its
// referrer is the host itself: one with no referrer, or another site's, never does (a worker of another site could
// otherwise send one with its referrer hidden). Anything else, such as a frame of another site inside the host's page,
// does not.
//   request: { resourceType, webContentsId, frameUrl, topUrl, referrer }
function requestIsOwn(origin, ownIds, request) {
  if (request.webContentsId === undefined || request.webContentsId === null) {
    return !!request.referrer && originOf(request.referrer) === origin;
  }
  if (!ownIds.has(request.webContentsId)) return false;
  if (request.resourceType === "mainFrame") return true;
  return originOf(request.frameUrl) === origin && originOf(request.topUrl) === origin;
}

// The listener's answer: the request's headers with the token set (any Authorization a page tried to send is
// replaced), or with any Authorization taken away when the rule does not apply.
function withToken(origin, token, details, own) {
  const headers = { ...details.requestHeaders };
  for (const key of Object.keys(headers)) if (key.toLowerCase() === "authorization") delete headers[key];
  if (token && own && carriesToken(origin, details.url)) headers.Authorization = `Bearer ${token}`;
  return headers;
}

// What requestIsOwn needs, read from Electron's webRequest details (a frame that has gone reads as no frame).
function describeRequest(details) {
  let frameUrl = null, topUrl = null;
  try { frameUrl = details.frame ? details.frame.url : null; topUrl = details.frame && details.frame.top ? details.frame.top.url : null; } catch { /* gone */ }
  return { resourceType: details.resourceType, webContentsId: details.webContentsId, frameUrl, topUrl, referrer: details.referrer };
}

// -- talking to the host --------------------------------------------------------------------------------------------

const unreachable = (origin) => `Can't reach ${hostName(origin)}. Check the address, that Kairos is running there with remote access on, and that this computer can reach it.`;

// Which sign-in fields a refusal is about: editing one of them clears the message on the sign-in screen
// (shell-accounts.html), so a corrected address does not keep saying "Type the other computer's address" until
// Sign In is pressed again. A refusal about none of them (held, not allowed, the keychain...) stays until the next try.
const ERROR_FIELDS = {
  address: ["address"], unreachable: ["address"], answer: ["address"], certificate: ["address"], no_accounts: ["address"],
  identity: ["address"], missing: ["username", "password"], wrong: ["username", "password"],
  totp_wrong: ["code"],
};
const errorFields = (code) => (ERROR_FIELDS[code] || []).slice();

// -- who the host is ---------------------------------------------------------------------------------------------

const b64urlBytes = (text) => (typeof text === "string" && /^[A-Za-z0-9_-]+$/.test(text) ? Buffer.from(text, "base64url") : null);

// Asks the host to prove which Kairos install it is: a signature, with the install's own Ed25519 key, over a fresh nonce
// this computer just made, sent no credential at all. Answers { ok: true, identity } (the key's SHA-256 fingerprint), or
// { ok: false, code: "unreachable" } (it did not answer, or a proxy error stands in front of it) or
// { ok: false, code: "unproven" } (it answered, but not with a valid proof: another program, or an older Kairos).
async function identify(fetchImpl, origin, { nonce } = {}) {
  const asked = nonce || crypto.randomBytes(24).toString("base64url");
  let response, body;
  try {
    response = await fetchImpl(`${origin}${IDENTITY_PATH}?nonce=${asked}`, { redirect: "error", headers: { Accept: "application/json" } });
  } catch (error) {
    return { ok: false, code: "unreachable", certificate: /ERR_CERT|certificate/i.test(String(error && (error.message || error.cause?.message) || "")) };
  }
  if (response.status >= 500 || response.status === 429) return { ok: false, code: "unreachable" };
  try { body = await response.json(); } catch { return { ok: false, code: "unproven" }; }
  if (!response.ok || !body || typeof body !== "object") return { ok: false, code: "unproven" };
  const raw = b64urlBytes(body.public_key), signature = b64urlBytes(body.signature);
  if (!raw || raw.length !== 32 || !signature || signature.length !== 64) return { ok: false, code: "unproven" };
  const identity = crypto.createHash("sha256").update(raw).digest("hex");
  if (body.install !== identity) return { ok: false, code: "unproven" };
  try {
    const key = crypto.createPublicKey({ key: Buffer.concat([ED25519_SPKI_PREFIX, raw]), format: "der", type: "spki" });
    if (!crypto.verify(null, Buffer.from(IDENTITY_PREFIX + asked), key, signature)) return { ok: false, code: "unproven" };
  } catch { return { ok: false, code: "unproven" }; }
  return { ok: true, identity };
}

// Whether the address still belongs to the install this account was paired with. Answers { state, identity }:
//   "ok"          the host proved the saved identity: credentials may go to it
//   "changed"     it answered as another install, or could not prove who it is: nothing goes to it
//   "unbound"     this account was saved without an identity (older than this check): nothing goes to it until paired again
//   "unreachable" it did not answer: nothing goes to it either, but this says nothing about who it is
async function verifyHost(fetchImpl, origin, pinned) {
  const proof = await identify(fetchImpl, origin);
  if (!proof.ok) return { state: proof.code === "unreachable" ? "unreachable" : "changed", identity: null };
  if (!pinned) return { state: "unbound", identity: proof.identity };
  return { state: proof.identity === pinned ? "ok" : "changed", identity: proof.identity };
}

// Which of an account's saved addresses to use: tries them in order and takes the first that proves the saved identity.
// `addresses` are origins best first. Answers { origin, state: "ok" } for the first that did, else { origin: null, state }
// where state is "changed" (one answered as another install, or could not prove who it is; nothing is sent to it),
// "unbound" (the account has no saved identity) or "unreachable" (none answered). `tried` lists each origin and what it
// said. `verify` is verifyHost (a test passes a fake).
async function chooseAddress(fetchImpl, addresses, pinned, { verify = verifyHost } = {}) {
  const tried = [];
  let worst = "unreachable";
  for (const origin of Array.isArray(addresses) ? addresses : []) {
    let state;
    try { state = (await verify(fetchImpl, origin, pinned)).state; } catch { state = "unreachable"; }
    tried.push({ origin, state });
    if (state === "ok") return { origin, state: "ok", tried };
    if (state === "unbound") worst = "unbound";
    else if (state === "changed" && worst !== "unbound") worst = "changed";
  }
  return { origin: null, state: worst, tried };
}

// Swaps this account's token for a new one on the host (the old one works on for a week there, so a failure to save the
// new one here loses nothing). { ok: true, token } | { ok: false }. Call only after verifyHost said "ok".
async function rotateToken(fetchImpl, origin, token, deviceId) {
  if (!token) return { ok: false };
  try {
    const response = await fetchImpl(`${origin}${ROTATE_PATH}`, { method: "POST", headers: { Authorization: `Bearer ${token}` }, redirect: "error" });
    if (!response.ok) return { ok: false };
    const body = await response.json();
    if (!TOKEN_SHAPE.test(body.token || "") || (deviceId && body.device_id !== deviceId)) return { ok: false };
    return { ok: true, token: body.token };
  } catch { return { ok: false }; }
}

const needsRotation = (row, now) => !!row && now - (Number(row.tokenAt) || Number(row.addedAt) || 0) >= ROTATE_AFTER_MS;

// What was typed for the second step: the app's 6 digits, or one of the account's recovery codes (XXXX-XXXX, any case).
function secondStep(typed) {
  const plain = String(typed || "").replace(/\s+/g, "");
  return plain.replace(/[^A-Za-z0-9]/g, "").length === 8 ? { totp_code: null, recovery_code: plain } : { totp_code: plain || null };
}

// Sign in to the host as another Kairos desktop. Tries each candidate origin until one answers at all. Answers one of:
//   { ok: true, origin, token, deviceId, identity, account: { username, color }, server }  (identity: only when `identify` is given)
//   { ok: false, code, reason }   code: "totp_required" | "totp_wrong" | "wrong" | "not_allowed" | "locked" | ... | "unreachable"
// `identify`, when given, is asked of each address BEFORE the password is sent: an address that answers but cannot prove
// which Kairos it is gets no password, and the proof's fingerprint is what the account is bound to from then on.
async function signIn(fetchImpl, candidates, { username, password, totpCode, deviceName, appVersion }, { identify: identifyHost } = {}) {
  if (!Array.isArray(candidates) || !candidates.length) {
    return { ok: false, code: "address", reason: "Type the other computer's address, such as pc.tail1234.ts.net:8422." };
  }
  if (typeof username !== "string" || !username.trim() || typeof password !== "string" || !password) {
    return { ok: false, code: "missing", reason: "Enter the username and password of your account on the other computer." };
  }
  let certificate = null;   // an address that answered with a certificate this computer does not trust
  let unproven = null;
  for (const origin of candidates) {
    let proof = null;
    if (identifyHost) {
      proof = await identifyHost(origin);
      if (!proof.ok) {   // no password goes there
        if (proof.code === "unproven") unproven = unproven || origin;
        if (proof.certificate) certificate = certificate || origin;
        continue;
      }
    }
    let response;
    const second = secondStep(totpCode);
    try {
      response = await fetchImpl(`${origin}${SIGN_IN_PATH}`, {
        method: "POST", headers: { "Content-Type": "application/json" }, redirect: "error",
        body: JSON.stringify({ username: username.trim(), password, ...second,
          device_name: String(deviceName || "Kairos desktop").slice(0, 60), device_model: "Kairos desktop",
          app_version: String(appVersion || "").slice(0, 20) }),
      });
    } catch (error) {
      if (/ERR_CERT|certificate/i.test(String(error && (error.message || error.cause?.message) || ""))) certificate = certificate || origin;
      continue;   // nothing answered there (or not with a trusted certificate): the next candidate
    }
    let body = {};
    try { body = await response.json(); } catch { /* not JSON */ }
    if (response.status === 404) continue;   // answered, but not a Kairos with remote accounts there
    if (!response.ok) {
      const code = typeof body.code === "string" ? body.code : `http_${response.status}`;
      // An older Kairos there does not know recovery codes: it answers as if no code had come.
      if (second.recovery_code && code === "totp_required") {
        return { ok: false, code: "totp_wrong", reason: `${hostName(origin)} takes only the code from your authenticator app.`, origin };
      }
      const reason = typeof body.detail === "string" ? body.detail : `${hostName(origin)} refused the sign-in (${response.status}).`;
      return { ok: false, code, reason, origin };
    }
    if (!TOKEN_SHAPE.test(body.token || "") || !DEVICE_ID_SHAPE.test(body.device_id || "") || body.device_kind !== "desktop") {
      return { ok: false, code: "answer", reason: "That address answered, but not as a Kairos that accepts sign-ins from other computers." };
    }
    const account = body.account || {};
    return { ok: true, origin, token: body.token, deviceId: body.device_id, identity: proof ? proof.identity : null,
      account: { username: typeof account.username === "string" ? account.username : username.trim(),
        color: COLOR_SHAPE.test(account.color || "") ? account.color : null }, server: body.server || null };
  }
  if (unproven) {
    return { ok: false, code: "identity", reason: `${hostName(unproven)} answered, but its Kairos could not prove which computer it is, so no password was sent. Update Kairos on that computer and try again.` };
  }
  if (certificate) {
    return { ok: false, code: "certificate", reason: `${hostName(certificate)} answered, but its certificate is not valid for that address. Type the name Settings, Remote access shows there, not its IP.` };
  }
  return { ok: false, code: "unreachable", reason: unreachable(candidates[0]) };
}

// Sign this computer out on the host: DELETE its own device with its own token. True when the token is gone there
// (removed now, or already unknown).
async function revokeOnHost(fetchImpl, origin, token, deviceId) {
  if (!token || !DEVICE_ID_SHAPE.test(deviceId || "")) return false;
  try {
    const response = await fetchImpl(`${origin}/api/phone/devices/${deviceId}`, {
      method: "DELETE", headers: { Authorization: `Bearer ${token}` }, redirect: "error" });
    return response.status === 204 || response.status === 401 || response.status === 404;
  } catch { return false; }
}

// Whether the host answers this account: "ok", "signed-out" (the device was removed there, the password changed, the
// account stopped allowing other desktops) or "unreachable" (asleep, offline, remote access off).
async function reach(fetchImpl, origin, token) {
  return (await sessionInfo(fetchImpl, origin, token)).state;
}

// reach, and the addresses the host announced in the same answer: { state, addresses } (addresses: the raw list, [] when
// there is none or the answer is not "ok"). Call only after the host proved its identity.
async function sessionInfo(fetchImpl, origin, token) {
  if (!token) return { state: "signed-out", addresses: [] };
  try {
    const response = await fetchImpl(`${origin}/api/phone/session`, { headers: { Authorization: `Bearer ${token}` }, redirect: "error" });
    if (response.status === 401) return { state: "signed-out", addresses: [] };
    if (!response.ok) return { state: "unreachable", addresses: [] };
    let body = null;
    try { body = await response.json(); } catch { /* an older Kairos, or not JSON: no list */ }
    return { state: "ok", addresses: body && Array.isArray(body.addresses) ? body.addresses.slice(0, 20) : [] };
  } catch { return { state: "unreachable", addresses: [] }; }
}

// -- the first launch -----------------------------------------------------------------------------------------------

// Whether this computer already has a Kairos: anything in its data folder but logs (desktop.log is written by every
// launch before anything else). A computer that has one always starts exactly as before, with no question.
function hasLocalData(fs, userData) {
  try { return fs.readdirSync(path.join(userData, "data")).some((name) => name !== "logs"); } catch { return false; }
}

// Whether the first launch asks "Set up Kairos on this computer" or "Sign in to another Kairos": only a computer with no
// Kairos data, no remote accounts and no earlier choice, in a packaged app (a development run asks only when
// KAIROS_FIRST_CHOICE=1, so every test launch of a fresh profile keeps starting its own backend as before).
function needsFirstChoice({ hasData, store, isPackaged, env }) {
  if (env.JARVIS_BACKEND_URL) return false;
  if (hasData || store.localOff || store.accounts.length) return false;
  return isPackaged ? env.KAIROS_FIRST_CHOICE !== "0" : env.KAIROS_FIRST_CHOICE === "1";
}

module.exports = {
  STORE_FILE, TOKEN_DIR, DEFAULT_REMOTE_PORT, MAX_REMOTE_ACCOUNTS, SIGN_IN_PATH,
  hostCandidates, checkedOrigin, hostName, readStore, writeStore, newAccountId, partitionFor,
  saveToken, loadToken, forgetToken, headerFilter, carriesToken, requestIsOwn, withToken, describeRequest,
  signIn, errorFields, revokeOnHost, reach, hasLocalData, needsFirstChoice,
  identify, verifyHost, rotateToken, needsRotation, IDENTITY_PATH, ROTATE_PATH, ROTATE_AFTER_MS,
  isKairosAddress, acceptAddresses, mergeAddresses, chooseAddress, sessionInfo, MAX_ADDRESSES, ANNOUNCED_KINDS, KAIROS_DOMAIN,
};
