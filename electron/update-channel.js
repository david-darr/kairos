// Which releases an install is offered. A finished install follows finished releases only. A beta (or alpha) install is
// offered newer betas too, and moves on to the finished version when it is out. From then on it is a finished install.
//
// The name matters: electron-updater lets "beta" and "alpha" see finished releases, but treats any other name as a closed
// channel, so 2.0.0-rc.1 never saw 2.0.0 or 2.1.0 (found 2026-10-15). Such an install follows finished releases only.
function followsBetas(version) {
  return /^\d+\.\d+\.\d+-(alpha|beta)(\.|$)/.test(String(version));
}

module.exports = { followsBetas };
