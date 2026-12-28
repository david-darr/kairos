// The way to one app's row in Settings > Connectors (host feature chat_app_results), from a chat's "@" list, an app's reply or a
// bot's chat. No imports, so any page can load it. The app's own route opens Settings: its window, or the full page on a phone.
let wanted = null;

/** What Settings > Connectors was opened for ({ id, add }), once: the page opens that row when it has loaded (botsSectionConnections.js). */
export function takeWantedConnector() { const found = wanted; wanted = null; return found; }

/** Opens Settings > Connectors at one app: a connector's id, or its product ("higgsfield", "Higgsfield"); "" is the page itself.
    `add` goes to the way to add one. */
export function openConnector(id = '', { add = false } = {}) {
  wanted = id || add ? { id: String(id || ''), add } : null;
  document.dispatchEvent(new CustomEvent('jarvis:navigate', { detail: { tab: 'settings', section: 'connections' } }));
}
