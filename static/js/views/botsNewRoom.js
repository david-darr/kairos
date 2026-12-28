// New room as a page (2.4.0, bots_redesign; Designs/Bots spec "Seventh set"). The page is botsRestPages.js.
import { mountNewRoom } from '../botsRestPages.js';

export async function render(container) {
  const root = document.createElement('div');
  root.className = 'bv-page';
  container.replaceChildren(root);
  const page = mountNewRoom(root);
  return () => { page.dispose(); root.remove(); };
}
