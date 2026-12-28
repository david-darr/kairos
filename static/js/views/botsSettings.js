// Bots settings as a page (2.4.0, bots_redesign; Designs/Bots spec "Seventh set"). The page is botsSettingsPage.js.
import { mountBotsSettings } from '../botsSettingsPage.js';

export async function render(container, tabId, options = {}) {
  const root = document.createElement('div');
  root.className = 'bv-page';
  container.replaceChildren(root);
  const page = mountBotsSettings(root, { view: options.settingsView });
  return () => { page.dispose(); root.remove(); };
}
