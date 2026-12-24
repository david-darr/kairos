// Settings → Remote access → Two-step sign-in (Designs/Two-factor/spec.md, host feature two_step_signin).
// The gold notice, the Off and On rows, the three-step set-up card, new recovery codes and turning it off. Every change
// goes through the existing auth routes and the recent-password check. The key, the QR and the codes live only in
// the open card: never logged, never kept, never shown again once it closes.
import { api, el, openPanelDialog, toast } from "./api.js";
import { group, pill, row } from "./settingsKit.js";
import { qrEncode, qrSvg } from "./qrCode.js";
import { codeBoxes, codeError, wrongCodeText } from "./twoStepCode.js";

const LOW = 2;

// null when the feature is off on this Kairos (the route answers 404): the caller keeps the older section.
export async function readTwoStep() {
  try { return await api("/api/auth/two-step", { cache: "no-store", toast: false }); }
  catch (e) { if (/^404:/.test(e.message)) return null; throw e; }
}

async function remoteOn() {
  const read = (path) => api(path, { cache: "no-store", toast: false }).catch(() => ({}));
  const [tunnel, tailscale] = await Promise.all([read("/api/remote/tunnel/status"), read("/api/remote/status")]);
  return !!(tunnel.enabled || tailscale.enabled || tailscale.running_now);
}

const since = (ts) => new Date(ts * 1000).toLocaleDateString([], { day: "numeric", month: "long" });

// The group, drawn into `host`; `notice` is where the gold notice goes (above every group). True when drawn.
export async function renderTwoStepGroup(host, notice = null) {
  const state = await readTwoStep();
  if (!state) return false;
  const remote = await remoteOn();
  const redraw = () => renderTwoStepGroup(host, notice);
  if (notice) {
    notice.replaceChildren(...(!state.on && remote ? [el("div", { class: "two-step-notice" }, [
      el("span", { class: "two-step-notice-tile", "aria-hidden": "true" }),
      el("div", { class: "two-step-notice-text" }, [
        el("div", { class: "two-step-notice-title", text: "Add a second step to sign-in" }),
        el("div", { text: "Anyone who can reach this address can try your password. A code from your phone stops them."
          + (state.admin_should_keep_it ? " Admins should keep it on." : "") }),
      ]),
      el("button", { type: "button", class: "btn primary", text: "Set up", onclick: () => openSetUp({ on: false, done: redraw }) }),
    ])] : []));
  }
  const rows = state.on ? [
    row({ title: "Authenticator app",
      description: `On${state.since ? ` since ${since(state.since)}` : ""}. Every sign-in from another device asks for a code.`,
      control: pill("On", "ok") }),
    row({ title: "Recovery codes", cls: state.recovery_left <= LOW ? "two-step-low" : "",
      description: state.recovery_left <= LOW
        ? `Only ${state.recovery_left} left. Make new codes.`
        : `${state.recovery_left} of ${state.recovery_total} left. Each works once, if you lose your phone.`,
      control: el("button", { type: "button", class: "btn", text: "Make new codes", onclick: () => openNewCodes(redraw) }) }),
    row({ title: "Change the app", description: "Move two-step sign-in to a new phone.",
      control: el("button", { type: "button", class: "btn", text: "Change", onclick: () => openSetUp({ on: true, done: redraw }) }) }),
    row({ title: "Turn off two-step sign-in",
      control: el("button", { type: "button", class: "btn two-step-off", text: "Turn off", onclick: () => openTurnOff(redraw) }) }),
  ] : [
    row({ title: "Authenticator app", description: "Off. Signing in from another device needs only your password.",
      control: el("button", { type: "button", class: "btn", text: "Set up", onclick: () => openSetUp({ on: false, done: redraw }) }) }),
  ];
  const section = group({ title: "Two-step sign-in" }, rows);
  host.replaceChildren(section, el("p", { class: "set-note", text: "On this computer itself, Kairos never asks for a code." }));
  return true;
}

// The Account panel's single row that links here.
export function accountRow(state, openRemote) {
  return group({ title: "Two-step sign-in" }, [row({ title: "Two-step sign-in",
    description: state.on ? "On. Change it in Remote access." : "Off. Set it up in Remote access.",
    control: pill(state.on ? "On" : "Off", state.on ? "ok" : "muted") }, openRemote)]);
}

function progress(step) {
  return el("div", { class: "two-step-progress", "aria-hidden": "true" },
    [1, 2, 3].map(n => el("span", { class: n <= step ? "is-done" : "" })));
}

function card(title, { onClose } = {}) {
  const body = el("div", { class: "two-step-sheet" });
  const dialog = openPanelDialog({ title, body, className: "two-step-dialog", group: "two-step", onClose });
  return { dialog, body };
}

function passwordStep(body, { on, onProof, onCancel }) {
  const password = el("input", { type: "password", autocomplete: "current-password", "aria-label": "Password", class: "two-step-field" });
  const error = codeError();
  const boxes = on ? codeBoxes({ label: "6-digit code from your app" }) : null;
  const go = el("button", { type: "submit", class: "btn primary", text: "Continue" });
  const form = el("form", { class: "two-step-form" }, [
    el("p", { class: "two-step-line", text: "First, your password, so nobody at an open computer can do this for you." }),
    password, on ? el("p", { class: "two-step-line", text: "And a code from your app now in use." }) : null, boxes?.node, error.node,
    el("div", { class: "two-step-actions" }, [el("button", { type: "button", class: "btn", text: "Cancel", onclick: onCancel }), go]),
  ]);
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (go.disabled) return;
    go.disabled = true; error.show("");
    try {
      const { proof } = await api("/api/auth/reauth", { method: "POST", toast: false,
        body: JSON.stringify({ password: password.value, totp_code: on ? boxes.value() : null }) });
      password.value = "";
      onProof({ "X-Kairos-Reauth": proof });
    } catch (e) {
      error.show(/^429/.test(e.message) ? "Too many tries. Wait a few minutes, then try again." : "Check your password" + (on ? " and code." : "."));
      boxes?.clear(); password.focus();
    } finally { go.disabled = false; }
  });
  body.replaceChildren(progress(1), form);
  password.focus();
}

function scanStep(body, { headers, onConnected, onBack }) {
  const error = codeError();
  const check = el("button", { type: "submit", class: "btn primary", text: "Check code", disabled: true });
  const boxes = codeBoxes({ onChange: (v) => { check.disabled = v.length !== 6; if (v) error.show(""); } });
  const qr = el("div", { class: "two-step-qr" });
  const key = el("span", { class: "two-step-key-text" });
  const link = el("a", { class: "two-step-applink", text: "Open in your authenticator app" });
  let secret = "";
  const copy = el("button", { type: "button", class: "two-step-copy", "aria-label": "Copy the key", title: "Copy",
    onclick: async () => { await navigator.clipboard.writeText(secret); toast("Key copied", "success"); } });
  const form = el("form", { class: "two-step-form" }, [
    el("div", { class: "two-step-scan" }, [qr, el("div", { class: "two-step-scan-text" }, [
      el("div", { class: "two-step-strong", text: "Scan this with your authenticator app" }),
      el("p", { class: "two-step-line", text: "Any app works: the one on your phone, or your password manager." }),
      el("p", { class: "two-step-line", text: "Can't scan? Enter this key instead:" }),
      el("div", { class: "two-step-key" }, [key, copy]), link,
    ])]),
    el("p", { class: "two-step-line", text: "Then type the 6-digit code it shows" }), boxes.node, error.node,
    el("div", { class: "two-step-actions" }, [el("button", { type: "button", class: "two-step-link", text: "Back", onclick: onBack }), check]),
  ]);
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (check.disabled) return;
    check.disabled = true;
    try {
      const result = await api("/api/auth/totp/confirm", { method: "POST", toast: false, body: JSON.stringify({ code: boxes.value() }) });
      secret = ""; key.textContent = ""; qr.replaceChildren(); link.removeAttribute("href");
      onConnected(result);
    } catch (e) {
      boxes.wrong(); error.show(/^429/.test(e.message) ? "Too many tries. Wait a few minutes, then try again." : wrongCodeText(NaN));
    }
  });
  body.replaceChildren(progress(2), form);
  api("/api/auth/totp/enroll", { method: "POST", headers, toast: false }).then((res) => {
    const uri = res.provisioning_uri;
    secret = decodeURIComponent((/[?&]secret=([^&]+)/.exec(uri) || [])[1] || "");
    key.textContent = secret.replace(/(.{4})(?=.)/g, "$1 ");
    link.href = uri;
    try { qr.replaceChildren(qrSvg(qrEncode(uri).matrix, { pixels: 168, label: "QR code for your authenticator app" })); }
    catch { qr.replaceChildren(); }
    boxes.focus();
  }).catch((e) => { error.show(e.message.replace(/^\d+: /, "")); });
}

function codesStep(body, codes, { connected, onDone }) {
  const text = codes.join("\n");
  const saved = el("input", { type: "checkbox", id: "two-step-saved" });
  const done = el("button", { type: "button", class: "btn primary", text: "Done", disabled: true, onclick: onDone });
  saved.addEventListener("change", () => { done.disabled = !saved.checked; });
  const download = () => {
    const url = URL.createObjectURL(new Blob([`Kairos recovery codes\n\n${text}\n\nEach works once.\n`], { type: "text/plain" }));
    const a = el("a", { href: url, download: "kairos-recovery-codes.txt" });
    document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  const print = () => {
    const frame = el("iframe", { class: "two-step-print-frame", "aria-hidden": "true", tabindex: "-1" });
    document.body.append(frame);
    const doc = frame.contentDocument;
    doc.body.style.font = "14px monospace";
    const pre = doc.createElement("pre"); pre.textContent = `Kairos recovery codes\n\n${text}\n\nEach works once.`;
    doc.body.append(pre);
    frame.contentWindow.print();
    setTimeout(() => frame.remove(), 1000);
  };
  body.replaceChildren(
    connected ? progress(3) : null,
    connected ? el("p", { class: "two-step-ok", text: "Your app is connected." }) : null,
    el("div", { class: "two-step-strong", text: "Save your recovery codes" }),
    el("p", { class: "two-step-line", text: "If you lose your phone, one of these signs you in. Each works once. They won't be shown again." }),
    el("ol", { class: "two-step-codes", "aria-label": "Recovery codes" }, codes.map(c => el("li", { text: c }))),
    el("div", { class: "two-step-code-actions" }, [
      el("button", { type: "button", class: "btn", text: "Copy", onclick: async () => { await navigator.clipboard.writeText(text); toast("Codes copied", "success"); } }),
      el("button", { type: "button", class: "btn", text: "Save as a file", onclick: download }),
      el("button", { type: "button", class: "btn", text: "Print", onclick: print }),
    ]),
    el("label", { class: "two-step-check", for: "two-step-saved" }, [saved, el("span", { text: "I saved these somewhere safe" })]),
    el("div", { class: "two-step-actions" }, [el("span"), done]),
  );
}

export function openSetUp({ on, done }) {
  let finished = false;
  const { dialog, body } = card(on ? "Change the app" : "Set up two-step sign-in", { onClose: () => { if (finished) done(); } });
  const step1 = () => passwordStep(body, { on, onCancel: () => dialog.close(), onProof: step2 });
  const step2 = (headers) => scanStep(body, { headers, onBack: step1, onConnected: (result) => {
    finished = true;
    if (result.recovery_codes?.length) {
      codesStep(body, result.recovery_codes, { connected: true, onDone: () => {
        dialog.close(); toast(on ? "Your new app is connected" : "Two-step sign-in is on", "success");
      } });
    } else { dialog.close(); toast(on ? "Your new app is connected" : "Two-step sign-in is on", "success"); }
  } });
  step1();
}

function openNewCodes(done) {
  let made = false;
  const { dialog, body } = card("Make new recovery codes", { onClose: () => { if (made) done(); } });
  passwordStep(body, { on: true, onCancel: () => dialog.close(), onProof: async (headers) => {
    try {
      const { recovery_codes } = await api("/api/auth/two-step/recovery-codes", { method: "POST", headers, toast: false });
      made = true;
      codesStep(body, recovery_codes, { connected: false, onDone: () => { dialog.close(); toast("New recovery codes made", "success"); } });
    } catch (e) { toast(e.message.replace(/^\d+: /, ""), "error"); dialog.close(); }
  } });
  body.querySelector(".two-step-progress")?.remove();
  body.querySelector(".two-step-line").textContent = "Your password and a code first. The old codes stop working.";
}

function openTurnOff(done) {
  const { dialog, body } = card("Turn off two-step sign-in?");
  const password = el("input", { type: "password", autocomplete: "current-password", "aria-label": "Password", class: "two-step-field" });
  const error = codeError();
  const off = el("button", { type: "submit", class: "btn danger", text: "Turn off" });
  const boxes = codeBoxes({ label: "A code from your app, or a recovery code" });
  // A recovery code pasted into the boxes goes here instead (letters, a dash).
  let recovery = "";
  boxes.node.addEventListener("paste", (event) => {
    const pasted = (event.clipboardData?.getData("text") || "").trim();
    if (/[A-Za-z]/.test(pasted)) { event.preventDefault(); event.stopPropagation(); recovery = pasted; error.show("Recovery code pasted."); }
  }, true);
  const form = el("form", { class: "two-step-form" }, [
    el("p", { class: "two-step-line", text: "Signing in from your phone or another computer will need only your password. Your recovery codes stop working." }),
    password,
    el("p", { class: "two-step-line", text: "A code from your app, or a recovery code" }), boxes.node, error.node,
    el("div", { class: "two-step-actions" }, [el("button", { type: "button", class: "btn", text: "Keep it on", onclick: () => dialog.close() }), off]),
  ]);
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (off.disabled) return;
    off.disabled = true;
    try {
      await api("/api/auth/two-step/disable", { method: "POST", toast: false,
        body: JSON.stringify({ password: password.value, code: recovery || boxes.value() }) });
      password.value = ""; recovery = "";
      dialog.close(); toast("Two-step sign-in is off", "success"); done();
    } catch (e) {
      recovery = ""; boxes.wrong();
      error.show(/^429/.test(e.message) ? "Too many tries. Wait a few minutes, then try again." : "Check your password and code.");
    } finally { off.disabled = false; }
  });
  body.replaceChildren(form);
  password.focus();
}
