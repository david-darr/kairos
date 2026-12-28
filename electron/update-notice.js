// What the updater cannot do by itself is said, once per version (field report, 2026-12-27). Until then every failure went
// to the log only, so a copy that can never update itself (a Mac build without Apple's signature, one started from its disk
// image, a release without files for this computer) stayed old in silence, and a beta was never told that a finished
// release had fixed a security problem it still had.
//
// - A newer version this copy found but could not get or install: said when it failed again at least an hour after the
//   first time, so a dropped connection is no reason for a window. Offline nothing is said: the release feed must answer.
// - A beta whose own finished fixes are older than a finished release with a security fix: electron-updater never offers
//   that release, because the beta counts as newer.
// - "Update ready" on a Mac waits until macOS has checked and taken the update. electron-updater says "downloaded" before
//   that, so a copy macOS refuses offered a restart that did nothing.
//
// The only address read is the release feed electron-updater reads already. Nothing from the notes is shown; they are only
// searched for whether a version holds a security fix: their FIRST PARAGRAPH says "security update" or "security fix(es)".
const FEED = "https://github.com/david-darr/kairos/releases.atom";
const PAGE = "https://github.com/david-darr/kairos/releases/tag/v";
// The finished release whose fixes this code holds. A beta's own number does not say it. Raise it when a newer finished
// release is merged in (scripts/test_update_notice.cjs compares it with the tags).
const HOLDS_FIXES_OF = "2.3.6";
const AGAIN_AFTER = 60 * 60 * 1000;

function parts(version) {
  const found = /^v?(\d+)\.(\d+)\.(\d+)(?:-(alpha|beta)(?:\.(\d+))?)?$/.exec(String(version));
  if (!found) return null;
  const [, major, minor, patch, kind, number] = found;
  return { order: [+major, +minor, +patch, kind === "alpha" ? 0 : kind === "beta" ? 1 : 2, +(number || 0)], finished: !kind,
    text: found[0].replace(/^v/, "") };
}
// Above 0 when a is the newer one. A name that is no version of the app (the voice files, a made-up tag) is never newer.
function compare(a, b) {
  const [left, right] = [parts(a), parts(b)];
  if (!left || !right) return left ? 1 : right ? -1 : 0;
  for (let i = 0; i < left.order.length; i++) if (left.order[i] !== right.order[i]) return left.order[i] - right.order[i];
  return 0;
}

const plain = (text) => text.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, "&");
function saysSecurityFix(notes) {
  const first = /<p>([\s\S]*?)<\/p>/.exec(notes);
  const text = (first ? first[1] : "").replace(/<[^>]*>/g, "").replace(/\s+/g, " ");
  return /\bsecurity (update|fix|fixes)\b/i.test(text) && !/\b(no|without( any| a)?) security (update|fix|fixes)\b/i.test(text);
}
// [{version, finished, security}] of the app's releases in GitHub's feed, or null when the answer is not that feed.
function readReleases(xml) {
  if (!/<feed[\s>]/.test(String(xml))) return null;
  const found = [];
  for (const [, entry] of String(xml).matchAll(/<entry>([\s\S]*?)<\/entry>/g)) {
    const tag = /href="https:\/\/github\.com\/[^"]*\/releases\/tag\/([^"/]+)"/.exec(entry);
    const version = tag && parts(tag[1]);
    if (!version) continue;
    const notes = /<content[^>]*>([\s\S]*?)<\/content>/.exec(entry);
    found.push({ version: version.text, finished: version.finished, security: saysSecurityFix(plain(notes ? notes[1] : "")) });
  }
  return found;
}

// Whether moving from `current` to `target` brings a security fix this copy does not have.
function bringsSecurityFix(releases, current, target, holds = HOLDS_FIXES_OF) {
  const base = parts(current)?.finished ? current : holds;
  return releases.some((one) => one.security && compare(one.version, target) <= 0 && compare(one.version, one.finished ? base : current) > 0);
}
// The newest finished release with a security fix that this beta neither has nor will be offered, or null.
function missingFix(releases, current, holds = HOLDS_FIXES_OF) {
  if (!parts(current) || parts(current).finished) return null;
  const missing = releases.filter((one) => one.finished && one.security && compare(one.version, holds) > 0 && compare(one.version, current) < 0);
  return missing.sort((a, b) => compare(b.version, a.version))[0]?.version || null;
}

const cannotGet = (version, security) => ({
  title: "A newer Kairos is available",
  message: security ? `Kairos ${version} is out, and it has a security fix.` : `Kairos ${version} is out.`,
  detail: "This copy of Kairos could not get or install it by itself. Its page on GitHub has the download: install it over this one.",
});
const betaLacks = (version) => ({
  title: "A security fix this beta does not have",
  message: `Kairos ${version} has a security fix that this beta does not have yet.`,
  detail: `This beta is not offered ${version}, because a beta counts as newer. The page on GitHub says who it affects and what to do until the next beta.`,
});

// `load` and `save` keep {failed: {version, at}, said: []} between starts. `ask` shows the words with a button that opens
// the page and resolves true when it was pressed.
function create({ current, readFeed, load, save, ask, open, offer, platform = process.platform, holds = HOLDS_FIXES_OF, now = Date.now, log = () => {} }) {
  let found = null, taken = null, looking = false;
  const kept = () => { const state = load() || {}; return { failed: state.failed || null, said: Array.isArray(state.said) ? state.said : [] }; };
  async function say(key, words, version) {
    const state = kept();
    if (state.said.includes(key)) return;
    save({ ...state, said: [...state.said, key].slice(-20) });   // before the window: it may stand there for hours
    if (await ask(words)) await open(PAGE + version);
  }
  async function releases() {
    try { return readReleases(await readFeed(FEED)); } catch (error) { log(`[updater] release feed: ${error.message}`); return null; }
  }
  async function failed(error) {
    // A release without files for this computer fails before it counts as found; its address names the version.
    const nofile = error?.code === "ERR_UPDATER_CHANNEL_FILE_NOT_FOUND" && /\/download\/([^/\s]+)\//.exec(error.message || "");
    const version = parts(nofile ? nofile[1] : found)?.text;
    if (!version || compare(version, current) <= 0 || looking) return;
    const state = kept();
    if (state.said.includes(`cannot:${version}`)) return;
    const at = state.failed?.version === version ? state.failed.at : null;
    if (at === null || at > now()) { save({ ...state, failed: { version, at: now() } }); return; }
    if (now() - at < AGAIN_AFTER) return;
    looking = true;
    const list = await releases();
    looking = false;
    if (list) await say(`cannot:${version}`, cannotGet(version, bringsSecurityFix(list, current, version, holds)), version);
  }
  return {
    checking() { found = null; },
    available(info) { found = info.version; },
    failed,
    async upToDate() {
      if (!parts(current) || parts(current).finished) return;
      const version = missingFix(await releases() || [], current, holds);
      if (version) await say(`lacks:${version}`, betaLacks(version), version);
    },
    // electron-updater has the file. Windows installs it at the next quit; on a Mac macOS must take it first.
    async downloaded(info) {
      if (platform === "darwin") { taken = info; return; }
      await offer(info);
    },
    async macTookIt() {
      const info = taken;
      taken = null;
      if (info) await offer(info);
    },
  };
}

module.exports = { create, compare, readReleases, bringsSecurityFix, missingFix, cannotGet, betaLacks, FEED, PAGE, HOLDS_FIXES_OF, AGAIN_AFTER };
