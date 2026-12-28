// What the call setup card (static/js/chatCallSetup.js, 2.4.0) asks of the desktop shell: the system's microphone
// privacy page, and the built-in updater. Neither takes a value from the page: both are fixed actions.
const MIC_PAGES = {
  win32: "ms-settings:privacy-microphone",
  darwin: "x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone",
};
// The system page for this platform, or null where there is none to open. Pure.
const micPage = platform => MIC_PAGES[platform] || null;

function install({ ipcMain, shell, fromAppTopFrame, checkForUpdate, platform = process.platform }) {
  ipcMain.handle("call-setup:mic-settings", async (event) => {
    const page = fromAppTopFrame(event) && micPage(platform);
    if (!page) return { ok: false };
    try { await shell.openExternal(page); return { ok: true }; } catch { return { ok: false }; }
  });
  // { ok: true } when this install updates itself (the updater downloads in the background and offers a restart);
  // { ok: false } on a development copy or a named instance, where the page opens the download page instead.
  ipcMain.handle("call-setup:update", async (event) => {
    if (!fromAppTopFrame(event)) return { ok: false };
    try { return { ok: (await checkForUpdate()) === true }; } catch { return { ok: false }; }
  });
}

module.exports = { install, micPage, MIC_PAGES };
