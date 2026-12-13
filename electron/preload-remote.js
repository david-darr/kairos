// The bridge a remote account's window gets (remote-windows.js): another computer's Kairos, shown here. Only what the
// account switcher needs, and which window this is; none of the desktop app's own bridge (folders, Browse, the side
// browser, the usage overlay, Makes guests), because the page is that other computer's. The main process checks every
// call's sender again (remote-windows.js caller and trusted).
//
// The host's page gets its own account only: switch back to this computer, sign itself out, and open this computer's
// own accounts screen (a local file) for signing in to another Kairos or setting Kairos up here. That screen, and the
// other screens of this computer's own in this window, get the full set.
const { contextBridge, ipcRenderer } = require("electron");

const info = ipcRenderer.sendSync("remote:info") || {};
const onChange = (handler) => {
  const wrapped = () => handler();
  ipcRenderer.on("accounts:changed", wrapped);
  return () => ipcRenderer.removeListener("accounts:changed", wrapped);
};
const signIn = (form) => ipcRenderer.invoke("accounts:sign-in", {
  address: String(form?.address || ""), username: String(form?.username || ""),
  password: String(form?.password || ""), totpCode: form?.totpCode ? String(form.totpCode) : null });

// `mode: "remote"` is how the page knows it is not on the computer Kairos runs on (static/js/hostCheck.js): settings
// only that computer may change say "Change this on <host>".
contextBridge.exposeInMainWorld("jarvis", Object.freeze({
  mode: "remote", hostName: info.host || null, accountId: info.id || null, shellVersion: info.shellVersion || null,
  remoteAccounts: Object.freeze({
    list: () => ipcRenderer.invoke("accounts:list"),
    switchTo: (id) => ipcRenderer.invoke("accounts:switch", String(id)),
    signOut: (id) => ipcRenderer.invoke("accounts:sign-out", String(id)),
    manage: () => ipcRenderer.invoke("accounts:manage"),
    onChange,
  }),
}));

// This computer's own screens for the account (a local file): Can't reach, signed out, the keychain, its accounts.
if (typeof location !== "undefined" && location.protocol === "file:") {
  contextBridge.exposeInMainWorld("kairosShell", Object.freeze({
    state: () => ipcRenderer.invoke("shell:state"),
    retry: () => ipcRenderer.invoke("shell:retry"),
    list: () => ipcRenderer.invoke("accounts:list"),
    switchTo: (id) => ipcRenderer.invoke("accounts:switch", String(id)),
    signIn,
    signOut: (id) => ipcRenderer.invoke("accounts:sign-out", String(id)),
    setupLocal: () => ipcRenderer.invoke("accounts:setup-local"),
  }));
}
