import { api, el } from "./api.js";
import { mountModelSetup } from "./modelSetup.js";
import { firstRunSwitch } from "./learningOffer.js";

// First-run wizard (David's ask, 2026-08-31) — shown once, in place of the
// normal sidebar+view shell, until settings.onboarding_complete is true.
// Reuses the same endpoints Settings/Cookbook already expose (vault-dir,
// Discord config) rather than any special onboarding-only API surface, so
// "set it up now" and "set it up later from Settings" are the exact same
// code path.
// An admin sets up the whole Kairos. A member only sets up their own space: no Discord, no Remote Access.
const ADMIN_STEPS = ["welcome", "model", "vault", "discord", "remote", "finish"];
const MEMBER_STEPS = ["welcome", "model", "vault", "finish"];

export async function run(overlay, identity, onComplete) {
  if (typeof identity === "function") { onComplete = identity; identity = { is_admin: true }; }
  identity = identity || {};
  const member = !identity.is_admin;
  const onMachine = !!(identity.is_admin || identity.machine_access);
  const STEPS = member ? MEMBER_STEPS : ADMIN_STEPS;
  let step = 0;
  // A member may not be able to read the install's settings; their own vault path is all this needs.
  let settings = await api("/api/settings").catch((error) => { if (!member) throw error; return { vault_dir: "" }; });
  let disposeGuide = null;
  let openAfter = null;   // the remote way chosen in the wizard: Settings > Remote access opens once setup is done
  // The learning switch on the last step (host feature learning_offer), already on for a new person; null while it is off.
  const learn = await firstRunSwitch();

  function renderStep() {
    disposeGuide?.(); disposeGuide = null;
    overlay.innerHTML = "";
    const card = el("div", { class: "glass bracket card onboarding-card" });
    card.classList.add('welcome-wizard-card');
    card.dataset.step = STEPS[step];
    const dots = el("div", { class: "onboarding-steps" });
    dots.setAttribute('aria-label', `Step ${step + 1} of ${STEPS.length}`);
    STEPS.forEach((_, i) => dots.appendChild(el("div", { class: "dot" + (i === step ? " active" : "") })));
    card.appendChild(dots);
    card.appendChild(STEP_RENDERERS[STEPS[step]](card));
    for (const input of card.querySelectorAll('input[placeholder], textarea[placeholder]')) {
      if (card.classList.contains('onboarding-model-card')) continue; // modelSetup owns its fields.
      input.setAttribute('aria-label', input.placeholder);
      input.before(el('span', { class: 'welcome-field-label', hidden: true, text: input.type === 'password' ? 'Bot token' : input.tagName === 'TEXTAREA' ? 'About you' : input.placeholder }));
    }
    overlay.appendChild(card);
  }

  function goTo(i) { step = i; renderStep(); }
  const go = (name) => goTo(STEPS.indexOf(name));

  const STEP_RENDERERS = {
    welcome: () => el("div", {}, [
      el("h2", { text: member ? `Welcome, ${identity.username || "there"}` : "Not more time. The right time." }),
      el("div", { class: "sub", text: member
        ? "This is your own space on this Kairos: your own chats, notes, bots and settings, kept apart from everyone else's. You also have your own Kip, your front desk bot, waiting in Bots. Let's pick a model and set up your notes. You can change these choices later."
        : "Let's get Kairos set up on this machine. We'll help you choose a model and connect your memory. You can change these choices later." }),
      el("div", { class: "onboarding-actions" }, [
        el("div", {}),
        el("button", { class: "btn", text: "Get Started", onclick: () => go("model") }),
      ]),
    ]),

    model: (card) => {
      card.classList.add("onboarding-model-card");
      const host = el("div");
      const wrap = el("div", {}, [el("h2", { text: "Choose how Kairos thinks" }), host,
        el("div", { class: "onboarding-actions" }, [
          el("button", { class: "btn", text: "Back", onclick: () => go("welcome") }),
          el("button", { class: "btn quiet", text: "Skip for now", onclick: () => go("vault") }),
          el("button", { class: "btn", text: "Continue", onclick: () => go("vault") }),
        ]),
      ]);
      disposeGuide = mountModelSetup(host, { identity });
      return wrap;
    },

    vault: () => {
      const pathEl = el("div", { class: "meta", style: "margin:10px 0;", text: settings.vault_dir || "" });
      const pickBtn = el("button", { class: "btn", text: "Choose Existing Vault..." });
      if (!window.jarvis) {
        pickBtn.disabled = true;
        pickBtn.title = "Folder picking is only available in the desktop app";
      }
      pickBtn.addEventListener("click", async () => {
        const picked = await window.jarvis.pickVaultFolder();
        if (!picked) return;
        await api("/api/settings/vault-dir", { method: "POST", body: JSON.stringify({ path: picked }) });
        settings = await api("/api/settings");
        pathEl.textContent = settings.vault_dir;
        questionnaireWrap.style.display = "none";
      });

      // Questionnaire (David's ask 2026-08-31) — only relevant if the user
      // doesn't already have a vault to point at; builds folder structure +
      // a personalized index instead of the generic scaffold. Hidden until
      // "Build My Vault" is clicked so the default path (skip straight to
      // Discord) stays a single click, same as before this change.
      const AREAS = [
        ["work", "Work & Projects"],
        ["health", "Health & Fitness"],
        ["finances", "Finances"],
        ["learning", "Learning"],
        ["home", "Home & Family"],
      ];
      const checkboxes = AREAS.map(([key, label]) => {
        const cb = el("input", { type: "checkbox", value: key });
        return { key, cb, row: el("label", { style: "display:flex;align-items:center;gap:8px;margin:4px 0;" }, [cb, label]) };
      });
      const profileInput = el("textarea", {
        rows: "3",
        style: "width:100%;margin-top:10px;",
        placeholder: "Tell Kairos a bit about yourself — your role, what you're working on. It'll write this straight into the vault index instead of leaving it blank.",
      });
      const buildStatus = el("div", { class: "meta", style: "margin-top:8px;" });
      const questionnaireWrap = el("div", { style: "display:none;margin-top:12px;" }, [
        el("div", { class: "sub", text: "What do you want Kairos tracking for you? (Automations and daily notes are included either way.)" }),
        ...checkboxes.map((c) => c.row),
        profileInput,
        el("button", { class: "btn", style: "margin-top:10px;", text: "Build My Vault", onclick: async () => {
          const areas = checkboxes.filter((c) => c.cb.checked).map((c) => c.key);
          const res = await api("/api/settings/vault-setup", {
            method: "POST",
            body: JSON.stringify({ areas, profile_note: profileInput.value.trim() }),
          });
          buildStatus.textContent = res.applied
            ? "Vault built."
            : "This vault already has real content, so it was left untouched.";
        }}),
        buildStatus,
      ]);
      const questionnaireBtn = el("button", { class: "btn", text: "Build My Vault (questionnaire)", onclick: () => {
        questionnaireWrap.style.display = questionnaireWrap.style.display === "none" ? "block" : "none";
      }});

      // A member keeps a vault inside their own space; only machine access lets them point at a folder elsewhere,
      // and the questionnaire builds the install's vault, so it is the admin's.
      return el("div", {}, [
        el("h2", { text: "Your vault" }),
        el("div", { class: "sub", text: member
          ? `This is where Kairos keeps your notes and memory. It lives inside your own space on this computer, so nobody else sees it.${onMachine ? " You can also point it at a vault you already have." : ""} Leave it as it is, or skip this step.`
          : "This is where Kairos's memory lives — notes, priorities, everything it remembers between sessions. Use the seeded default, point it at a vault you already have, or answer a few quick questions and Kairos will build one shaped to you." }),
        pathEl,
        member
          ? (onMachine ? el("div", { style: "display:flex;gap:8px;" }, [pickBtn]) : el("div"))
          : el("div", { style: "display:flex;gap:8px;" }, [pickBtn, questionnaireBtn]),
        member ? el("div") : questionnaireWrap,
        el("div", { class: "onboarding-actions" }, [
          el("button", { class: "btn", text: "Back", onclick: () => go("model") }),
          member ? el("button", { class: "btn quiet", text: "Skip", onclick: () => go("finish") }) : null,
          el("button", { class: "btn", text: "Continue", onclick: () => go(member ? "finish" : "discord") }),
        ]),
      ]);
    },

    discord: () => {
      const tokenInput = el("input", { type: "password", placeholder: "Discord bot token", style: "width:100%;margin:10px 0 8px;" });
      const allowedInput = el("input", { placeholder: "Your Discord user ID (without it, the bot gives plain answers only)", style: "width:100%;" });
      const statusEl = el("div", { class: "meta", style: "margin-top:8px;" });
      const connectBtn = el("button", { class: "btn", text: "Connect", onclick: async () => {
        if (!tokenInput.value.trim()) return;
        // Named generically here — multiple named bots (David's ask
        // 2026-09-01) and picking this one's default model both happen in
        // Settings > Connectors > Messaging afterward, not during this quick-setup step.
        const id = allowedInput.value.trim();
        if (id && !/^\d+$/.test(id)) { statusEl.textContent = "A Discord user ID is digits only."; return; }
        await api("/api/settings/discord-bots", {
          method: "POST",
          body: JSON.stringify({ name: "Discord Bot", token: tokenInput.value.trim(), allowed_user_id: id || null }),
        });
        statusEl.textContent = (id ? "Connected." : "Connected. Until you add your Discord user ID, it gives everyone plain answers only, you included.")
          + " Pick its default model later in Settings > Connectors > Messaging.";
      }});
      return el("div", {}, [
        el("h2", { text: "Talk to Kairos from Discord" }),
        el("div", { class: "sub", text: "Optional — Discord is the fastest way to reach Kairos outside this app. Paste a bot token now, or skip and add it later from Settings." }),
        tokenInput, allowedInput, connectBtn, statusEl,
        el("div", { class: "onboarding-actions" }, [
          el("button", { class: "btn", text: "Back", onclick: () => go("vault") }),
          el("button", { class: "btn", text: "Skip / Continue", onclick: () => go("remote") }),
        ]),
      ]);
    },

    // Remote access (David's ask 2026-09-03; both ways since 2026-12-23): a Kairos address through Cloudflare, or
    // Tailscale. Each says plainly who can reach this Kairos. It reads what is already in place and changes nothing:
    // both need steps outside this wizard (a sign-in with two-step on; installing Tailscale), so a choice here opens
    // Settings > Remote access, where each has its own guided setup, once this wizard is done.
    remote: () => {
      const way = (id, title, about, read) => {
        const statusEl = el("div", { class: "meta", role: "status", text: "Checking this machine…" });
        const chosen = () => openAfter === id;
        const pick = el("button", { class: "btn", type: "button", onclick: () => { openAfter = chosen() ? null : id; ways.forEach(w => w.paint()); } });
        const paint = () => {
          pick.setAttribute("aria-pressed", String(chosen()));
          pick.textContent = chosen() ? "Opens when setup is done" : "Set this up after setup";
          pick.setAttribute("aria-label", `${title}: ${pick.textContent}`);
        };
        read().then((text) => { statusEl.textContent = text; })
          .catch(() => { statusEl.textContent = "You can set this up any time in Settings > Remote access."; });
        return { paint, node: el("section", { class: "welcome-way", "data-way": id }, [el("h3", { text: title }), el("p", { text: about }), statusEl, pick]) };
      };
      const ways = [
        way("address", "A Kairos web address",
          "Your own address through Cloudflare. It opens in any browser, on any device, with nothing to install. It is on the public internet, so every visit needs your Kairos sign-in, and admins need two-step sign-in. Cloudflare carries the traffic and can technically read it.",
          async () => {
            const s = await api("/api/remote/tunnel/status", { toast: false });
            if (s.enabled && s.hostname) return `Already on at https://${s.hostname}`;
            if (s.token_saved && s.hostname) return `You have https://${s.hostname}. It is off.`;
            return s.refusal || (s.two_step ? "Ready to set up: you choose the name." : "Turn on two-step sign-in first; Remote access shows you how.");
          }),
        way("tailscale", "Tailscale",
          "A free private network between your own devices. Kairos is not on the public internet this way: only devices on your Tailscale network can open it, and it still needs your Kairos sign-in. Each device needs the Tailscale app.",
          async () => {
            const s = await api("/api/remote/status", { toast: false });
            if (s.running_now && s.url) return `Already on at ${s.url}`;
            if (s.installed && s.logged_in) return "Tailscale is installed and signed in on this computer.";
            return s.installed ? "Tailscale is installed here but not signed in yet." : "Tailscale isn't installed on this computer yet.";
          }),
      ];
      ways.forEach(w => w.paint());
      return el("div", {}, [
        el("h2", { text: "Reach Kairos from anywhere" }),
        el("div", { class: "sub", text: "Optional. Use Kairos from your phone or another computer in either of two ways, or both. Both are off until you turn them on." }),
        ...ways.map(w => w.node),
        el("div", { class: "onboarding-actions" }, [
          el("button", { class: "btn", text: "Back", onclick: () => go("discord") }),
          el("button", { class: "btn", text: "Skip / Continue", onclick: () => go("finish") }),
        ]),
      ]);
    },
    finish: (card) => el("div", {}, [
      el("h2", { text: learn ? "You’re set." : "You're set." }),
      learn && (card.classList.add("has-learn"), el("div", { class: "sub", text: "To start a conversation, pick a model you connected from the menu above the chat box. Add or change models any time from Settings." })),
      learn ? learn.row() : el("div", { class: "sub", text: "To start a conversation, pick a model you connected from the menu above the chat box. If you skipped model setup, use Set up a model on Home or Chat when you are ready. Add or change models any time from Settings. A local download can keep running in the background." }),
      el("div", { class: "onboarding-actions" }, [
        el("button", { class: "btn", text: "Back", onclick: () => go(member ? "vault" : "remote") }),
        el("button", { class: "btn", text: "Enter Kairos", onclick: async () => {
          await learn?.save();
          // A member marks their own onboarding done through the account route; if that fails they still get in
          // (onboarding shows again next time instead of locking them out).
          try { await api(member ? "/api/auth/onboarding-complete" : "/api/settings/onboarding-complete", { method: "POST" }); }
          catch (error) { if (!member) throw error; }
          onComplete(openAfter ? { settings: "remote" } : {});
        }}),
      ]),
    ]),
  };

  renderStep();
}
