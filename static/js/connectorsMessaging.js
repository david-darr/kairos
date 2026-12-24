// Messaging on Settings > Connectors (feat/connectors-page, 2026-12-02): the Hermes-style channels (Discord, Telegram,
// Slack and the rest, core/connectors and core/channels) that used to be their own Settings page, "Channels and
// connectors". Their list, platform picker and setup forms are the same module (views/settingsChannels.js), mounted
// here once; the host node is kept across the page's redraws so a form being filled in is not lost.
// The list's own buttons ("Add a channel") sit at the top of the card. A channel's own page (its form) takes the Settings
// page header through `settingsPage.sub` (a back button and its title, and the phone layout's title), and going back
// gives the header back to Connectors. Admins only, as the old page was ("This Kairos").
import { el } from './api.js';
import { Card } from './botsUi.js';

export function createMessaging(settingsPage = null) {
  const actions = el('div', { class: 'conn-messaging-actions' });
  const body = el('div', { class: 'conn-messaging-body' });
  const host = el('div', { class: 'conn-messaging', 'data-section': 'messaging' }, [actions, body]);
  let started = false;
  const page = {
    actions(nodes = []) { actions.replaceChildren(...[].concat(nodes).filter(Boolean)); },
    sub({ title, description, actions: subActions = [], back }) {
      actions.replaceChildren();
      const leave = () => { settingsPage?.actions?.(); back(); };
      if (settingsPage?.sub) settingsPage.sub({ title, description, actions: subActions, back: leave });
      else actions.replaceChildren(el('button', { type: 'button', class: 'btn quiet set-back', text: '← Messaging', onclick: leave }), ...subActions);
      setTimeout(() => host.scrollIntoView?.({ block: 'start' }), 0);
    },
    get current() { return host.isConnected; },
  };
  async function start() {
    if (started) return;
    started = true;
    try {
      const module = await import('./views/settingsChannels.js');
      await module.renderChannelsPanel(body, null, page);
    } catch {
      started = false;
      body.replaceChildren(el('div', { class: 'bots-conn-status error', role: 'alert', text: 'Messaging channels could not be loaded.' }));
    }
  }
  return {
    card() {
      start();
      return Card({ label: 'Messaging', className: 'conn-messaging-card', children: [
        el('div', { class: 'bots-row-hint bots-conn-card-note', text: 'Reach Kairos and your agents from Discord, Telegram, Slack and other apps, and choose where task results and notifications go.' }),
        host] });
    },
  };
}
