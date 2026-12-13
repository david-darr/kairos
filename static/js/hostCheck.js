// Is this page on the computer Kairos runs on? One answer for every view that needs it: the Website view, Google
// sign-in and Calendar reconnect, terminals, and the settings that only that computer itself may change.
//
// On the host: its own desktop window (the app's bridge says "host"), or a browser on this same machine (a loopback
// address). Not on the host: a phone or browser reaching it over remote access, and a remote account (2026-12-10): the
// desktop app on another computer showing this Kairos in its own window, signed in as one of its devices
// (electron/remote-windows.js), whose bridge says "remote". `window.__kairosOnHost` lets the UI checks play a far device.

const LOOPBACK = ["127.0.0.1", "localhost", "::1", "[::1]"];

export function isRemoteAccount() {
  return window.jarvis?.mode === "remote";
}

export function isOnHost() {
  if (typeof window.__kairosOnHost === "boolean") return window.__kairosOnHost;
  if (isRemoteAccount()) return false;
  return Boolean(window.jarvis?.openGoogleSignIn) || LOOPBACK.includes(window.location.hostname);
}

// The host's name for "Change this on <host>": the app knows it in a remote account; anywhere else, "your computer".
export function hostName() {
  const name = window.jarvis?.hostName;
  return typeof name === "string" && name.trim() ? name.trim() : "your computer";
}

// A remote account signs in with a device's rights (core/phone_devices.py DESKTOP_ONLY): sign-in, accounts, two-factor,
// remote access, backups and the host's model sign-ins stay with the host. Such a view shows this instead of a request
// that would only be refused.
export function desktopOnlyHere() {
  return isRemoteAccount();
}

// The settings view's stand-in (built from the Settings kit, loaded only when it is shown).
export async function changeOnHostNote(what = "this") {
  const { group, row } = await import("./settingsKit.js");
  const name = hostName();
  return group({ cls: "desktop-only-note" }, [row({ title: `Change ${what} on ${name}`, attrs: { "data-desktop-only": "" },
    description: `This computer is signed in to ${name} as one of its devices, so ${what} stays with ${name}. Open Kairos there to change it.` })]);
}
