// A first page load that was cut off is not a start-up failure (2026-12-10). loadURL rejects when the load does not
// finish for any reason: a real failure (nothing answered), but also the window closing or the app quitting while it
// still loads (ERR_FAILED from the stopped load), or another navigation taking over (ERR_ABORTED: a reload, the page's
// own redirect). Only the first is worth "Kairos couldn't start"; the others are logged and the start-up goes on.
function isCutOffLoad(err, { windowGone = false, quitting = false } = {}) {
  if (!err || typeof err !== "object") return false;
  const code = typeof err.code === "string" ? err.code : "";
  if (!code.startsWith("ERR_")) return false;   // not a page-load error: something else broke, report it
  if (code === "ERR_ABORTED" || err.errno === -3) return true;   // superseded by another navigation
  return Boolean(windowGone || quitting);   // the window closed, or the app quit, before the page finished
}

module.exports = { isCutOffLoad };
