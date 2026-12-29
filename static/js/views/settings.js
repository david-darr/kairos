import { mobileOn } from '../mobileShared.js';
import { ICONS } from "../icons.js";
import { appearanceName } from '../appearance.js';
import { api, el, customSelect, toast, confirmDialog, modelMark } from "../api.js";
import { mountRemoteUpdate } from "../remoteUpdate.js";
import { openModelSetup } from "../modelSetup.js";
import { shortcutGroups, readQuickEntry } from '../shortcuts.js';
import { suppressBrowser, releaseBrowser } from "../browserPane.js";
import { renderSpeechPanel } from "./speechPanel.js";
import { renderPhonePanel } from "./phonePanel.js";
import { renderKairosAddress } from "./kairosAddressPanel.js";
import { renderAppearancePanel } from './appearancePanel.js';
import { renderLayoutPanel } from './layoutPanel.js';
import { runSummary, surfaceLabel, toggleRunTimeline } from "../runTimeline.js";
import { speedLine, statsTitle } from "../modelStats.js";
import { renderHooksPanel } from "./settingsHooks.js";
import { pageHeader, group, row, field, toggle, pill, note, empty, badge, hueFor, staggerEntrance } from "../settingsKit.js";
import { renderNotificationsPanel } from './settingsNotifications.js';
import { iphonePairing } from "../iphonePairing.js";
import { setSettingsOpen } from "../settingsOpen.js";
import { desktopOnlyHere, isOnHost, changeOnHostNote } from "../hostCheck.js";
import { requestRecentAuth } from "../recentAuth.js";
import { accountRow, readTwoStep, renderTwoStepGroup } from "../twoStepSettings.js";
import { qrEncode, qrSvg } from "../qrCode.js";
import { fieldFeatures } from "../fieldFeatures.js";
import { navMark, readStatus, renderKnowHow } from "../knowHowPage.js";
import { openSession } from "../floatingProgress.js";

// The side browser's page is a NATIVE view composited above the HTML in the
// desktop app (see static/js/browserPane.js), so it would paint straight
// through this window no matter what z-index it carried. Hiding it is the
// only thing that actually works. Tracked with a flag so open/close/minimize
// can't leave the suppress counter unbalanced and the page hidden forever.
let browserHidden = false;
function hidePageBehind() {
  if (browserHidden) return;
  browserHidden = true;
  setSettingsOpen(true);
  suppressBrowser();
}
function restorePageBehind() {
  if (!browserHidden) return;
  browserHidden = false;
  setSettingsOpen(false);
  releaseBrowser();
}

// Same display convention chat.js's model picker uses (name + underlying
// model, CLI-aware) — duplicated rather than shared since the two modules
// build their pickers with different components (native menu vs. customSelect).
function modelLabel(ep) {
  return ep.kind === "claude_cli" || ep.kind === "codex_cli" || ep.kind === "antigravity_cli" ? `${ep.name} (${ep.model || "CLI default"})` : `${ep.name} (${ep.model})`;
}

const errorText = (problem) => (problem?.message || String(problem)).replace(/^\d+: /, "");

// Settings is a floating window (David, 2026-08-31: "a pop up that can be
// closed or minimized") with a grouped, searchable nav and one page on the
// right. Redesigned 2026-10-05 after Hermes's desktop settings, Codex and
// Claude: an icon per section, a page header with a one-line description, and
// every page built from static/js/settingsKit.js (groups of label-left,
// control-right rows) instead of stacked cards. No setting's behaviour or gate
// changed in the redesign.
//
// `keywords` is what makes the search box useful: the words someone would
// really type for each page ("2fa", "api key", "tailscale"), not a
// restatement of its title. `admin: true` on a group builds it for admins
// only. Tabs are managed in the Tool Store.
const I = (body) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">${body}</svg>`;
const NAV_ICONS = {
  "add-models": I('<path d="M12 3l8 4.5v9L12 21l-8-4.5v-9L12 3z"/><path d="M12 9v6M9 12h6"/>'),
  "added-models": I('<path d="M12 3l8 4.5v9L12 21l-8-4.5v-9L12 3z"/><path d="M4 7.5l8 4.5 8-4.5M12 12v9"/>'),
  connections: I('<path d="M9 2v5M15 2v5M12 17v5"/><path d="M6 7h12v4a6 6 0 01-6 6 6 6 0 01-6-6V7z"/>'),
  images: I('<rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="8" cy="8" r="1"/><path d="M3 17l6-6 4 4 3-3 5 5"/>'),
  channels: I('<path d="M4 5h16v11H9l-5 4V5z"/><path d="M8 10h8M8 13h5"/>'),
  remote: I('<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3a14 14 0 010 18M12 3a14 14 0 000 18"/>'),
  notifications: I('<path d="M6 9a6 6 0 0112 0v6l2 3H4l2-3V9M10 21h4"/>'),
  vault: I('<path d="M4 6a2 2 0 012-2h4l2 2h6a2 2 0 012 2v10a2 2 0 01-2 2H6a2 2 0 01-2-2V6z"/>'),
  forge: I('<path d="M8 5l-6 7 6 7M16 5l6 7-6 7M14 3l-4 18"/>'),
  speech: I('<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0014 0M12 18v3"/>'),
  appearance: I('<circle cx="12" cy="12" r="9"/><path d="M12 3a9 9 0 000 18z" fill="currentColor" stroke="none" opacity=".35"/>'),
  layout: I('<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M9 4v16M13 9h5M13 13h5"/>'),
  account: I('<circle cx="12" cy="8" r="4"/><path d="M4 21c1-4 4-6 8-6s7 2 8 6"/>'),
  shortcuts: I('<rect x="2.5" y="6" width="19" height="12" rx="2"/><path d="M6 10h.01M10 10h.01M14 10h.01M18 10h.01M7 14h10"/>'),
  "agent-tools": I('<path d="M14.7 6.3a4 4 0 00-5.4 5.4L3 18l3 3 6.3-6.3a4 4 0 005.4-5.4l-2.6 2.6-2.4-.6-.6-2.4 2.6-2.6z"/>'),
  permissions: I('<path d="M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6l8-3z"/><path d="M9 12l2 2 4-4"/>'),
  hooks: I('<path d="M7 4v7a5 5 0 0010 0V9"/><path d="M14 6l3 3 3-3"/>'),
  users: I('<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20c.7-3.5 3.3-5.5 6.5-5.5s5.8 2 6.5 5.5M16 4.5a3.5 3.5 0 010 7M18 14.5c2 .7 3.2 2.5 3.5 5.5"/>'),
  system: I('<rect x="3" y="4" width="18" height="12" rx="2"/><path d="M8 20h8M12 16v4"/>'),
  logs: I('<path d="M6 3h9l5 5v13H6V3z"/><path d="M9 12h7M9 16h7M9 8h3"/>'),
  runs: I('<circle cx="5" cy="6" r="2"/><circle cx="5" cy="18" r="2"/><path d="M5 8v8"/><path d="M10 6h10M10 12h10M10 18h10"/>'),
  "sandbox-changes": I('<path d="M8 6l-5 6 5 6M16 6l5 6-5 6"/>'),
  "computer-use": I('<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M8 20v2M16 20v2M8 10h8M8 14h5"/>'),
  "bot-keys": I('<circle cx="8" cy="15" r="4"/><path d="M10.8 12.2L21 2M16 7l3 3M14 9l2 2"/>'),
  "bot-about-you": I('<circle cx="12" cy="8" r="4"/><path d="M4 21c1-4 4-6 8-6s7 2 8 6"/>'),
  "bot-skill-library": I('<path d="M4 5a2 2 0 012-2h12v16H6a2 2 0 00-2 2V5z"/><path d="M8 7h6"/>'),
  "bot-logins": I('<rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V7a4 4 0 018 0v4"/>'),
  "bot-usage": I('<path d="M12 14l4-4"/><path d="M3.3 19a10 10 0 1117.4 0"/>'),
  "bot-housekeeping": I('<path d="M3 6h18M8 6V4h8v2M6 6l1 14h10l1-14"/>'),
  "bot-templates": I('<rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/>'),
  "bot-computers": I('<rect x="3" y="4" width="18" height="12" rx="2"/><path d="M8 20h8M12 16v4"/>'),
  "bots": I('<circle cx="12" cy="12" r="7"/><path d="M12 2v3M8 11h.01M16 11h.01M8 16h8"/>'),
  "phone": I('<path d="M5 4h4l2 5-2.5 1.5a11 11 0 005 5L15 13l5 2v4a2 2 0 01-2 2A16 16 0 013 6a2 2 0 012-2z"/>'),
  "reach-me": I('<path d="M4 5h16v10H9l-5 4z"/><path d="M8 9h8M8 12h5"/>'),
  'know-how': I('<path d="M12 6.5C10 5 7 4.5 4 5v13c3-.5 6 0 8 1.5 2-1.5 5-2 8-1.5V5c-3-.5-6 0-8 1.5zM12 6.5v13"/>'),
  'standing-rules': I('<path d="M6 4h12v16H6z"/><path d="M9 9h6M9 13h6M9 17h3"/>'),
  safety: I('<path d="M12 3l8 3v6c0 4.5-3.4 8.2-8 9-4.6-.8-8-4.5-8-9V6l8-3z"/><path d="M9 12l2 2 4-4"/>'),
  "bot-voice": I('<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0014 0M12 18v3"/>'),
  "file-checkpoints": I('<path d="M3 12a9 9 0 109-9 9 9 0 00-6.4 2.6L3 8"/><path d="M3 3v5h5M12 8v4l3 2"/>'),
};

// Every page is either "My account" (saved in your own account; a member sees it) or "This Kairos" (shared by
// everyone on this computer; admins only). A page needing this computer's shell and files also needs machine access.
const THIS_KAIROS = new Set(["images", "remote", "forge", "computer-use", "agent-tools", "permissions",
  "hooks", "users", "system", "logs", "runs", "sandbox-changes", "file-checkpoints"]);
const NEEDS_MACHINE = new Set(["bot-computers"]);
export const sectionScope = (section) => (section.admin || THIS_KAIROS.has(section.id) ? "kairos" : "mine");

const SECTION_GROUPS = [
  {
    id: "models", label: "Models", sections: [
      { id: "add-models", label: "Add Models", render: renderAddModelsPanel,
        description: "Kairos ships with no default model. Add at least one, then pick it from the model menu above the chat box.",
        keywords: ["provider", "api key", "openai", "anthropic", "claude", "codex", "ollama", "local model", "endpoint", "base url", "openrouter", "gemini"] },
      { id: "added-models", label: "Models and connections", render: renderAddedModelsPanel,
        description: "The model connections you have added. Test checks that each one answers.",
        keywords: ["added models", "models", "manage", "remove model", "delete model", "test connection", "endpoints", "context"] },
    ],
  },
  {
    id: "connections", label: "Connections", sections: [
      // One page for what used to be "Integrations" and "Connected apps" (2026-11-17), and since 2026-12-02 "Connectors", with the
      // messaging channels ("Channels and connectors") on it too (feat/connectors-page). The old ids still open it (SECTION_ALIASES).
      // Everyone gets the apps, connectors and their tool modes; admins also get the chat and calendar half (API services,
      // calendars, contacts, tool servers for chats, the catalog) and Messaging, which were admin-only pages.
      { id: "connections", label: "Connectors", render: renderConnectionsPanel,
        description: "The apps and connectors your bots and chats can use: connect one from the list, add a custom connector by its address, choose what each tool may do, and import from Claude Desktop or Claude Code. Admins also manage calendars, contacts, API services and messaging channels here.",
        keywords: ["calendar", "email", "mcp", "connector", "connectors", "tools", "caldav", "ical", "calendar feed", "google", "api service", "integrations", "integration", "connected apps",
          "bots", "apps", "server", "account", "alias", "tool server", "paste", "import", "highlevel", "x research", "whop", "sign in", "github", "token", "contacts", "carddav", "catalog", "connections",
          "custom connector", "directory", "allowed", "ask", "tool modes", "claude desktop", "claude code",
          "messaging", "discord", "bot", "telegram", "slack", "signal", "imessage", "sms", "whatsapp", "matrix", "mattermost", "irc", "line", "teams",
          "google chat", "ntfy", "webhook", "channels", "channel override", "announcements", "dm"] },
      { id: "images", label: "Image generation", admin: true,
        render: async (body) => (await import("../imageConnection.js")).renderImageConnection(body),
        description: "Make pictures for designs with your own OpenAI, xAI or compatible image key.",
        keywords: ["image", "picture", "openai", "dall-e", "gpt-image", "xai", "grok", "photo", "generation", "avatar"] },
      { id: "bot-keys", label: "Keys", render: (body) => renderBotResource(body, () => import("../botsSectionKeys.js")),
        description: "API keys for the services your bots use. Keys are saved encrypted and never shown again. Also the helper model and quiet-time settings.",
        keywords: ["api key", "keys", "token", "secret", "test key", "helper model", "tidy", "memory", "voice", "computers", "servers"] },
      { id: "bot-logins", label: "Signed-in sites", render: (body) => renderBotResource(body, () => import("../botsSectionLogins.js")),
        description: "Saved logins a bot's computer can fill in for you, and 1Password. A bot never sees a password and filling never presses the sign-in button.",
        keywords: ["login", "logins", "password", "1password", "totp", "two factor", "sign in", "saved logins", "signed in sites", "bots"] },
      { id: "bot-about-you", label: "About you", render: (body) => renderBotResource(body, () => import("../botsSectionAboutYou.js")),
        description: "What your bots know about you, including facts you can review and remove.", keywords: ["bots", "profile", "about you", "memory"] },
      { id: "bot-skill-library", label: "Skill library", render: (body) => renderBotResource(body, () => import("../botsSectionSkillLibrary.js")),
        description: "Reviewed procedures you can share with your bots.", keywords: ["bots", "skills", "library", "reviewed"] },
      // Bots Phase 6: usage and spend, run-detail housekeeping, and the bots' computers.
      { id: "bots", label: "Bot preferences", render: (body) => botsPageOr("bots", body) || renderBotResource(body, () => import("../botsSettingsBots.js")),
        description: "Interface, conversations, voice, and getting started.", keywords: ["bots", "preferences", "simple", "advanced", "send key", "chat width", "tool calls", "tour", "welcome"] },
      { id: "bot-voice", label: "Bot call voice", render: (body) => botsPageOr("voice", body) || renderBotResource(body, () => import("../botsCallBar.js"), "mountLiveSettings"),
        description: "Live call voice, typed replies, and idle time.", keywords: ["bots", "bot voice", "voice", "calls", "live", "idle", "speech"] },
      { id: "bot-usage", label: "Usage and spend", render: (body) => botsPageOr("usage", body) || renderBotResource(body, () => import("../botsSettingsUsage.js")),
        description: "What your bots used and cost, a monthly spend cap, and plan meters.",
        keywords: ["bots", "bot usage", "usage", "spend", "cost", "budget", "cap", "tokens", "plan", "traces"] },
      { id: "bot-housekeeping", label: "Housekeeping", render: (body) => botsPageOr("usage", body) || renderBotResource(body, () => import("../botsSettingsUsage.js"), "mountHousekeeping"),
        description: "How long your bots' run details are kept.", keywords: ["bots", "bot housekeeping", "retention", "housekeeping", "runs", "prune"] },
      { id: "bot-templates", label: "Templates", render: (body) => renderBotResource(body, () => import("../botsTemplates.js")),
        description: "Team templates, sharing your bots as a package, and importing one.",
        keywords: ["bots", "bot templates", "templates", "team", "package", "import", "export", "share", "backup"] },
      { id: "bot-computers", label: "Bot computers", render: (body) => botsPageOr("computers", body) || renderBotResource(body, () => import("../botsSettingsComputers.js")),
        description: "Your bots' computers and the limits they run within.", keywords: ["bots", "computers", "desktop", "browser", "limits"] },
      { id: "remote", label: "Remote access", render: renderRemotePanel,
        description: "Reach this Kairos from your phone or another computer. A Kairos address works in any browser: it is on the public internet, through Cloudflare, and needs your sign-in. Tailscale is a private network between your own devices, not on the public internet.",
        keywords: ["tailscale", "cloudflare", "kairos address", "web address", "remote", "phone", "iphone", "pair", "pairing code", "https", "certificate", "tunnel", "sign in", "account login", "url"] },
    ],
  },
  {
    id: "workspace", label: "Workspace", sections: [
      { id: "forge", label: "Forge", render: renderForgePanel, admin: true,
        description: "Projects, Git and terminal access.", keywords: ["projects", "git", "clone", "root", "folder", "terminal", "remote"] },
      { id: "vault", label: "Vault", render: renderVaultPanel,
        description: "The notes folder Kairos reads and writes as its memory.",
        keywords: ["obsidian", "notes folder", "memory", "path", "sync", "location"] },
      { id: "speech", label: "Speech and voice", render: renderSpeechPanel,
        description: "Dictate messages by voice. Audio is transcribed on this machine and never uploaded.",
        keywords: ["speech", "voice / speech", "voice", "dictation", "microphone", "mic", "transcribe", "whisper", "speech to text", "open mic"] },
    ],
  },
  {
    id: "personal", label: "Personal", sections: [
      // 2.4.0 field reports (host feature standing_rules; Designs/Field reports/spec.md, section 2): listed only while the
      // feature is on (`feature`, read from /api/field/features).
      { id: "standing-rules", label: "Standing rules", feature: "standing_rules",
        render: (body) => import("./settingsStandingRules.js").then(m => m.renderStandingRulesPanel(body)),
        description: "What Kairos follows in every chat and call: your rules, and the corrections you made.",
        keywords: ["rules", "standing rules", "from now on", "corrections", "always", "never", "instructions", "preferences"] },
      { id: "know-how", label: "Know-how", feature: "know_how", bare: true,
        render: (body, status, page) => renderKnowHow(body, {
          onStatus: (next) => { cachedKnowHow = next; refreshNavValues(); },
          openSection: (id) => selectSection(id),
          openChat: (sessionId) => { if (mobile) mobile.showList(); else closeSettingsWindow(); openSession(sessionId); },
          openBot: (botId) => { if (!mobile) closeSettingsWindow();
            document.dispatchEvent(new CustomEvent("jarvis:navigate", { detail: { tab: "botsShell", agentId: botId, section: "access" } })); },
          onLeave: (leave) => page.onLeave(leave),
          askFirst: (ask) => page.askFirst(ask),
          current: () => page.current,
        }),
        keywords: ["know-how", "knowhow", "cards", "learned", "learning", "how to", "skills", "memory"] },
      { id: "notifications", label: "Notifications", render: renderNotificationsPanel,
        description: "Alerts for replies, failures and permission requests on this device.",
        keywords: ["phone", "mobile", "iphone", "push", "notification", "alert", "permission", "home screen"] },
      { id: "appearance", label: "Appearance", render: renderAppearancePanel,
        description: "A workspace that feels like yours. Saved for you on this device only.",
        keywords: ["theme", "background", "image", "color", "shader", "flow", "tint", "swirl", "grain", "motion"] },
      { id: "layout", label: "Layout", render: renderLayoutPanel,
        description: "The order of your sidebar and Home, and what they show. Saved for you on this device only.",
        keywords: ["sidebar", "tabs", "order", "reorder", "hide", "home", "panels", "arrange", "navigation"] },
      { id: "account", label: "Your account", render: renderAccountPanel,
        description: "Your sign-in, password and two-factor authentication.",
        keywords: ["account", "password", "2fa", "two factor", "totp", "authenticator", "username", "sign out", "security"] },
      { id: "phone", label: "Phone lines", render: renderPhonePanel,
        description: "Call a bot from your own mobile, and let your bots call or text you, through your own Twilio or Telnyx number.",
        keywords: ["phone", "call", "calls", "sms", "text", "twilio", "telnyx", "number", "mobile", "voice call", "kip"] },
      { id: "reach-me", label: "Reach me", render: (body) => import("./settingsReachMe.js").then(m => m.renderReachMePanel(body)),
        description: "Where your bots message and call you, in your order: the app, Telegram, Discord, WhatsApp, iMessage, Signal, texts or a phone call. Quiet hours, each bot, and one STOP for everything.",
        keywords: ["reach me", "message me", "call me", "notify", "telegram", "whatsapp", "discord", "imessage", "signal", "stop", "unsubscribe", "quiet hours", "do not disturb", "voice message"] },
      { id: "safety", label: "Safety", render: (body) => import("./settingsSafety.js").then(m => m.renderSafetyPanel(body)),
        description: "A kill switch that stops and holds every bot, task and send, and the people Kairos must never email.",
        keywords: ["safety", "kill switch", "stop everything", "emergency stop", "hold", "blocked recipients", "block list", "do not email", "blocked domains"] },
      { id: "shortcuts", label: "Shortcuts", render: renderShortcutsPanel,
        description: "Keys and commands that save a trip to the mouse.",
        keywords: ["keyboard", "hotkey", "command palette", "keys"] },
    ],
  },
  {
    id: "administration", label: "Administration", admin: true, sections: [
      { id: "computer-use", label: "Computer use", render: renderComputerUsePanel,
        description: "Chats and agents can browse in a contained browser on this computer. Buying, sending, posting, passwords and payment are always done by the person.",
        keywords: ["browser", "computer", "take over", "docker", "profiles", "logins", "agent desktop", "libreoffice"] },
      { id: "agent-tools", label: "Agent tools", render: renderAgentToolsPanel,
        description: "Tools every chat may use. Open chats pick up a change on their next message.",
        keywords: ["agent tools", "bash", "shell", "disabled tools", "allowed tools", "capabilities"] },
      { id: "permissions", label: "Permissions", render: renderPermissionsPanel,
        description: "What models may do without asking again. Anything not listed is asked for when it comes up.",
        keywords: ["permission", "allow", "always allow", "approval", "grant", "revoke", "prompt", "asked"] },
      { id: "hooks", label: "Hooks", render: renderHooksPanel,
        description: "Your own steps that run when something happens: post to a web address, add to a vault note, send to a channel, or run a command that can block a tool.",
        keywords: ["hook", "hooks", "lifecycle", "before tool", "after tool", "webhook", "block", "script", "automation", "event"] },
      { id: "users", label: "Users", render: renderUsersPanel,
        description: "Who can sign in to this Kairos, and who is an admin.",
        keywords: ["accounts", "add user", "roles", "admin", "people"] },
      { id: "system", label: "Backups and system", render: renderSystemPanel,
        description: "Health, backups, and permanent resets.",
        keywords: ["system", "backup", "export", "import", "diagnostics", "health", "reset", "wipe", "danger"] },
      { id: "logs", label: "Logs", render: renderLogsPanel,
        description: "What Kairos has been doing. Errors keeps only warnings and errors; Desktop is the app window itself. Pick a chat to see only its turns.",
        keywords: ["log", "logs", "errors", "debug", "troubleshoot", "crash", "backend", "desktop", "warnings"] },
      { id: "runs", label: "Runs", render: renderRunsPanel,
        description: "Every model run: chat turns, tasks, cards, goals, helpers and agents. Open one to see what it did, step by step. Failed and stopped runs are one filter away.",
        keywords: ["run", "runs", "timeline", "steps", "failed", "stopped", "tools", "trace", "what happened"] },
      { id: "sandbox-changes", label: "Sandbox changes", render: renderSandboxChangesPanel,
        description: "Code changes a model made in the sandbox, waiting for you. Applying writes them only if none of those files changed since; it does not commit. Unapplied changes expire after 7 days.",
        keywords: ["sandbox", "run_code", "diff", "change set", "apply", "review", "patch", "code changes"] },
      { id: "file-checkpoints", label: "File checkpoints", render: renderFileCheckpointsPanel,
        description: "Each model turn saves the Vault and its working folder before and after. Review the files, then restore the ones you choose. A file changed again cannot be restored from an older checkpoint; large skipped files were not protected.",
        keywords: ["checkpoint", "rollback", "restore", "undo", "files", "vault", "history"] },
    ],
  },
];

async function renderComputerUsePanel(body) {
  const [settings, status, running] = await Promise.all([
    api('/api/settings'), api('/api/computer/status'), api('/api/computer'),
  ]);
  const config = settings.computer_use || { enabled: false, allow_non_admins: false, desktop: false };
  // Applied before the request, so two quick switches build on each other
  // instead of the second resending the first's old value; undone on failure.
  const save = async (change) => {
    const before = { ...config };
    Object.assign(config, change);
    try {
      await api('/api/settings/computer-use', { method: 'POST', body: JSON.stringify({ ...config }) });
    } catch (error) {
      Object.assign(config, before);
      throw error;
    }
  };
  body.replaceChildren(
    group({ title: 'Access' }, [
      row({ title: 'Computer use', description: 'Allow chats and agents to open contained browsers.',
        control: toggle({ checked: config.enabled, label: 'Computer use', onChange: on => save({ enabled: on }) }) }),
      row({ title: 'Allow non-admins', description: 'Let other signed-in users use computers in their own chats.',
        control: toggle({ checked: config.allow_non_admins, label: 'Allow non-admins',
          onChange: on => save({ allow_non_admins: on }) }) }),
      row({ title: 'Agent desktop',
        description: 'A desktop with a file manager, editor, PDF viewer and LibreOffice beside the browser, for admins. Larger download; built the first time it is used. Applies when a computer next starts.',
        control: toggle({ checked: !!config.desktop, label: 'Agent desktop', onChange: on => save({ desktop: on }) }) }),
      row({ title: 'Let the computer like, follow and react for you',
        description: 'Off: it stops before Like, Follow and similar buttons and asks you to press them. Buying, sending and posting always stay with you.',
        control: toggle({ checked: !!config.allow_reactions, label: 'Let the computer like, follow and react for you',
          onChange: on => save({ allow_reactions: on }) }) }),
    ]),
    // Models' computer steps (cua upgrade 5.4): kept for review, then deleted.
    group({ title: 'Steps' }, [row({ title: 'Keep computer steps',
      description: "Each model action's before and after screenshots, for the Steps view. Private fields are never kept. Steps go with their chat or agent.",
      control: (() => {
        const days = customSelect({ class: 'computer-steps-days', 'aria-label': 'Keep computer steps' }, [
          el('option', { value: '7', text: 'Keep computer steps for 7 days' }), el('option', { value: '1', text: 'For 1 day' }),
          el('option', { value: '30', text: 'For 30 days' }), el('option', { value: '0', text: 'Do not keep them' })]);
        days.value = String(settings.computer_steps_days ?? 7);
        days.addEventListener('change', async () => {
          try {
            await api('/api/settings/computer-steps', { method: 'POST', body: JSON.stringify({ days: Number(days.value) }) });
            toast('Computer steps updated', 'success');
          } catch (problem) { toast(problem.message, 'error'); }
        });
        return days;
      })() })]),
    group({ title: 'Docker' }, [row({ title: status.docker_available ? 'Ready' : 'Unavailable',
      description: status.docker_available ? ((status.image_ready ? 'Computer image is ready.' : 'The computer image will be prepared on first use.')
        + (status.desktop_image_ready ? ' Desktop image is ready.' : ' The desktop image will be prepared on first use.'))
        : status.docker_reason || 'Start Docker to use contained browsers.' })]),
    group({ title: 'Kept profiles' }, status.profiles.length ? status.profiles.map(profile => row({
      title: profile.name, description: 'Saved browser logins',
      control: el('button', { type: 'button', class: 'btn danger', text: 'Delete', disabled: profile.running,
        onclick: async () => {
          await api(`/api/agents/${encodeURIComponent(profile.id)}/forget-logins`, { method: 'POST' });
          renderComputerUsePanel(body);
        } }),
    })) : [empty('No kept profiles')]),
    group({ title: 'Running computers' }, running.length ? running.map(item => row({
      title: item.title || item.owner, description: `${item.owner} · ${item.url} · ${item.desktop ? 'Desktop' : 'Browser'}`,
      control: el('button', { type: 'button', class: 'btn danger', text: 'Stop', onclick: async () => {
        await api(`/api/computer/${encodeURIComponent(item.owner)}/stop`, { method: 'POST' });
        renderComputerUsePanel(body);
      } }),
    })) : [empty('No computers running')]),
  );
}

let modalEl = null;
let pillEl = null;
let activeSectionId = "appearance";
let cachedStatus = null;
let cachedKnowHow = null;          // know-how's status for its row (the count of waiting cards, or Off)
let cachedFeatures = new Set();   // the field-report screens that are on (fieldFeatures.js)
let renderVersion = 0;
// Invalidate pending opens when Settings is closed, minimized, or opened again.
let openVersion = 0;
// The phone layout (renderMobilePage) while it is on screen: its top bar, the
// way out, and the current sub-page's way back. null on desktop.
let mobile = null;

export async function render(container) {
  // Settings has no real "page" anymore — clicking its nav item opens the
  // floating window over whatever tab was active. Leave the tab body empty
  // rather than a jarring blank "Loading..." that never resolves.
  container.innerHTML = "";
  await openSettingsWindow();
}

// Pages that were merged into another keep opening it (deep links from the Tool Store and the Kip front desk, the tour, a saved
// link): "Integrations" and "Connected apps" became "Connections" on 2026-11-17, and "Channels and connectors" joined it as
// Messaging on 2026-12-02, when the page became "Connectors".
const SECTION_ALIASES = { integrations: "connections", "bot-apps": "connections", channels: "connections" };
const resolveSection = (id) => SECTION_ALIASES[id] || id;

export async function openSettingsWindow(section) {
  const version = ++openVersion;
  mobile = null;
  section = resolveSection(section);
  // Settings opened with no page asked for starts on Appearance (David, 2026-10-28).
  activeSectionId = SECTION_GROUPS.some(group => group.sections.some(item => item.id === section)) ? section : "appearance";
  if (pillEl) { pillEl.remove(); pillEl = null; }
  [cachedStatus, cachedFeatures] = await Promise.all([api("/api/auth/status"), fieldFeatures({ fresh: true })]);
  cachedKnowHow = cachedFeatures.has("know_how") ? await readStatus() : null;
  if (version !== openVersion) return;
  const modal = getModal();
  // Remember what had the keys, so closing hands them back (a keyboard user opened Settings from somewhere).
  if (modal.classList.contains("hidden")) opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  modal.classList.remove("hidden");
  markDialog(true);
  hidePageBehind();
  try {
    const panel = modal.querySelector(".settings-window");
    pinInitialRect(panel);
    clampToViewport(panel);
    buildNav();
    // Keys start inside the window, on the open page's row (a ring shows only if the keyboard opened it).
    modal.querySelector(".settings-nav-item.active")?.focus({ preventScroll: true });
    await selectSection(activeSectionId);
  } catch (error) {
    closeSettingsWindow();
    throw error;
  }
}

const SETTINGS_TITLE = () => el("div", { class: "title" }, [
  el("span", { class: "settings-title-icon" }), el("span", { text: "Settings" })]);

function titleWithIcon() {
  const title = SETTINGS_TITLE();
  title.firstChild.innerHTML = I('<circle cx="12" cy="12" r="3"/><path d="M19 12a7 7 0 00-.3-2l2-1.5-2-3.4-2.3.9a7 7 0 00-1.7-1L14 2h-4l-.7 2.6a7 7 0 00-1.7 1l-2.3-.9-2 3.4L5.3 10a7 7 0 000 4l-2 1.5 2 3.4 2.3-.9a7 7 0 001.7 1L10 22h4l.7-2.6a7 7 0 001.7-1l2.3.9 2-3.4-2-1.5c.2-.6.3-1.3.3-2z"/>');
  return title;
}

// Settings as a full-screen page on phones, not a popup (David's ask
// 2026-09-01); app.js calls this instead of openSettingsWindow() below the
// responsive breakpoint. Rebuilt 2026-10-05 after the iOS Settings and Claude
// mobile pattern: a list of sections first (search, grouped rows with icons),
// and each page full screen under a top bar whose back button goes up one
// level - sub-page to page, page to the list, the list to the tab you came
// from (`onExit`). Same nav and pages as desktop (found by id).
export async function renderMobilePage(container, section, onExit) {
  if (pillEl) { pillEl.remove(); pillEl = null; }
  // Only one of the floating modal and this page can exist at a time: both
  // use the #settings-nav/#settings-content ids.
  if (modalEl) { modalEl.remove(); modalEl = null; }
  [cachedStatus, cachedFeatures] = await Promise.all([api("/api/auth/status"), fieldFeatures({ fresh: true })]);
  cachedKnowHow = cachedFeatures.has("know_how") ? await readStatus() : null;
  container.innerHTML = "";

  const backBtn = el("button", { class: "settings-titlebar-btn settings-mobile-back", title: "Back", "aria-label": "Back" });
  backBtn.innerHTML = ICONS.back;
  const barTitle = el("span", { class: "settings-mobile-title", text: "Settings" });
  const appearanceReset = el('button', { type: 'button', class: 'rd-mobile-appearance-reset', text: 'Reset',
    onclick: () => content.querySelector('.set-header-actions .btn')?.click() });
  const titlebar = el("div", { class: "settings-titlebar" }, [el("div", { class: "title" }, [backBtn, barTitle]), appearanceReset]);
  const nav = el("div", { class: "settings-nav", id: "settings-nav" });
  const content = el("div", { class: "settings-content", id: "settings-content" });
  const body = el("div", { class: "settings-body" }, [nav, content]);
  container.append(titlebar, body);

  mobile = {
    container, barTitle, subBack: null, listScroll: 0,
    showList(restoreFocus = false) {
      renderVersion++; // a page still loading must not take the screen back
      container.dataset.mobileView = "list";
      barTitle.textContent = "Settings";
      this.subBack = null;
      content.replaceChildren();
      refreshNavValues();
      if (mobileOn()) {
        nav.scrollTop = this.listScroll;
        // Only coming back from a page returns focus to its row; a fresh list shows no focus ring.
        if (restoreFocus) nav.querySelector(`[data-section="${activeSectionId}"]`)?.focus({ preventScroll: true });
      }
    },
    showPage(title) {
      if (container.dataset.mobileView !== 'page') this.listScroll = nav.scrollTop;
      container.dataset.mobileView = "page"; barTitle.textContent = title;
      if (mobileOn()) backBtn.focus({ preventScroll: true });
    },
  };
  backBtn.addEventListener("click", () => {
    if (container.dataset.mobileView !== "page") { mobile = null; onExit?.(); return; }
    leavePage(() => { if (mobile.subBack) mobile.subBack(); else { pageAsks = null; mobile.showList(true); } });
  });

  buildNav();
  if (section) await selectSection(section);
  else mobile.showList();
}

// Closing leaves you on the tab you had open (David, 2026-10-05: it used to
// jump to Home). The window floats over that tab, so hiding it is enough.
function closeSettingsWindow() {
  openVersion++;
  pageAsks = null;
  routeChanged(null);
  dropBotResource();
  const had = modalEl && !modalEl.classList.contains("hidden") && modalEl.contains(document.activeElement);
  if (modalEl) modalEl.classList.add("hidden");
  markDialog(false);
  restorePageBehind();
  returnFocus(had);
}

// The window is a dialog only while it is on screen: the Bots notice and welcome lanes wait while any [role=dialog] is not [hidden],
// and a closed Settings window (hidden by class, still in the page) must not hold them back.
function markDialog(on) {
  const panel = modalEl?.querySelector(".settings-window");
  if (!panel) return;
  if (on) { panel.setAttribute("role", "dialog"); panel.setAttribute("aria-modal", "true"); }
  else { panel.removeAttribute("role"); panel.removeAttribute("aria-modal"); }
}

// Focus goes back to what opened Settings, when it is still there; if the keys were not inside the window (a mouse user), nothing moves.
let opener = null;
function returnFocus(wasInside) {
  const target = opener;
  opener = null;
  if (wasInside && target?.isConnected) target.focus({ preventScroll: true });
}

// Back from a Settings address closes the window (router.js); the page underneath is already there.
export function closeSettings() { if (modalEl && !modalEl.classList.contains("hidden")) closeSettingsWindow(); }
// Settings' address follows the open page, /settings/<section>, and goes when it closes (router.js, routes plan 2026-12-09).
function routeChanged(section) { document.dispatchEvent(new CustomEvent("kairos:settings-route", { detail: { section } })); }

function minimizeSettingsWindow() {
  openVersion++;
  routeChanged(null);
  const had = modalEl && !modalEl.classList.contains("hidden") && modalEl.contains(document.activeElement);
  if (modalEl) modalEl.classList.add("hidden");
  markDialog(false);
  // Minimized leaves only a small pill on screen, so the page behind is
  // meant to be visible again — same as closing, from the pane's side.
  restorePageBehind();
  returnFocus(had);
  if (pillEl) return;
  pillEl = el("div", { class: "glass bracket settings-minimized-pill", onclick: () => {
    pillEl.remove(); pillEl = null; opener = document.activeElement instanceof HTMLElement ? document.activeElement : null; modalEl.classList.remove("hidden"); markDialog(true); hidePageBehind(); routeChanged(activeSectionId);
    const panel = modalEl.querySelector(".settings-window");
    pinInitialRect(panel); clampToViewport(panel);
  } }, [
    el("span", { text: "⚙" }),
    el("span", { text: "Settings" }),
  ]);
  document.body.appendChild(pillEl);
}

function getModal() {
  if (modalEl) return modalEl;

  const closeBtn = el("button", { class: "settings-titlebar-btn", title: "Close", onclick: () => leavePage(closeSettingsWindow), text: "✕" });
  const minBtn = el("button", { class: "settings-titlebar-btn", title: "Minimize", onclick: minimizeSettingsWindow, text: "–" });
  const titlebar = el("div", { class: "settings-titlebar" }, [
    titleWithIcon(),
    el("div", { class: "settings-titlebar-actions" }, [minBtn, closeBtn]),
  ]);

  const nav = el("div", { class: "settings-nav", id: "settings-nav" });
  const content = el("div", { class: "settings-content", id: "settings-content" });
  const body = el("div", { class: "settings-body" }, [nav, content]);

  const panel = el("div", { class: "glass settings-window", "aria-label": "Settings" }, [titlebar, body]);
  const backdrop = el("div", { class: "modal-backdrop hidden" }, [panel]);
  backdrop.addEventListener("click", (e) => { if (e.target === backdrop) leavePage(closeSettingsWindow); });
  panel.addEventListener("click", (e) => e.stopPropagation());
  document.body.appendChild(backdrop);
  attachResizeHandles(panel);
  attachTitlebarDrag(panel, titlebar);
  // Shrinking the app window, restoring it from maximised, or crossing the
  // responsive breakpoint can all leave the window partly or wholly outside
  // the viewport. Re-clamping keeps it reachable — losing the titlebar off
  // screen would be unrecoverable, since dragging is the only way back.
  window.addEventListener("resize", () => clampToViewport(panel));
  // Escape closes it too, unless a confirmation or an open menu inside it
  // should get the key first.
  document.addEventListener("keydown", (e) => {
    if (e.key !== "Escape" || backdrop.classList.contains("hidden")) return;
    if (document.querySelector(".confirm-panel, dialog[open]")) return;
    if ([...document.querySelectorAll(".custom-select-menu, .overflow-menu")].some((m) => !m.classList.contains("hidden"))) return;
    leavePage(closeSettingsWindow);
  });

  modalEl = backdrop;
  return modalEl;
}

// Resizable from any edge/corner (David's ask 2026-09-01). The window starts
// at its CSS-centered size, then is pinned to that exact rect with
// `position: fixed` so each handle moves only its own edge. Mouse-only: the
// mobile shell is a separate full page.
//
// The initial rect must be captured while the window is visible (found live
// 2026-09-01: captured while hidden it pinned the window at 0x0), so
// attachResizeHandles() runs at construction and pinInitialRect() after the
// `hidden` class is removed.
const MIN_WIDTH = 480;
const MIN_HEIGHT = 360;
function pinInitialRect(panel) {
  if (panel.dataset.pinned && panel.offsetWidth > 0 && panel.offsetHeight > 0) return;
  // Recover a previous hidden resize's zero rect. Measure layout size rather
  // than the generic modal's animated/scaled bounding rect.
  for (const property of ["position", "left", "top", "width", "height", "maxWidth", "maxHeight"]) panel.style[property] = "";
  const width = panel.offsetWidth, height = panel.offsetHeight;
  if (!width || !height) return;
  panel.dataset.pinned = "1";
  panel.style.position = "fixed";
  panel.style.left = `${(window.innerWidth - width) / 2}px`;
  panel.style.top = `${(window.innerHeight - height) / 2}px`;
  panel.style.width = `${width}px`;
  panel.style.height = `${height}px`;
  panel.style.maxWidth = "none";
  panel.style.maxHeight = "none";
}
// Keeps the window wholly inside the viewport (David's ask 2026-09-15). Used
// by the drag handler, the window-resize listener and after the breakpoint
// changes; a titlebar stranded off screen is unrecoverable. Shrinking comes
// before repositioning so an oversized window ends up fully visible.
function clampToViewport(panel) {
  if (!panel || !panel.dataset.pinned) return;
  // Hidden panels have no layout box. Keep their last real size until open.
  if (panel.closest(".modal-backdrop")?.classList.contains("hidden")) return;
  if (!panel.offsetWidth || !panel.offsetHeight) pinInitialRect(panel);
  const top = parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--window-controls-h")) || 0;
  const maxWidth = window.innerWidth;
  const maxHeight = Math.max(0, window.innerHeight - top);
  const width = Math.min(Math.max(panel.offsetWidth, Math.min(MIN_WIDTH, maxWidth)), maxWidth);
  const height = Math.min(Math.max(panel.offsetHeight, Math.min(MIN_HEIGHT, maxHeight)), maxHeight);
  panel.style.width = `${width}px`;
  panel.style.height = `${height}px`;
  panel.style.left = `${Math.max(0, Math.min(parseFloat(panel.style.left) || 0, window.innerWidth - width))}px`;
  // Never under the desktop window's buttons and drag strip (--window-controls-h, style.css), which sit above everything.
  panel.style.top = `${Math.max(top, Math.min(parseFloat(panel.style.top) || 0, window.innerHeight - height))}px`;
}

function attachTitlebarDrag(panel, titlebar) {
  titlebar.addEventListener("mousedown", (e) => {
    // Only a plain left-press on the bar itself, so pressing minimize or
    // close never starts a drag.
    if (e.button !== 0 || e.target.closest("button")) return;
    if (!panel.dataset.pinned) return;
    e.preventDefault();
    const startX = e.clientX;
    const startY = e.clientY;
    const startLeft = parseFloat(panel.style.left) || 0;
    const startTop = parseFloat(panel.style.top) || 0;
    panel.classList.add("is-dragging");

    function onMove(ev) {
      const width = panel.offsetWidth;
      const height = panel.offsetHeight;
      panel.style.left = `${Math.max(0, Math.min(startLeft + ev.clientX - startX, window.innerWidth - width))}px`;
      panel.style.top = `${Math.max(0, Math.min(startTop + ev.clientY - startY, window.innerHeight - height))}px`;
    }
    function onUp() {
      panel.classList.remove("is-dragging");
      document.removeEventListener("mousemove", onMove);
      document.removeEventListener("mouseup", onUp);
    }
    document.addEventListener("mousemove", onMove);
    document.addEventListener("mouseup", onUp);
  });
}

function attachResizeHandles(panel) {
  for (const dir of ["n", "s", "e", "w", "ne", "nw", "se", "sw"]) {
    const handle = el("div", { class: `resize-handle resize-${dir}` });
    panel.appendChild(handle);
    handle.addEventListener("mousedown", (e) => {
      e.preventDefault();
      e.stopPropagation();
      const startX = e.clientX;
      const startY = e.clientY;
      const startRect = panel.getBoundingClientRect();

      function onMove(ev) {
        const dx = ev.clientX - startX;
        const dy = ev.clientY - startY;
        if (dir.includes("e")) panel.style.width = `${Math.max(MIN_WIDTH, startRect.width + dx)}px`;
        if (dir.includes("s")) panel.style.height = `${Math.max(MIN_HEIGHT, startRect.height + dy)}px`;
        if (dir.includes("w")) {
          const newWidth = Math.max(MIN_WIDTH, startRect.width - dx);
          panel.style.width = `${newWidth}px`;
          panel.style.left = `${startRect.left + (startRect.width - newWidth)}px`;
        }
        if (dir.includes("n")) {
          const newHeight = Math.max(MIN_HEIGHT, startRect.height - dy);
          panel.style.height = `${newHeight}px`;
          panel.style.top = `${startRect.top + (startRect.height - newHeight)}px`;
        }
      }
      function onUp() {
        document.removeEventListener("mousemove", onMove);
        document.removeEventListener("mouseup", onUp);
        // Dragging an edge outward can push the opposite edge past the
        // viewport; settle it back inside once the drag ends.
        clampToViewport(panel);
      }
      document.addEventListener("mousemove", onMove);
      document.addEventListener("mouseup", onUp);
    });
  }
}

// The value a row shows before its chevron (the phone's rows do the same).
function navValue(id) {
  if (id === 'appearance') return appearanceName() || '';
  if (id === 'account') return cachedStatus?.auth_enabled ? cachedStatus.username || '' : 'Sign-in off';
  return '';
}
// The theme named on the Appearance row follows a change made on the page beside it (the Appearance page fires this event on every
// change), so the list never says "Night" next to a Parchment window.
function refreshNavValues() {
  for (const id of ['appearance', 'account']) {
    const node = document.querySelector(`#settings-nav [data-section="${id}"] .settings-nav-value`);
    if (node) node.textContent = navValue(id);
  }
  const knowHow = document.querySelector('#settings-nav [data-section="know-how"] .settings-nav-value');
  if (knowHow) navMark(knowHow, cachedKnowHow);
}
document.addEventListener('kairos:appearance', refreshNavValues);

// Which sections this user can actually reach. One place, so the nav, the
// search, and selectSection() can never disagree about it.
function visibleSections() {
  const isAdmin = !!cachedStatus.is_admin;
  const machine = isAdmin || !!cachedStatus.machine_access;
  const reachable = (section) => (!section.feature || cachedFeatures.has(section.feature))
    && (isAdmin || (sectionScope(section) === "mine" && (!NEEDS_MACHINE.has(section.id) || machine)));
  const groups = SECTION_GROUPS
    .filter((group) => !group.admin || isAdmin)
    .map((group) => ({ ...group, sections: group.sections.filter((section) => (!section.admin || isAdmin) && reachable(section)) }))
    .filter((group) => group.sections.length);
  // Regroup only after applying both group and section authorization gates.
  // The original section objects retain their renderers, keywords and deep links.
  const sections = new Map(groups.flatMap(group => group.sections).map(section => [section.id, section]));
  // The list follows the phone app's Settings (2026-11-29, David: "more similar to the mobile app"): the same groups in the same
  // order with the same names (kairos-ios YouView.swift YouIndex.groups). Desktop-only pages sit where the phone would put them:
  // Add Models under Models and connections, Phone lines with the other lines, Shortcuts with General (a member can open it,
  // and the phone's Administration group is for admins). "You" is the phone's unlabelled first card (Your account).
  return [
    ['you', 'You', ['account']],
    ['general', 'General', ['standing-rules', 'know-how', 'appearance', 'layout', 'notifications', 'reach-me', 'safety', 'shortcuts']],
    ['models', 'Models and voice', ['added-models', 'add-models', 'speech', 'bot-voice', 'images']],
    ['connections', 'Connections', ['connections', 'remote', 'phone']],
    ['bots', 'Bots', ['bots', 'bot-keys', 'bot-logins', 'bot-about-you', 'bot-skill-library', 'bot-usage', 'bot-housekeeping', 'bot-templates', 'bot-computers']],
    ['your-data', 'Your data', ['vault']],
    ['access', 'Access', ['permissions', 'agent-tools', 'computer-use', 'forge']],
    ['administration', 'Administration', ['users', 'logs', 'runs', 'sandbox-changes', 'file-checkpoints', 'hooks', 'system']],
  ].map(([id, label, ids]) => ({ id, label, sections: ids.map(id => sections.get(id)).filter(Boolean) }))
    .filter(group => group.sections.length);
}

function buildNav() {
  const nav = document.getElementById("settings-nav");
  nav.innerHTML = "";
  const search = el("input", { class: "settings-search", type: "search", placeholder: "Search settings", "aria-label": "Find settings" });
  const navList = el("div", { class: "settings-nav-list" });
  // The magnifier is drawn only at desktop width (settings-desk.css); the phone list has none.
  const searchIcon = el('span', { class: 'settings-search-icon', 'aria-hidden': 'true' });
  searchIcon.innerHTML = ICONS.search;
  nav.append(el('h1', { class: 'rd-settings-title', text: 'Settings' }), el('div', { class: 'settings-search-wrap' }, [searchIcon, search]), navList);

  const entries = [], folds = [];
  const setFold = (fold, block, collapsed) => {
    if (collapsed) block.dataset.collapsed = "true"; else delete block.dataset.collapsed;
    fold.setAttribute("aria-expanded", String(!collapsed));
  };
  for (const group of visibleSections()) {
    // The label over each card is a level-2 heading and the card is a group named by it, so a screen reader hears "Models and voice,
    // group" and not loose text. The unlabelled top card (Your account) names itself, so its hidden heading is left out of the tree.
    const heading = el("div", { class: "settings-nav-group", id: `settings-group-${group.id}`, role: "heading", "aria-level": "2", text: group.label });
    const block = el("div", { class: "settings-nav-block", id: `settings-block-${group.id}` });
    if (group.id === "you") heading.setAttribute("aria-hidden", "true"); else { block.setAttribute("role", "group"); block.setAttribute("aria-labelledby", heading.id); }
    heading.dataset.group = block.dataset.group = group.id;
    navList.append(heading, block);
    // Redesign preview: Administration can fold. The button has no text and
    // stays display:none until redesign-settings.css shows it, so with the
    // switch off nothing about the nav changes.
    if (group.id === "administration") {
      const fold = el("button", { type: "button", class: "settings-nav-fold", "aria-expanded": "true", "aria-label": "Administration pages" });
      fold.dataset.count = String(group.sections.length);
      fold.setAttribute("aria-controls", block.id);
      fold.addEventListener("click", () => setFold(fold, block, block.dataset.collapsed !== "true"));
      heading.append(fold);
      folds.push({ fold, block });
    }
    const items = [];
    for (const sec of group.sections) {
      const icon = el("span", { class: "settings-nav-icon", "aria-hidden": "true" });
      icon.innerHTML = NAV_ICONS[sec.id] || "";
      const item = el("button", {
        type: "button",
        class: "settings-nav-item" + (sec.id === activeSectionId ? " active" : ""),
        onclick: () => leavePage(() => selectSection(sec.id)),
      }, [icon, el("span", { class: 'settings-nav-label', text: sec.label })]);
      if (sec.id === activeSectionId) item.setAttribute("aria-current", "page");
      // A row's saved value sits before its chevron, as on the phone: the theme, who is signed in, or that sign-in is off. The span
      // is always there for those two rows (empty spans take no room) so a change of look can be written into it (refreshNavValues).
      if (sec.id === 'appearance' || sec.id === 'account') item.append(el('span', { class: 'settings-nav-value', text: navValue(sec.id) }));
      if (sec.id === 'know-how') { const mark = el('span', { class: 'settings-nav-value' }); navMark(mark, cachedKnowHow); item.append(mark); }
      // data-section rather than matching on text: two groups could hold
      // panels with the same label.
      item.dataset.section = sec.id;
      items.push({ item, sec });
      entries.push({ item, sec });
      block.appendChild(item);
    }
    entries.push({ heading, block, items });
  }

  staggerEntrance(navList);

  const matches = (sec, q) => !q
    || sec.label.toLowerCase().includes(q)
    || (sec.keywords || []).some((word) => word.includes(q));

  search.addEventListener("input", () => {
    const q = search.value.trim().toLowerCase();
    if (q) for (const { fold, block } of folds) setFold(fold, block, false);  // a search never hides its matches
    for (const entry of entries) {
      if (entry.sec) entry.item.hidden = !matches(entry.sec, q);
      // A group heading with nothing under it is noise, so it hides with
      // its children rather than leaving a stray label behind.
      else entry.heading.hidden = entry.block.hidden = !entry.items.some(({ sec }) => matches(sec, q));
    }
  });
}

// Every page gets the same frame: a header (title, description, actions) and
// a body the page renders into. `page` lets a page add header actions or show
// a sub-page with its own title and a way back.
async function selectSection(id) {
  dropBotResource();
  id = resolveSection(id);
  const groups = visibleSections();
  const reachable = groups.flatMap((group) => group.sections);
  const section = reachable.find((s) => s.id === id) || reachable[0];
  if (!section) return;
  activeSectionId = section.id;
  // What the page just left registered outside its own content (a Electron subscription, a poll) is let go of now; the content
  // being replaced below does not tell it anything.
  pageAsks = null;
  for (const leave of pageLeaves.splice(0)) { try { leave(); } catch { /* already gone */ } }
  routeChanged(section.id);
  const mine = ++renderVersion;
  document.querySelectorAll(".settings-nav-item").forEach((n) => {
    const on = n.dataset.section === section.id;
    n.classList.toggle("active", on);
    if (on) n.setAttribute("aria-current", "page"); else n.removeAttribute("aria-current");
  });
  const content = document.getElementById("settings-content");
  const headerSlot = el("div", { class: "set-header-slot" });
  const body = el("div", { class: "set-body" });
  content.replaceChildren(el("div", { class: "set-page", "data-page": section.id }, [headerSlot, body]));
  content.scrollTop = 0;
  const page = {
    actions(nodes = []) {
      headerSlot.replaceChildren(pageHeader(section.label, section.description, nodes, sectionScope(section)));
      if (mobile && mine === renderVersion) { mobile.subBack = null; mobile.showPage(section.label); }
    },
    sub({ title, description, actions = [], back }) {
      headerSlot.replaceChildren(
        el("button", { type: "button", class: "btn quiet set-back", text: `← ${section.label}`, onclick: back }),
        pageHeader(title, description, actions));
      content.scrollTop = 0;
      if (mobile && mine === renderVersion) { mobile.subBack = back; mobile.showPage(title); }
    },
    get current() { return mine === renderVersion; },
    // `leave` runs when another page is chosen (or this one is drawn again).
    onLeave(leave) { pageLeaves.push(leave); },
    askFirst(ask) { pageAsks = ask; },
  };
  // A page that draws its own head (Know-how) takes no shared header; the phone's top bar still names it.
  if (!section.bare) page.actions();
  else if (mobile) { mobile.subBack = null; mobile.showPage(section.label); }
  await section.render(body, cachedStatus, page);
  if (page.current) staggerEntrance(body);
}

// The Bots resource pages (Phase 2, unit U5; also U2's About you and U3's Skill library). Each is a module that mounts into
// a host and returns {destroy, refresh, flush}. The host carries data-app-mode="bots", so the page gets the Bots tokens and
// type without changing the application's selected mode.
let botResource = null;
const pageLeaves = [];
// A page holding something typed and not saved asks before the person's own press takes it away (another row, closing Settings).
let pageAsks = null;
function leavePage(go) {
  if (!pageAsks) return go();
  return pageAsks().then((ok) => (ok ? go() : undefined));
}
function dropBotResource() {
  const handle = botResource;
  botResource = null;
  try { handle?.destroy(); } catch { /* a page that is already gone */ }
}
// 2.4.0 as drawn (bots_redesign): the Bots settings are one page in Bots mode (Designs/Bots spec "Seventh set"); these
// Settings entries open it at their tab. Returns true when it did.
function botsPageOr(view, body) {
  if (!document.documentElement.classList.contains("bots-v24")) return false;
  body.replaceChildren(el("p", { class: "settings-desc", text: "Bots settings open in Bots." }));
  closeSettings();   // the page opens behind the window otherwise, and only the line above would be seen
  // A phone's Settings is a page, not the window: it leaves its address too. Back came to /settings/<section> otherwise, which opened
  // the Bots settings again, and there was no way out of them.
  if (document.querySelector(".settings-mobile-page")) routeChanged(null);
  document.dispatchEvent(new CustomEvent("jarvis:navigate", { detail: { tab: "botsSettings", settingsView: view } }));
  return true;
}

async function renderBotResource(body, load, exportName = "mount", extra = {}) {
  const mine = renderVersion;
  const host = el("div", { class: "bots-settings-host", "data-app-mode": "bots" });
  body.replaceChildren(host);
  let module;
  try { module = await load(); }
  catch { if (mine === renderVersion) host.replaceChildren(el('p', { role: 'status', text: 'This settings page could not load. Choose it again to retry.' })); return; }
  if (mine !== renderVersion) return;  // another page was chosen while this one loaded
  const pages = { keys: "bot-keys", apps: "connections", logins: "bot-logins" };
  // Phase 6 pages mount asynchronously and clean up when their signal aborts; earlier ones return {destroy}.
  const control = new AbortController();
  const mounted = module[exportName](host, {
    agentId: "", state: { agent: null }, advanced: () => true, embedded: true, flush: async () => true, refresh() {},
    go: (name) => { if (pages[name]) selectSection(pages[name]); }, close: closeSettingsWindow, signal: control.signal, ...extra,
  });
  botResource = {
    destroy() {
      control.abort();
      Promise.resolve(mounted).then((handle) => (handle?.destroy || handle?.dispose)?.call(handle)).catch(() => {});
    },
  };
}

// -- Add Models (moved from Cookbook, David's ask 2026-08-31). Kairos ships
// with no default model, so Claude itself has to be added here like anything
// else, not assumed. ---------------------------------------------------------

// Known API providers (mirrors Odysseus's provider list). Only providers that
// work with a plain bearer-token key over an OpenAI-compatible endpoint;
// device-auth flows Kairos does not have are left out, not faked.
const KNOWN_API_PROVIDERS = [
  { label: "OpenAI", base_url: "https://api.openai.com/v1" },
  { label: "Anthropic", base_url: "https://api.anthropic.com" },
  { label: "OpenRouter", base_url: "https://openrouter.ai/api/v1" },
  { label: "DeepSeek", base_url: "https://api.deepseek.com/v1" },
  { label: "Groq", base_url: "https://api.groq.com/openai/v1" },
  { label: "Mistral", base_url: "https://api.mistral.ai/v1" },
  { label: "Together AI", base_url: "https://api.together.xyz/v1" },
  { label: "Fireworks AI", base_url: "https://api.fireworks.ai/inference/v1" },
  { label: "Google Gemini", base_url: "https://generativelanguage.googleapis.com/v1beta/openai" },
  { label: "xAI Grok", base_url: "https://api.x.ai/v1" },
  { label: "Z.AI", base_url: "https://api.z.ai/api/paas/v4" },
  { label: "NVIDIA", base_url: "https://integrate.api.nvidia.com/v1" },
  { label: "Ollama Cloud", base_url: "https://ollama.com/api" },
];

function modelForm(title, subtitle, kind, onAdded) {
  const isCliKind = kind === "claude_cli" || kind === "codex_cli" || kind === "antigravity_cli";
  const nameInput = el("input", { placeholder: kind === "local" ? "Local Ollama" : kind === "claude_cli" ? "Claude" : kind === "codex_cli" ? "Codex" : "OpenRouter" });
  const urlInput = el("input", { placeholder: kind === "local" ? "http://localhost:11434/v1" : "https://api.openrouter.ai/v1" });
  const modelInput = el("input", { placeholder: isCliKind ? (kind === "claude_cli" ? "claude-sonnet-4-5" : "gpt-5-codex") : "Model id" });
  const keyInput = el("input", { type: "password", placeholder: kind === "local" ? "Optional" : "API key", autocomplete: "off" });
  // Context window cap (David's ask 2026-09-01, real incident: a local model
  // loaded with no cap took its max context and ~21GB of RAM). Local only:
  // sent as Ollama's `options.num_ctx`; other servers ignore it.
  const ctxInput = el("input", { type: "number", placeholder: "4096" });
  const images = toggle({ label: "Accepts images" });
  const err = el("div", { class: "set-error" });
  const addBtn = el("button", { class: "btn primary", text: "Add" });

  // Picking a known provider fills in its name and base URL, so only the
  // model id and key are left. "Custom URL" leaves both free.
  let providerSelect = null;
  if (kind === "api") {
    providerSelect = customSelect({}, [
      el("option", { value: "" }, "Custom URL"),
      ...KNOWN_API_PROVIDERS.map((p) => el("option", { value: p.base_url }, p.label)),
    ]);
    providerSelect.addEventListener("change", () => {
      const chosen = KNOWN_API_PROVIDERS.find((p) => p.base_url === providerSelect.value);
      if (chosen) {
        urlInput.value = chosen.base_url;
        if (!nameInput.value.trim()) nameInput.value = chosen.label;
      }
    });
  }

  addBtn.addEventListener("click", async () => {
    err.textContent = "";
    if (isCliKind) {
      if (!nameInput.value.trim()) { err.textContent = "Name is required."; return; }
    } else if (!nameInput.value.trim() || !urlInput.value.trim() || !modelInput.value.trim()) {
      err.textContent = "Name, URL, and model id are required.";
      return;
    }
    try {
      await api("/api/models", {
        method: "POST",
        body: JSON.stringify({
          name: nameInput.value.trim(),
          base_url: urlInput.value.trim(),
          model: modelInput.value.trim(),
          api_key: keyInput.value.trim() || null,
          kind,
          num_ctx: kind === "local" && ctxInput.value.trim() ? parseInt(ctxInput.value.trim(), 10) : null,
          supports_images: !isCliKind && images.checked,
        }),
      });
      nameInput.value = ""; urlInput.value = ""; modelInput.value = ""; keyInput.value = ""; ctxInput.value = ""; images.checked = false;
      if (providerSelect) providerSelect.value = "";
      onAdded();
    } catch (e) { err.textContent = errorText(e); }
  });

  const rows = kind === "local"
    ? [field("Name", nameInput), field("Server URL", urlInput), field("Model id", modelInput), field("Context window", ctxInput, "Tokens the model may hold. Keeps a large model from filling your memory.")]
    : isCliKind
      ? [field("Name", nameInput), field("Model", modelInput, "Optional. Leave empty for the CLI's own default.")]
      : [field("Provider", providerSelect), field("Name", nameInput), field("Base URL", urlInput), field("Model id", modelInput), field("API key", keyInput)];
  if (!isCliKind) rows.push(row({ title: "Accepts images", description: "The model can read pictures you attach.", control: images }));
  rows.push(el("div", { class: "set-row-actions" }, [err, addBtn]));
  return group({ title, description: subtitle }, rows);
}

function renderAddModelsPanel(body) {
  const done = () => selectSection("added-models");
  body.replaceChildren(
    group({ title: "Model setup", description: "Choose a model with a step-by-step guide, including sign-in and installation." }, [
      row({ title: "Setup guide", description: "Install or connect your preferred model.",
        control: el("button", { class: "btn primary model-setup-start", text: "Help me set up a model", onclick: () => openModelSetup() }) }),
    ]),
    modelForm("Claude Code CLI", "Uses the claude CLI already installed and signed in on this machine. No key needed.", "claude_cli", done),
    modelForm("Codex CLI", "Uses the codex CLI already installed and signed in on this machine. No key needed.", "codex_cli", done),
    group({ title: "Antigravity (Gemini)", description: "Connect your signed-in Antigravity CLI (agy). Check status, version and available Gemini models in the setup guide." }, [
      row({ title: "Antigravity connection", description: "Sign in in the Antigravity app or CLI. Kairos never handles your credentials.",
        control: el("button", { class: "btn", text: "Connect / Recheck", onclick: () => openModelSetup({ kind: "antigravity" }) }) }),
    ]),
    modelForm("Local model server", "Ollama, llama.cpp, vLLM or any server on this machine or your network.", "local", done),
    modelForm("API provider", "A cloud provider such as OpenAI, Anthropic or OpenRouter.", "api", done),
  );
}

// -- Added Models -------------------------------------------------------
async function renderAddedModelsPanel(body, status, page) {
  // A member may not read the full list; the picker's list (name and model only) still shows what they can use.
  const endpoints = await api("/api/models").catch((error) => (status?.is_admin ? Promise.reject(error) : api("/api/models/choices")));
  const tests = [];
  // Each connection's measured speed and reliability over the last 7 days (Session Usage and Model Tracking).
  const measured = (await api("/api/models/stats").catch(() => null))?.endpoints || {};
  // A status chip per connection (2.4.0 field reports, host feature limit_watch): null while the feature is off.
  const chips = await import("../fieldConnectionChips.js")
    .then(async (m) => ({ status: await m.connectionStatus(), chip: m.connectionChip, note: m.connectionsNote() }))
    .then((got) => (got.status ? got : null)).catch(() => null);
  // Admins can share each of their own connections with chosen people (core/model_endpoints.py set_shares).
  const canShare = !!(status?.is_admin && status?.auth_enabled);
  const people = canShare ? (await api("/api/auth/users").catch(() => [])).filter((u) => u.username !== status.username) : [];
  const sharedWith = new Map();
  if (people.length) {
    await Promise.all(endpoints.filter((e) => !e.shared).map(async (e) => {
      const got = await api(`/api/models/${encodeURIComponent(e.id)}/shares`).catch(() => null);
      if (got) sharedWith.set(e.id, got.usernames || []);
    }));
  }
  page.actions([el("button", { class: "btn", text: "Test all", onclick: () => tests.forEach((run) => run()) })]);
  // Several Claude and ChatGPT sign-ins per profile (settingsSignIns.js): their groups lead the page.
  const signIns = await import("../settingsSignIns.js")
    .then((m) => m.signInGroups({ endpoints, refresh: () => selectSection("added-models") }))
    .catch(() => ({ groups: [], nameFor: () => null }));

  function endpointRow(ep) {
    const result = el("span", { class: "set-row-result" });
    const runTest = async () => {
      result.replaceChildren(pill("Testing…", "muted"));
      const res = await api(`/api/models/${ep.id}/test`, { method: "POST" });
      result.replaceChildren(res.ok ? pill(`OK · ${res.latency_ms}ms`, "ok") : pill("Failed", "error"));
      result.title = res.ok ? "" : res.detail || "";
    };
    tests.push(runTest);
    const remove = el("button", { class: "btn quiet danger", text: "Remove", onclick: async () => {
      const ok = await confirmDialog({
        title: "Remove this model?",
        message: `"${ep.name}" will be removed. Any chat still set to it will need a new model chosen.`,
        confirmLabel: "Remove model",
      });
      if (!ok) return;
      await api(`/api/models/${ep.id}`, { method: "DELETE" });
      toast("Model removed", "success");
      await selectSection("added-models");
    } });
    // Shared by someone else: a name and a model, never an address or key, and not the member's to remove.
    const meta = ep.shared ? [ep.model || "CLI default", `Shared by ${ep.shared_by || "another account"}`].join(" · ")
      : ep.kind === "claude_cli" || ep.kind === "codex_cli" || ep.kind === "antigravity_cli"
      ? [`Model: ${ep.model || "CLI default"}`, signIns.nameFor(ep.id) ? `Sign-in: ${signIns.nameFor(ep.id)}` : null].filter(Boolean).join(" · ")
      : [ep.model, ep.base_url, ep.has_api_key ? "key saved" : null, ep.kind === "local" && ep.num_ctx ? `context ${ep.num_ctx}` : null].filter(Boolean).join(" · ");
    const controls = [result];
    // Kairos's own instructions and core tools take about 2,100 tokens of
    // every request (2026-10-06, vault note "Local Model Fit (Build Spec)").
    if (ep.kind === "local" && ep.num_ctx && ep.num_ctx < 8192) {
      const small = pill("Small window", "warn");
      small.title = `Kairos's own instructions and core tools take about 2,100 of these ${ep.num_ctx} tokens on every message, leaving little for the conversation. 16,384 is the default for new local models.`;
      small.classList.add("small-window");
      controls.push(small);
    }
    if (!ep.shared && (ep.kind === "local" || ep.kind === "api")) {
      controls.push(el("label", { class: "set-inline-switch" }, [el("span", { class: "meta", text: "Images" }),
        toggle({ checked: ep.supports_images, label: `${ep.name} accepts images`, onChange: async (on) => {
          const updated = await api(`/api/models/${ep.id}/image-support`, { method: "PATCH", body: JSON.stringify({ enabled: on }) });
          ep.supports_images = updated.supports_images;
        } })]));
    }
    if (ep.shared) controls.unshift(pill(`Shared by ${ep.shared_by || "another account"}`, "accent"));
    let below = null;
    if (!ep.shared && people.length && sharedWith.has(ep.id)) {
      const shares = sharesControl(ep);
      controls.push(shares.button);
      below = shares.panel;
    }
    if (chips) controls.unshift(...chips.chip(chips.status.get(ep.id)));
    controls.push(el("button", { class: "btn", text: "Test", onclick: runTest }));
    if (!ep.shared && !ep.cli_sign_in) controls.push(remove);  // a sign-in's own connection goes with the sign-in
    const speed = speedLine(measured[ep.id]);
    if (speed) below = [el("div", { class: "set-row-description model-stats-line", text: speed, title: statsTitle(measured[ep.id]) }), below];
    return row({ title: [modelMark(ep.mark, ep.name), el("span", { text: ep.name })].filter(Boolean), description: meta, control: controls, below,
      cls: "model-row", attrs: { "data-endpoint": ep.id } });
  }

  // "Shared with": pick which other accounts may use one of your connections. Their chats and bots can choose
  // it; the key and address stay yours, and what they use is counted in their own account.
  function sharesControl(ep) {
    const current = () => sharedWith.get(ep.id) || [];
    const label = () => (current().length ? `Shared with ${current().length}` : "Share");
    const button = el("button", { class: "btn", type: "button", "aria-expanded": "false", text: label() });
    const panel = el("div", { class: "model-shares", hidden: true });
    const err = el("div", { class: "set-error" });
    const boxes = people.map((u) => {
      const box = el("input", { type: "checkbox", checked: current().includes(u.username) });
      return { name: u.username, box, row: el("label", { class: "model-share-person" }, [box, el("span", { text: u.is_admin ? `${u.username} (admin)` : u.username })]) };
    });
    const save = el("button", { class: "btn primary", type: "button", text: "Save", onclick: async () => {
      err.textContent = ""; save.disabled = true;
      try {
        const done = await api(`/api/models/${encodeURIComponent(ep.id)}/shares`, { method: "PUT", body: JSON.stringify({ usernames: boxes.filter((b) => b.box.checked).map((b) => b.name) }) });
        sharedWith.set(ep.id, done.usernames || []);
        button.textContent = label();
        toast(done.usernames?.length ? `${ep.name} shared with ${done.usernames.join(", ")}` : `${ep.name} is private again`, "success");
        panel.hidden = true; button.setAttribute("aria-expanded", "false");
      } catch (e) { err.textContent = errorText(e); } finally { save.disabled = false; }
    } });
    panel.append(el("div", { class: "set-row-description", text: "Shared with. They can pick this model for their chats and bots. Your key and address stay private." }),
      ...boxes.map((b) => b.row), el("div", { class: "set-row-actions" }, [err, save]));
    button.addEventListener("click", () => { panel.hidden = !panel.hidden; button.setAttribute("aria-expanded", String(!panel.hidden)); });
    return { button, panel };
  }

  const kinds = [["claude_cli", "Claude Code CLI"], ["codex_cli", "Codex CLI"], ["antigravity_cli", "Antigravity"], ["local", "Local"], ["api", "API"]];
  const settings = await api("/api/settings").catch(() => ({}));
  const claudeMinWindow = 150000;
  const claudeMinNote = "Claude Code uses a minimum window of 150K tokens to avoid repeated compaction.";
  const compactTokens = el("input", { type: "number", min: "100000", max: "1000000", step: "1",
    value: settings.auto_compact_tokens ?? "", placeholder: "Automatic", "aria-label": "Compaction token limit" });
  const saveCompactTokens = el("button", { type: "button", class: "btn btn-secondary", text: "Save", onclick: async () => {
    if (!compactTokens.reportValidity()) return;
    saveCompactTokens.disabled = true;
    try {
      const saved = await api("/api/settings/auto-compact", { method: "POST",
        body: JSON.stringify({ tokens: compactTokens.value === "" ? null : compactTokens.valueAsNumber }) });
      compactTokens.value = saved.auto_compact_tokens ?? "";
      const belowClaudeMinimum = compactTokens.value !== "" && compactTokens.valueAsNumber < claudeMinWindow;
      toast(belowClaudeMinimum ? `Compaction limit saved. ${claudeMinNote}` : "Compaction limit saved", "success");
    } catch (e) {
      toast(errorText(e), "error");
    } finally {
      saveCompactTokens.disabled = false;
    }
  } });
  const longChats = group({ title: "Long chats", cls: "long-chats" }, [row({
    title: "Compact every chat automatically",
    description: "Claude Code, Codex, API and local chats are shortened in the background while idle, so a message rarely waits. "
      + "Defaults: Claude Code works in a 400K window and compacts itself near 367K; Kairos compacts an idle one from 340K. "
      + "Codex compacts at 90% of the model's window by default (450K on GPT-6.1 Sol). Kairos compacts an idle Codex chat at 85% of its limit. "
      + "API and local chats use the same numbers when their window fits them, otherwise 85% of the window. "
      + "The whole conversation stays visible. Off stops Kairos's own compaction; Claude Code and Codex still compact when full.",
    control: toggle({ checked: settings.auto_compact !== false, label: "Compact every chat automatically",
      onChange: (on) => api("/api/settings/auto-compact", { method: "POST", body: JSON.stringify({ enabled: on }) }) }),
  }), row({
    title: "Compaction token limit",
    description: "Leave blank for the model default. Claude Code treats the value as a window and reserves room for its reply. "
      + claudeMinNote + " Lower limits can still apply to Codex, API and local chats.",
    control: el("div", { class: "set-row-actions" }, [compactTokens, saveCompactTokens]),
  })]);
  // Replies (chat workspace unit A1, 2026-12-03; core/system_prompt.py REPLY_STYLE): Direct (the default) tells an ordinary chat to
  // lead with the answer and not narrate its steps; Detailed leaves that out. Per account; an open chat takes it at its next message.
  const replyStyle = customSelect({ class: "reply-style", "aria-label": "Replies" }, [
    el("option", { value: "direct", text: "Direct" }), el("option", { value: "detailed", text: "Detailed" })]);
  replyStyle.value = settings.chat_reply_style === "detailed" ? "detailed" : "direct";
  replyStyle.addEventListener("change", async () => {
    try {
      const saved = await api("/api/settings/reply-style", { method: "POST", body: JSON.stringify({ style: replyStyle.value }) });
      replyStyle.value = saved.chat_reply_style;
      toast(saved.chat_reply_style === "detailed" ? "Replies are detailed" : "Replies are direct", "success");
    } catch (problem) { toast(problem.message, "error"); }
  });
  const replies = group({ title: "Replies", cls: "reply-style-settings" }, [row({
    title: "How chats write replies",
    description: "Direct leads with the answer and leaves out the step-by-step narration, since every tool call is already shown. "
      + "Detailed lets the model explain as it goes. Bots keep their own voice either way. A chat already open takes the change at its next message.",
    control: replyStyle,
  })]);
  // Design (inventory #23, 2026-12-06; core/design_turns.py): which model a chat that is designing runs on. "The chat's model" (the default) keeps
  // the model already chosen for the chat; "Strongest" uses the strongest model this account has for the design turns. Per account; an open
  // chat takes it at its next message (POST /api/settings/design-model).
  const designModel = customSelect({ class: "design-model-setting", "aria-label": "Model for designing" }, [
    el("option", { value: "chat", text: "The chat's model" }), el("option", { value: "strongest", text: "Strongest" })]);
  designModel.value = settings.design_model === "strongest" ? "strongest" : "chat";
  designModel.addEventListener("change", async () => {
    const before = designModel.value === "chat" ? "strongest" : "chat";
    try {
      const saved = await api("/api/settings/design-model", { method: "POST", body: JSON.stringify({ mode: designModel.value }) });
      designModel.value = saved.design_model;
      toast(saved.design_model === "strongest" ? "Designs use the strongest model" : "Designs use the chat's model", "success");
    } catch (problem) { designModel.value = before; toast(problem.message, "error"); }
  });
  const design = group({ title: "Design", cls: "design-model-settings" }, [row({
    title: "Model for designing",
    description: "A chat that is designing (a poster, a website design, a deck, a logo) keeps the chat's own model by default. Strongest uses the strongest model "
      + "its connection offers, with high reasoning effort, which may cost more. A model you picked for a chat is always kept. A chat already open takes the change at its next message.",
    control: designModel,
  })]);
  // Helpers (roadmap phase 5, 2026-10-06; core/helpers.py): the model the
  // delegate tool's read-only helpers run on. Never Claude or Codex, whose own
  // tools can't be limited to reading.
  const firstLocal = endpoints.find((e) => e.kind === "local");
  const helperSelect = customSelect({}, [
    el("option", { value: "", text: `Automatic: ${firstLocal ? firstLocal.name : "the first local model (none added)"}` }),
    ...endpoints.filter((e) => e.kind === "local" || e.kind === "api").map((e) => el("option", { value: e.id, text: e.name })),
    el("option", { value: "off", text: "Off" }),
  ]);
  helperSelect.value = settings.helper_endpoint_id || "";
  helperSelect.addEventListener("change", async () => {
    try {
      await api("/api/settings/helpers", { method: "POST", body: JSON.stringify({ endpoint_id: helperSelect.value || null }) });
      toast("Helpers updated", "success");
    } catch (problem) { toast(problem.message, "error"); }
  });
  const helpers = group({ title: "Helpers", cls: "helpers-settings" }, [row({
    title: "Model for helpers",
    description: "Any chat or task can hand up to 3 research jobs to helpers that work in parallel and report back. They run on this model, can only read (notes, past chats, documents, the web) and stop after 10 minutes or 40,000 tokens each. Claude and Codex chats can use them too; their own built-in subagents are separate.",
    control: helperSelect,
  })]);
  const sharedList = endpoints.filter((e) => e.shared);
  const ownKinds = status?.is_admin || endpoints.some((e) => !e.shared) ? kinds : [];
  body.replaceChildren(...signIns.groups, ...ownKinds.map(([kind, title]) => {
    const list = endpoints.filter((e) => e.kind === kind && !e.shared);
    return group({ title }, list.length ? list.map(endpointRow) : [empty("None added")]);
  }), ...(sharedList.length ? [group({ title: "Shared with you", description: "Connections other accounts on this Kairos let you use." }, sharedList.map(endpointRow))] : []),
  chips && endpoints.length ? note(chips.note, "connection-chips-note") : "", longChats, replies, design, helpers);
  if (!endpoints.length) body.prepend(note(["Nothing added yet. ", el("button", { type: "button", class: "btn quiet", text: "Add a model", onclick: () => selectSection("add-models") })]));
}

// -- Connections (2026-11-17) ----------------------------------------------------------------------------
// One page for what used to be "Integrations" (David's ask 2026-08-31, after Odysseus's "Add Integration" menu: CalDAV and CardDAV
// are a real one-way read sync, core/dav_client.py; Email reuses the Email tab's account management) and "Connected apps". The page
// itself is botsSectionConnections.js; its chat and calendar half is settingsIntegrations.js, for admins only (the old Integrations
// page was admin-only). Every request either old page made is still made, by the same calls.
function renderConnectionsPanel(body, status, page) {
  return renderBotResource(body, () => import("../botsSectionConnections.js"), "mount", { legacy: !!status?.is_admin, messaging: !!status?.is_admin, page });
}

// -- Forge --------------------------------------------------------------
async function renderForgePanel(body) {
  const [root, terminalSettings] = await Promise.all([api('/api/forge/root'), api('/api/forge/terminal/settings')]);
  const input = el('input', { value: root.path, 'aria-label': 'Forge root folder', style: 'width:100%;min-width:0' });
  const save = el('button', { type: 'button', class: 'btn', text: 'Save folder', onclick: async () => {
    save.disabled = true;
    try { const result = await api('/api/forge/root', { method: 'PUT', body: JSON.stringify({ path: input.value }) }); input.value = result.path; toast('Forge root updated', 'success'); }
    catch { /* api displays the mutation error. */ }
    finally { save.disabled = false; }
  } });
  body.replaceChildren(group({}, [row({ title: 'Forge root folder', description: 'New and cloned projects get their own folder here. Created on first use.', control: save, below: input })]),
    group({ title: 'Terminal' }, [row({ title: 'Allow the terminal over Remote Access', description: 'Let signed-in admins use session terminals from your other devices. Off by default.',
      control: toggle({ checked: !!terminalSettings.forge_terminal_remote, label: 'Allow the terminal over Remote Access',
        onChange: enabled => api('/api/forge/terminal/settings', { method: 'PUT', body: JSON.stringify({ enabled }) }) }) })]));
}

// -- Vault --------------------------------------------------------------
async function renderVaultPanel(body, status, page) {
  const settings = await api("/api/settings");
  const onMachine = !!(status?.is_admin || status?.machine_access);
  const pick = el("button", { class: "btn", text: "Choose folder…" });
  if (!window.jarvis) {
    pick.disabled = true;
    pick.title = "Folder picking is only available in the desktop app";
  }
  pick.addEventListener("click", async () => {
    const picked = await window.jarvis.pickVaultFolder();
    if (!picked) return;
    // api() already shows the refusal as a toast; the saved path stays as it was.
    try { await api("/api/settings/vault-dir", { method: "POST", body: JSON.stringify({ path: picked }) }); }
    catch { return; }
    await renderVaultPanel(body, status, page);
  });

  // Vault <-> Notes sync (David's ask 2026-09-03: the app answered "no
  // priorities" while the vault was full of them). Runs at launch; this is
  // the manual re-run for edits made in Obsidian while the app is open.
  const syncStatus = el("span", { class: "meta" });
  const sync = el("button", { class: "btn", text: "Sync now" });
  sync.addEventListener("click", async () => {
    sync.disabled = true;
    syncStatus.textContent = "Syncing…";
    try {
      const r = await api("/api/vault/sync", { method: "POST" });
      const parts = [];
      if (r.imported) parts.push(`${r.imported} added`);
      if (r.updated) parts.push(`${r.updated} updated`);
      if (r.removed) parts.push(`${r.removed} removed`);
      syncStatus.textContent = parts.length ? `Synced: ${parts.join(", ")}.` : "Already up to date.";
      toast(parts.length ? `Vault synced: ${parts.join(", ")}` : "Notes already match your vault", "success");
    } catch {
      syncStatus.textContent = "";
    } finally {
      sync.disabled = false;
    }
  });

  body.replaceChildren(
    group({}, [
      row({ title: "Vault folder", description: [el("span", { class: "set-mono", text: settings.vault_dir })], control: onMachine ? pick : null,
        below: el("div", { class: "set-row-description", text: onMachine
          ? "Point Kairos at an existing vault on this device, or keep the default. Open chats keep their old vault until reconnected."
          : "Your vault lives inside your own space on this computer. Choosing a folder elsewhere needs machine access from an admin." }) }),
      row({ title: "Task list sync", description: "Checkbox items in your vault's Active Priorities.md show up as Notes, and ticking one here ticks it there. Runs every time Kairos starts.",
        control: [syncStatus, sync] }),
    ]),
  );
}

// -- Remote Access (David's ask 2026-09-03). A checklist rather than one
// "Enable" button: every prerequisite (Tailscale installed, signed in, the
// firewall, a login) is a separate thing someone might be missing, and one
// opaque failure gives them nothing to act on. See core/remote_access.py.
async function renderRemotePanel(body) {
  // A downloaded update the owner can restart into from here (host feature remote_update); empty otherwise.
  const update = el("div", { class: "remote-update" });
  mountRemoteUpdate(update);
  // A remote account (another computer's Kairos shown here) is a signed-in device: remote access and pairing are that computer's (hostCheck.js).
  if (desktopOnlyHere()) { body.replaceChildren(update, await changeOnHostNote("remote access and pairing")); return; }
  // The Kairos address through Cloudflare sits above Tailscale, in its own box that keeps itself current
  // (kairosAddressPanel.js). Tailscale below is unchanged; both can be on while people move over.
  const address = el("div", { class: "kairos-address" });
  const tailscale = el("div", { class: "remote-tailscale" });
  // Two-step sign-in (host feature two_step_signin): its gold notice above every group, its group below them.
  const twoStepNotice = el("div", { class: "two-step-notice-host" });
  const twoStep = el("div", { class: "two-step-host" });
  body.replaceChildren(update, twoStepNotice, address, tailscale, twoStep);
  renderKairosAddress(address);
  renderTwoStepGroup(twoStep, twoStepNotice).catch(() => twoStep.replaceChildren());
  body = tailscale;
  async function refresh() {
    let s;
    try {
      s = await api("/api/remote/status");
    } catch (e) {
      body.replaceChildren(note(`Couldn't read status: ${e.message}`, "set-error"));
      return;
    }
    const parts = [];

    // "Live" is what the watchdog last saw, not just that the listener's task
    // is running: a dead listener read as Live while one user's phone
    // couldn't connect at all (2026-11-01). While it's reconnecting the
    // listener can be down with the setting still on, so that counts as on.
    const h = s.health || {};
    const recovering = s.enabled && (h.state === "reconnecting" || h.state === "waiting");
    // Fall back to composing the address from host and port rather than a
    // blank line, in case the URL wasn't captured (listener restored at start).
    if (s.running_now || recovering) s.url = s.url || (s.hostname ? `https://${s.hostname}:${s.port}` : null);
    if ((s.running_now || recovering) && s.url) {
      const at = (ts) => new Date(ts * 1000).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
      const expired = s.cert_days_left !== null && s.cert_days_left !== undefined && s.cert_days_left < 0;
      const status = expired ? pill("Certificate expired", "error")
        : h.state === "live" ? pill("Live", "ok")
          : recovering ? pill("Reconnecting", "warn")
            : pill("Checking", "muted");
      const lines = [el("div", { class: "set-mono", text: s.url })];
      if (expired) {
        lines.push(el("div", { text: "Browsers will refuse this address until Tailscale issues a new certificate. Kairos keeps trying; check that HTTPS Certificates are still on at login.tailscale.com/admin/dns." }));
      } else if (recovering) {
        lines.push(el("div", { text: `Not answering${h.last_error_at ? ` since ${at(h.last_error_at)}` : ""}: ${h.last_error || "unknown problem"}` }));
        lines.push(el("div", { text: "Kairos checks every 30 seconds and reconnects on its own." }));
      } else {
        lines.push(el("div", { text: "Open this exact address from any device signed into your Tailscale account. Include the port." }));
        if (h.state === "live" && h.last_check) lines.push(el("div", { class: "meta", text: `Answered a check at ${at(h.last_check)}.` }));
      }
      if (h.restarts) lines.push(el("div", { class: "meta", text: `Reconnected ${h.restarts} time${h.restarts === 1 ? "" : "s"} since it was turned on.` }));
      parts.push(group({}, [row({
        title: [el("span", { text: "Remote access is on" }), status],
        description: lines,
        control: [
          el("button", { class: "btn", text: "Copy link", onclick: async () => { await navigator.clipboard.writeText(s.url); toast("Link copied", "success"); } }),
          el("button", { class: "btn danger", text: "Turn off", onclick: async () => {
            await api("/api/remote/disable", { method: "POST" });
            toast("Remote access turned off", "success");
            await refresh();
          } }),
        ],
      })]));
      // Remote access is on, so a login exists: the iPhone app can be paired (static/js/iphonePairing.js).
      parts.push(...iphonePairing({ ready: true, address: s.url }));
      body.replaceChildren(...parts);
      return;
    }

    const steps = [
      { ok: s.installed, label: "Tailscale installed",
        hint: s.installed ? "Found on this machine." : "Tailscale is a free private network for your own devices. Install it, then come back here.",
        action: s.installed ? null : { label: "Get Tailscale", href: "https://tailscale.com/download" } },
      // Deliberately not the bare hostname: without scheme and port it read
      // like the address to visit and didn't work (David, 2026-09-03).
      { ok: s.logged_in, label: "Signed in to Tailscale",
        hint: s.logged_in ? `Connected as ${s.hostname ? s.hostname.split(".")[0] : "this machine"}.` : "Open the Tailscale app and sign in, then refresh." },
      // Binding needs no permission, so without this rule everything looks
      // right and no other device can connect.
      ...(s.firewall_step === false ? [] : [{ ok: s.firewall_ok, label: "Allowed through Windows Firewall",
        hint: s.firewall_ok ? "Incoming connections to Kairos are allowed."
          : "Windows is blocking incoming connections to Kairos, so no other device can reach it. Adding the rule needs your permission; Windows will ask.",
        action: s.firewall_ok ? null : { label: "Allow", handler: async () => {
          await api("/api/remote/firewall", { method: "POST" });
          toast("Firewall rule added", "success");
          await refresh();
        } } }]),
      { ok: s.auth_ready, label: "Kairos login",
        hint: s.auth_ready ? "A login is set up."
          : s.has_any_users ? "An account exists, but login enforcement is off. Turn it on below."
            : "Remote access needs a real login; without one anyone reaching this machine would get straight in." },
    ];
    parts.push(group({ title: "Setup" }, steps.map((step) => {
      let control = pill(step.ok ? "Done" : "Needed", step.ok ? "ok" : "warn");
      if (step.action?.href) control = [control, el("a", { href: step.action.href, target: "_blank", rel: "noopener", class: "btn", text: step.action.label })];
      else if (step.action) {
        const button = el("button", { class: "btn", text: step.action.label });
        button.addEventListener("click", async () => {
          button.disabled = true; button.textContent = "Working…";
          try { await step.action.handler(); } catch { button.disabled = false; button.textContent = step.action.label; }
        });
        control = [control, button];
      }
      return row({ title: step.label, description: step.hint, control });
    })));

    // Two cases, deliberately separate (found live 2026-09-10): an account
    // can already exist with login enforcement off, which needs a one-click
    // fix, not a second sign-up form the backend would reject.
    if (!s.auth_ready && s.has_any_users) {
      const enable = el("button", { class: "btn primary", text: "Turn on account login" });
      enable.addEventListener("click", async () => {
        enable.disabled = true; enable.textContent = "Working…";
        try {
          await api("/api/remote/create-account", { method: "POST", body: JSON.stringify({ username: "", password: "" }) });
          toast("Login enforcement is on. Sign in with your existing account.", "success");
          await refresh();
        } finally { enable.disabled = false; enable.textContent = "Turn on account login"; }
      });
      parts.push(group({ title: "Turn on your existing login" }, [row({
        title: "Login enforcement", description: "An account exists on this machine, but logins are off. This turns them on; it won't create an account or change your password.",
        control: enable })]));
    } else if (!s.auth_ready) {
      const user = el("input", { placeholder: "Username", autocomplete: "off" });
      const pass = el("input", { type: "password", placeholder: "12 or more characters", autocomplete: "new-password" });
      const create = el("button", { class: "btn primary", text: "Create account" });
      create.addEventListener("click", async () => {
        if (!user.value.trim() || !pass.value) { toast("Enter a username and password", "error"); return; }
        create.disabled = true;
        try {
          await api("/api/remote/create-account", { method: "POST", body: JSON.stringify({ username: user.value.trim(), password: pass.value }) });
          toast("Account created. You'll sign in with it from now on.", "success");
          await refresh();
        } finally { create.disabled = false; }
      });
      parts.push(group({ title: "Create your login",
        description: "This turns on accounts for Kairos everywhere, this computer included, so you'll sign in here too." },
        [field("Username", user), field("Password", pass), el("div", { class: "set-row-actions" }, [create])]));
    }

    // The address, always shown once Tailscale knows this machine's name
    // (David, 2026-09-03: the panel named the machine but never the port).
    // The port saves on blur or Enter, not per keystroke, so typing "8" of
    // "8443" never tries to bind port 8.
    const port = el("input", { type: "number", value: String(s.port), style: "width:100px;" });
    const portStatus = el("span", { class: "meta" });
    const address = el("div", { class: "set-mono" });
    const syncAddress = () => { address.textContent = s.hostname ? `https://${s.hostname}:${parseInt(port.value, 10) || s.port}` : "—"; };
    syncAddress();
    port.addEventListener("input", () => { syncAddress(); portStatus.textContent = ""; });
    const savePort = async () => {
      const value = parseInt(port.value, 10);
      if (!value || value === s.port) return;
      portStatus.textContent = "Saving…";
      try {
        const r = await api("/api/remote/port", { method: "POST", body: JSON.stringify({ port: value }) });
        s.port = value;
        portStatus.textContent = r.restarted ? "Saved; listener moved" : "Saved";
        toast(r.restarted ? `Remote access moved to port ${value}` : `Port set to ${value}`, "success");
      } catch {
        portStatus.textContent = "";
        port.value = String(s.port); // failed to bind: show the port in use
        syncAddress();
      }
    };
    port.addEventListener("blur", savePort);
    port.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); port.blur(); } });
    if (s.hostname) {
      // Marked as not live: a real-looking address with nothing listening
      // was the same trap as the bare hostname (David, 2026-09-03).
      parts.push(group({ title: "Address" }, [
        row({ title: [el("span", { text: "Where Kairos will be reachable" }), pill("Not live yet", "muted")],
          description: address, control: el("button", { class: "btn", text: "Copy", onclick: async () => {
            await navigator.clipboard.writeText(address.textContent); toast("Address copied", "success"); } }) }),
        row({ title: "Port", description: "Part of the address you type.", control: [portStatus, port] }),
      ]));
    }

    const allReady = s.installed && s.logged_in && s.auth_ready;
    const enable = el("button", { class: "btn primary", text: "Turn on remote access", disabled: !allReady,
      title: allReady ? "" : "Finish the setup steps first" });
    enable.addEventListener("click", async () => {
      enable.disabled = true; enable.textContent = "Setting up…";
      try {
        await api("/api/remote/enable", { method: "POST", body: JSON.stringify({ port: parseInt(port.value, 10) || undefined }) });
        toast("Remote access is on", "success");
        await refresh();
      } catch {
        // api() already showed the real reason (certificate, port in use).
        enable.disabled = false; enable.textContent = "Turn on remote access";
      }
    });
    // Called out as its own step: with the checklist green and an address
    // shown, everything reads as already working and this is easy to skip.
    parts.push(group({}, [row({
      title: allReady ? "Last step: turn it on" : "Finish the setup steps first",
      description: allReady ? "Nothing is reachable until you do. It stays on across restarts." : "This unlocks once Tailscale is signed in and you have a login.",
      control: [el("button", { class: "btn", text: "Refresh", onclick: refresh }), enable] })]));
    parts.push(note("The first time, Kairos asks Tailscale for an HTTPS certificate so your browser trusts the connection. If your tailnet hasn't enabled HTTPS certificates, you'll be told where to switch them on."));
    // Pairing works as soon as a login exists; the phone can only reach this computer once remote access is on.
    parts.push(...iphonePairing({ ready: !!s.auth_ready, address: null }));
    body.replaceChildren(...parts);
  }
  await refresh();
}

// -- Account --------------------------------------------------------------
async function renderAccountPanel(body, status) {
  if (!status.auth_enabled) {
    body.replaceChildren(group({}, [row({ title: "Sign-in is off",
      description: "Kairos trusts this computer's single user, so there is nothing to manage here. Turn on logins in Remote Access, or with AUTH_ENABLED." })]));
    return;
  }
  if (desktopOnlyHere()) {
    body.replaceChildren(group({}, [row({ icon: badge(status.username, hueFor(status.username)), title: status.username,
      description: status.is_admin ? "Admin" : "Member" })]), await changeOnHostNote("your password, two-factor and account switching"));
    return;
  }
  const err = el("div", { class: "set-error" });
  const ok = el("span", { class: "meta" });
  const next = el("input", { type: "password", autocomplete: "new-password", placeholder: `${status.min_password_length || 12} or more characters` });
  const change = el("button", { class: "btn primary", text: "Change password" });
  change.addEventListener("click", async () => {
    err.textContent = ""; ok.textContent = "";
    try {
      const headers = await requestRecentAuth("Change password");
      if (!headers) return;
      await api("/api/auth/password", { method: "POST", headers: { ...headers, "Content-Type": "application/json" },
        body: JSON.stringify({ new_password: next.value }), toast: false });
      next.value = "";
      ok.textContent = "Password changed.";
    } catch (e) { err.textContent = errorText(e); }
  });
  const totp = el("div");
  // With two-step sign-in's own group in Remote access, Account keeps a single row that links there.
  const twoStepState = await readTwoStep().catch(() => null);
  if (twoStepState) totp.replaceChildren(accountRow(twoStepState, () => selectSection("remote")));
  else await renderTotpSection(totp, status.totp_enabled);
  const recovery = el("div");
  await renderRecoverySection(recovery);
  const switching = el("div");
  await renderSwitchingSection(switching, status);
  const otherDesktops = el("div");
  renderDesktopSignInSection(otherDesktops, status);
  body.replaceChildren(
    group({}, [row({ icon: badge(status.username, hueFor(status.username)), title: status.username,
      description: status.is_admin ? "Admin" : "Member" }),
      row({ title: "This computer",
        description: status.is_admin ? "Admins can always run commands and open files on this computer."
          : status.machine_access ? "An admin allowed your chats and bots to run commands and open files on this computer."
            : "Your chats and bots can't run commands or open files on this computer. Ask an admin if you need that.",
        control: pill(status.is_admin || status.machine_access ? "Allowed" : "Not allowed", status.is_admin || status.machine_access ? "ok" : "muted") })]),
    group({ title: "Password" }, [field("New password", next),
      el("div", { class: "set-row-actions" }, [err, ok, change])]),
    switching,
    otherDesktops,
    totp,
    recovery,
  );
}

// Remote accounts (2026-12-10): whether another computer's Kairos may add this account to its account switcher, signed
// in with this password (and two-step code). Off by default; turning it on asks the password, turning it off signs every
// such computer out at once (routes/auth_routes.py). They are listed, and removed one by one, in Remote access.
function renderDesktopSignInSection(host, status) {
  let allowed = !!status.desktop_sign_in;
  const send = (body) => fetch("/api/auth/account/desktop-sign-in", { method: "PUT", credentials: "same-origin", body: JSON.stringify(body),
    headers: { "Content-Type": "application/json", "X-Kairos-Switch": "1" } }).then(async r => ({ ok: r.ok, data: await r.json().catch(() => ({})) }));
  const password = el("input", { type: "password", autocomplete: "current-password", placeholder: "Your password" });
  const err = el("div", { class: "set-error" });
  const allow = el("button", { class: "btn primary", text: "Allow", "data-desktop-sign-in": "allow" });
  const stop = el("button", { class: "btn quiet danger", text: "Turn off", "data-desktop-sign-in": "off" });
  const state = el("span");
  const askBox = el("div", {}, [field("Password", password), el("div", { class: "set-row-actions" }, [err, allow])]);
  const paint = () => {
    state.replaceChildren(pill(allowed ? "On" : "Off", allowed ? "ok" : "muted"));
    askBox.style.display = allowed ? "none" : "";
    stop.style.display = allowed ? "" : "none";
  };
  allow.addEventListener("click", async () => {
    err.textContent = "";
    const answer = await send({ enabled: true, password: password.value });
    if (!answer.ok) { err.textContent = answer.data.detail || "That could not be saved."; return; }
    allowed = true; password.value = ""; paint();
    toast("Other Kairos desktops can now sign in to this account.", "success");
  });
  stop.addEventListener("click", async () => {
    if (!await confirmDialog({ title: "Turn off sign-in from other desktops?", message: "Every other computer signed in to this account is signed out at once.",
      confirmLabel: "Turn off", danger: true })) return;
    const answer = await send({ enabled: false });
    if (!answer.ok) { toast(answer.data.detail || "That could not be saved.", "error"); return; }
    allowed = false; paint();
    toast(answer.data.signed_out ? `Turned off. ${answer.data.signed_out === 1 ? "One computer was" : `${answer.data.signed_out} computers were`} signed out.` : "Turned off.", "success");
  });
  paint();
  host.replaceChildren(group({ title: "Other computers" }, [
    row({ title: "Allow sign-in from other Kairos desktops", attrs: { "data-desktop-sign-in-row": "" },
      description: "Lets the Kairos app on another computer add this account to its account switcher, with this password and your two-step code. It then sees what you see here, like a paired phone. They are listed in Remote access, where you can remove each one.",
      control: el("div", { class: "set-row-actions" }, [state, stop]), below: askBox }),
  ]));
}

// The account switcher (2026-11-11): this account's colour, and the PIN asked when switching into it on a device.
async function renderSwitchingSection(host, status) {
  const { deviceAccounts, loadDeviceAccounts, paintAccountColor, refreshSwitcher } = await import("../accountSwitcher.js");
  if (!deviceAccounts().colors.length) await loadDeviceAccounts();
  const send = (path, body) => fetch(path, { method: "PUT", credentials: "same-origin", body: JSON.stringify(body),
    headers: { "Content-Type": "application/json", "X-Kairos-Switch": "1" } }).then(async r => ({ ok: r.ok, data: await r.json().catch(() => ({})) }));
  let color = status.color;
  const swatches = el("div", { class: "acct-swatches", role: "radiogroup", "aria-label": "Account colour" });
  const paintSwatches = () => swatches.querySelectorAll("button").forEach(b => b.setAttribute("aria-checked", String(b.dataset.color === color)));
  for (const name of deviceAccounts().colors) {
    const swatch = el("button", { type: "button", role: "radio", class: "acct-swatch", "data-color": name, "aria-label": name, title: name,
      onclick: async () => {
        const answer = await send("/api/auth/account/color", { color: name });
        if (!answer.ok) { toast(answer.data.detail || "That colour could not be saved.", "error"); return; }
        color = name; paintSwatches(); paintAccountColor(name);
        await loadDeviceAccounts(); refreshSwitcher();
      } });
    swatch.style.setProperty("--chip-color", `var(--acct-${name})`);
    swatches.append(swatch);
  }
  paintSwatches();
  let hasPin = !!status.switch_pin;
  const password = el("input", { type: "password", autocomplete: "current-password", placeholder: "Your password" });
  const pin = el("input", { type: "password", inputmode: "numeric", autocomplete: "off", maxlength: "8", placeholder: "4 to 8 digits" });
  const pinErr = el("div", { class: "set-error" });
  const save = el("button", { class: "btn primary", text: "Save PIN" });
  const clear = el("button", { class: "btn quiet danger", text: "Remove PIN" });
  const state = el("span");
  const paintPin = () => { clear.style.display = hasPin ? "" : "none"; state.replaceChildren(pill(hasPin ? "On" : "Off", hasPin ? "ok" : "muted")); };
  const setPin = async value => {
    pinErr.textContent = "";
    const answer = await send("/api/auth/account/switch-pin", { password: password.value, pin: value });
    if (!answer.ok) { pinErr.textContent = answer.data.detail || "The PIN could not be saved."; return; }
    hasPin = answer.data.switch_pin; password.value = ""; pin.value = ""; paintPin();
    toast(hasPin ? "Switching into this account now asks the PIN." : "The PIN is removed.", "success");
  };
  save.addEventListener("click", () => setPin(pin.value.trim()));
  clear.addEventListener("click", () => setPin(null));
  paintPin();
  host.replaceChildren(group({ title: "Switching accounts" }, [
    row({ title: "Account colour", description: "On your avatar, the account switcher and the top edge of the app, so it is always clear whose account is open.",
      below: swatches }),
    row({ title: "Switching PIN", description: "Asked when someone switches into your account on a device where it is signed in. Wrong tries make them wait, then the password is needed.",
      control: state, below: el("div", {}, [field("Password", password), field("PIN", pin), el("div", { class: "set-row-actions" }, [pinErr, clear, save])]) }),
  ]));
}

async function renderTotpSection(host, on) {
  if (on === undefined) on = !!(await api("/api/auth/status")).totp_enabled;
  const enroll = el("button", { class: "btn", text: on ? "Replace" : "Enable" });
  const disable = el("button", { class: "btn quiet danger", text: "Disable" });
  disable.hidden = !on;
  const uri = el("div", { class: "set-mono", style: "word-break:break-all;" });
  const qr = el("div", { class: "set-totp-qr", style: "margin:8px 0;" });
  const keyValue = el("span", { class: "set-mono", style: "user-select:all;word-break:break-all;" });
  const keyLine = el("div", { class: "set-row-description" }, [el("span", { text: "Setup key: " }), keyValue]);
  const code = el("input", { placeholder: "6-digit code", inputmode: "numeric", style: "width:140px;" });
  const confirm = el("button", { class: "btn primary", text: "Confirm" });
  const msg = el("div", { class: "set-row-description" });
  const scanLine = el("div", { class: "set-row-description", text: "Scan with your authenticator app, or enter the key below." });
  const setup = el("div", { class: "set-totp-setup" }, [msg, scanLine, qr, keyLine, uri, el("div", { class: "set-row-control", style: "justify-content:flex-start;margin-top:8px;" }, [code, confirm])]);
  setup.hidden = true;
  // The secret lives in the page only while setup is open: confirming re-draws the section (QR, key and link go with it),
  // closing Settings drops the panel, and Enable/Replace again replaces all three.
  enroll.addEventListener("click", async () => {
    try {
      const headers = await requestRecentAuth(on ? "Replace authenticator" : "Enable two-factor authentication");
      if (!headers) return;
      const res = await api("/api/auth/totp/enroll", { method: "POST", headers });
      uri.textContent = res.provisioning_uri;
      const secret = (/[?&]secret=([^&]+)/.exec(res.provisioning_uri) || [])[1] || "";
      keyValue.textContent = secret ? decodeURIComponent(secret) : "";
      keyLine.hidden = !secret;
      try { qr.replaceChildren(qrSvg(qrEncode(res.provisioning_uri).matrix, { label: "QR code for your authenticator app" })); }
      catch { qr.replaceChildren(); }  // too long to draw: the key and link below still work
      code.value = "";
      msg.textContent = "Enter the 6-digit code from your authenticator app within five minutes.";
      setup.hidden = false;
      code.focus();
    } catch (e) { toast(errorText(e), "error"); }
  });
  confirm.addEventListener("click", async () => {
    try {
      await api("/api/auth/totp/confirm", { method: "POST", body: JSON.stringify({ code: code.value.trim() }), toast: false });
      toast("Two-factor authentication is on", "success");
      await renderTotpSection(host, true);
    } catch (e) { msg.textContent = errorText(e); }
  });
  disable.addEventListener("click", async () => {
    try {
      const headers = await requestRecentAuth("Disable two-factor authentication");
      if (!headers) return;
      await api("/api/auth/totp/disable", { method: "POST", headers });
      toast("Two-factor authentication is off", "success");
      await renderTotpSection(host, false);
    } catch (e) { toast(errorText(e), "error"); }
  });
  host.replaceChildren(group({ title: "Two-factor authentication" }, [row({ title: "Authenticator app",
    description: "A code from your phone on every sign-in.", control: [pill(on ? "On" : "Off", on ? "ok" : "muted"), enroll, disable], below: setup })]));
}

async function renderRecoverySection(host) {
  const { email } = await api("/api/auth/recovery");
  const address = el("input", { type: "email", autocomplete: "email", maxlength: "254" });
  const code = el("input", { autocomplete: "one-time-code", inputmode: "numeric", maxlength: "64" });
  const message = el("div", { class: "meta", role: "status" });
  const send = el("button", { class: "btn", text: "Send verification code", onclick: async () => {
    if (!address.value.trim() || !address.reportValidity()) return;
    try {
      const headers = await requestRecentAuth(email ? "Change recovery email" : "Add recovery email");
      if (!headers) return;
      await api("/api/auth/recovery", { method: "POST", headers: { ...headers, "Content-Type": "application/json" },
        body: JSON.stringify({ email: address.value.trim() }), toast: false });
      message.textContent = "Check the inbox and enter the code within five minutes.";
      verify.hidden = false;
      code.value = "";
      code.focus();
    } catch (e) { message.textContent = errorText(e); }
  } });
  const confirm = el("button", { class: "btn primary", text: "Verify", onclick: async () => {
    try {
      await api("/api/auth/recovery/confirm", { method: "POST", body: JSON.stringify({ code: code.value.trim() }), toast: false });
      await renderRecoverySection(host);
      toast("Recovery email verified", "success");
    } catch (e) { message.textContent = errorText(e); }
  } });
  const verify = el("div", { hidden: true }, [field("Verification code", code), confirm]);
  const remove = email && el("button", { class: "btn quiet danger", text: "Remove", onclick: async () => {
    try {
      const headers = await requestRecentAuth("Remove recovery email");
      if (!headers) return;
      await api("/api/auth/recovery", { method: "DELETE", headers, toast: false });
      await renderRecoverySection(host);
    } catch (e) { message.textContent = errorText(e); }
  } });
  host.replaceChildren(group({ title: "Password recovery" }, [row({ title: "Recovery email",
    description: email || "Connect an outgoing account with TLS in Email, then verify a recovery address to reset your password if you forget it.",
    control: remove,
    below: el("div", {}, [field(email ? "New recovery email" : "Email address", address), send, verify, message]) })]));
}

// -- Shortcuts --------------------------------------------------------------
function renderShortcutsPanel(body) {
  const draw = quickEntry => body.replaceChildren(...shortcutGroups(quickEntry).map(section => group({ title: section.title }, section.items.map(item => row({
    title: item.description, description: item.details,
    control: el('span', { class: 'set-kbd', text: item.keys }),
  })))));
  // Draw at once with the default Quick Entry key, then show the real one when the desktop app answers.
  draw(null);
  readQuickEntry().then(quickEntry => { if (quickEntry !== null && body.isConnected) draw(quickEntry); });
}

// -- Admin: Agent Tools -------------------------------------------------------
async function renderAgentToolsPanel(body, _status, page) {
  const data = await api("/api/settings/agent-tools");
  const switches = {};
  const save = el("button", { class: "btn primary", text: "Save" });
  save.addEventListener("click", async () => {
    const disabled_tools = Object.entries(switches).filter(([, sw]) => !sw.checked).map(([tool]) => tool);
    await api("/api/settings/agent-tools", { method: "POST", body: JSON.stringify({ disabled_tools }) });
    toast("Saved", "success");
  });
  page.actions([save]);
  const rows = data.available.map((tool) => {
    switches[tool] = toggle({ checked: !data.disabled.includes(tool), label: tool });
    return row({ title: el("span", { class: "set-mono", text: tool }), control: switches[tool] });
  });

  // Extra allowed MCP tools (David's ask 2026-09-10): an escape hatch for
  // what core/brain.py's built-in list doesn't cover. The SDK only matches
  // exact names, so a flow reaching for one more tool hits a wall nobody can
  // answer in a Discord or scheduled turn; this adds it without a release.
  const extra = el("textarea", { rows: "4", class: "set-mono", text: (data.extra_allowed || []).join("\n") });
  const saveExtra = el("button", { class: "btn", text: "Save extra tools" });
  saveExtra.addEventListener("click", async () => {
    const extra_allowed_tools = extra.value.split("\n").map((s) => s.trim()).filter(Boolean);
    await api("/api/settings/extra-allowed-tools", { method: "POST", body: JSON.stringify({ extra_allowed_tools }) });
    toast("Saved. Open chats pick it up on their next message.", "success");
  });
  body.replaceChildren(
    group({ title: "Built-in tools", description: "Switch a tool off to keep it out of every chat." }, rows),
    group({ title: "Extra allowed tools" }, [row({ stack: true, title: "Pre-approved MCP tools",
      description: "Exact tool names beyond the built-in list, one per line; for example a Canva tool that got blocked mid-conversation (the error names it).",
      control: extra }), el("div", { class: "set-row-actions" }, [saveExtra])]),
  );
}

// -- Admin: Users -------------------------------------------------------------
async function renderUsersPanel(body, status, page) {
  if (!status.auth_enabled) {
    body.replaceChildren(group({}, [row({ title: "Sign-in is off", description: "Managing users needs logins turned on (Remote Access, or AUTH_ENABLED)." })]));
    return;
  }
  if (desktopOnlyHere()) { body.replaceChildren(await changeOnHostNote("who can sign in")); return; }
  const users = await api("/api/auth/users");
  const rerender = () => renderUsersPanel(body, status, page);
  const rows = users.map((u) => {
    const promote = el("button", { class: "btn", text: u.is_admin ? "Make member" : "Make admin", onclick: async () => {
      try {
        const headers = u.is_admin ? {} : await requestRecentAuth("Promote to admin");
        if (!headers) return;
        await api(`/api/auth/users/${encodeURIComponent(u.username)}/admin`, { method: "POST",
          headers: { ...headers, "Content-Type": "application/json" }, body: JSON.stringify({ is_admin: !u.is_admin }), toast: false });
        toast(`${u.username} ${u.is_admin ? "is now a member" : "is now an admin"}`, "success");
        await rerender();
      } catch (e) { toast(errorText(e), "error"); }
    } });
    const remove = el("button", { class: "btn quiet danger", text: "Delete", onclick: async () => {
      const ok = await confirmDialog({ title: `Delete user "${u.username}"?`,
        message: "This account will be permanently removed and can no longer sign in.", confirmLabel: "Delete user" });
      if (!ok) return;
      try {
        const headers = await requestRecentAuth("Delete account");
        if (!headers) return;
        await api(`/api/auth/users/${u.username}`, { method: "DELETE", headers });
        toast(`User ${u.username} deleted`, "success");
        await rerender();
      } catch (e) { toast(errorText(e), "error"); }
    } });
    if (u.username === status.username) { remove.disabled = true; remove.title = "You can't delete the account you're signed in as"; }
    const controls = [];
    let below = null;
    if (u.is_admin) {
      controls.push(pill("Full access", "muted"));
    } else {
      // Machine access: whether this member's chats and bots may run commands and open files on this computer.
      controls.push(el("label", { class: "set-inline-switch", title: "Lets this person's chats and bots run commands and open files on this computer" }, [
        el("span", { class: "meta", text: "This computer" }),
        toggle({ checked: u.machine_access, label: `${u.username} can use this computer`, onChange: async (on) => {
          const headers = on ? await requestRecentAuth("Grant access to this computer") : {};
          if (!headers) throw new Error("Canceled");
          await api(`/api/auth/users/${encodeURIComponent(u.username)}/machine-access`, { method: "PUT",
            headers: { ...headers, "Content-Type": "application/json" }, body: JSON.stringify({ enabled: on }) });
          u.machine_access = on;
          toast(on ? `${u.username} can now use this computer` : `${u.username} can no longer use this computer`, "success");
        } })]));
      if (u.username !== status.username) {
        const newPass = el("input", { type: "password", autocomplete: "new-password", placeholder: `New password (${status.min_password_length || 12}+ characters)`, "aria-label": `New password for ${u.username}` });
        const resetErr = el("div", { class: "set-error" });
        const save = el("button", { class: "btn primary", type: "button", text: "Set password", onclick: async () => {
          resetErr.textContent = ""; save.disabled = true;
          try {
            const headers = await requestRecentAuth("Reset account password");
            if (!headers) return;
            await api(`/api/auth/users/${encodeURIComponent(u.username)}/password`, { method: "POST", headers: { ...headers, "Content-Type": "application/json" },
              body: JSON.stringify({ new_password: newPass.value }), toast: false });
            toast(`${u.username}'s password was changed and they were signed out`, "success");
            newPass.value = ""; panel.hidden = true;
          } catch (e) { resetErr.textContent = errorText(e); } finally { save.disabled = false; }
        } });
        const panel = el("div", { class: "user-reset", hidden: true }, [newPass, el("div", { class: "set-row-actions" }, [resetErr, save])]);
        below = panel;
        controls.push(el("button", { class: "btn", type: "button", text: "Reset password", onclick: () => { panel.hidden = !panel.hidden; if (!panel.hidden) newPass.focus(); } }));
      }
    }
    controls.push(promote, remove);
    const access = u.is_admin ? "full access to this computer" : u.machine_access ? "can use this computer" : "cannot use this computer";
    return row({ icon: badge(u.username, hueFor(u.username)), title: u.username,
      description: [u.is_admin ? "Admin" : "Member", access, u.totp_enabled ? "two-factor on" : null, u.username === status.username ? "you" : null].filter(Boolean).join(" · "),
      control: controls, below });
  });

  const name = el("input", { autocomplete: "off" });
  const pass = el("input", { type: "password", autocomplete: "new-password", placeholder: `${status.min_password_length || 12} or more characters` });
  const admin = toggle({ label: "Admin" });
  const err = el("div", { class: "set-error" });
  const add = el("button", { class: "btn primary", text: "Add user" });
  add.addEventListener("click", async () => {
    err.textContent = "";
    try {
      const is_admin = admin.checked;
      const headers = is_admin ? await requestRecentAuth("Add an admin") : {};
      if (!headers) return;
      await api("/api/auth/users", { method: "POST", headers: { ...headers, "Content-Type": "application/json" },
        body: JSON.stringify({ username: name.value.trim(), password: pass.value, is_admin }), toast: false });
      await rerender();
    } catch (e) { err.textContent = errorText(e); }
  });
  body.replaceChildren(
    group({ title: "People", description: "Each person has their own chats, notes, bots and settings. This computer lets a member's chats and bots run commands and open files here; leave it off unless you trust them with this computer." }, rows),
    group({ title: "Add a user", description: "People can't sign themselves up. Give them the username and password." }, [field("Username", name), field("Password", pass),
      row({ title: "Admin", description: "Admins manage this Kairos: models, users, and these settings. They can always use this computer.", control: admin }),
      el("div", { class: "set-row-actions" }, [err, add])]),
  );
}

// -- Admin: System (diagnostics, backup, wipe) -------------------------------
async function renderSystemPanel(body, status, page) {
  if (desktopOnlyHere()) { body.replaceChildren(await changeOnHostNote("backups and resets")); return; }
  const diag = await api("/api/system/diagnostics");
  const facts = [
    ["Vault", diag.vault_exists ? diag.vault_dir : "missing"],
    ["Chats", diag.sessions_count],
    ["Notes", diag.notes_count],
    ["Automations", diag.tasks_count],
    ["Skills", diag.skills_count],
    ["Model connections", diag.model_endpoints_count],
    ["Data on disk", `${(diag.data_dir_bytes / 1024).toFixed(1)} KB`],
    ["Discord", diag.discord_configured ? "configured" : "not configured"],
  ];

  const importInput = el("input", { type: "file", accept: "application/json", hidden: true });
  const backupMsg = el("span", { class: "meta" });
  const authorize = title => requestRecentAuth(title, { localBackup: true });
  function downloadBackup(blob, name) {
    const url = URL.createObjectURL(blob);
    const a = el("a", { href: url, download: name });
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  importInput.addEventListener("change", async () => {
    const file = importInput.files[0];
    importInput.value = "";
    if (!file) return;
    try {
      const data = JSON.parse(await file.text());
      const headers = await authorize("Import settings, notes and skills");
      if (!headers) return;
      const res = await api("/api/system/backup/import", { method: "POST", headers: { ...headers, "Content-Type": "application/json" },
        body: JSON.stringify({ data }), toast: false });
      toast(`Imported ${res.settings} settings, ${res.notes} notes, ${res.skills} skills`, "success");
      await renderSystemPanel(body, status, page);
    } catch (e) { backupMsg.textContent = `Import failed: ${e.message}`; }
  });
  const exportBackup = async () => {
    try {
      const headers = await authorize("Export settings, notes and skills");
      if (!headers) return;
      const data = await api("/api/system/backup/export", { headers });
      downloadBackup(new Blob([JSON.stringify(data, null, 2)], { type: "application/json" }), `jarvis-backup-${new Date().toISOString().slice(0, 10)}.json`);
    } catch (e) { toast(errorText(e), "error"); }
  };

  // Back up everything and restore it (roadmap phase 8, core/backup.py).
  const restoreState = isOnHost() ? await api("/api/system/backup/restore").catch(() => ({})) : {};
  const fullBackupLink = async event => {
    const button = event.currentTarget;
    button.disabled = true;
    try {
      const headers = await authorize("Back up Kairos");
      if (!headers) return;
      toast("Preparing the backup; it downloads when ready", "success");
      const response = await api("/api/system/backup/full", { headers });
      downloadBackup(await response.blob(), `jarvis-backup-${new Date().toISOString().slice(0, 10)}.zip`);
    } catch (e) { toast(errorText(e), "error"); }
    finally { button.disabled = false; }
  };
  const restoreInput = el("input", { type: "file", accept: ".zip,application/zip", hidden: true });
  const restoreMsg = el("span", { class: "meta" });
  restoreInput.addEventListener("change", async () => {
    const file = restoreInput.files[0];
    restoreInput.value = "";
    if (!file) return;
    const ok = await confirmDialog({ title: "Restore this backup?",
      message: "At the next start, Kairos replaces its data with this backup. Your current data is kept first as a safety copy in the data folder. Your vault is not touched. Scheduled work is off afterwards, and emails that were approved but not sent wait for a new yes.",
      confirmLabel: "Restore at next start" });
    if (!ok) return;
    const form = new FormData();
    form.append("file", file);
    try {
      const headers = await authorize("Restore Kairos backup");
      if (!headers) return;
      restoreMsg.textContent = "Checking the backup…";
      const res = await fetch("/api/system/backup/restore", { method: "POST", body: form, headers });
      const payload = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(typeof payload.detail === "string" ? payload.detail : `HTTP ${res.status}`);
      toast("Backup ready: restart Kairos to finish restoring", "success");
      await renderSystemPanel(body, status, page);
    } catch (e) { restoreMsg.textContent = e.message; }
  });
  const when = (seconds) => new Date(seconds * 1000).toLocaleString([], { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" });
  const restoreRows = [];
  if (restoreState.pending) {
    restoreRows.push(row({ title: "A restore is waiting", cls: "backup-pending",
      description: `The backup from ${when(restoreState.pending.created_at)} replaces the current data when Kairos next starts.`,
      control: el("button", { class: "btn quiet", text: "Cancel", onclick: async () => {
        const headers = await authorize("Cancel backup restore");
        if (!headers) return;
        await api("/api/system/backup/restore", { method: "DELETE", headers });
        await renderSystemPanel(body, status, page);
      } }) }));
  }
  if (restoreState.last) {
    const last = restoreState.last;
    restoreRows.push(row({ title: last.ok ? "Last restore" : "Last restore failed", cls: last.ok ? "backup-last" : "backup-last is-error",
      description: last.ok ? `Restored ${when(last.at)}. The data from before it is kept at ${last.safety_copy}.${last.note ? ` ${last.note}` : ""}`
        : `${when(last.at)}: ${last.error}. Nothing was changed.` }));
  }

  // A genuine two-step confirmation: this wipes a whole kind of data
  // globally, for every user.
  const wipe = (kind) => el("button", { class: "btn danger", text: `Wipe ${kind}`, onclick: async () => {
    const first = await confirmDialog({ title: `Permanently delete all ${kind}?`,
      message: `Every one of your ${kind} will be erased. This cannot be undone.`, confirmLabel: `Wipe all ${kind}` });
    if (!first) return;
    const second = await confirmDialog({ title: "Are you absolutely sure?",
      message: `This wipes ${kind} for every user of this install, globally. There is no backup and no undo.`, confirmLabel: `Yes, wipe ${kind}` });
    if (!second) return;
    await api("/api/system/wipe", { method: "POST", body: JSON.stringify({ kind }) });
    toast(`All ${kind} wiped`, "success");
    await renderSystemPanel(body, status, page);
  } });

  body.replaceChildren(
    group({ title: "Diagnostics" }, facts.map(([label, value]) => row({ title: label,
      control: el("span", { class: "set-row-value", text: String(value) }) }))),
    isOnHost() ? group({ title: "Backup" }, [
      row({ title: "Back up everything", cls: "backup-full",
        description: "Download chats, agents, tasks, triggers, skills and settings as a ZIP. The vault, credentials and remote address stay on this computer.",
        control: el("button", { class: "btn", text: "Back up", onclick: fullBackupLink }) }),
      row({ title: "Restore from a backup", cls: "backup-restore",
        description: "Replaces Kairos's data at the next start, keeps the existing accounts and signs everyone out. The current data is kept as a safety copy.",
        control: [restoreMsg, restoreInput, el("button", { class: "btn", text: "Restore…", onclick: () => restoreInput.click() })] }),
      ...restoreRows,
      row({ title: "Export settings, notes and skills", description: "A small JSON file that works on another computer or version.", control: el("button", { class: "btn quiet", text: "Export", onclick: exportBackup }) }),
      row({ title: "Import settings, notes and skills", description: "From a file made with Export.", control: [backupMsg, importInput,
        el("button", { class: "btn quiet", text: "Import…", onclick: () => importInput.click() })] }),
    ]) : group({ title: "Backup" }, [row({ title: "Manage backups on the host computer" })]),
    group({ title: "Danger zone", description: "Permanent, with no undo.", cls: "set-danger" },
      ["chats", "notes", "tasks", "skills"].map((kind) => row({ title: `All ${kind}`, description: `Erase every ${kind.slice(0, -1)} for every user.`, control: wipe(kind) }))),
  );
}

// -- Admin: Logs (Hermes track, 2026-09-22) ----------------------------------
// Reads backend.log, errors.log and desktop.log through /api/system/logs
// (core/logs.py). Follow polls with the byte cursor the last read returned,
// and stops by itself once the page is gone.
const LOG_FOLLOW_MS = 2000;
const LOG_MAX_SHOWN = 1000;

async function renderLogsPanel(body, _status, page) {
  const [files, chats] = await Promise.all([
    api("/api/system/logs/files"),
    api("/api/sessions").catch(() => []),
  ]);
  const chatTitles = new Map(chats.map((c) => [c.id, c.title || "Untitled chat"]));
  const option = (value, text, selected = false) => el("option", { value, text, ...(selected ? { selected: "" } : {}) });
  const fileSelect = customSelect({ class: "logs-file" }, files.map((f) =>
    option(f.name, `${f.name[0].toUpperCase()}${f.name.slice(1)} (${f.size ? `${(f.size / 1024).toFixed(0)} KB` : "empty"})`)));
  const levelSelect = customSelect({ class: "logs-level" }, [
    option("", "All levels"), option("INFO", "Info and up"), option("WARNING", "Warnings and up"), option("ERROR", "Errors only")]);
  const componentSelect = customSelect({ class: "logs-component" }, [
    option("", "Every area"), ...["chat", "swarm", "tasks", "remote", "discord", "skills"].map((c) => option(c, c[0].toUpperCase() + c.slice(1)))]);
  const sinceSelect = customSelect({ class: "logs-since" }, [
    option("", "Any time"), option("15m", "Last 15 minutes"), option("1h", "Last hour"), option("24h", "Last day"), option("7d", "Last week")]);
  const chatSelect = customSelect({ class: "logs-chat" }, [
    option("", "Any chat or task"), ...chats.slice(0, 50).map((c) => option(c.id, c.title || "Untitled chat"))]);
  const searchInput = el("input", { class: "logs-search", type: "search", placeholder: "Search text", maxlength: "200" });
  const follow = toggle({ label: "Follow" });
  follow.classList.add("logs-follow");
  const status = el("div", { class: "meta logs-status" });
  const output = el("div", { class: "logs-output" });

  body.replaceChildren(
    el("div", { class: "logs-controls set-toolbar" }, [fileSelect, levelSelect, componentSelect, sinceSelect, chatSelect, searchInput,
      el("label", { class: "logs-follow-label set-inline-switch" }, [el("span", { text: "Follow" }), follow])]),
    status, output);

  let cursor = 0;
  let timer = null;
  let generation = 0;

  const query = (extra = {}) => {
    const params = new URLSearchParams({ name: fileSelect.value, ...extra });
    for (const [key, select] of [["level", levelSelect], ["component", componentSelect], ["since", sinceSelect], ["tag", chatSelect]]) {
      if (select.value) params.set(key, select.value);
    }
    if (searchInput.value.trim()) params.set("text", searchInput.value.trim());
    return `/api/system/logs?${params}`;
  };

  const entryEl = (entry) => {
    const rowEl = el("div", { class: `log-entry log-${entry.level.toLowerCase()}` });
    if (entry.tag) rowEl.append(el("span", { class: "log-tag", text: chatTitles.get(entry.tag) || entry.tag, title: entry.tag }));
    rowEl.append(document.createTextNode(entry.text));
    return rowEl;
  };

  const append = (entries) => {
    const stick = output.scrollTop + output.clientHeight >= output.scrollHeight - 8;
    for (const entry of entries) output.append(entryEl(entry));
    while (output.childElementCount > LOG_MAX_SHOWN) output.firstElementChild.remove();
    if (stick) output.scrollTop = output.scrollHeight;
  };

  const stopFollowing = () => { if (timer) { clearInterval(timer); timer = null; } };
  // Following stops the moment Settings is closed or minimised (its window is only hidden, so the output stays in the document) and
  // goes on from where it was when the window is shown again on this page.
  const onRoute = event => {
    if (!output.isConnected) { document.removeEventListener("kairos:settings-route", onRoute); return; }
    if (!event.detail?.section) stopFollowing();
    else if (follow.checked && !timer && event.detail.section === output.closest(".set-page")?.dataset.page) {
      const mine = generation;
      poll(mine); timer = setInterval(() => poll(mine), LOG_FOLLOW_MS);
    }
  };
  document.addEventListener("kairos:settings-route", onRoute);
  page?.onLeave?.(() => { stopFollowing(); document.removeEventListener("kairos:settings-route", onRoute); });

  const poll = async (mine) => {
    if (!document.body.contains(output)) { stopFollowing(); return; }
    try {
      const res = await api(query({ cursor: String(cursor) }));
      if (mine !== generation) return;
      if (res.rotated) status.textContent = "The log rotated; following the new file.";
      cursor = res.end;
      append(res.entries);
    } catch (problem) { status.textContent = `Following stopped: ${problem.message}`; stopFollowing(); follow.checked = false; }
  };

  const load = async () => {
    const mine = ++generation;
    stopFollowing();
    status.textContent = "Loading…";
    try {
      const res = await api(query({ limit: "300" }));
      if (mine !== generation) return;
      output.innerHTML = "";
      cursor = res.end;
      if (!res.exists) status.textContent = "Nothing has been written to this log yet.";
      else if (!res.entries.length) status.textContent = "No lines match.";
      else status.textContent = `Showing the last ${res.entries.length} matching entries.`;
      append(res.entries);
      output.scrollTop = output.scrollHeight;
      if (follow.checked) timer = setInterval(() => poll(mine), LOG_FOLLOW_MS);
    } catch (problem) { status.textContent = problem.message; }
  };

  for (const control of [fileSelect, levelSelect, componentSelect, sinceSelect, chatSelect]) control.addEventListener("change", load);
  follow.addEventListener("click", load);
  let searchDelay = null;
  searchInput.addEventListener("input", () => { clearTimeout(searchDelay); searchDelay = setTimeout(load, 300); });
  await load();
}

// -- Admin: Runs (roadmap phase 8, 2026-10-06; routes/run_routes.py) --------
async function renderRunsPanel(body) {
  const outcome = customSelect({ class: "runs-outcome" }, [
    el("option", { value: "", text: "Every run" }), el("option", { value: "failed", text: "Failed" }),
    el("option", { value: "stopped", text: "Stopped" }), el("option", { value: "finished", text: "Finished" }),
  ]);
  const list = el("div", { class: "runs-list" });
  const load = async () => {
    list.replaceChildren(el("div", { class: "meta", text: "Loading…" }));
    let found;
    try { found = await api(`/api/runs?limit=100${outcome.value ? `&outcome=${outcome.value}` : ""}`); }
    catch (problem) { list.replaceChildren(el("div", { class: "meta", text: problem.message })); return; }
    if (!found.length) { list.replaceChildren(empty(outcome.value ? `No ${outcome.value} runs` : "No runs yet")); return; }
    list.replaceChildren(...found.map((run) => {
      const host = el("div", { class: "run-timeline-host" });
      const open = el("button", { class: "btn quiet", text: "Steps", onclick: () => toggleRunTimeline(run.id, host) });
      const when = new Date(run.started_at * 1000).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
      return el("div", { class: "run-item", "data-run": run.id }, [
        el("div", { class: "run-item-head" }, [
          el("span", { class: `run-outcome run-${run.outcome === "finished" ? "succeeded" : run.outcome}`, text: run.outcome }),
          el("span", { class: "run-item-title", text: `${surfaceLabel(run.surface)}${run.label ? `: ${run.label}` : ""}` }),
          el("span", { class: "meta", text: `${when} · ${runSummary(run)}` }),
          open,
        ]),
        host,
      ]);
    }));
  };
  outcome.addEventListener("change", load);
  body.replaceChildren(el("div", { class: "set-toolbar" }, [outcome]), list);
  await load();
}

async function renderFileCheckpointsPanel(body, status, page) {
  const events = await api("/api/file-checkpoints");
  const changed = events.filter((event) => event.status === "changed");
  if (!changed.length) {
    body.replaceChildren(group({}, [empty("No file changes recorded yet")]));
    return;
  }
  body.replaceChildren(...changed.map((event) => {
    const details = el("div", { class: "hidden" });
    const show = el("button", { class: "btn", text: "Review" });
    show.addEventListener("click", async () => {
      if (!details.classList.contains("hidden")) {
        details.classList.add("hidden");
        show.textContent = "Review";
        return;
      }
      const full = await api(`/api/file-checkpoints/${event.id}`);
      details.innerHTML = "";
      const choices = [];
      for (const root of full.roots) {
        if (!root.changes?.length && !root.before_skipped?.length && !root.after_skipped?.length) continue;
        details.append(el("div", { class: "meta set-mono", text: root.path }));
        for (const change of root.changes || []) {
          const available = change.restore_state === "available";
          const check = el("input", { type: "checkbox", ...(available ? { checked: "" } : { disabled: "" }) });
          if (available) choices.push({ check, root: root.path, path: change.path });
          const state = change.restore_state === "restored" ? " · Restored"
            : change.restore_state === "at_before" ? " · Already at previous state"
            : change.restore_state === "changed_since" ? " · Changed again; restore unavailable" : "";
          details.append(el("label", { class: "card-row" }, [check, el("span", { class: "meta", text: change.path + state })]),
            el("pre", { class: "sandbox-diff", text: change.diff || "No text diff." }));
        }
        const skipped = [...new Set([...(root.before_skipped || []), ...(root.after_skipped || [])])];
        if (skipped.length) details.append(el("div", { class: "meta", text: `Skipped: ${skipped.join(", ")}` }));
      }
      const restore = el("button", { class: "btn danger", text: choices.length ? "Restore selected files" : "Nothing left to restore",
        disabled: !choices.length });
      restore.addEventListener("click", async () => {
        const files = choices.filter((c) => c.check.checked).map(({ root, path }) => ({ root, path }));
        if (!files.length) return;
        const ok = await confirmDialog({ title: "Restore selected files?",
          message: `${files.length} file(s) will return to their state before this model turn.`, confirmLabel: "Restore files" });
        if (!ok) return;
        try {
          await api(`/api/file-checkpoints/${event.id}/restore`, { method: "POST", body: JSON.stringify({ files }) });
          toast("Files restored", "success");
          await renderFileCheckpointsPanel(body, status, page);
        } catch (problem) { toast(errorText(problem), "error"); }
      });
      details.append(restore);
      details.classList.remove("hidden");
      show.textContent = "Hide";
    });
    const count = event.roots.reduce((sum, root) => sum + root.changes.length, 0);
    const restored = event.roots.reduce((sum, root) => sum + root.changes.filter((change) => change.restored_at).length, 0);
    return el("div", { class: "sandbox-change file-checkpoint" }, [
      row({ title: event.source, control: show, description: `${new Date(event.created * 1000).toLocaleString()} · ${count} file(s)`
        + (restored ? ` · ${restored} restored` : "")
        + (event.overlap ? " · another turn overlapped; review attribution carefully" : "") }),
      details,
    ]);
  }));
}

// Sandbox changes (Hermes phase 7, 2026-09-24): edits a model made to a
// sandboxed copy of the Kairos code wait here until an admin applies or
// discards them (core/sandbox_changes.py). No model can apply one. Applying
// is all or nothing and refuses if a file changed since the run; it does not
// commit. Diffs are shown as text, never as HTML.
async function renderSandboxChangesPanel(body, status, page) {
  const [changes, chats] = await Promise.all([
    api("/api/sandbox/changes"),
    api("/api/sessions").catch(() => []),
  ]);
  const chatTitles = new Map(chats.map((c) => [c.id, c.title || "Untitled chat"]));
  if (!changes.length) {
    body.replaceChildren(group({}, [empty("No sandbox changes waiting")]));
    return;
  }
  const rerender = () => renderSandboxChangesPanel(body, status, page);
  body.replaceChildren(...changes.map((change) => {
    const diffBox = el("pre", { class: "sandbox-diff hidden" });
    const showBtn = el("button", { class: "btn", text: "Show diff" });
    showBtn.addEventListener("click", async () => {
      if (diffBox.classList.toggle("hidden")) { showBtn.textContent = "Show diff"; return; }
      showBtn.textContent = "Hide diff";
      if (diffBox.childElementCount) return;
      const full = await api(`/api/sandbox/changes/${change.id}`);
      for (const line of (full.diff || "No text diff (binary files only).").split("\n")) {
        const kind = line.startsWith("+") && !line.startsWith("+++") ? "add"
          : line.startsWith("-") && !line.startsWith("---") ? "del" : line.startsWith("@@") ? "hunk" : "";
        diffBox.append(el("span", { class: `sandbox-diff-line ${kind}`, text: `${line}\n` }));
      }
    });
    const applyBtn = el("button", { class: "btn primary", text: "Apply", disabled: !change.applicable });
    applyBtn.addEventListener("click", async () => {
      const ok = await confirmDialog({ title: "Apply these changes?",
        message: `${change.changes.length} file(s) will be written into the Kairos folder. Nothing is committed.`, confirmLabel: "Apply changes" });
      if (!ok) return;
      try {
        await api(`/api/sandbox/changes/${change.id}/apply`, { method: "POST" });
        toast("Changes applied", "success");
      } catch (problem) { toast(errorText(problem), "error"); }
      await rerender();
    });
    const discardBtn = el("button", { class: "btn quiet danger", text: "Discard", onclick: async () => {
      await api(`/api/sandbox/changes/${change.id}`, { method: "DELETE" });
      toast("Changes discarded", "success");
      await rerender();
    } });
    return el("div", { class: "sandbox-change", "data-change": change.id }, [
      el("div", { class: "card-row sandbox-change-head" }, [
        el("div", {}, [
          el("div", { class: "set-row-title", text: `Change set ${change.id}` }),
          el("div", { class: "set-row-description", text: `${new Date(change.created * 1000).toLocaleString()} · `
            + (change.session_id ? chatTitles.get(change.session_id) || "a chat" : "no chat") }),
        ]),
        el("div", { class: "card-row sandbox-change-actions" }, [showBtn, applyBtn, discardBtn]),
      ]),
      el("ul", { class: "sandbox-change-files" }, change.changes.map((c) => el("li", { class: "meta", text: `${c.status}: ${c.path}` }))),
      change.applicable ? null : el("div", { class: "meta", text: "Too large to keep for applying; read only." }),
      diffBox,
    ]);
  }));
}

// Every standing grant, and a way to take it back. An "always" that cannot
// be found later is a trap, so this lists what was granted, how wide it is,
// and when - including the built-in grants that used to be invisible in code.
async function renderPermissionsPanel(body, status, page) {
  const { rules, audit } = await api("/api/permissions");
  const rows = rules.map((rule) => {
    const scope = rule.admin_only ? "admins only, everywhere" : rule.scope === "session" ? "this chat only" : "everywhere";
    return row({ title: rule.content ? `${rule.tool} — ${rule.content}` : rule.tool, cls: "settings-row",
      description: `${rule.behavior === "allow" ? "Allowed" : "Denied"} ${scope}`
        + (rule.source === "built-in" ? " · built in" : rule.granted_by ? ` · granted by ${rule.granted_by}` : "")
        + (rule.granted_at ? ` · ${new Date(rule.granted_at * 1000).toLocaleString()}` : ""),
      control: el("button", { class: "btn quiet danger", text: "Revoke", onclick: async (event) => {
        const button = event.currentTarget;
        button.disabled = true;
        try {
          await api(`/api/permissions/${encodeURIComponent(rule.id)}`, { method: "DELETE" });
          renderPermissionsPanel(body, status, page);
        } catch (problem) { toast(problem.message, "error"); button.disabled = false; }
      } }) });
  });
  const parts = [group({ title: "Standing grants" }, rows.length ? rows : [empty("Nothing is granted yet.")])];
  // Kairos CLI terminals paired from this window (core/cli_access.py). Each
  // lasts until its terminal closes, 12 hours at most; Revoke ends it now.
  const paired = desktopOnlyHere() ? null : await api("/api/auth/cli/terminals").catch(() => null);
  if (paired?.pairing) {
    const terminals = paired.terminals.map((item) => row({ title: `${item.terminal} · ${item.words}`, cls: "settings-row",
      description: `Paired ${new Date(item.created_at * 1000).toLocaleString()} · ends by ${new Date(item.expires_at * 1000).toLocaleTimeString()}`,
      control: el("button", { class: "btn quiet danger", text: "Revoke", "data-cli-terminal": item.id, onclick: async (event) => {
        const button = event.currentTarget;
        button.disabled = true;
        try {
          await api(`/api/auth/cli/terminals/${encodeURIComponent(item.id)}`, { method: "DELETE" });
          renderPermissionsPanel(body, status, page);
        } catch (problem) { toast(problem.message, "error"); button.disabled = false; }
      } }) }));
    parts.push(group({ title: "Paired terminals" }, terminals.length ? terminals : [empty("No terminal is paired. Run kairos in a terminal to pair one.")]));
  }
  if (audit.length) {
    const log = el("details", { class: "disclosure-panel" }, [el("summary", { text: "Recent decisions" })]);
    for (const entry of [...audit].reverse()) {
      log.append(el("div", { class: "meta", text:
        `${new Date(entry.at * 1000).toLocaleString()} · ${entry.decision}`
        + (entry.tool ? ` · ${entry.tool}` : "") + (entry.content ? ` (${entry.content})` : "")
        + (entry.by ? ` · ${entry.by}` : "") }));
    }
    parts.push(group({}, [log]));
  }
  body.replaceChildren(...parts);
}

// The Settings sections this person can open, for the Go to box (goToBox.js): names, ids and search words only.
export async function settingsSections() {
  if (!cachedStatus) [cachedStatus, cachedFeatures] = await Promise.all([api("/api/auth/status").catch(() => null), fieldFeatures()]);
  if (!cachedStatus) return [];
  return visibleSections().flatMap(group => group.sections).map(({ id, label, keywords }) => ({ id, label, keywords: keywords || [] }));
}
