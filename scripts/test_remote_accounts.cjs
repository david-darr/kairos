// Remote accounts (2026-12-10): the store, the token's keeping in the system keychain, the host's address, the header
// rule per account and per window, the sign-in's answers, and the first launch's question (electron/remote-accounts.js).
// Plus source checks on how main.js, remote-windows.js, the preloads and the shell page use them. Plain Node, no Electron:
//
//   node scripts/test_remote_accounts.cjs
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const accounts = require("../electron/remote-accounts.js");

const ROOT = path.resolve(__dirname, "..");
const tests = [];
const test = (name, fn) => tests.push({ name, fn });
const temp = () => fs.mkdtempSync(path.join(os.tmpdir(), "kairos-remote-accounts-test-"));
const TOKEN = "kph_" + "A".repeat(43);
const OTHER_TOKEN = "kph_" + "B".repeat(43);
const DEVICE = "d_0123456789abcdef01234567";
const ORIGIN = "https://pc.tail1234.ts.net:8422";
const TUNNEL = "https://david.kairos-agents.com";
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8");

// A stand-in for Electron's safeStorage: reversible, but never the plain token on disk.
const fakeSafe = ({ available = true, broken = false } = {}) => ({
  isEncryptionAvailable: () => available,
  encryptString: (text) => Buffer.from([...Buffer.from(text)].map((b) => b ^ 0x5a)),
  decryptString: (buf) => { if (broken) throw new Error("keychain locked"); return Buffer.from([...buf].map((b) => b ^ 0x5a)).toString(); },
});
const reply = (status, body) => ({ ok: status >= 200 && status < 300, status, json: async () => body });
const row = (id, extra = {}) => ({ id, origin: ORIGIN, host: "pc", username: "david", deviceId: DEVICE, color: "teal", addedAt: 1, ...extra });

test("an address is any https host: Tailscale, a tunnel name or an IP, never only ts.net", () => {
  assert.deepEqual(accounts.hostCandidates("pc.tail1234.ts.net"), [ORIGIN, "https://pc.tail1234.ts.net"]);
  assert.deepEqual(accounts.hostCandidates("david.kairos-agents.com"), ["https://david.kairos-agents.com:8422", TUNNEL]);
  assert.deepEqual(accounts.hostCandidates("https://david.kairos-agents.com"), [TUNNEL], "typed https:// means https's own port");
  assert.deepEqual(accounts.hostCandidates("https://david.kairos-agents.com/"), [TUNNEL]);
  assert.deepEqual(accounts.hostCandidates(" pc.tail1234.ts.net:8422 "), [ORIGIN]);
  assert.deepEqual(accounts.hostCandidates("https://pc.tail1234.ts.net:443"), ["https://pc.tail1234.ts.net"]);
  assert.deepEqual(accounts.hostCandidates("100.101.102.103"), ["https://100.101.102.103:8422", "https://100.101.102.103"]);
  assert.deepEqual(accounts.hostCandidates("studio.example.org:9000"), ["https://studio.example.org:9000"]);
  for (const bad of ["http://pc.tail1234.ts.net:8422", "ws://pc:8422", "https://user:pw@pc:8422", "https://pc:8422/api",
    "https://pc:8422/?x=1", "https://pc:8422/#a", "", "  ", "pc tail", null, 42, "javascript:alert(1)", "file:///etc/passwd", "x".repeat(301)]) {
    assert.deepEqual(accounts.hostCandidates(bad), [], `refused: ${bad}`);
  }
  assert.equal(accounts.checkedOrigin(ORIGIN), ORIGIN);
  assert.equal(accounts.checkedOrigin(TUNNEL), TUNNEL);
  assert.equal(accounts.checkedOrigin(`${ORIGIN}/x`), null);
  assert.equal(accounts.checkedOrigin("http://pc:8422"), null);
  assert.equal(accounts.hostName(ORIGIN), "pc");
  assert.equal(accounts.hostName(TUNNEL), "david");
  assert.equal(accounts.hostName("https://127.0.0.1:8422"), "127.0.0.1");
});

test("the store keeps clean rows only, never a token, and remembers the choice not to set up here", () => {
  const dir = temp();
  assert.deepEqual(accounts.readStore(fs, dir), { accounts: [], active: "local", localOff: false }, "no file: nothing yet");
  const saved = accounts.writeStore(fs, dir, { accounts: [{ ...row("r_0123456789ab"), token: TOKEN }, row("bad"),
    row("r_aaaaaaaaaaaa", { origin: "http://pc:8422" }), row("r_bbbbbbbbbbbb", { deviceId: "nope" })], active: "r_0123456789ab", localOff: true, token: TOKEN });
  const raw = fs.readFileSync(path.join(dir, accounts.STORE_FILE), "utf8");
  assert.ok(!raw.includes("kph_"), "the token is never written to the store");
  assert.equal(saved.accounts.length, 1, "damaged rows are dropped");
  assert.deepEqual(accounts.readStore(fs, dir), { accounts: [row("r_0123456789ab", { identity: null, tokenAt: 1, addresses: [ORIGIN] })], active: "r_0123456789ab", localOff: true });
  accounts.writeStore(fs, dir, { accounts: [], active: "r_0123456789ab" });
  assert.deepEqual(accounts.readStore(fs, dir), { accounts: [], active: "local", localOff: false }, "an active account that left falls back to this computer");
  fs.writeFileSync(path.join(dir, accounts.STORE_FILE), "{not json");
  assert.deepEqual(accounts.readStore(fs, dir), { accounts: [], active: "local", localOff: false }, "a damaged file reads as empty");
  const many = Array.from({ length: 12 }, (_, i) => row(`r_${String(i).padStart(12, "0")}`));
  assert.equal(accounts.writeStore(fs, dir, { accounts: many }).accounts.length, accounts.MAX_REMOTE_ACCOUNTS);
  assert.match(accounts.newAccountId(), /^r_[0-9a-f]{12}$/);
  assert.equal(accounts.partitionFor("r_0123456789ab"), "persist:kairos-remote-r_0123456789ab");
  assert.throws(() => accounts.partitionFor("../x"));
});

test("the token is kept by the system keychain, and a locked keychain is not a signed-out account", () => {
  const dir = temp();
  const io = { fs, safeStorage: fakeSafe(), userData: dir };
  assert.deepEqual(accounts.loadToken(io, "r_0123456789ab"), { missing: true });
  accounts.saveToken(io, "r_0123456789ab", TOKEN);
  const file = path.join(dir, accounts.TOKEN_DIR, "r_0123456789ab.bin");
  assert.ok(!fs.readFileSync(file).toString("latin1").includes("kph_"), "never the plain token on disk");
  assert.deepEqual(accounts.loadToken(io, "r_0123456789ab"), { token: TOKEN });
  assert.deepEqual(accounts.loadToken({ ...io, safeStorage: fakeSafe({ broken: true }) }, "r_0123456789ab"), { locked: true });
  assert.deepEqual(accounts.loadToken({ ...io, safeStorage: fakeSafe({ available: false }) }, "r_0123456789ab"), { locked: true });
  assert.throws(() => accounts.saveToken({ ...io, safeStorage: fakeSafe({ available: false }) }, "r_0123456789ab", TOKEN), /keychain/);
  assert.throws(() => accounts.saveToken(io, "r_0123456789ab", "not-a-token"), /token/);
  assert.throws(() => accounts.saveToken(io, "../../evil", TOKEN));
  accounts.forgetToken(io, "r_0123456789ab");
  assert.deepEqual(accounts.loadToken(io, "r_0123456789ab"), { missing: true });
});

// The real files, but one of them refused, as while a virus scanner or another process has it open: for `times` tries.
const refusing = (name, times) => ({ ...fs, readFileSync(file, ...more) {
  if (String(file).endsWith(name) && times-- > 0) throw Object.assign(new Error("in use"), { code: "EBUSY" });
  return fs.readFileSync(file, ...more);
} });

test("only a file that is not there is empty: a refused one is tried again, and never saved over", () => {
  const dir = temp(), id = "r_0123456789ab";
  const kept = accounts.writeStore(fs, dir, { accounts: [row(id)], active: id });
  assert.deepEqual(accounts.readStore(refusing(accounts.STORE_FILE, 2), dir), kept, "refused for a moment");
  assert.equal(accounts.readStore(refusing(accounts.STORE_FILE, Infinity), dir).unread, true, "it stays refused: said, never taken for empty");
  const io = { fs, safeStorage: fakeSafe(), userData: dir };
  accounts.saveToken(io, id, TOKEN);
  assert.deepEqual(accounts.loadToken({ ...io, fs: refusing(".bin", 2) }, id), { token: TOKEN });
  assert.deepEqual(accounts.loadToken({ ...io, fs: refusing(".bin", Infinity) }, id), { locked: true }, "a refused token is not a signed-out account");
  const since = Date.now();
  for (let i = 0; i < 20; i += 1) accounts.loadToken({ ...io, fs: refusing(".bin", Infinity) }, id);
  assert.ok(Date.now() - since < 400, "one that stays refused does not hold up every request");

  const { createRemoteWindows } = require("../electron/remote-windows.js");
  const ses = { webRequest: { onBeforeSendHeaders() {}, onCompleted() {} }, setPermissionRequestHandler() {}, setPermissionCheckHandler() {} };
  let refused = true;
  const some = { ...fs, readFileSync(file, ...more) { return (refused ? refusing(accounts.STORE_FILE, Infinity) : fs).readFileSync(file, ...more); } };
  const open = () => createRemoteWindows({ app: { getPath: () => dir, getVersion: () => "1" }, BrowserWindow: class {}, session: { fromPartition: () => ses },
    ipcMain: { handle() {}, on() {} }, shell: {}, fs: some, safeStorage: fakeSafe(), windowOptions: () => ({}), getMainWindow: () => null, startLocal() {}, isQuitting: () => false, onChange() {} });
  const remote = open();
  assert.deepEqual(remote.accounts(), []);
  remote.setLocalOn();
  assert.deepEqual(accounts.readStore(fs, dir), kept, "a save while it is refused leaves the file alone");
  refused = false;
  assert.equal(remote.accounts()[0].id, id, "and it is back as soon as it can be read");
  remote.setLocalOn();
  assert.deepEqual(accounts.readStore(fs, dir), kept);
});

test("the header rule's patterns name the host's https origin and its wss twin only", () => {
  assert.deepEqual(accounts.headerFilter(ORIGIN), { urls: ["https://pc.tail1234.ts.net:8422/*", "wss://pc.tail1234.ts.net:8422/*"] });
  assert.deepEqual(accounts.headerFilter(TUNNEL), { urls: ["https://david.kairos-agents.com/*", "wss://david.kairos-agents.com/*"] });
  assert.equal(accounts.carriesToken(ORIGIN, `${ORIGIN}/api/chat`), true);
  assert.equal(accounts.carriesToken(ORIGIN, "wss://pc.tail1234.ts.net:8422/ws"), true);
  for (const url of ["https://pc.tail1234.ts.net/api", "https://pc.tail1234.ts.net:8423/api", "http://pc.tail1234.ts.net:8422/api",
    "ws://pc.tail1234.ts.net:8422/ws", "https://evil.example/api", "https://x@pc.tail1234.ts.net:8422/api", "nonsense"]) {
    assert.equal(accounts.carriesToken(ORIGIN, url), false, url);
  }
});

test("the token goes only on the account's own window's requests, from frames on its host", () => {
  const own = new Set([7]);
  const page = { webContentsId: 7, frameUrl: `${ORIGIN}/`, topUrl: `${ORIGIN}/` };
  assert.equal(accounts.requestIsOwn(ORIGIN, own, { ...page, resourceType: "mainFrame", frameUrl: null, topUrl: null }), true, "the window loading its host");
  assert.equal(accounts.requestIsOwn(ORIGIN, own, { ...page, resourceType: "xhr" }), true, "the host's page calling its API");
  assert.equal(accounts.requestIsOwn(ORIGIN, own, { ...page, resourceType: "webSocket" }), true);
  assert.equal(accounts.requestIsOwn(ORIGIN, new Set([8]), { ...page, resourceType: "xhr" }), false, "another window, even in this partition");
  assert.equal(accounts.requestIsOwn(ORIGIN, new Set(), { ...page, resourceType: "xhr" }), false, "no window open: nothing is its own");
  assert.equal(accounts.requestIsOwn(ORIGIN, own, { ...page, resourceType: "xhr", frameUrl: "https://evil.example/" }), false, "a frame of another site");
  assert.equal(accounts.requestIsOwn(ORIGIN, own, { ...page, resourceType: "subFrame", frameUrl: "https://evil.example/" }), false);
  assert.equal(accounts.requestIsOwn(ORIGIN, own, { ...page, resourceType: "xhr", topUrl: "https://evil.example/" }), false, "the host framed by another site");
  assert.equal(accounts.requestIsOwn(ORIGIN, own, { ...page, resourceType: "xhr", frameUrl: null, topUrl: null }), false, "a frame that has gone");
  assert.equal(accounts.requestIsOwn(ORIGIN, own, { resourceType: "other", webContentsId: undefined, referrer: `${ORIGIN}/static/sw.js` }), true, "the host's own service worker");
  assert.equal(accounts.requestIsOwn(ORIGIN, own, { resourceType: "other", webContentsId: undefined, referrer: "" }), false, "a worker with its referrer hidden");
  assert.equal(accounts.requestIsOwn(ORIGIN, own, { resourceType: "other", webContentsId: null, referrer: "https://evil.example/sw.js" }), false);
  const details = { url: `${ORIGIN}/api/x`, requestHeaders: { Accept: "*/*", authorization: "Bearer stolen", AUTHORIZATION: "x" } };
  assert.deepEqual(accounts.withToken(ORIGIN, TOKEN, details, true), { Accept: "*/*", Authorization: `Bearer ${TOKEN}` }, "a page's own Authorization is replaced");
  assert.deepEqual(accounts.withToken(ORIGIN, TOKEN, details, false), { Accept: "*/*" }, "not its own: no token, and the page's dropped too");
  assert.deepEqual(accounts.withToken(ORIGIN, null, details, true), { Accept: "*/*" }, "no token kept (locked keychain): none sent");
  assert.deepEqual(accounts.withToken(ORIGIN, TOKEN, { ...details, url: "https://evil.example/" }, true), { Accept: "*/*" });
});

test("each account's partition and rule is its own: one account's token never reaches another's host", () => {
  const a = { origin: ORIGIN, token: TOKEN, ids: new Set([3]) };
  const b = { origin: TUNNEL, token: OTHER_TOKEN, ids: new Set([4]) };
  const send = (acct, request) => {
    const own = accounts.requestIsOwn(acct.origin, acct.ids, accounts.describeRequest(request));
    return accounts.withToken(acct.origin, acct.token, request, own).Authorization || null;
  };
  const frame = (url) => ({ url, top: { url } });
  assert.equal(send(a, { url: `${ORIGIN}/api/x`, resourceType: "xhr", webContentsId: 3, frame: frame(`${ORIGIN}/`), requestHeaders: {} }), `Bearer ${TOKEN}`);
  assert.equal(send(b, { url: `${TUNNEL}/api/x`, resourceType: "xhr", webContentsId: 4, frame: frame(`${TUNNEL}/`), requestHeaders: {} }), `Bearer ${OTHER_TOKEN}`);
  assert.equal(send(a, { url: `${TUNNEL}/api/x`, resourceType: "xhr", webContentsId: 3, frame: frame(`${ORIGIN}/`), requestHeaders: {} }), null, "A's page calling B's host");
  assert.equal(send(b, { url: `${TUNNEL}/api/x`, resourceType: "xhr", webContentsId: 3, frame: frame(`${ORIGIN}/`), requestHeaders: {} }), null, "A's window is not B's");
  const gone = { url: `${ORIGIN}/api/x`, resourceType: "xhr", webContentsId: 3, requestHeaders: {}, get frame() { throw new Error("gone"); } };
  assert.equal(send(a, gone), null, "a frame that went away mid-request gets nothing");
});

test("signing in: the first address that answers, every refusal said plainly, and only a desktop token accepted", async () => {
  const calls = [];
  const good = { token: TOKEN, device_id: DEVICE, device_kind: "desktop", account: { username: "david", color: "teal" }, server: { name: "pc" } };
  const fetchWith = (answers) => async (url, options) => {
    calls.push({ url, body: JSON.parse(options.body), redirect: options.redirect });
    const answer = answers.shift();
    if (answer instanceof Error) throw answer;
    return answer;
  };
  const form = { username: " david ", password: "pw", totpCode: "123 456", deviceName: "Studio Mac", appVersion: "2.3.0" };
  let result = await accounts.signIn(fetchWith([new Error("refused"), reply(200, good)]), accounts.hostCandidates("pc.tail1234.ts.net"), form);
  assert.equal(result.ok, true);
  assert.equal(result.origin, "https://pc.tail1234.ts.net", "the second candidate answered");
  assert.deepEqual(result.account, { username: "david", color: "teal" });
  assert.equal(calls[0].url, `${ORIGIN}${accounts.SIGN_IN_PATH}`);
  assert.equal(calls[0].redirect, "error", "a redirect is never followed with a password");
  assert.deepEqual(calls[1].body, { username: "david", password: "pw", totp_code: "123456", device_name: "Studio Mac", device_model: "Kairos desktop", app_version: "2.3.0" });
  // A recovery code typed in the code's place goes as one; an older Kairos there, which knows none, is said plainly.
  calls.length = 0;
  result = await accounts.signIn(fetchWith([reply(200, good)]), [ORIGIN], { ...form, totpCode: " abcd-2345 " });
  assert.equal(result.ok, true);
  assert.deepEqual([calls[0].body.totp_code, calls[0].body.recovery_code], [null, "abcd-2345"]);
  result = await accounts.signIn(fetchWith([reply(401, { code: "totp_required", detail: "Enter the two-step code." })]), [ORIGIN], { ...form, totpCode: "ABCD-2345" });
  assert.deepEqual([result.code, /takes only the code from your authenticator app/.test(result.reason)], ["totp_wrong", true]);
  calls.length = 0;
  result = await accounts.signIn(fetchWith([reply(404, {}), reply(200, good)]), [ORIGIN, TUNNEL], form);
  assert.equal(result.origin, TUNNEL, "a 404 is not a Kairos with remote accounts: try the next");
  for (const [status, body, code] of [[401, { code: "totp_required", detail: "Enter the two-step code." }, "totp_required"],
    [401, { code: "wrong", detail: "Wrong username or password." }, "wrong"], [403, { code: "not_allowed", detail: "Not allowed." }, "not_allowed"],
    [429, { code: "locked", detail: "Too many tries." }, "locked"], [500, "oops", "http_500"]]) {
    result = await accounts.signIn(fetchWith([reply(status, body)]), [ORIGIN, TUNNEL], form);
    assert.equal(result.ok, false);
    assert.equal(result.code, code);
    assert.ok(result.reason.length > 5, result.reason);
  }
  for (const bad of [{ ...good, device_kind: "mac" }, { ...good, device_kind: "phone" }, { ...good, token: "kph_short" }, { ...good, device_id: "x" }]) {
    result = await accounts.signIn(fetchWith([reply(200, bad)]), [ORIGIN], form);
    assert.equal(result.code, "answer", "only a desktop token of the right shape is kept");
  }
  result = await accounts.signIn(fetchWith([new Error("a"), new Error("b")]), [ORIGIN, TUNNEL], form);
  assert.equal(result.code, "unreachable");
  assert.match(result.reason, /Can't reach pc/);
  result = await accounts.signIn(fetchWith([new Error("net::ERR_CERT_COMMON_NAME_INVALID"), new Error("refused")]), [ORIGIN, TUNNEL], form);
  assert.equal(result.code, "certificate", "a certificate this computer does not trust is said as such, not as unreachable");
  assert.equal((await accounts.signIn(fetchWith([]), [], form)).code, "address");
  assert.equal((await accounts.signIn(fetchWith([]), [ORIGIN], { ...form, password: "" })).code, "missing");
});

test("signing out deletes this device on the host with its own token; reach tells signed out from unreachable", async () => {
  let seen = null;
  const ok = await accounts.revokeOnHost(async (url, options) => { seen = { url, options }; return reply(204); }, ORIGIN, TOKEN, DEVICE);
  assert.equal(ok, true);
  assert.equal(seen.url, `${ORIGIN}/api/phone/devices/${DEVICE}`);
  assert.equal(seen.options.method, "DELETE");
  assert.equal(seen.options.headers.Authorization, `Bearer ${TOKEN}`);
  assert.equal(await accounts.revokeOnHost(async () => reply(401), ORIGIN, TOKEN, DEVICE), true, "already gone there");
  assert.equal(await accounts.revokeOnHost(async () => { throw new Error("offline"); }, ORIGIN, TOKEN, DEVICE), false);
  assert.equal(await accounts.revokeOnHost(async () => reply(204), ORIGIN, TOKEN, "../x"), false);
  assert.equal(await accounts.reach(async () => reply(200, {}), ORIGIN, TOKEN), "ok");
  assert.equal(await accounts.reach(async () => reply(401, {}), ORIGIN, TOKEN), "signed-out");
  assert.equal(await accounts.reach(async () => reply(502, {}), ORIGIN, TOKEN), "unreachable");
  assert.equal(await accounts.reach(async () => { throw new Error("x"); }, ORIGIN, TOKEN), "unreachable");
  assert.equal(await accounts.reach(async () => reply(200, {}), ORIGIN, null), "signed-out");
});

test("the first launch asks only a computer with no Kairos at all, and never a host", () => {
  const dir = temp();
  assert.equal(accounts.hasLocalData(fs, dir), false, "no data folder");
  fs.mkdirSync(path.join(dir, "data", "logs"), { recursive: true });
  assert.equal(accounts.hasLocalData(fs, dir), false, "only the launch's own log");
  fs.writeFileSync(path.join(dir, "data", "auth.json"), "{}");
  assert.equal(accounts.hasLocalData(fs, dir), true, "any Kairos data: no question, ever");
  const empty = { accounts: [], localOff: false };
  const ask = (over) => accounts.needsFirstChoice({ hasData: false, store: empty, isPackaged: true, env: {}, ...over });
  assert.equal(ask({}), true, "a packaged app on a new computer");
  assert.equal(ask({ hasData: true }), false, "a computer that already hosts (also at login, in the background)");
  assert.equal(ask({ store: { accounts: [row("r_0123456789ab")], localOff: false } }), false);
  assert.equal(ask({ store: { accounts: [], localOff: true } }), false, "chose to sign in only, earlier");
  assert.equal(ask({ env: { JARVIS_BACKEND_URL: "http://127.0.0.1:8000" } }), false);
  assert.equal(ask({ env: { KAIROS_FIRST_CHOICE: "0" } }), false, "packaged checks opt out");
  assert.equal(ask({ isPackaged: false }), false, "a development run starts its backend as before");
  assert.equal(ask({ isPackaged: false, env: { KAIROS_FIRST_CHOICE: "1" } }), true);
});

test("main.js, the windows and the preloads use it the way the design says", () => {
  const main = read("electron/main.js");
  const windows = read("electron/remote-windows.js");
  assert.match(main, /remoteAccounts\.needsFirstChoice\(\{ hasData: remoteAccounts\.hasLocalData\(fs, app\.getPath\("userData"\)\)/);
  assert.match(main, /if \(choice === "remote"\) \{[^}]*win\.destroy\(\);\s*return;/, "signing in only starts no backend here");
  const firstChoice = main.indexOf("remote.askFirstChoice(win)");
  assert.ok(firstChoice > 0 && firstChoice < main.indexOf("startBackend(await prepareBackendEnv())"), "asked before any backend starts");
  assert.match(main, /testCert = !app\.isPackaged && process\.env\.KAIROS_REMOTE_TEST_CERT/, "the test certificate is never trusted in a packaged app");
  assert.match(main, /request\.hostname === "127\.0\.0\.1" && request\.certificate\.fingerprint === testCert \? 0 : -3/);
  assert.match(windows, /sandbox: true, session: ses,\s+preload: path\.join\(__dirname, "preload-remote\.js"\), webviewTag: false/);
  assert.match(windows, /ses\.webRequest\.onBeforeSendHeaders\(accounts\.headerFilter\(saved\)/, "the rule covers every saved address");
  assert.match(windows, /accounts\.requestIsOwn\(originNow\(acct\), ownIds, accounts\.describeRequest\(details\)\)/);
  assert.match(windows, /will-redirect/);
  assert.match(windows, /return \{ action: "deny" \}/);
  assert.ok(!/token/i.test(windows.match(/const publicAccount = [^\n]+/)[0]), "what pages see of an account has no token");
  assert.ok(!/remote:info[\s\S]{0,400}token/.test(windows), "the remote bridge's info has no token");
  // A host's page is trusted with its own account only: no sign-in, no set-up here, no other account.
  assert.match(windows, /const trusted = \(event, who\) => who === "local" \|\| \(who && isShellPage\(event\.senderFrame\.url\)\);/);
  assert.match(windows, /if \(!trusted\(event, who\) && id !== "local" && id !== who\) return \{ ok: false/);
  assert.match(windows, /"accounts:sign-in", \(event, form\) => \{\s+const who = caller\(event\);\s+if \(!trusted\(event, who\)\) return/);
  assert.match(windows, /\(!trusted\(event, who\) && id !== who\)\) return \{ ok: false \};\s+return signOut\(id\);/);
  assert.match(windows, /accounts: own \? \[\{ id: own\.id, host: own\.host, username: own\.username, color: own\.color \}\] : \[\]/);
  // The main process's own calls to hosts go through the session with no header rule, so their Authorization stays.
  assert.ok(!/partitionFetch/.test(windows));
  assert.match(windows, /accounts\.reach\(signInFetch, acct\.origin/);
  assert.match(windows, /accounts\.revokeOnHost\(signInFetch, acct\.origin, kept\.token/);
  const remotePreload = read("electron/preload-remote.js");
  const hostBridge = remotePreload.slice(remotePreload.indexOf('exposeInMainWorld("jarvis"'), remotePreload.indexOf('if (typeof location'));
  assert.ok(!/signIn|setupLocal|accounts:sign-in|accounts:setup-local/.test(hostBridge), "the host's page cannot sign in elsewhere or set up here");
  assert.ok(!/openGoogleSignIn|"browse:|sideBrowser|showOpenDialog|"folders?:/.test(remotePreload), "a remote page gets none of the desktop bridge");
  assert.match(remotePreload, /mode: "remote"/);
  const preload = read("electron/preload.js");
  assert.match(preload, /appBridge\.mode = "host"/);
});

test("a sign-in error names the fields it is about, so editing one clears it (and nothing else does)", async () => {
  assert.deepEqual(accounts.errorFields("address"), ["address"]);
  for (const code of ["unreachable", "answer", "certificate", "no_accounts"]) assert.deepEqual(accounts.errorFields(code), ["address"], code);
  assert.deepEqual(accounts.errorFields("wrong"), ["username", "password"]);
  assert.deepEqual(accounts.errorFields("missing"), ["username", "password"]);
  assert.deepEqual(accounts.errorFields("totp_wrong"), ["code"]);
  for (const code of ["locked", "not_allowed", "admin_needs_two_step", "refused", "full", "keychain", "http_500", "nonsense"]) {
    assert.deepEqual(accounts.errorFields(code), [], `${code} is about no field: it stays until the next try`);
  }
  accounts.errorFields("address").push("username");
  assert.deepEqual(accounts.errorFields("address"), ["address"], "a copy each time");
  const result = await accounts.signIn(async () => { throw new Error("never asked"); }, [], { username: "d", password: "p" });
  assert.deepEqual(accounts.errorFields(result.code), ["address"], "no address at all is an address error");
  const windows = read("electron/remote-windows.js");
  assert.match(windows, /fields: accounts\.errorFields\(result\.code\)/, "the window passes the fields to the shell page");
  const page = read("electron/shell-accounts.html");
  assert.match(page, /addEventListener\("input", \(\) => \{ if \(errorFields\.includes\(input\.name\)\) say\(""\); \}\)/,
    "the shell page clears the message when one of its fields is edited");
  assert.equal((page.slice(page.indexOf("function signIn("), page.indexOf("async function signedIn(")).match(/error\.textContent = /g) || []).length, 1,
    "the sign-in sheet sets its message only through say(), which remembers the fields");
});

test("the shell page is a local file in the package and builds every word as text", () => {
  const pkg = JSON.parse(read("electron/package.json"));
  assert.ok(pkg.build.files.includes("shell-accounts.html"));
  const page = read("electron/shell-accounts.html");
  assert.match(page, /Content-Security-Policy" content="default-src 'none'/);
  assert.ok(!/connect-src/.test(page), "the page itself reaches no network");
  assert.equal((page.match(/innerHTML/g) || []).length, 1, "innerHTML only for the page's own fixed icons");
  assert.ok(!/ts\.net/.test(page), "no address is assumed");
  for (const screen of ['"choose"', '"sign-in"', '"unreachable"', '"signed-out"', '"keychain"', '"identity"']) assert.ok(page.includes(screen), screen);
});

test("one isOnHost() answers for every view, and a remote account is not the host", async () => {
  for (const file of ["chatWorkspacePane.js", "googleCalendar.js", "googleWorkspace.js"]) {
    const text = read(`static/js/${file}`);
    assert.match(text, /import \{ isOnHost(?:, \w+)* \} from '\.\/hostCheck\.js';/, file);
    assert.ok(!text.includes("['127.0.0.1', 'localhost', '::1']"), `${file} no longer decides on its own`);
  }
  for (const file of ["connectorsClaude.js", "kipAccess.js", "views/forgeShell.js", "views/settings.js", "settingsSignIns.js", "app.js"]) {
    assert.match(read(`static/js/${file}`), /desktopOnlyHere/, `${file} asks hostCheck.js`);
  }
  const url = require("node:url").pathToFileURL(path.join(ROOT, "static", "js", "hostCheck.js")).href;
  const check = await import(url);
  const as = (jarvis, hostname, override) => { global.window = { jarvis, location: { hostname }, __kairosOnHost: override }; return check.isOnHost(); };
  assert.equal(as({ openGoogleSignIn() {}, mode: "host" }, "127.0.0.1"), true, "the host's own window");
  assert.equal(as(undefined, "localhost"), true, "a browser on the host");
  assert.equal(as(undefined, "pc.tail1234.ts.net"), false, "a phone or browser over remote access");
  assert.equal(as({ mode: "remote", hostName: "pc" }, "david.kairos-agents.com"), false, "a remote account's window");
  assert.equal(as({ mode: "remote" }, "127.0.0.1"), false, "remote wins even on a loopback host");
  assert.equal(as({ openGoogleSignIn() {} }, "127.0.0.1", false), false, "the checks can play a far device");
  global.window = { jarvis: { mode: "remote", hostName: "pc" }, location: { hostname: "x" } };
  assert.equal(check.desktopOnlyHere(), true);
  assert.equal(check.hostName(), "pc");
  global.window = { jarvis: { mode: "host" }, location: { hostname: "127.0.0.1" } };
  assert.equal(check.desktopOnlyHere(), false);
  assert.equal(check.hostName(), "your computer");
  delete global.window;
});

test("a request refused for being away from the Kairos computer is known by the server's own sentences", async () => {
  const check = await import(require("node:url").pathToFileURL(path.join(ROOT, "static", "js", "hostCheck.js")).href);
  const server = read("core/route_access.py") + read("core/phone_devices.py");
  const said = [...server.matchAll(/^DESKTOP_ONLY_MESSAGE\w* = "([^"]+)"/gm)].map(found => found[1]);
  assert.equal(said.length, 3);
  assert.deepEqual([...check.AWAY_ANSWERS].sort(), said.sort());
  for (const text of said) assert.equal(check.refusedAway(new Error(`403: ${text}`)), true);
  assert.equal(check.refusedAway(new Error("403: Only admins can preview a running app.")), false);
  assert.equal(check.refusedAway(null), false);
});


// -- H7: the host's stable identity, and the token's rotation (security review 2026-12-11) ----------------------------

const crypto = require("node:crypto");
// A Kairos install's identity, as core/remote_address.py makes it: an Ed25519 key, its SHA-256 fingerprint, and a signature
// over "kairos-identity-v1:" + the caller's nonce.
const makeInstall = () => {
  const { publicKey, privateKey } = crypto.generateKeyPairSync("ed25519");
  const raw = publicKey.export({ format: "der", type: "spki" }).subarray(-32);
  const install = crypto.createHash("sha256").update(raw).digest("hex");
  const answer = (nonce, over = {}) => ({ install, public_key: raw.toString("base64url"),
    signature: crypto.sign(null, Buffer.from(`kairos-identity-v1:${nonce}`), privateKey).toString("base64url"), ...over });
  return { install, answer };
};
// A host serving the identity route (and nothing else unless `more` answers).
const hostOf = (install, more = async () => reply(404, {}), { log } = {}) => async (url, options = {}) => {
  if (log) log.push({ url, options });
  const u = new URL(url);
  if (u.pathname === accounts.IDENTITY_PATH) return reply(200, install.answer(u.searchParams.get("nonce")));
  return more(url, options);
};

test("a host proves its identity by signing a fresh nonce, and anything less is refused", async () => {
  const a = makeInstall(), b = makeInstall();
  const seen = [];
  const proof = await accounts.identify(hostOf(a, undefined, { log: seen }), ORIGIN);
  assert.deepEqual(proof, { ok: true, identity: a.install });
  assert.equal(seen.length, 1);
  assert.match(seen[0].url, /^https:\/\/pc\.tail1234\.ts\.net:8422\/api\/phone\/identity\?nonce=[A-Za-z0-9_-]{16,64}$/);
  assert.equal(seen[0].options.redirect, "error");
  assert.ok(!seen[0].options.headers.Authorization, "no credential goes with the question");
  await accounts.identify(hostOf(a, undefined, { log: seen }), ORIGIN);
  assert.notEqual(new URL(seen[0].url).searchParams.get("nonce"), new URL(seen[1].url).searchParams.get("nonce"), "a new nonce each time");
  // a signature for some other nonce (a replayed answer), another install's key under this one's fingerprint, junk
  const stale = a.answer("n".repeat(24));
  assert.equal((await accounts.identify(async () => reply(200, stale), ORIGIN)).code, "unproven", "a replay");
  const mixed = async (url) => { const n = new URL(url).searchParams.get("nonce"); return reply(200, { ...b.answer(n), install: a.install }); };
  assert.equal((await accounts.identify(mixed, ORIGIN)).code, "unproven", "the key must hash to the fingerprint");
  const forged = async (url) => { const n = new URL(url).searchParams.get("nonce"); return reply(200, { ...a.answer(n), signature: b.answer(n).signature }); };
  assert.equal((await accounts.identify(forged, ORIGIN)).code, "unproven", "a signature by another key");
  for (const body of [{}, { install: "x" }, null, "text", { install: a.install, public_key: "AAAA", signature: "AAAA" }]) {
    assert.equal((await accounts.identify(async () => reply(200, body), ORIGIN)).code, "unproven");
  }
  assert.equal((await accounts.identify(async () => reply(404, {}), ORIGIN)).code, "unproven", "an older Kairos, or another program");
  assert.equal((await accounts.identify(async () => reply(200, {}), ORIGIN, { nonce: "z".repeat(20) })).code, "unproven");
  for (const status of [500, 502, 530, 429]) assert.equal((await accounts.identify(async () => reply(status, {}), ORIGIN)).code, "unreachable", `${status}`);
  assert.equal((await accounts.identify(async () => { throw new Error("offline"); }, ORIGIN)).code, "unreachable");
  const cert = await accounts.identify(async () => { throw new Error("net::ERR_CERT_COMMON_NAME_INVALID"); }, ORIGIN);
  assert.equal(cert.certificate, true);
});

test("an account is checked against the identity it was paired with before anything goes to its address", async () => {
  const mine = makeInstall(), other = makeInstall();
  assert.deepEqual(await accounts.verifyHost(hostOf(mine), ORIGIN, mine.install), { state: "ok", identity: mine.install });
  assert.equal((await accounts.verifyHost(hostOf(other), ORIGIN, mine.install)).state, "changed", "the address now belongs to another install");
  assert.equal((await accounts.verifyHost(async () => reply(404, {}), ORIGIN, mine.install)).state, "changed", "an answer with no proof");
  assert.equal((await accounts.verifyHost(async () => reply(200, "<html>hotel wifi</html>"), ORIGIN, mine.install)).state, "changed");
  assert.equal((await accounts.verifyHost(async () => { throw new Error("offline"); }, ORIGIN, mine.install)).state, "unreachable", "says nothing about who it is");
  assert.equal((await accounts.verifyHost(async () => reply(530, {}), ORIGIN, mine.install)).state, "unreachable", "a tunnel that is down");
  assert.equal((await accounts.verifyHost(hostOf(mine), ORIGIN, null)).state, "unbound", "an account saved before the check: pair again");
  assert.equal((await accounts.verifyHost(hostOf(mine), ORIGIN, undefined)).state, "unbound");
});

test("signing in asks who the host is first, sends no password to one that cannot prove it, and binds the account to the proof", async () => {
  const mine = makeInstall();
  const good = { token: TOKEN, device_id: DEVICE, device_kind: "desktop", account: { username: "david", color: "teal" }, server: { name: "pc" } };
  const form = { username: "david", password: "pw", totpCode: null, deviceName: "Mac", appVersion: "1" };
  const log = [];
  const host = hostOf(mine, async () => reply(200, good), { log });
  const identify = (origin) => accounts.identify(host, origin);
  let result = await accounts.signIn(host, [ORIGIN], form, { identify });
  assert.equal(result.ok, true);
  assert.equal(result.identity, mine.install, "the account is bound to the fingerprint the host proved");
  assert.deepEqual(log.map((c) => new URL(c.url).pathname), [accounts.IDENTITY_PATH, accounts.SIGN_IN_PATH], "who first, then the password");
  // an address that answers but cannot prove who it is never gets the password
  const sent = [];
  const impostor = async (url, options) => { sent.push(url); return reply(404, {}); };
  result = await accounts.signIn(impostor, [ORIGIN, TUNNEL], form, { identify: (o) => accounts.identify(impostor, o) });
  assert.equal(result.code, "identity");
  assert.match(result.reason, /no password was sent/);
  assert.ok(sent.every((u) => new URL(u).pathname === accounts.IDENTITY_PATH), "only the identity question went anywhere");
  assert.deepEqual(accounts.errorFields("identity"), ["address"]);
  // an unreachable first candidate is skipped like before; a certificate problem is still named as such
  const down = [];
  const second = async (url, options) => {
    if (url.startsWith(ORIGIN)) throw new Error("refused");
    return hostOf(mine, async () => reply(200, good))(url, options);
  };
  result = await accounts.signIn(second, [ORIGIN, TUNNEL], form, { identify: (o) => accounts.identify(second, o) });
  assert.equal(result.origin, TUNNEL);
  const badCert = async () => { throw new Error("net::ERR_CERT_AUTHORITY_INVALID"); };
  result = await accounts.signIn(badCert, [ORIGIN], form, { identify: (o) => accounts.identify(badCert, o) });
  assert.equal(result.code, "certificate");
  // without `identify` (the old callers) nothing changes
  result = await accounts.signIn(async () => reply(200, good), [ORIGIN], form);
  assert.equal(result.ok, true);
  assert.equal(result.identity, null);
});

test("the store keeps the identity and the token's age, and nothing else secret", () => {
  const dir = temp();
  const id = "a".repeat(64);
  const saved = accounts.writeStore(fs, dir, { accounts: [row("r_0123456789ab", { identity: id, tokenAt: 5, addedAt: 1 }),
    row("r_aaaaaaaaaaaa", { identity: "not-a-fingerprint" }), row("r_bbbbbbbbbbbb", { identity: undefined, addedAt: 7 })], active: "local" });
  assert.equal(saved.accounts[0].identity, id);
  assert.equal(saved.accounts[0].tokenAt, 5);
  assert.equal(saved.accounts[1].identity, null, "a damaged fingerprint is dropped, so the account asks to pair again");
  assert.equal(saved.accounts[2].identity, null, "an account saved before the check has none");
  assert.equal(saved.accounts[2].tokenAt, 7, "its token's age falls back to when it was added");
  assert.deepEqual(accounts.readStore(fs, dir).accounts, saved.accounts);
  assert.ok(!fs.readFileSync(path.join(dir, accounts.STORE_FILE), "utf8").includes("kph_"));
});

test("a month-old token is swapped for a new one, only through a verified host, and a failure keeps the old one", async () => {
  const month = accounts.ROTATE_AFTER_MS;
  assert.equal(month, 30 * 24 * 3600 * 1000);
  assert.equal(accounts.needsRotation({ tokenAt: 1000 }, 1000 + month - 1), false);
  assert.equal(accounts.needsRotation({ tokenAt: 1000 }, 1000 + month), true);
  assert.equal(accounts.needsRotation({ tokenAt: 0, addedAt: 1000 }, 1000 + month), true);
  assert.equal(accounts.needsRotation(null, 5), false);
  let seen = null;
  const made = await accounts.rotateToken(async (url, options) => { seen = { url, options }; return reply(200, { token: OTHER_TOKEN, device_id: DEVICE }); }, ORIGIN, TOKEN, DEVICE);
  assert.deepEqual(made, { ok: true, token: OTHER_TOKEN });
  assert.equal(seen.url, `${ORIGIN}${accounts.ROTATE_PATH}`);
  assert.equal(seen.options.method, "POST");
  assert.equal(seen.options.headers.Authorization, `Bearer ${TOKEN}`);
  assert.equal(seen.options.redirect, "error");
  for (const answer of [reply(401, {}), reply(200, { token: "kph_short", device_id: DEVICE }), reply(200, { token: OTHER_TOKEN, device_id: "d_" + "1".repeat(24) }), reply(200, {})]) {
    assert.equal((await accounts.rotateToken(async () => answer, ORIGIN, TOKEN, DEVICE)).ok, false);
  }
  assert.equal((await accounts.rotateToken(async () => { throw new Error("offline"); }, ORIGIN, TOKEN, DEVICE)).ok, false);
  assert.equal((await accounts.rotateToken(async () => reply(200, {}), ORIGIN, null, DEVICE)).ok, false, "no token: nothing is asked");
});

test("the windows verify the host before any credential, and ask to pair again in the app's own screen", () => {
  const windows = read("electron/remote-windows.js");
  const page = read("electron/shell-accounts.html");
  const rule = windows.slice(windows.indexOf("ses.webRequest.onBeforeSendHeaders"), windows.indexOf("// The host answering 401"));
  assert.match(rule, /const state = await verifyAccount\(current\);\s+if \(state === "ok"\) token = tokenOf\(acct\.id\)\.token;/, "the page's requests carry the token only for a verified host");
  const load = windows.slice(windows.indexOf("async function load(entry)"), windows.indexOf("function scheduleCheck"));
  assert.ok(load.indexOf("pickAddress(acct)") > 0 && load.indexOf("pickAddress(acct)") < load.indexOf("accounts.sessionInfo(signInFetch"), "an address is verified before the session check sends the token");
  assert.match(load, /screen: "identity", identityState: who/);
  const check = windows.slice(windows.indexOf("function scheduleCheck"), windows.indexOf("// Puts `target`"));
  assert.ok(check.indexOf("verifyAccount") > 0 && check.indexOf("verifyAccount") < check.indexOf("accounts.reach(signInFetch"), "the later signed-out check verifies first too");
  assert.match(windows, /verifyAccount\(acct, \{ force: true \}\) === "ok"\s+\? await accounts\.revokeOnHost\(signInFetch, acct\.origin, kept\.token/, "signing out tells only a verified host");
  assert.match(windows, /pickAddress\(same\) === "ok"\) await accounts\.revokeOnHost\(signInFetch, \(account\(same\.id\) \|\| same\)\.origin, old/, "pairing again tells only a verified host to drop the old device");
  assert.match(windows, /\{ identify: \(origin\) => accounts\.identify\(signInFetch, origin\) \}/, "the password is sent only after the host proved who it is");
  assert.match(windows, /identity: result\.identity, tokenAt: Date\.now\(\)/, "the proven identity is what the account is saved with");
  assert.match(windows, /await maybeRotate\(account\(acct\.id\) \|\| now, kept\.token\);/);
  assert.ok(!/showMessageBox|showErrorBox|dialog\.show/.test(windows), "no native dialog anywhere in the remote windows");
  assert.ok(!/identity|fingerprint/i.test(windows.match(/const publicAccount = [^\n]+/)[0]), "pages are never shown the identity");
  assert.match(page, /state\.screen === "identity"/);
  assert.match(page, /accountScreen\("identity"/);
  assert.match(page, /nothing was sent to it, not even your sign-in/);
});

test("verification is remembered for ten minutes and a refusal is retried soon, so a restarting host recovers", async () => {
  // Drives remote-windows.js itself with fakes: the real verifyAccount, through the header rule.
  const { createRemoteWindows } = require("../electron/remote-windows.js");
  const mine = makeInstall(), other = makeInstall();
  let installServing = mine;
  const identityCalls = [];
  const rules = {};
  const ses = { webRequest: { onBeforeSendHeaders: (_f, fn) => { rules.send = fn; }, onCompleted() {} }, setPermissionRequestHandler() {}, setPermissionCheckHandler() {},
    fetch: async (url, options) => { identityCalls.push(url); return hostOf(installServing)(url, options); }, clearStorageData: async () => {}, clearCache: async () => {} };
  const dir = temp();
  const id = "r_0123456789ab";
  const io = { fs, safeStorage: fakeSafe(), userData: dir };
  accounts.writeStore(fs, dir, { accounts: [row(id, { identity: mine.install, tokenAt: Date.now() })], active: id });
  accounts.saveToken(io, id, TOKEN);
  const windowsMade = [];
  class FakeWindow {
    constructor() { this.webContents = { id: 7, setWindowOpenHandler() {}, on() {}, loadURL() {}, getURL: () => "", mainFrame: {} }; windowsMade.push(this); }
    isDestroyed() { return false; } on() {} hide() {} show() {} focus() {} isMaximized() { return false; } isVisible() { return true; }
    loadFile() { this.shell = true; return Promise.resolve(); } loadURL() { return Promise.resolve(); } setBounds() {} getBounds() { return {}; } maximize() {} destroy() {}
  }
  const remote = createRemoteWindows({ app: { getPath: () => dir, getVersion: () => "1" }, BrowserWindow: FakeWindow,
    session: { fromPartition: () => ses }, ipcMain: { handle() {}, on() {} }, shell: {}, fs, safeStorage: fakeSafe(), windowOptions: () => ({}),
    getMainWindow: () => null, startLocal() {}, isQuitting: () => false, onChange() {} });
  assert.ok(remote);
  // A window for the account, then a page request from it
  await remote.switchTo(id).catch(() => {});
  const win = remote.windowOf(id);
  assert.ok(win, "the account's window exists");
  const send = (url = `${ORIGIN}/api/chat`) => new Promise((resolve) => rules.send({ url, requestHeaders: {}, resourceType: "xhr", webContentsId: win.webContents.id,
    frame: { url: `${ORIGIN}/`, top: { url: `${ORIGIN}/` } } }, (answer) => resolve(answer.requestHeaders.Authorization || null)));
  assert.equal(await send(), `Bearer ${TOKEN}`, "a host that proves the saved identity gets the token");
  const before = identityCalls.length;
  assert.equal(await send(), `Bearer ${TOKEN}`);
  assert.equal(identityCalls.length, before, "remembered: the proof is not asked on every request");
  // the address now belongs to another install: after the retry window, nothing is sent and the pair-again screen shows
  installServing = other;
  const later = Date.now() + 11 * 60 * 1000;
  const realNow = Date.now;
  Date.now = () => later;
  try {
    assert.equal(await send(), null, "another install: no token");
    assert.equal(win.shell, true, "and this computer's own screen replaces the page");
  } finally { Date.now = realNow; }
});

// -- U8: the address list (Cloudflare plan 6.2) ------------------------------------------------------------------------

const CF = "https://example.kairos-agents.com";
const CF2 = "https://second.kairos-agents.com";

test("only a Kairos-run name is accepted for a Cloudflare address: https, port 443, under kairos-agents.com", () => {
  assert.equal(accounts.isKairosAddress(CF), true);
  assert.equal(accounts.isKairosAddress("https://a.b.kairos-agents.com"), true);
  for (const bad of ["https://kairos-agents.com", "https://evilkairos-agents.com", "https://kairos-agents.com.evil.example",
    "https://example.kairos-agents.com:8422", "http://example.kairos-agents.com", "https://example.kairos-agents.com/x",
    "https://user@example.kairos-agents.com", "https://example.kairos-agents.com.", "https://x.kairos-agents.com@evil.example", ORIGIN, "", null, 7]) {
    assert.equal(accounts.isKairosAddress(bad), false, `refused: ${bad}`);
  }
});

test("an announced list is filtered: Cloudflare only for Kairos names, Tailscale only when already saved, nothing else", () => {
  const list = [
    { kind: "home", url: "https://192.168.1.5:8424", fingerprint: "ab".repeat(32) },
    { kind: "cloudflare", url: CF },
    { kind: "cloudflare", url: "https://evil.example" },
    { kind: "cloudflare", url: "http://example.kairos-agents.com" },
    { kind: "cloudflare", url: `${CF2}/` },
    { kind: "tailscale", url: ORIGIN },
    { kind: "tailscale", url: "https://stranger.ts.net:8422" },
    { kind: "carrier-pigeon", url: "https://pigeon.kairos-agents.com" },
    { kind: "cloudflare", url: CF },
    null, "x", { kind: "cloudflare" }, { kind: "cloudflare", url: 7 },
  ];
  assert.deepEqual(accounts.acceptAddresses(list, [ORIGIN]), [CF, ORIGIN]);
  assert.deepEqual(accounts.acceptAddresses(list, []), [CF], "a Tailscale address the account did not already have is not added");
  assert.deepEqual(accounts.acceptAddresses("nope", [ORIGIN]), []);
  assert.deepEqual(accounts.acceptAddresses(undefined, undefined), []);
});

test("the merged list keeps the host's order first, then what it did not mention, at most six", () => {
  assert.deepEqual(accounts.mergeAddresses([CF, ORIGIN], [ORIGIN]), [CF, ORIGIN]);
  assert.deepEqual(accounts.mergeAddresses([CF], [ORIGIN]), [CF, ORIGIN], "an address the host stopped announcing stays as a fall-back");
  assert.deepEqual(accounts.mergeAddresses([], [ORIGIN, CF]), [ORIGIN, CF]);
  assert.deepEqual(accounts.mergeAddresses([ORIGIN], [CF, ORIGIN]), [ORIGIN, CF], "the host's order wins");
  const many = Array.from({ length: 9 }, (_, i) => `https://n${i}.kairos-agents.com`);
  assert.equal(accounts.mergeAddresses(many, []).length, accounts.MAX_ADDRESSES);
});

test("the store keeps each account's addresses, checked, with the one in use among them; an old row gets just its own", () => {
  const dir = temp();
  accounts.writeStore(fs, dir, { accounts: [
    row("r_0123456789ab", { addresses: [CF, "http://bad:1", "https://pc.tail1234.ts.net:8422/x", ORIGIN, CF] }),
    row("r_aaaaaaaaaaaa", { origin: CF }),
    row("r_bbbbbbbbbbbb", { addresses: [CF2] })], active: "local" });
  const back = accounts.readStore(fs, dir).accounts;
  assert.deepEqual(back[0].addresses, [CF, ORIGIN], "bad entries and duplicates dropped");
  assert.equal(back[0].origin, ORIGIN, "the one in use is unchanged");
  assert.deepEqual(back[1].addresses, [CF], "a row without a list keeps its own address");
  assert.deepEqual(back[2].addresses, [CF2, ORIGIN], "the one in use is always in the list");
  assert.ok(!fs.readFileSync(path.join(dir, accounts.STORE_FILE), "utf8").includes("kph_"));
});

test("the header rule covers every saved address, each with its wss twin, and still nothing else", () => {
  assert.deepEqual(accounts.headerFilter([CF, ORIGIN]), { urls: [`${CF}/*`, "wss://example.kairos-agents.com/*", `${ORIGIN}/*`, "wss://pc.tail1234.ts.net:8422/*"] });
  assert.deepEqual(accounts.headerFilter([CF, CF]), accounts.headerFilter(CF));
  assert.equal(accounts.withToken(ORIGIN, TOKEN, { url: `${CF}/api/x`, requestHeaders: {} }, true).Authorization, undefined, "the token goes to the address in use only");
});

test("an address is chosen in list order: the first that proves the saved identity, whatever the others say", async () => {
  const mine = makeInstall(), other = makeInstall();
  const down = async () => { throw new Error("offline"); };
  const hosts = (map) => async (url, options) => { const origin = new URL(url).origin; return map[origin](url, options); };
  const asked = [];
  const log = (map) => { const out = {}; for (const [k, v] of Object.entries(map)) out[k] = async (u, o) => { asked.push(k); return v(u, o); }; return out; };
  // Cloudflare answers: the first one is used and Tailscale is never asked.
  let got = await accounts.chooseAddress(hosts(log({ [CF]: hostOf(mine), [ORIGIN]: hostOf(mine) })), [CF, ORIGIN], mine.install);
  assert.deepEqual([got.origin, got.state], [CF, "ok"]);
  assert.deepEqual(asked, [CF]);
  // Cloudflare is down: Tailscale is next.
  asked.length = 0;
  got = await accounts.chooseAddress(hosts(log({ [CF]: down, [ORIGIN]: hostOf(mine) })), [CF, ORIGIN], mine.install);
  assert.deepEqual([got.origin, got.state], [ORIGIN, "ok"]);
  assert.deepEqual(asked, [CF, ORIGIN], "tried in order");
  assert.deepEqual(got.tried, [{ origin: CF, state: "unreachable" }, { origin: ORIGIN, state: "ok" }]);
  // The Cloudflare name now belongs to another install: it is skipped, never trusted, and Tailscale is used.
  got = await accounts.chooseAddress(hosts({ [CF]: hostOf(other), [ORIGIN]: hostOf(mine) }), [CF, ORIGIN], mine.install);
  assert.deepEqual([got.origin, got.state], [ORIGIN, "ok"]);
  assert.equal(got.tried[0].state, "changed");
  // Nothing proves the identity: the worst reason is said, and no origin is chosen.
  got = await accounts.chooseAddress(hosts({ [CF]: hostOf(other), [ORIGIN]: down }), [CF, ORIGIN], mine.install);
  assert.deepEqual([got.origin, got.state], [null, "changed"]);
  got = await accounts.chooseAddress(hosts({ [CF]: down, [ORIGIN]: down }), [CF, ORIGIN], mine.install);
  assert.deepEqual([got.origin, got.state], [null, "unreachable"]);
  got = await accounts.chooseAddress(hosts({ [CF]: hostOf(mine) }), [CF], null);
  assert.deepEqual([got.origin, got.state], [null, "unbound"], "an account with no saved identity uses no address");
  assert.deepEqual((await accounts.chooseAddress(down, [], mine.install)).state, "unreachable");
});

test("the session check answers its state and the host's announced list", async () => {
  const listed = [{ kind: "cloudflare", url: CF }];
  const seen = [];
  const info = await accounts.sessionInfo(async (url, options) => { seen.push({ url, options }); return reply(200, { account: {}, addresses: listed }); }, ORIGIN, TOKEN);
  assert.deepEqual(info, { state: "ok", addresses: listed });
  assert.equal(seen[0].url, `${ORIGIN}/api/phone/session`);
  assert.equal(seen[0].options.headers.Authorization, `Bearer ${TOKEN}`);
  assert.deepEqual(await accounts.sessionInfo(async () => reply(200, { account: {} }), ORIGIN, TOKEN), { state: "ok", addresses: [] }, "an older Kairos");
  assert.deepEqual(await accounts.sessionInfo(async () => reply(200, { addresses: "nope" }), ORIGIN, TOKEN), { state: "ok", addresses: [] });
  assert.deepEqual(await accounts.sessionInfo(async () => reply(401, {}), ORIGIN, TOKEN), { state: "signed-out", addresses: [] });
  assert.deepEqual(await accounts.sessionInfo(async () => reply(530, {}), ORIGIN, TOKEN), { state: "unreachable", addresses: [] });
  assert.deepEqual(await accounts.sessionInfo(async () => { throw new Error("x"); }, ORIGIN, TOKEN), { state: "unreachable", addresses: [] });
  assert.equal(await accounts.reach(async () => reply(200, {}), ORIGIN, TOKEN), "ok", "reach is unchanged");
});

test("a window fails over to the next address, learns the host's announced Kairos names and no others, and sends the token only to the one in use", async () => {
  const { createRemoteWindows } = require("../electron/remote-windows.js");
  const mine = makeInstall();
  const down = new Set([CF]);
  const announced = [{ kind: "cloudflare", url: CF2 }, { kind: "cloudflare", url: "https://evil.example" }, { kind: "tailscale", url: "https://other.ts.net:8422" },
    { kind: "cloudflare", url: CF }, { kind: "tailscale", url: ORIGIN }];
  const calls = [];
  const rules = {};
  const ses = { webRequest: { onBeforeSendHeaders: (filter, fn) => { rules.filter = filter; rules.send = fn; }, onCompleted() {} }, setPermissionRequestHandler() {}, setPermissionCheckHandler() {},
    fetch: async (url, options = {}) => {
      const origin = new URL(url).origin;
      calls.push(`${origin}${new URL(url).pathname}`);
      if (down.has(origin)) throw new Error("net::ERR_CONNECTION_REFUSED");
      return hostOf(mine, async (u) => (new URL(u).pathname === "/api/phone/session" ? reply(200, { account: {}, addresses: announced }) : reply(404, {})))(url, options);
    }, clearStorageData: async () => {}, clearCache: async () => {} };
  const dir = temp();
  const id = "r_0123456789ab";
  const io = { fs, safeStorage: fakeSafe(), userData: dir };
  accounts.writeStore(fs, dir, { accounts: [row(id, { identity: mine.install, tokenAt: Date.now(), addresses: [CF, ORIGIN] })], active: id });
  accounts.saveToken(io, id, TOKEN);
  const made = [];
  class FakeWindow {
    constructor() { this.webContents = { id: 7, setWindowOpenHandler() {}, on() {}, loadURL() {}, getURL: () => "", mainFrame: {} }; made.push(this); this.loaded = []; }
    isDestroyed() { return false; } on() {} hide() {} show() {} focus() {} isMaximized() { return false; } isVisible() { return true; }
    loadFile() { return Promise.resolve(); } loadURL(url) { this.loaded.push(url); return Promise.resolve(); } setBounds() {} getBounds() { return {}; } maximize() {} destroy() {}
  }
  const remote = createRemoteWindows({ app: { getPath: () => dir, getVersion: () => "1" }, BrowserWindow: FakeWindow,
    session: { fromPartition: () => ses }, ipcMain: { handle() {}, on() {} }, shell: {}, fs, safeStorage: fakeSafe(), windowOptions: () => ({}),
    getMainWindow: () => null, startLocal() {}, isQuitting: () => false, onChange() {} });
  await remote.switchTo(id);
  const win = remote.windowOf(id);
  assert.deepEqual(win.loaded, [ORIGIN], "Cloudflare was down: the window opened on Tailscale");
  assert.ok(calls.indexOf(`${CF}/api/phone/identity`) >= 0 && calls.indexOf(`${CF}/api/phone/identity`) < calls.indexOf(`${ORIGIN}/api/phone/identity`), "tried in list order");
  assert.ok(!calls.some((c) => c.startsWith(CF) && c.endsWith("/session")), "no token went to the address that was down");
  const saved = accounts.readStore(fs, dir).accounts[0];
  assert.deepEqual(saved.addresses, [CF2, CF, ORIGIN], "the announced Kairos name joins the list; the stranger's names do not");
  assert.equal(saved.origin, ORIGIN);
  assert.deepEqual(rules.filter.urls, [`${CF2}/*`, "wss://second.kairos-agents.com/*", `${CF}/*`, "wss://example.kairos-agents.com/*", `${ORIGIN}/*`, "wss://pc.tail1234.ts.net:8422/*"],
    "the header rule gained the announced Kairos name and nothing the host could name freely");
  const send = (url) => new Promise((resolve) => rules.send({ url, requestHeaders: {}, resourceType: "xhr", webContentsId: win.webContents.id,
    frame: { url: `${ORIGIN}/`, top: { url: `${ORIGIN}/` } } }, (answer) => resolve(answer.requestHeaders.Authorization || null)));
  assert.equal(await send(`${ORIGIN}/api/chat`), `Bearer ${TOKEN}`);
  assert.equal(await send(`${CF2}/api/chat`), null, "a saved address that is not in use gets no token");
});

(async () => {
  let failed = 0;
  for (const { name, fn } of tests) {
    try { await fn(); console.log(`ok - ${name}`); }
    catch (error) { failed += 1; console.log(`not ok - ${name}\n${error.stack}`); }
  }
  console.log(`${tests.length - failed}/${tests.length} passed`);
  process.exit(failed ? 1 : 0);
})();
