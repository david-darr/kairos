import { api, el, openPanelDialog } from "./api.js";
import { field } from "./settingsKit.js";

export async function requestRecentAuth(title, { localBackup = false } = {}) {
  const status = await api("/api/auth/status", { cache: "no-store" });
  if (localBackup && !status.auth_enabled) return {};

  return new Promise(resolve => {
    const password = el("input", { type: "password", autocomplete: "current-password", required: "", "aria-label": "Current password" });
    const code = el("input", { inputmode: "numeric", autocomplete: "one-time-code", maxlength: "6", pattern: "[0-9]{6}",
      required: "", "aria-label": "Authenticator code" });
    const error = el("div", { class: "set-error", role: "alert" });
    const cancel = el("button", { type: "button", class: "btn", text: "Cancel", onclick: () => dialog.close() });
    const submit = el("button", { type: "submit", class: "btn primary", text: "Continue" });
    const form = el("form", {}, [field("Current password", password),
      status.totp_enabled ? field("Authenticator code", code) : null,
      error, el("div", { class: "set-row-actions" }, [cancel, submit])]);
    const dialog = openPanelDialog({ title, body: form, initialFocus: password, group: "recent-auth",
      onClose: () => { password.value = ""; code.value = ""; resolve(null); } });
    form.addEventListener("submit", async event => {
      event.preventDefault();
      if (submit.disabled) return;
      submit.disabled = true;
      error.textContent = "";
      try {
        const { proof } = await api("/api/auth/reauth", { method: "POST", toast: false, signal: dialog.signal,
          body: JSON.stringify({ password: password.value, totp_code: status.totp_enabled ? code.value : null }) });
        resolve({ "X-Kairos-Reauth": proof });
        dialog.close();
      } catch (e) {
        if (dialog.signal.aborted) return;
        error.textContent = e.message.replace(/^\d+: /, "");
        if (status.totp_enabled) { code.value = ""; code.focus(); }
      } finally {
        submit.disabled = false;
      }
    });
  });
}
