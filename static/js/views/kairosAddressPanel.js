// Settings > Remote access > Kairos address: a name, one Create button and the account password give this computer its
// own address, <name>.kairos-agents.com, through Cloudflare (core/remote_address.py, plan unit U6). The account needs
// two-step sign-in on. The person check runs invisibly in a frame inside the Create window and shows only if
// Cloudflare needs a click; Kairos decides it passed by asking the address service, never by the frame's message.
// Built from the Settings kit's own parts (settingsKit.js): rows, switches, pills, Kairos buttons and fields.
import { api, el, toast, confirmDialog, openPanelDialog } from "../api.js";
import { group, row, field, toggle, pill, note } from "../settingsKit.js";

const BASE = "/api/remote/tunnel";
// Changes carry this header, which only the app's own pages send (routes/remote_routes.py browser_admin).
const send = (path, method = "POST", body) => api(`${BASE}${path}`, {
  method,
  headers: { "Content-Type": "application/json", "X-Kairos-Remote": "1" },
  body: body === undefined ? undefined : JSON.stringify(body),
});

const STATE_PILLS = {
  live: ["Live", "ok"],
  starting: ["Starting", "muted"],
  reconnecting: ["Reconnecting", "warn"],
  waiting: ["Waiting", "warn"],
  off: ["Off", "muted"],
};

const PRIVACY = "Cloudflare carries this traffic and can technically read it, like most websites you use.";

function textInput(value = "", attrs = {}) {
  return el("input", { type: "text", value, spellcheck: "false", autocomplete: "off", ...attrs });
}

function button(text, onClick, cls = "btn") {
  const b = el("button", { class: cls, type: "button", text });
  b.addEventListener("click", async () => {
    const label = b.textContent;
    b.disabled = true;
    b.setAttribute("aria-busy", "true");
    try {
      await onClick(b);
    } catch {
      // api() has already shown the reason.
    } finally {
      if (b.isConnected) {
        b.disabled = false;
        b.removeAttribute("aria-busy");
        if (b.textContent !== label && !b.dataset.keepLabel) b.textContent = label;
      }
    }
  });
  return b;
}

export async function renderKairosAddress(container) {
  let timer = null;
  const stop = () => clearTimeout(timer);

  async function refresh() {
    stop();
    if (!container.isConnected && container.dataset.mounted) return;
    container.dataset.mounted = "1";
    let s;
    try {
      s = await api(`${BASE}/status`);
    } catch (e) {
      container.replaceChildren(note(`Couldn't read the Kairos address: ${e.message}`, "set-error"));
      return;
    }
    container.replaceChildren(...view(s));
    // While it is on, the state is read again every 10 seconds so Live and Reconnecting stay true.
    if (s.enabled) timer = setTimeout(() => container.isConnected && refresh(), 10000);
  }

  function view(s) {
    const title = "Kairos address";
    const description = "Reach this Kairos from any browser or your phone, anywhere, at your own address. No extra app, no Cloudflare account.";
    // An account without two-step sign-in sees the form with Create switched off and the way to turn it on (getAddress),
    // not the bare refusal. Any other reason (no accounts yet, another admin without two-step) is still a refusal.
    const needsTwoStep = s.accounts_ready && !s.two_step && !s.token_saved && !s.revoked;
    if (s.refusal && !needsTwoStep) {
      return [group({ title, description }, [row({ title: "Not available yet", description: s.refusal })])];
    }
    if (s.revoked) {
      return [group({ title, description }, [row({
        title: [el("span", { text: s.hostname || "Your address" }), pill("Turned off", "error")],
        description: "Kairos turned this address off. Kairos still works on this computer. Release the address to start again.",
        control: button("Release", async () => { await send("/disable", "POST", { release: true }); await refresh(); }, "btn danger"),
      })])];
    }
    if (s.token_saved) return haveAddress(s, title, description);
    return getAddress(s, title, description);
  }

  function haveAddress(s, title, description) {
    const h = s.health || {};
    const [label, tone] = s.enabled ? (STATE_PILLS[h.state] || STATE_PILLS.starting) : STATE_PILLS.off;
    const url = s.hostname ? `https://${s.hostname}` : null;
    const lines = [];
    if (url) lines.push(el("div", { class: "set-mono", text: url }));
    if (s.enabled && h.state !== "live" && h.last_error) lines.push(el("div", { text: h.last_error }));
    if (s.enabled && h.state === "reconnecting") lines.push(el("div", { text: "Kairos checks every 30 seconds and reconnects on its own." }));
    if (s.tunnel_missing) lines.push(el("div", { text: "Cloudflare no longer has this address's tunnel. Release the address and get a new one." }));
    if (h.restarts) lines.push(el("div", { class: "meta", text: `Reconnected ${h.restarts} time${h.restarts === 1 ? "" : "s"} since it was turned on.` }));

    const onOff = toggle({
      checked: !!s.enabled,
      label: "Kairos address on",
      onChange: async (on) => {
        await send(on ? "/enable" : "/disable");
        toast(on ? "Kairos address on" : "Kairos address off", "success");
        await refresh();
      },
    });
    const rows = [row({
      title: [el("span", { text: s.enabled ? "Your Kairos address is on" : "Your Kairos address is off" }), pill(label, tone)],
      description: lines,
      control: [
        url ? button("Copy link", async () => { await navigator.clipboard.writeText(url); toast("Link copied", "success"); }) : null,
        onOff,
      ],
    })];

    if (!s.manual) {
      const nameInput = textInput(s.name || "", { "aria-label": "New name", maxlength: "32" });
      rows.push(field("Name", [nameInput, button("Rename", async () => {
        const name = nameInput.value.trim().toLowerCase();
        if (!name || name === s.name) return;
        await send("/rename", "POST", { name });
        toast("Address renamed. The old name is kept for you for 30 days.", "success");
        await refresh();
      })], "3 to 32 letters, digits and hyphens. You can rename once a day."));
      rows.push(row({
        title: "New tunnel token",
        description: "Use this if you think the token was copied. The old one stops working at once.",
        control: button("Make a new token", async () => { await send("/rotate"); toast("New token saved", "success"); await refresh(); }),
      }));
    }
    rows.push(row({
      title: "Release this address",
      description: s.manual ? "Forget the tunnel token saved here." : "Turns the address off and gives the name back. It is kept for this computer for 30 days.",
      control: button("Release", async () => {
        const yes = await confirmDialog({
          title: "Release your Kairos address?",
          message: "Phones and browsers using it will stop reaching this computer. Kairos keeps working here.",
          confirmLabel: "Release",
          danger: true,
        });
        if (!yes) return;
        await send("/disable", "POST", { release: true });
        toast("Address released", "success");
        await refresh();
      }, "btn danger"),
    }));
    return [group({ title, description }, rows), note(PRIVACY)];
  }

  function getAddress(s, title, description) {
    if (s.binary && !s.binary.supported) {
      return [group({ title, description }, [row({ title: "Not available on this computer", description: "Cloudflare's connector does not run on this kind of computer yet." })])];
    }
    const nameInput = textInput(s.suggestion || "", { "aria-label": "Address name", maxlength: "32" });
    const help = () => `Your address will be https://${nameInput.value.trim().toLowerCase() || "name"}.kairos-agents.com. 3 to 32 letters, digits and hyphens.`;
    const create = button("Create", () => {
      const name = nameInput.value.trim().toLowerCase();
      const problem = nameProblem(name);
      if (problem) { toast(problem, "error"); nameInput.focus(); return; }
      openCreateDialog(s, name, create);
    }, "btn primary");
    const rows = [field("Name", [nameInput, create], help())];
    nameInput.addEventListener("input", () => {
      const line = nameInput.closest(".set-row")?.querySelector(".set-row-description");
      if (line) line.textContent = help();
    });
    if (!s.two_step) {
      create.disabled = true;
      create.dataset.locked = "1";
      rows.push(row({
        title: "Turn on two-step sign-in to create your Kairos address",
        description: "Your address is open to the internet, so your account needs a second step to sign in.",
        control: el("button", { type: "button", class: "btn", text: "Set up two-step sign-in",
          onclick: () => import("./settings.js").then((m) => m.openSettingsWindow("account")) }),
      }));
    }
    return [group({ title, description }, rows), manualToken(s), note(PRIVACY)];
  }

  // The Create window: the password, then progress, then the address (or what went wrong, in plain words).
  function openCreateDialog(s, firstName, opener) {
    const connectOrigin = new URL(s.connect_url).origin;
    let name = firstName;
    let closed = false;
    let ticking = null;
    let frame = null;
    const body = el("div", { class: "kairos-create" });
    const status = el("div", { class: "kairos-create-status", role: "status", "aria-live": "polite" });
    const error = el("div", { class: "set-error", role: "alert" });
    const dialog = openPanelDialog({ title: "Create your Kairos address", body, className: "kairos-create-panel", opener, group: "kairos-address-create",
      onClose: () => { closed = true; clearTimeout(ticking); window.removeEventListener("message", onMessage); },
    });

    // The check page tells us only how it is going. Only the address service's own frame is listened to.
    function onMessage(event) {
      if (event.origin !== connectOrigin || !frame || event.source !== frame.contentWindow) return;
      const data = event.data || {};
      if (data.kairos !== "address-check") return;
      if (data.state === "needs-interaction" || data.state === "error") {
        frame.classList.add("revealed");
        status.textContent = "Cloudflare needs one click from you.";
      }
    }
    window.addEventListener("message", onMessage);

    const PHASES = {
      installing: "Downloading Cloudflare's connector, then checking it...",
      checking: "Checking...",
      creating: "Creating your address...",
      starting: "Starting your address...",
    };

    function watch() {
      clearTimeout(ticking);
      if (closed) return;
      ticking = setTimeout(async () => {
        try {
          const now = await api(`${BASE}/status`);
          if (closed) return;
          if (now.creating && PHASES[now.creating] && !frame?.classList.contains("revealed")) status.textContent = PHASES[now.creating];
          const url = now.claim?.pending && now.creating === "checking" ? now.claim.verify_url : null;
          if (url && !frame && url.startsWith(`${connectOrigin}/v1/claims/`)) {
            frame = el("iframe", { class: "kairos-check-frame", title: "Cloudflare check", src: `${url}?embed=1`, referrerpolicy: "no-referrer" });
            body.append(frame);
          }
        } catch { /* a short hiccup: the next tick tries again */ }
        watch();
      }, 1200);
    }

    function askPassword(message = "") {
      const password = el("input", { type: "password", autocomplete: "current-password", required: "", "aria-label": "Account password" });
      error.textContent = message;
      const cancel = el("button", { type: "button", class: "btn", text: "Cancel", onclick: () => dialog.close() });
      const submit = el("button", { type: "submit", class: "btn primary", text: "Create" });
      const form = el("form", {}, [
        el("p", { class: "muted", text: `Enter your account password to create https://${name}.kairos-agents.com.` }),
        field("Password", password), error, el("div", { class: "set-row-actions" }, [cancel, submit]),
      ]);
      form.addEventListener("submit", (event) => { event.preventDefault(); run(password.value); password.value = ""; });
      body.replaceChildren(form);
      password.focus();
    }

    function askName(message) {
      const input = textInput(name, { "aria-label": "Address name", maxlength: "32" });
      error.textContent = message;
      const cancel = el("button", { type: "button", class: "btn", text: "Cancel", onclick: () => dialog.close() });
      const submit = el("button", { type: "submit", class: "btn primary", text: "Try this name" });
      const form = el("form", {}, [field("Name", input, "3 to 32 letters, digits and hyphens."), error, el("div", { class: "set-row-actions" }, [cancel, submit])]);
      form.addEventListener("submit", (event) => {
        event.preventDefault();
        const next = input.value.trim().toLowerCase();
        const problem = nameProblem(next);
        if (problem) { error.textContent = problem; return; }
        name = next;
        run(null);   // the password was already accepted a moment ago
      });
      body.replaceChildren(form);
      input.focus();
      input.select();
    }

    async function run(password) {
      error.textContent = "";
      frame = null;
      status.textContent = "Checking...";
      body.replaceChildren(status);
      watch();
      try {
        const res = await fetch(`${BASE}/create`, {
          method: "POST",
          headers: { "Content-Type": "application/json", "X-Kairos-Remote": "1" },
          body: JSON.stringify(password ? { name, password } : { name }),
        });
        const data = await res.json().catch(() => ({}));
        clearTimeout(ticking);
        if (!res.ok) return failed(res.status, data.detail || res.statusText);
        toast(`Your Kairos address is https://${data.hostname}`, "success");
        if (closed) return refresh();
        body.replaceChildren(...[
          el("p", { text: data.started ? "Your Kairos address is ready and on:" : "Your Kairos address is made, but it did not start yet:" }),
          el("div", { class: "set-mono", text: `https://${data.hostname}` }),
          data.started ? null : el("p", { class: "set-error", text: data.error || "Turn it on from Settings." }),
          el("div", { class: "set-row-actions" }, [el("button", { type: "button", class: "btn primary", text: "Done", onclick: () => dialog.close() })]),
        ].filter(Boolean));
        await refresh();
      } catch {
        clearTimeout(ticking);
        if (!closed) askAgain("Couldn't reach Kairos. Try again.");
      }
    }

    function failed(code, detail) {
      if (closed) return;
      const text = typeof detail === "string" ? detail : "That didn't work. Try again.";
      if (code === 403 && /password/i.test(text)) return askPassword(text);
      if (code === 429) return askPassword(text);
      if (code === 400 && /name/i.test(text)) return askName(text);
      if (code === 409 && /taken|name/i.test(text)) return askName(text);
      askAgain(text);
    }

    // Anything else (Cloudflare busy, the check timing out): say so, and offer to try again with the same name.
    function askAgain(text) {
      error.textContent = text;
      body.replaceChildren(error, el("div", { class: "set-row-actions" }, [
        el("button", { type: "button", class: "btn", text: "Close", onclick: () => dialog.close() }),
        el("button", { type: "button", class: "btn primary", text: "Try again", onclick: () => run(null) }),
      ]));
    }

    askPassword();
  }

  // The same first look the server takes (core/remote_address.py name_problem); the address service has the last word.
  function nameProblem(name) {
    if (name.length < 3 || name.length > 32) return "A name is 3 to 32 characters long.";
    if (!/^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/.test(name)) return "A name can use letters, digits and hyphens, and cannot start or end with a hyphen.";
    return null;
  }

  function manualToken(s) {
    const tokenInput = el("input", { type: "password", autocomplete: "off", "aria-label": "Tunnel token", placeholder: "Tunnel token" });
    const hostInput = textInput("", { "aria-label": "Its address", placeholder: "kairos.example.com" });
    return group({ title: "Your own Cloudflare tunnel", description: `If you made a tunnel in your own Cloudflare account, paste its token here instead. Point its route at http://127.0.0.1:${s.port}.` }, [
      field("Token", tokenInput, "Kept encrypted on this computer. Kairos never shows it again."),
      field("Address", hostInput, "The address you routed to this tunnel."),
      row({ title: "", control: button("Save token", async () => {
        await send("/token", "PUT", { token: tokenInput.value.trim(), hostname: hostInput.value.trim() || null });
        tokenInput.value = "";
        toast("Token saved", "success");
        await refresh();
      }) }),
    ]);
  }

  await refresh();
  return stop;
}
