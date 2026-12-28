// Settings → Remote access → Two-step sign-in (Designs/Two-factor/spec.md, host feature two_step_signin).
// The gold notice, the Off and On rows, the three-step set-up card, new recovery codes and turning it off. Every change
// goes through the existing auth routes and the recent-password check. The key, the QR and the codes live only in
// the open card: never logged, never kept, never shown again once it closes.
import { api, el, openPanelDialog, toast } from "./api.js";
import { group, pill, row } from "./settingsKit.js";
import { qrEncode, qrSvg } from "./qrCode.js";
import { codeBoxes, codeError, recoveryInput, recoverySwitch, wrongCodeText } from "./twoStepCode.js";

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
  const lastCode = state.last_code_reset > 0;    // this session just signed in with the last recovery code (F108): the server's word, and it checks again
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
      description: `On${state.since ? ` since ${since(state.since)}` : ""}. Every sign-in asks for a code.`,
      control: pill("On", "ok") }),
    row({ title: "Recovery codes", cls: state.recovery_left <= LOW ? "two-step-low" : "",
      description: state.recovery_left <= LOW
        ? `Only ${state.recovery_left} left. Make new codes.`
        : `${state.recovery_left} of ${state.recovery_total} left. Each works once, if you lose your phone.`,
      control: el("button", { type: "button", class: "btn", text: "Make new codes", onclick: () => openNewCodes(redraw) }) }),
    row({ title: "Change the app", description: `Move two-step sign-in to a new phone.${state.recovery_left ? " Lost the old one? Use a recovery code."
      : lastCode ? " You used your last recovery code: for a few minutes your password is enough." : ""}`,
      control: el("button", { type: "button", class: "btn", text: "Change", onclick: () => openSetUp({ on: true, recovery: state.recovery_left > 0, lastCode, done: redraw }) }) }),
    row({ title: "Turn off two-step sign-in",
      control: el("button", { type: "button", class: "btn two-step-off", text: "Turn off", onclick: () => openTurnOff(redraw, state.recovery_left > 0) }) }),
  ] : [
    row({ title: "Authenticator app", description: "Off. Signing in needs only your password.",
      control: el("button", { type: "button", class: "btn", text: "Set up", onclick: () => openSetUp({ on: false, done: redraw }) }) }),
  ];
  const section = group({ title: "Two-step sign-in" }, rows);
  host.replaceChildren(section);
  return true;
}

// The Account panel's single row that links here.
export function accountRow(state, openRemote) {
  return group({ title: "Two-step sign-in" }, [row({ title: "Two-step sign-in",
    description: state.on ? "On. Change it in Remote access." : "Off. Set it up in Remote access.",
    control: pill(state.on ? "On" : "Off", state.on ? "ok" : "muted") }, openRemote)]);
}

const said = e => e.message.replace(/^\d+: /, "");     // the server's own words

function progress(step) {
  return el("div", { class: "two-step-progress", "aria-hidden": "true" },
    [1, 2, 3].map(n => el("span", { class: n <= step ? "is-done" : "" })));
}

function card(title, { onClose } = {}) {
  const body = el("div", { class: "two-step-sheet" });
  const dialog = openPanelDialog({ title, body, className: "two-step-dialog", group: "two-step", onClose });
  return { dialog, body };
}

// The app's six boxes, and, where `recovery` says one may stand in, a recovery code in their place: `ask` is the line over it.
function secondCode({ line, ask, recovery }) {
  const boxes = codeBoxes({ label: "6-digit code from your app" });
  const step = (text, node) => el("div", { class: "two-step-form" }, [el("p", { class: "two-step-line", text }), node]);
  const app = step(line, boxes.node), input = recovery ? recoveryInput() : null;
  const swap = input ? recoverySwitch({ app, recovery: step(ask, input), input, focusApp: () => boxes.focus() }) : null;
  return {
    nodes: [app, swap?.link],
    using: () => !!swap?.using(),
    code: () => boxes.value(), recovery: () => input?.value || "",
    wrong: () => { boxes.wrong(); if (input) { input.value = ""; input.classList.add("is-wrong"); if (swap.using()) input.focus(); } },
    clear: () => { boxes.clear(); if (input) input.value = ""; },
    problem: () => swap?.using() ? "Check your password and recovery code. Each code works once." : "Check your password and code.",
  };
}

// `lastCode`: in the minutes after signing in with the last recovery code a new app asks for the password alone.
function passwordStep(body, { on, recovery = false, lastCode = false, cancelText = "Cancel", onProof, onCancel }) {
  const password = el("input", { type: "password", autocomplete: "current-password", "aria-label": "Password", class: "two-step-field" });
  const error = codeError();
  const second = on && !lastCode ? secondCode({ line: "And a code from your app now in use.", recovery,
    ask: "And one of the recovery codes you saved. When the new app is connected, the old app and your old codes stop working." }) : null;
  const go = el("button", { type: "submit", class: "btn primary", text: "Continue" });
  const form = el("form", { class: "two-step-form" }, [
    el("p", { class: "two-step-line", text: "First, your password, so nobody at an open computer can do this for you." }),
    password, ...(second?.nodes || []),
    lastCode ? el("p", { class: "two-step-line", text: "When the new app is connected, the old app stops working and you get new recovery codes." }) : null, error.node,
    el("div", { class: "two-step-actions" }, [el("button", { type: "button", class: "btn", text: cancelText, onclick: onCancel }), go]),
  ]);
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (go.disabled) return;
    go.disabled = true; error.show("");
    try {
      const answer = await api("/api/auth/reauth", { method: "POST", toast: false, body: JSON.stringify(second?.using()
        ? { password: password.value, recovery_code: second.recovery(), purpose: "reset" } : lastCode ? { password: password.value, purpose: "reset" } : { password: password.value, totp_code: second ? second.code() : null }) });
      password.value = ""; second?.clear();
      onProof({ "X-Kairos-Reauth": answer.proof });
    } catch (e) {
      error.show(/^429/.test(e.message) ? "Too many tries. Wait a few minutes, then try again." : second ? second.problem() : lastCode ? said(e) : "Check your password.");
      second?.wrong(); password.focus();
    } finally { go.disabled = false; }
  });
  body.replaceChildren(progress(1), form);
  password.focus();
}

// `onLeave` (after the last recovery code): once the five minutes are over nothing can be started again, so Back first asks
// the server, says so, and keeps the key on the page; only a second press leaves it.
function scanStep(body, { headers, onConnected, onBack, onLeave = null }) {
  const error = codeError();
  const back = el("button", { type: "button", class: "two-step-link", text: "Back", onclick: async () => {
    if (!onLeave) return onBack();
    if (back.dataset.over) return onLeave();
    back.disabled = true;
    try {
      if ((await readTwoStep())?.last_code_reset > 0) return onBack();
      back.dataset.over = "1"; back.textContent = "Leave";
      error.show("The five minutes after your sign-in are over. You can still finish with this key, but once you leave, you can't start again.");
    } catch { error.show("Kairos didn't answer. Check the connection and try again."); }
    finally { back.disabled = false; }
  } });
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
    el("div", { class: "two-step-actions" }, [back, check]),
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
      boxes.wrong(); error.show(/^429/.test(e.message) ? "Too many tries. Wait a few minutes, then try again." : /^403/.test(e.message) ? said(e) : wrongCodeText(NaN));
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
  body.replaceChildren(...[
    connected ? progress(3) : null,
    connected ? el("p", { class: "two-step-ok", text: "Your app is connected." }) : null,
    el("div", { class: "two-step-strong", text: "Save your recovery codes" }),
    el("p", { class: "two-step-line", text: "If you lose your phone, one of these signs you in, and one more sets up a new app. Each works once. They won't be shown again." }),
    el("ol", { class: "two-step-codes", "aria-label": "Recovery codes" }, codes.map(c => el("li", { text: c }))),
    el("div", { class: "two-step-code-actions" }, [
      el("button", { type: "button", class: "btn", text: "Copy", onclick: async () => { await navigator.clipboard.writeText(text); toast("Codes copied", "success"); } }),
      el("button", { type: "button", class: "btn", text: "Save as a file", onclick: download }),
      el("button", { type: "button", class: "btn", text: "Print", onclick: print }),
    ]),
    el("label", { class: "two-step-check", for: "two-step-saved" }, [saved, el("span", { text: "I saved these somewhere safe" })]),
    el("div", { class: "two-step-actions" }, [el("span"), done]),
  ].filter(Boolean));
}

// The three steps in `body`: Settings' card, or the sign-in page's after the last recovery code (twoStepSignIn.js).
export function setUpSteps(body, { on, recovery = false, lastCode = false, cancelText, onCancel, onConnected = () => {}, onDone }) {
  const step1 = () => passwordStep(body, { on, recovery, lastCode, cancelText, onCancel, onProof: step2 });
  const step2 = (headers) => scanStep(body, { headers, onBack: step1, onLeave: lastCode ? onCancel : null, onConnected: (result) => {
    onConnected();
    if (result.recovery_codes?.length) codesStep(body, result.recovery_codes, { connected: true, onDone }); else onDone();
  } });
  step1();
}

export function openSetUp({ on, recovery = false, lastCode = false, done }) {
  let finished = false;
  const { dialog, body } = card(on ? "Change the app" : "Set up two-step sign-in", { onClose: () => { if (finished) done(); } });
  setUpSteps(body, { on, recovery, lastCode, onCancel: () => dialog.close(), onConnected: () => { finished = true; },
    onDone: () => { dialog.close(); toast(on ? "Your new app is connected" : "Two-step sign-in is on", "success"); } });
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

function openTurnOff(done, recovery = false) {
  const { dialog, body } = card("Turn off two-step sign-in?");
  const password = el("input", { type: "password", autocomplete: "current-password", "aria-label": "Password", class: "two-step-field" });
  const error = codeError();
  const off = el("button", { type: "submit", class: "btn danger", text: "Turn off" });
  const second = secondCode({ line: "And a code from your app", ask: "And one of the recovery codes you saved", recovery });
  const form = el("form", { class: "two-step-form" }, [
    el("p", { class: "two-step-line", text: "Signing in will need only your password. Your recovery codes stop working." }),
    password,
    ...second.nodes, error.node,
    el("div", { class: "two-step-actions" }, [el("button", { type: "button", class: "btn", text: "Keep it on", onclick: () => dialog.close() }), off]),
  ]);
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (off.disabled) return;
    off.disabled = true;
    try {
      await api("/api/auth/two-step/disable", { method: "POST", toast: false,
        body: JSON.stringify(second.using() ? { password: password.value, recovery_code: second.recovery() } : { password: password.value, code: second.code() }) });
      password.value = "";
      dialog.close(); toast("Two-step sign-in is off", "success"); done();
    } catch (e) {
      second.wrong();
      error.show(/^429/.test(e.message) ? "Too many tries. Wait a few minutes, then try again." : second.problem());
    } finally { off.disabled = false; }
  });
  body.replaceChildren(form);
  password.focus();
}
