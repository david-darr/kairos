import { api, el, openPanelDialog } from "./api.js";
import { field } from "./settingsKit.js";
import { recoveryInput, recoverySwitch, sayRecoveryUsed } from "./twoStepCode.js";

// `message` and `confirmLabel` make it the question itself, drawn like the app's other questions (css/drawn-states.css):
// one box that says what happens, asks for the password and has the button that does it.
// `pairing`: whoever lost the authenticator app can confirm pairing the iPhone app with a recovery code instead, spent
// once (host feature two_step_signin: the status then says how many are left). No other question asked here takes one.
export async function requestRecentAuth(title, { localBackup = false, message = "", confirmLabel = "", pairing = false } = {}) {
  const status = await api("/api/auth/status", { cache: "no-store" });
  if (localBackup && !status.auth_enabled) return {};

  return new Promise(resolve => {
    const password = el("input", { type: "password", autocomplete: "current-password", required: "", "aria-label": "Current password" });
    const code = el("input", { inputmode: "numeric", autocomplete: "one-time-code", maxlength: "6", pattern: "[0-9]{6}",
      required: "", "aria-label": "Authenticator code" });
    const error = el("div", { class: "set-error", role: "alert" });
    const cancel = el("button", { type: "button", class: "btn", text: "Cancel", onclick: () => dialog.close() });
    const submit = el("button", { type: "submit", class: "btn primary", text: confirmLabel || "Continue" });
    const drawn = !!message;
    if (drawn) { cancel.className = "ds-btn"; submit.className = "ds-btn is-gold"; submit.setAttribute("form", "recent-auth-form"); }
    const ask = (label, input) => drawn ? el("label", { class: "ds-ask" }, [el("span", { text: label }), input]) : field(label, input);
    const recovery = recoveryInput();
    recovery.required = true; recovery.pattern = "[A-Z0-9]{4}-[A-Z0-9]{4}"; recovery.title = "A recovery code is 8 letters and digits";
    const app = status.totp_enabled ? ask("Authenticator code", code) : null;
    const swap = pairing && app && status.recovery_codes_left > 0
      ? recoverySwitch({ app, recovery: ask("Recovery code", recovery), input: recovery, focusApp: () => code.focus() }) : null;
    const form = el("form", { id: "recent-auth-form" }, [drawn ? el("p", { class: "muted", text: message }) : null,
      ask(drawn ? "Your password" : "Current password", password),
      app, swap?.link,
      error, drawn ? null : el("div", { class: "set-row-actions" }, [cancel, submit])].filter(Boolean));
    const dialog = openPanelDialog({ title, body: form, initialFocus: password, group: "recent-auth",
      ...(drawn ? { className: "confirm-panel ds-confirm", footer: el("div", {}, [cancel, submit]) } : {}),
      onClose: () => { password.value = ""; code.value = ""; recovery.value = ""; resolve(null); } });
    form.addEventListener("submit", async event => {
      event.preventDefault();
      if (submit.disabled) return;
      submit.disabled = true;
      error.textContent = "";
      try {
        const answer = await api("/api/auth/reauth", { method: "POST", toast: false, signal: dialog.signal, body: JSON.stringify(swap?.using()
          ? { password: password.value, recovery_code: recovery.value, purpose: "pairing" } : { password: password.value, totp_code: status.totp_enabled ? code.value : null }) });
        sayRecoveryUsed(answer);
        resolve({ "X-Kairos-Reauth": answer.proof });
        dialog.close();
      } catch (e) {
        if (dialog.signal.aborted) return;
        error.textContent = e.message.replace(/^\d+: /, "");
        if (swap?.using()) { recovery.value = ""; recovery.focus(); }
        else if (status.totp_enabled) { code.value = ""; code.focus(); }
      } finally {
        submit.disabled = false;
      }
    });
  });
}
