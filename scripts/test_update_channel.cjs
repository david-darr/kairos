// Which release an install is offered (electron/update-channel.js), asked of electron-updater's own GitHub provider and
// its own version check. The release feed is made up; nothing is fetched, downloaded or installed.
//
// Run: node scripts/test_update_channel.cjs
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const electronDir = path.join(__dirname, "..", "electron");
const { followsBetas } = require(path.join(electronDir, "update-channel.js"));
const library = path.dirname(require.resolve("electron-updater/package.json", { paths: [electronDir] }));
const { GitHubProvider } = require(path.join(library, "out", "providers", "GitHubProvider.js"));
const semver = require(require.resolve("semver", { paths: [library] }));
const { HttpError } = require(require.resolve("builder-util-runtime", { paths: [library] }));

// Releases newest first, as GitHub's feed lists them. `latest` is what GitHub calls the latest finished release.
async function offered(current, tags) {
  const asked = [];
  const latest = tags.find((tag) => /^v\d+\.\d+\.\d+$/.test(tag));
  const executor = {
    async request(options) {
      asked.push(options.path);
      if (options.path.endsWith("/releases.atom")) {
        return `<?xml version="1.0"?><feed>${tags.map((tag) => `<entry><title>${tag}</title>` +
          `<link rel="alternate" href="https://github.com/david-darr/kairos/releases/tag/${tag}"/><content>n</content></entry>`).join("")}</feed>`;
      }
      if (options.path.endsWith("/releases/latest")) return JSON.stringify({ tag_name: latest });
      // Kairos publishes latest.yml with every release, betas included, and never a beta.yml.
      const file = /\/download\/v([^/]+)\/latest\.yml$/.exec(options.path);
      if (file) return `version: ${file[1]}\npath: Kairos-Setup-${file[1]}.exe\nsha512: x\nfiles:\n  - url: Kairos-Setup-${file[1]}.exe\n    sha512: x\n`;
      throw new HttpError(404, "not found");
    },
  };
  const updater = { allowPrerelease: followsBetas(current), currentVersion: semver.parse(current), channel: null, fullChangelog: false };
  const provider = new GitHubProvider({ provider: "github", owner: "david-darr", repo: "kairos" }, updater, { executor, platform: "win32", isUseMultipleRangeRequest: false });
  const found = await provider.getLatestVersion();
  assert.ok(asked.length >= 2, "the provider really asked");
  return semver.gt(found.version, current) ? found.version : null;
}

(async () => {
  for (const [version, expected] of [["2.4.0-beta.1", true], ["2.4.0-beta", true], ["2.4.0-alpha.2", true], ["2.4.0", false],
    ["2.0.0-rc.1", false], ["2.4.0-betamax.1", false], ["", false], [undefined, false]]) {
    assert.equal(followsBetas(version), expected, String(version));
  }

  const now = ["kairos-voices-1", "v2.4.0-beta.1", "v2.3.3", "v2.3.2"];
  assert.equal(await offered("2.4.0-beta.1", now), null, "a beta is not offered itself, an older version or the voice files");
  assert.equal(await offered("2.3.2", now), "2.3.3", "a finished install is never offered a beta");

  const beta2 = ["v2.4.0-beta.2", ...now];
  assert.equal(await offered("2.4.0-beta.1", beta2), "2.4.0-beta.2", "a newer beta");
  assert.equal(await offered("2.3.3", beta2), null, "not to a finished install");
  assert.equal(await offered("2.4.0-beta.9", ["v2.4.0-beta.10", ...beta2]), "2.4.0-beta.10", "ten comes after nine");

  const finished = ["v2.4.0", ...beta2];
  assert.equal(await offered("2.4.0-beta.2", finished), "2.4.0", "a beta moves on to the finished version");
  assert.equal(await offered("2.4.0-beta.1", finished), "2.4.0", "also when it skipped a beta");
  assert.equal(await offered("2.0.0-rc.1", finished), "2.4.0", "the October failure");

  const next = ["v2.5.0-beta.1", ...finished];
  assert.equal(await offered("2.4.0", next), null, "once finished, no more betas");
  assert.equal(await offered("2.4.0-beta.2", next), "2.5.0-beta.1", "a beta install that waited goes to the newest");

  const main = fs.readFileSync(path.join(electronDir, "main.js"), "utf8");
  assert.ok(main.includes('autoUpdater.allowPrerelease = require("./update-channel").followsBetas(app.getVersion());'), "main.js uses the rule");
  console.log("test_update_channel: ok");
})().catch((error) => { console.error(error); process.exit(1); });
