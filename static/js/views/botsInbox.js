// The Inbox page (2.4.0, bots_redesign; Designs/Bots spec "Sixth set"). The page is botsRestPages.js.
import { mountAttentionPage } from '../botsRestPages.js';

export async function render(container, tabId, options = {}) {
  await import('../botsUi.js').then(m => m.loadBotsCss('/static/css/bots-attention.css'));
  const root = document.createElement('div');
  root.className = 'bv-page';
  container.replaceChildren(root);
  const page = mountAttentionPage(root, { panel: options.attentionPanel, args: options.attentionArgs || {} });
  return () => { page.dispose(); root.remove(); };
}
