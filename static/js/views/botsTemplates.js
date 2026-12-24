// Templates as a page (2.4.0, bots_redesign; Designs/Bots spec "Sixth set"). The page is botsRestPages.js.
import { mountTemplates } from '../botsRestPages.js';

export async function render(container, tabId, options = {}) {
  const root = document.createElement('div');
  root.className = 'bv-page';
  container.replaceChildren(root);
  const page = mountTemplates(root, { tab: options.templatesTab, preview: options.preview });
  return () => { page.dispose(); root.remove(); };
}
