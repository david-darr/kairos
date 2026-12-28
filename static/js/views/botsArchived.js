// Archived bots as a page (2.4.0, bots_redesign; Designs/Bots spec "Sixth set"). The page is botsRestPages.js.
import { mountArchived } from '../botsRestPages.js';

export async function render(container) {
  const root = document.createElement('div');
  root.className = 'bv-page';
  container.replaceChildren(root);
  const page = mountArchived(root);
  return () => { page.dispose(); root.remove(); };
}
