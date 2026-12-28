// The New bot page (2.4.0, bots_redesign; Designs/Bots spec "Fifth set"). The page itself is botsMakePage.js.
import { mountMakePage } from '../botsMakePage.js';

export async function render(container, tabId, options = {}) {
  const root = document.createElement('div');
  root.className = 'bv-page';
  container.replaceChildren(root);
  const page = await mountMakePage(root, { mode: options.mode === 'defaults' || tabId === 'botsMakeDefaults' ? 'defaults' : 'create' });
  return () => { page.dispose(); root.remove(); };
}
