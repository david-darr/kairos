// Ad-hoc sign the macOS app before the DMG is built, but only when the build has no real signing identity.
//
// Apple Silicon requires every executable to carry a signature — even an
// ad-hoc one with no certificate behind it. A completely unsigned arm64 app
// isn't merely "untrusted", it's refused outright, which macOS reports as
// "Malware Blocked" rather than the usual unidentified-developer prompt. No
// amount of Privacy & Security fiddling gets past that, because there's
// nothing valid to approve.
//
// electron-builder skips signing entirely when it has no identity, which
// is what produced the broken 1.4.1 DMG. This signs with the ad-hoc identity
// ("-") instead: no certificate, no Apple account, but a structurally valid
// signature that the kernel will load. Gatekeeper still warns on first open
// (that needs real notarisation), but the app can actually run.
//
// A signed build (mac-plan-v2 H1, 2026-12-09: a Developer ID identity, hardened runtime and notarization, see
// package.json "//build.mac") is signed by electron-builder itself right after this hook, every nested program with
// the hardened runtime and a timestamp. An ad-hoc pass first would only be thrown away, so it is skipped.
//
// --deep is deprecated for real signing, but it's the pragmatic way to cover
// the bundled Electron frameworks and the Python runtime's own binaries in
// one pass for an ad-hoc signature.
//
// Before that, on every platform: the build stops when the package holds a file git does not track. package.json packs
// the whole working copy except what it names, so notes, keys and test leftovers in it would ship (2.4.0-beta.1
// carried a few harmless ones), or when git shows changes that are not committed. Build from a clean git worktree.
const { execFileSync } = require("child_process");
const fs = require("fs");
const path = require("path");

// Files under resources/backend that git does not track, as paths from the repository's root. The bundled Python
// (backend/runtime) is built, not tracked.
function untrackedInPackage(backendDir, tracked) {
  const known = new Set(tracked), found = [];
  const walk = (dir, prefix) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const rel = prefix + entry.name;
      if (rel === "runtime") continue;
      if (entry.isDirectory()) walk(path.join(dir, entry.name), rel + "/");
      else if (!known.has(rel)) found.push(rel);
    }
  };
  walk(backendDir, "");
  return found.sort();
}

// The desktop shell's own files, inside app.asar, as paths from the repository's root. Its node_modules is installed, not tracked.
function shellFiles(resourcesDir) {
  const { listPackage, statFile, uncacheAll } = require("@electron/asar");
  const archive = path.join(resourcesDir, "app.asar");
  if (!fs.existsSync(archive)) throw new Error(`the package has no ${archive}, so its shell files cannot be checked`);
  uncacheAll();
  return listPackage(archive, { isPack: false }).map(name => name.replace(/\\/g, "/").replace(/^\//, ""))
    .filter(name => name !== "node_modules" && !name.startsWith("node_modules/") && !statFile(archive, path.normalize(name)).files)
    .map(name => "electron/" + name);
}

function checkPackedFiles(resourcesDir, root = path.resolve(__dirname, "..")) {
  let tracked, changed;
  try {
    // --show-prefix: the root must be a repository of its own, not a folder inside another one.
    if (execFileSync("git", ["rev-parse", "--show-prefix"], { cwd: root, encoding: "utf8" }).trim()) throw new Error("not the top of a repository");
    tracked = execFileSync("git", ["ls-files", "-z"], { cwd: root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 }).split("\0").filter(Boolean);
    changed = execFileSync("git", ["diff", "--name-only", "-z", "HEAD"], { cwd: root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 }).split("\0").filter(Boolean);
  } catch (err) {
    throw new Error(`cannot tell which packed files belong to Kairos (${err.message}). Build from a git worktree.`);
  }
  const known = new Set(tracked);
  const extra = [...untrackedInPackage(path.join(resourcesDir, "backend"), tracked), ...shellFiles(resourcesDir).filter(name => !known.has(name))];
  if (extra.length) {
    throw new Error(`the package holds ${extra.length} file(s) git does not track; build from a clean worktree or exclude them in package.json:\n  ${extra.slice(0, 20).join("\n  ")}`);
  }
  // Any change, not only a packed file's: a deleted file, the installer's script and the entitlements shape the package too.
  if (changed.length) {
    throw new Error(`${changed.length} file(s) have changes that are not committed:\n  ${changed.slice(0, 20).join("\n  ")}`);
  }
  console.log("[afterPack] every packed file is tracked by git and committed");
}

// Will electron-builder sign this build with a real identity? The same rules it uses (app-builder-lib
// macCodeSign.findIdentity): an identity set to null never signs; a named one (mac.identity or CSC_NAME) always
// tries; otherwise it signs only with auto-discovery on and a Developer ID Application identity in a keychain it
// searches (CSC_LINK imports one for it).
function willSignWithIdentity({ env, configIdentity, findIdentities }) {
  if (configIdentity === null) return false;
  // electron-builder never signs a pull request's build (GITHUB_BASE_REF set): sign ad-hoc then, or arm64 won't run.
  if (env.GITHUB_BASE_REF) return false;
  if (configIdentity || env.CSC_NAME) return true;
  if (env.CSC_IDENTITY_AUTO_DISCOVERY === "false") return false;
  if (env.CSC_LINK) return true;
  try {
    return /"Developer ID Application: /.test(findIdentities());
  } catch {
    return false;
  }
}

async function afterPack(context) {
  const mac = context.electronPlatformName === "darwin";
  const appName = context.packager.appInfo.productFilename;
  const appPath = path.join(context.appOutDir, `${appName}.app`);
  checkPackedFiles(mac ? path.join(appPath, "Contents", "Resources") : path.join(context.appOutDir, "resources"));
  if (!mac) return;

  const signing = willSignWithIdentity({
    env: process.env,
    configIdentity: context.packager.platformSpecificBuildOptions.identity,
    findIdentities: () => execFileSync("security", ["find-identity", "-v", "-p", "codesigning"], { encoding: "utf8" }),
  });
  if (signing) {
    console.log("[afterPack] a signing identity is configured: electron-builder signs the app (no ad-hoc pass)");
    return;
  }

  console.log(`[afterPack] no signing identity: ad-hoc signing ${appPath}`);
  try {
    execFileSync("codesign", [
      "--force",
      "--deep",
      "--sign", "-",              // "-" is the ad-hoc identity
      "--timestamp=none",
      appPath,
    ], { stdio: "inherit" });

    // Prove it took, rather than assuming the command's exit code is enough.
    execFileSync("codesign", ["--verify", "--verbose=2", appPath], { stdio: "inherit" });
    console.log("[afterPack] ad-hoc signature verified");
  } catch (err) {
    // Fail the build: shipping an unsigned arm64 app produces a DMG that
    // cannot be opened at all, which is worse than no build.
    throw new Error(`ad-hoc signing failed: ${err.message}`);
  }
}

exports.default = afterPack;
exports.willSignWithIdentity = willSignWithIdentity;
exports.untrackedInPackage = untrackedInPackage;
exports.checkPackedFiles = checkPackedFiles;
exports.shellFiles = shellFiles;
