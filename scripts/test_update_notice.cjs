// What Kairos says when it cannot update itself (electron/update-notice.js), and main.js's own updater wiring run with
// stand-ins. The release feed is made up, in GitHub's shape; nothing is fetched, downloaded, installed or opened.
//
// Run: node scripts/test_update_notice.cjs
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { EventEmitter } = require("node:events");
const { spawnSync } = require("node:child_process");

const electronDir = path.join(__dirname, "..", "electron");
const notice = require(path.join(electronDir, "update-notice.js"));
const pkg = require(path.join(electronDir, "package.json"));
const HOUR = 60 * 60 * 1000;
const settle = async () => { for (let i = 0; i < 20; i++) await new Promise((done) => setImmediate(done)); };

const escape = (text) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const PLAIN = "<h2>Kairos</h2>\n<p>Small repairs.</p>\n<h3>Later</h3>\n<p>A security update is named here only.</p>";
const FIX = "<h2>Kairos</h2>\n<p>A <strong>security</strong> update for people who use a channel. Please update.</p>";
const feed = (rows) => `<?xml version="1.0" encoding="UTF-8"?>\n<feed xmlns="http://www.w3.org/2005/Atom" xml:lang="en-US">` +
  rows.map(([tag, notes = PLAIN]) => `<entry><id>x</id><updated>2026-12-24T08:07:26Z</updated>
    <link rel="alternate" type="text/html" href="https://github.com/david-darr/kairos/releases/tag/${tag}"/>
    <title>${tag}</title><content type="html">${escape(notes)}</content></entry>`).join("") + "</feed>";

// One copy of Kairos over several starts: what it kept, what it showed, which page it opened.
function copy({ current, rows = [], platform = "win32", press = false, holds = "2.3.5" }) {
  const it = { kept: null, asked: [], opened: [], offered: [], read: 0, time: 1_000_000_000_000, feed: () => feed(rows) };
  it.start = () => { it.notice = notice.create({ current, platform, holds, now: () => it.time, load: () => it.kept && JSON.parse(it.kept),
    save: (state) => { it.kept = JSON.stringify(state); }, readFeed: async (address) => { it.read++; it.address = address; return it.feed(); },
    ask: async (words) => { it.asked.push(words); return press; }, open: async (page) => { it.opened.push(page); }, offer: async (info) => { it.offered.push(info.version); } }); };
  it.fail = async (version, error = new Error("could not")) => { it.notice.checking(); if (version) it.notice.available({ version }); await it.notice.failed(error); };
  it.start();
  return it;
}

(async () => {
  // -- which is newer, and what the notes say
  const order = ["2.3.5", "2.4.0-alpha.1", "2.4.0-beta.2", "2.4.0-beta.10", "2.4.0", "2.4.1"];
  for (let i = 1; i < order.length; i++) assert.ok(notice.compare(order[i], order[i - 1]) > 0, order[i]);
  assert.ok(notice.compare("kairos-voices-1", "2.3.0") < 0, "the voice files are no version");
  const rows = notice.readReleases(feed([["v2.4.0-beta.1"], ["v2.3.5", FIX], ["kairos-voices-1", FIX], ["v2.3.4", "<p>Two security fixes: one for the web address.</p>"],
    ["v2.3.3", "<p>No security fixes this time.</p>"], ["v2.3.2", ""]]));
  assert.deepEqual(rows.map((r) => [r.version, r.finished, r.security]), [["2.4.0-beta.1", false, false], ["2.3.5", true, true], ["2.3.4", true, true],
    ["2.3.3", true, false], ["2.3.2", true, false]]);
  assert.equal(notice.readReleases("<html>a sign-in page</html>"), null);

  // -- a newer version this copy cannot get: once, on the second failure an hour or more later, also after a restart
  let it = copy({ current: "2.4.0", rows: [["v2.4.1", FIX], ["v2.4.0"]], press: true });
  await it.fail("2.4.1"); await it.fail("2.4.1");   // a Mac reports one failure twice
  it.time += 10 * 60 * 1000; await it.fail("2.4.1");
  assert.equal(it.asked.length, 0, "one bad moment is no reason for a window");
  assert.equal(it.read, 0, "and reads nothing more");
  it.time += HOUR; it.start(); await Promise.all([it.fail("2.4.1"), it.notice.failed(new Error("again"))]);
  assert.equal(it.asked.length, 1);
  assert.match(it.asked[0].message, /^Kairos 2\.4\.1 is out, and it has a security fix\.$/);
  assert.match(it.asked[0].detail, /could not get or install it by itself/);
  assert.deepEqual(it.opened, ["https://github.com/david-darr/kairos/releases/tag/v2.4.1"]);
  assert.equal(it.address, notice.FEED);
  it.time += 24 * HOUR; it.start(); await it.fail("2.4.1");
  assert.equal(it.asked.length, 1, "said once");
  await it.fail("2.4.2"); it.time += 2 * HOUR; await it.fail("2.4.2");
  assert.equal(it.asked.length, 2, "the next version is said again");

  // -- no security fix in it: not claimed. One in a version between: named, because this copy lacks that too.
  it = copy({ current: "2.4.0", rows: [["v2.4.1"], ["v2.4.0", FIX]] });
  await it.fail("2.4.1"); it.time += 2 * HOUR; await it.fail("2.4.1");
  assert.equal(it.asked[0].message, "Kairos 2.4.1 is out."); assert.deepEqual(it.opened, [], "Close opens nothing");
  assert.equal(notice.bringsSecurityFix(notice.readReleases(feed([["v2.4.2"], ["v2.4.1", FIX]])), "2.4.0", "2.4.2"), true);
  assert.equal(notice.bringsSecurityFix(notice.readReleases(feed([["v2.4.2", FIX], ["v2.4.1"]])), "2.4.0", "2.4.1"), false, "not a later one's");

  // -- a release without files for this computer (a Mac before its build has attached them)
  const nofile = Object.assign(new Error("Cannot find latest-mac.yml in the latest release artifacts (https://github.com/david-darr/kairos/releases/download/v2.4.1/latest-mac.yml): HttpError: 404"),
    { code: "ERR_UPDATER_CHANNEL_FILE_NOT_FOUND" });
  it = copy({ current: "2.4.0", rows: [["v2.4.1"]] });
  await it.fail(null, nofile); assert.equal(it.asked.length, 0, "the files usually follow within the hour");
  it.time += 6 * HOUR; await it.fail(null, nofile); assert.equal(it.asked.length, 1);
  it = copy({ current: "2.4.1", rows: [["v2.4.1"]] });
  await it.fail(null, nofile); it.time += 6 * HOUR; await it.fail(null, nofile); assert.equal(it.asked.length, 0, "this very version");

  // -- offline: nothing, however often, and nothing is used up by it
  it = copy({ current: "2.4.0", rows: [["v2.4.1"]] });
  for (let i = 0; i < 4; i++) { await it.fail(null, new Error("net::ERR_INTERNET_DISCONNECTED")); it.time += 6 * HOUR; }
  assert.equal(it.asked.length, 0); assert.equal(it.kept, null);
  const online = it.feed; it.feed = () => { throw new Error("offline"); };
  await it.fail("2.4.1"); it.time += 6 * HOUR; await it.fail("2.4.1"); assert.equal(it.asked.length, 0, "the feed did not answer");
  it.feed = online; await it.fail("2.4.1"); assert.equal(it.asked.length, 1);

  // -- a beta and a finished release's security fix it does not hold
  it = copy({ current: "2.4.0-beta.2", rows: [["v2.4.0-beta.2"], ["v2.3.7"], ["v2.3.6", FIX], ["v2.3.5", FIX]], press: true });
  await it.notice.upToDate(); await it.notice.upToDate(); it.start(); await it.notice.upToDate();
  assert.equal(it.asked.length, 1); assert.match(it.asked[0].message, /Kairos 2\.3\.6 has a security fix that this beta does not have yet/);
  assert.match(it.asked[0].detail, /not offered 2\.3\.6/); assert.deepEqual(it.opened, ["https://github.com/david-darr/kairos/releases/tag/v2.3.6"]);
  it = copy({ current: "2.4.0-beta.2", rows: [["v2.4.0-beta.2"], ["v2.3.5", FIX], ["v2.3.4", FIX]] });
  await it.notice.upToDate(); assert.equal(it.asked.length, 0, "fixes this beta holds are not claimed missing");
  it = copy({ current: "2.4.0", rows: [["v2.4.0"], ["v2.3.6", FIX]] });
  await it.notice.upToDate(); assert.equal(it.asked.length, 0); assert.equal(it.read, 0, "a finished copy asks nothing more than today");
  // A beta that cannot get the finished version hears of the fixes it lacks, not of those it holds.
  const later = notice.readReleases(feed([["v2.4.0"], ["v2.4.0-beta.2"], ["v2.3.5", FIX]]));
  assert.equal(notice.bringsSecurityFix(later, "2.4.0-beta.2", "2.4.0", "2.3.5"), false);
  assert.equal(notice.bringsSecurityFix(later, "2.4.0-beta.2", "2.4.0", "2.3.4"), true);

  // -- "Update ready": at once on Windows; on a Mac once macOS took it, and never when it refused
  it = copy({ current: "2.4.0" }); await it.notice.downloaded({ version: "2.4.1" }); assert.deepEqual(it.offered, ["2.4.1"]);
  it = copy({ current: "2.4.0", platform: "darwin" }); await it.notice.downloaded({ version: "2.4.1" }); assert.deepEqual(it.offered, []);
  await it.notice.macTookIt(); await it.notice.macTookIt(); assert.deepEqual(it.offered, ["2.4.1"], "once");
  const mac = fs.readFileSync(path.join(path.dirname(require.resolve("electron-updater/package.json", { paths: [electronDir] })), "out", "MacUpdater.js"), "utf8");
  assert.ok(mac.indexOf("this.dispatchUpdateDownloaded(event)") > 0 && mac.indexOf("this.dispatchUpdateDownloaded(event)") < mac.indexOf("this.nativeUpdater.checkForUpdates()"),
    "electron-updater still says downloaded before macOS has looked at it");

  // -- main.js's own setupAutoUpdate, with an updater and a macOS updater that are stand-ins
  const main = fs.readFileSync(path.join(electronDir, "main.js"), "utf8");
  const start = main.indexOf("function setupAutoUpdate() {");
  const source = main.slice(start, main.indexOf("\n}\n", start) + 2);
  for (const [platform, refuses] of [["win32", false], ["darwin", false], ["darwin", true]]) {
    const updater = Object.assign(new EventEmitter(), { checkForUpdates: async () => {}, quitAndInstall() {} }), native = new EventEmitter();
    const seen = { offered: [], told: [], asked: [], files: {} };
    let time = 5_000_000_000_000;
    const context = vm.createContext({ console: { log() {} }, path, URL, AbortSignal, setInterval() {}, autoUpdater: updater, INSTANCE: { machineWide: true }, DESKTOP_SECRET: "x", BACKEND_URL: "http://127.0.0.1:1",
      app: { isPackaged: true, getVersion: () => "2.4.0", getPath: () => "profile" }, process: { platform }, shell: { openExternal: async () => {} },
      fs: { readFileSync: (file) => { if (!(file in seen.files)) throw new Error("none"); return seen.files[file]; }, writeFileSync: (file, text) => { seen.files[file] = text; } },
      session: { defaultSession: { fetch: async (address) => { assert.equal(address, notice.FEED); return { ok: true, text: async () => feed([["v2.4.1", FIX]]) }; } } },
      dialog: { showMessageBox: async (options) => { seen.asked.push(options); return { response: 1 }; } },
      restartForUpdate() {}, offerUpdate: async (version) => { seen.offered.push(version); },
      require: (name) => name === "electron" ? { autoUpdater: native } : name === "./remote-update" ? { install: () => ({ downloaded: (v) => seen.told.push(v) }) }
        : name === "./update-notice" ? { create: (options) => notice.create({ ...options, platform, now: () => time }) } : require(path.join(electronDir, name)) });
    vm.runInContext(`${source}\nsetupAutoUpdate();`, context);
    const round = async () => {
      updater.emit("checking-for-update"); updater.emit("update-available", { version: "2.4.1" }); updater.emit("update-downloaded", { version: "2.4.1" });
      if (platform === "darwin") refuses ? updater.emit("error", new Error("Could not get code signature for running application")) : native.emit("update-downloaded");
      await settle();
    };
    await round();
    assert.deepEqual([seen.offered, seen.told], refuses ? [[], []] : [["2.4.1"], ["2.4.1"]], `${platform} ${refuses}`);
    assert.equal(seen.asked.length, 0);
    time += 6 * HOUR;
    if (refuses) { await round(); await round(); assert.equal(seen.asked.length, 1); assert.match(seen.asked[0].message, /2\.4\.1 is out, and it has a security fix/); assert.deepEqual([...seen.asked[0].buttons], ["Open the page", "Close"]); assert.deepEqual(seen.offered, []); }
  }

  // -- the addresses are this app's own releases, and a beta names the finished release whose fixes it holds
  const own = pkg.build.publish[0];
  assert.equal(notice.FEED, `https://github.com/${own.owner}/${own.repo}/releases.atom`);
  assert.equal(notice.PAGE, `https://github.com/${own.owner}/${own.repo}/releases/tag/v`);
  assert.match(notice.HOLDS_FIXES_OF, /^\d+\.\d+\.\d+$/);
  const tags = spawnSync("git", ["tag", "--list", "v*"], { cwd: electronDir, encoding: "utf8" }).stdout?.split(/\s+/).filter((tag) => /^v\d+\.\d+\.\d+$/.test(tag)) || [];
  if (/-/.test(pkg.version) && tags.length) {
    const newest = tags.filter((tag) => notice.compare(tag, pkg.version) < 0).sort(notice.compare).pop();
    assert.equal(`v${notice.HOLDS_FIXES_OF}`, newest, `${newest} is out: merge its fixes into this beta, then raise HOLDS_FIXES_OF in electron/update-notice.js`);
  } else console.log("not compared with the release tags: a finished version, or no tags here");
  console.log("test_update_notice: ok");
})().catch((error) => { console.error(error); process.exit(1); });
