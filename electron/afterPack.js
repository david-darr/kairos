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
const { execFileSync } = require("child_process");
const path = require("path");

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
  if (context.electronPlatformName !== "darwin") return;

  const appName = context.packager.appInfo.productFilename;
  const appPath = path.join(context.appOutDir, `${appName}.app`);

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
