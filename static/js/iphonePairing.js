// "Pair the iPhone app", the last part of Settings > Connections > Remote access (specs/phone-api.md).
//
// A phone is paired once: this page makes a six-digit code, the person types the address and the code into the
// Kairos iPhone app, and the app is then signed in to this account without a password ever being typed on the
// phone. The code works once and lasts ten minutes. Below it, the phones and Macs already paired with this account, each
// with Remove (signed out at once), and where phone notifications are sent. A Mac also lists its sources (Messages,
// Photos, iCloud Drive, iPhone) with Turn off only: a source is turned on only on the Mac itself (Mac plan unit D1).
//
// Built only from the Settings kit, like every Settings page. Returns the sections; each keeps itself current.
import { api, el, toast, confirmDialog } from "./api.js";
import { group, row, field, toggle, pill, note, empty } from "./settingsKit.js";
import { requestRecentAuth } from "./recentAuth.js";

const WATCH_MS = 3000;   // while a code is showing, look for the phone that claimed it

const clock = (date) => date.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
const day = (date) => date.toLocaleDateString([], { month: "short", day: "numeric", year: "numeric" });

function lastUsed(iso) {
  const then = new Date(iso);
  const minutes = Math.round((Date.now() - then.getTime()) / 60000);
  if (!Number.isFinite(minutes)) return "";
  if (minutes < 2) return "Last used just now.";
  if (minutes < 60) return `Last used ${minutes} minutes ago.`;
  if (minutes < 60 * 24) return `Last used ${Math.round(minutes / 60)} hours ago.`;
  return `Last used ${day(then)}.`;
}

// `ready`: accounts are on, so pairing can work. `address`: where a phone reaches this Kairos, or null while
// remote access is off (the server sends its own value with each code; this one is for the note before one is made).
export function iphonePairing({ ready, address }) {
  if (!ready) {
    return [group({ title: "Pair the iPhone app", cls: "set-pair" }, [row({
      title: "Set up remote access first",
      description: "The Kairos iPhone app signs in to your Kairos login and reaches this computer through remote access. Finish the steps above, then pair your phone here.",
      control: pill("Not ready", "muted") })])];
  }

  let known = null;      // ids of the phones listed, to notice a new one
  let watch = null;
  let expiry = null;
  const stopWatching = () => { clearInterval(watch); clearTimeout(expiry); watch = expiry = null; };
  async function makeCode() {
    const headers = await requestRecentAuth("Pair a device", { pairing: true });
    if (headers) showCode(await api("/api/phone/pair/start", { method: "POST", headers }));
  }

  // -- the code ---------------------------------------------------------------------------------------------
  const codeRow = el("div");
  const pairSection = group({ title: "Pair the iPhone app", cls: "set-pair",
    description: "Sign the Kairos iPhone app in to your account with a one-time code. Your password is never typed on the phone." }, [codeRow]);

  function showStart(message) {
    stopWatching();
    const make = el("button", { class: "btn primary", text: "Make a code" });
    make.addEventListener("click", async () => {
      make.disabled = true; make.textContent = "Working…";
      try { await makeCode(); }
      catch { /* API shows the error. */ }
      finally { make.disabled = false; make.textContent = "Make a code"; }
    });
    codeRow.replaceChildren(row({
      title: "Pairing code",
      description: message || (address
        ? "Make a code, then type it into the iPhone app. It works once and lasts 10 minutes."
        : "Make a code, then type it into the iPhone app. It works once and lasts 10 minutes. Remote access is off, so your phone cannot reach this computer yet: turn it on above."),
      control: make }));
  }

  function showCode(pairing) {
    stopWatching();
    const until = new Date(pairing.expires_at);
    const code = el("div", { class: "set-pair-code", "aria-label": `Pairing code ${pairing.code.split("").join(" ")}`,
      text: `${pairing.code.slice(0, 3)} ${pairing.code.slice(3)}` });
    const lines = [
      el("div", { class: "set-pair-label", text: "Address" }),
      pairing.address
        ? el("div", { class: "set-mono set-pair-address", text: pairing.address })
        : el("div", { text: "Remote access is off, so there is no address yet. Turn it on above; the code only works once your phone can reach this computer." }),
      el("div", { class: "set-pair-label", text: "Code" }),
      code,
      el("div", { class: "meta", text: `Type both into the iPhone app. The code works once and is good until ${clock(until)}.` }),
    ];
    const controls = [];
    if (pairing.address) controls.push(el("button", { class: "btn", text: "Copy address", onclick: async () => {
      await navigator.clipboard.writeText(pairing.address); toast("Address copied", "success"); } }));
    const again = el("button", { class: "btn", text: "New code" });
    again.addEventListener("click", async () => {
      again.disabled = true;
      try { await makeCode(); }
      catch { /* API shows the error. */ }
      finally { again.disabled = false; }
    });
    controls.push(again);
    codeRow.replaceChildren(row({ title: [el("span", { text: "Waiting for your phone" }), pill("10 minutes", "accent")],
      description: lines, control: controls, stack: true }));
    expiry = setTimeout(() => showStart("That code has run out. Make a new one when you are ready."),
      Math.max(0, until.getTime() - Date.now()));
    watch = setInterval(async () => {
      if (!codeRow.isConnected) { stopWatching(); return; }
      const before = known;
      await loadPhones();
      if (before && known && [...known].some((id) => !before.has(id))) {
        toast("iPhone paired", "success");
        showStart("Your phone is paired. Make another code to pair one more.");
      }
    }, WATCH_MS);
  }

  // -- the paired phones and Macs -----------------------------------------------------------------------------
  const phonesSection = group({ title: "Paired devices", description: "Phones, Macs and other computers signed in to your account. Removing one signs it out at once." });

  const SOURCE_STATE = { on: ["On", "accent"], off: ["Off", "muted"], needs_permission: ["Needs permission on the Mac", "muted"],
    not_connected: ["Mac not connected", "muted"] };

  // A Mac's sources: state in plain words and, while one is on, Turn off. Turning one back on happens on the Mac.
  function sourceRows(device) {
    return (device.sources || []).map((item) => {
      const [label, tone] = SOURCE_STATE[item.status] || SOURCE_STATE.off;
      let control = pill(label, tone);
      if (item.status === "on" || item.status === "needs_permission") {
        const off = el("button", { class: "btn", text: "Turn off", "aria-label": `Turn off ${item.label} on ${device.name}` });
        off.addEventListener("click", async () => {
          const yes = await confirmDialog({ title: `Turn off ${item.label}?`,
            message: `Agents stop using ${item.label} on ${device.name} at once, and what they read from it is removed from your chats here. Turn it on again in Kairos on the Mac.`,
            confirmLabel: "Turn off" });
          if (!yes) return;
          off.disabled = true;
          try {
            await api(`/api/devices/${encodeURIComponent(device.id)}/sources/${item.source}/off`, { method: "POST", body: JSON.stringify({ history: true }) });
            toast(`${item.label} turned off`, "success");
            await loadPhones();
          } catch { off.disabled = false; }
        });
        control = [pill(label, tone), off];
      }
      return row({ title: item.label, description: `On ${device.name}. Turned on only in Kairos on the Mac.`, control, cls: "set-mac-source" });
    });
  }

  // Whether notifications reach this phone, in one sentence (host feature phone_push_default; without it the server
  // sends no state and nothing is said).
  const NOTICE_STATE = {
    on: "Notifications are on.",
    off: "Notifications are off for this Kairos.",
    not_allowed: "No notifications yet: open Kairos on the phone, then You, Notifications, and allow them.",
    refused: "Notifications do not work: the relay did not accept this phone. Open Kairos on the phone to try again.",
  };

  async function loadPhones() {
    let devices;
    try {
      devices = (await api("/api/phone/devices")).devices || [];
    } catch (error) {
      if (!known) phonesSection.body.replaceChildren(note(`Could not read your paired phones: ${error.message.replace(/^\d+: /, "")}`, "set-error"));
      return;
    }
    known = new Set(devices.map((device) => device.id));
    if (!devices.length) { phonesSection.body.replaceChildren(empty("No phones or Macs are paired with your account.")); return; }
    phonesSection.body.replaceChildren(...devices.flatMap((device) => {
      const mac = device.kind === "mac";
      // Another computer's Kairos signed in to this account (remote accounts): removed like a phone, said as what it is.
      const desktop = device.kind === "desktop";
      const noun = mac ? "Mac" : desktop ? "computer" : "phone";
      const remove = el("button", { class: "btn danger", text: "Remove", "aria-label": `Remove ${device.name}` });
      remove.addEventListener("click", async () => {
        const yes = await confirmDialog({ title: `Remove this ${noun}?`,
          message: mac ? `${device.name} is signed out at once, its tools leave every chat, and what this computer kept from it is deleted. To use it again, pair it again.`
            : desktop ? `${device.name} is signed out of this account at once. To use it again, sign in from that computer again.`
            : `${device.name} is signed out at once and stops getting notifications. To use it again, pair it again.`,
          confirmLabel: `Remove ${noun}` });
        if (!yes) return;
        const headers = await requestRecentAuth(`Remove ${noun}`);
        if (!headers) return;
        remove.disabled = true;
        try {
          await api(`/api/phone/devices/${encodeURIComponent(device.id)}`, { method: "DELETE", headers });
          toast(`${noun[0].toUpperCase()}${noun.slice(1)} removed`, "success");
          await loadPhones();
        } catch { remove.disabled = false; }
      });
      const details = [`${desktop ? "Signed in" : "Paired"} ${day(new Date(device.created_at))}.`, lastUsed(device.last_seen_at), NOTICE_STATE[device.notifications]].filter(Boolean).join(" ");
      const kind = mac ? "Mac" : desktop ? "Kairos on another computer" : device.model;
      return [row({ title: kind ? `${device.name} (${kind})` : device.name, description: details, control: remove }), ...(mac ? sourceRows(device) : [])];
    }));
  }

  // -- where notifications go (this whole Kairos; the page is admins only) ----------------------------------------
  const relayInput = el("input", { type: "url", placeholder: "https://", autocomplete: "off", spellcheck: "false", "aria-label": "Notification relay address" });
  const relayStatus = el("span", { class: "meta" });
  const relaySave = el("button", { class: "btn", text: "Save" });
  let savedRelay = "";
  const saveAddress = async () => {
    relaySave.disabled = true;
    try {
      const saved = await api("/api/phone/push/relay", { method: "PUT", body: JSON.stringify({ url: relayInput.value.trim() }) });
      savedRelay = relayInput.value = saved.url || "";
      relayStatus.textContent = saved.url ? "Saved" : "Saved. Phone notifications are off.";
    } catch { relayStatus.textContent = ""; }
    finally { relaySave.disabled = false; }
  };
  relaySave.addEventListener("click", saveAddress);
  relayInput.addEventListener("input", () => { relayStatus.textContent = relayInput.value.trim() === savedRelay ? "" : "Not saved yet"; });
  relayInput.addEventListener("keydown", (event) => { if (event.key === "Enter") { event.preventDefault(); relaySave.click(); } });
  const relaySection = group({ title: "Phone notifications",
    description: "Notifications reach the iPhone app through the Kairos push relay. It is told who a notification is from, what kind it is and the chat's title (not when the phone is set to Private). Never a message, and never why a bot is calling." },
    [field("Relay address", [relayStatus, relayInput, relaySave], "Leave it empty and no phone notifications are sent. This applies to everyone on this Kairos.")]);
  // With the relay Kairos runs (host feature phone_push_default): a switch, a plain word on whether they work, and an
  // address only for someone who runs their own relay.
  let ownRelay = "";   // their own relay's address, so off and on again on this page returns to it
  function showRelay(relay) {
    savedRelay = relayInput.value = relay.url || "";
    const on = relay.mode !== "off";
    if (relay.url) ownRelay = relay.url;
    const change = async (body, done) => {
      const saved = await api("/api/phone/push/relay", { method: "PUT", body: JSON.stringify(body) });
      const again = document.activeElement?.getAttribute("role") === "switch";
      showRelay(saved);
      if (again) relaySection.body.querySelector("[role=switch]").focus();
      relayStatus.textContent = "";
      toast(done, "success");
      await loadPhones();
    };
    const flip = toggle({ checked: on, label: "Notifications on the iPhone app", disabled: !on && !relay.default_available && !ownRelay,
      onChange: (next) => change(!next ? { mode: "off" } : ownRelay ? { mode: "own", url: ownRelay } : { mode: "default" }, next ? "Phone notifications are on" : "Phone notifications are off") });
    relaySave.onclick = async () => {
      const url = relayInput.value.trim();
      if (!url) ownRelay = "";
      relaySave.disabled = true;
      try { await change(url ? { mode: "own", url } : { mode: relay.default_available ? "default" : "off" }, "Saved"); }
      catch { /* API shows the error; what was typed stays. */ }
      finally { relaySave.disabled = false; }
    };
    relaySection.body.replaceChildren(
      row({ title: "Notifications on the iPhone app", control: [pill(on ? "On" : "Off", on ? "accent" : "muted"), flip],
        description: !on ? "No phone on this Kairos gets notifications. Chats and approvals still show when the app is open."
          : relay.mode === "own" ? "On, through your own relay. Each phone also has to allow them once."
            : "On, with nothing to set up here. Each phone also has to allow them once." }),
      field("Your own relay (optional)", [relayStatus, relayInput, relaySave],
        "Only for someone who runs their own copy of the relay. Leave it empty to use the one Kairos runs. This applies to everyone on this Kairos."));
  }
  api("/api/phone/push/relay").then((relay) => {
    if (relay.mode) { relaySave.removeEventListener("click", saveAddress); showRelay(relay); }
    else savedRelay = relayInput.value = relay.url || "";
  }).catch(() => {
    relayInput.disabled = relaySave.disabled = true;
    relayStatus.textContent = "Only an admin can change this.";
  });

  showStart();
  loadPhones();
  return [pairSection, phonesSection, relaySection];
}
