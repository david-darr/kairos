// The price on the Permission card (permissionPrompt.js) and on a bot's or Kip's (botsApprovalCards.js), for a request that
// starts something a connected app charges for (Designs/Chats/Connected apps; the request's `price`, `makes`, `files` and `app`).
// Asked every time, at every access level: there is never an always choice. A price the app does not give is said to be unknown,
// never guessed; "left after this" only with a known balance. All of it is the app's or the model's own text, set as text.
import { appMark } from './connectorMarks.js';
import { priceWords } from './chatAppResultModel.js';

const make = (tag, className, text) => { const node = document.createElement(tag); if (className) node.className = className; if (text) node.textContent = text; return node; };

function appFace(request, name) {
  const app = make('span', 'permission-app');
  app.append(appMark(request.app, 18), make('span', '', name));
  app.lastChild.title = name;
  return app;
}
/** A press inside an app's own screen that changes something and costs nothing: what it is, and that it came from there. */
function pressParts(request) {
  if (!request?.from_page || !request.app) return null;
  const name = String(request.app.name || request.app.product || 'The app');
  const what = String(request.makes?.what || ''), files = (request.files || []).map(String);
  return { title: 'Permission needed', app: appFace(request, name), name, line: null, short: false, open: '',
    well: [make('span', '', what || request.title || request.tool || ''), request.pressed ? make('span', 'permission-pressed', request.pressed) : null].filter(Boolean),
    notes: files.length ? [make('p', 'permission-more', `Sends ${files.join(', ')} from this chat to ${name}.`)] : [],
    choices: (request.choices || []).filter(choice => choice.behavior === 'deny' || choice.id === 'once').map(choice => ({ ...choice, label: choice.behavior === 'deny' ? 'Deny' : 'Allow' })) };
}

/** The pieces of such a card: { title, app, well, notes, line, choices, short, open, name }, or null without a price. */
export function priceParts(request) {
  const price = priceWords(request);
  if (!price) return pressParts(request);
  const { what = '', words = '' } = request.makes || {}, files = (request.files || []).map(String);
  const app = appFace(request, price.app);
  const well = [what ? make('span', '', String(what)) : null, words ? make('span', 'permission-words', `“${words}”`) : null, request.pressed ? make('span', 'permission-pressed', request.pressed) : null].filter(Boolean);
  // Whatever else the check found (this went out before and got no answer) is said too.
  const notes = [files.length ? `Sends ${files.join(', ')} from this chat to ${price.app}.` : '', ...price.notes].filter(Boolean).map(text => make('p', 'permission-more', text));
  const line = make('p', `permission-price${price.short ? ' is-short' : ''}`);
  line.append(make('strong', '', price.main));
  if (price.side) line.append(make('span', '', price.side));
  const choices = (request.choices || []).filter(choice => choice.behavior === 'deny' || (!price.short && choice.id === 'once'))
    .map(choice => ({ ...choice, label: choice.behavior !== 'deny' ? 'Allow' : price.short || request.from_page ? 'Not now' : choice.label }));
  return { title: price.title, app, well, notes, line, choices, short: price.short, open: price.open, name: price.app };
}

/** The app's own page for more of its money. */
export const openMoney = url => import('./browserPane.js').then(m => m.openOutside(url)).catch(() => {});

/** The Permission card with its price. Returns the pieces (its `choices` are the only ones to offer), or null. */
export function addPrice(dialog, request) {
  const parts = priceParts(request);
  if (!parts) return null;
  dialog.classList.add('has-price');
  dialog.querySelector('.permission-head h2').textContent = parts.title;
  dialog.querySelector('.permission-tool')?.replaceWith(parts.app);
  const well = dialog.querySelector('.permission-target');
  dialog.querySelector('.permission-asked')?.remove();
  if (parts.well.length) {
    well?.replaceChildren(...parts.well);
    // Said once: the well and the price have it.
    for (const extra of dialog.querySelectorAll('.permission-title, p.muted')) if (!extra.closest('details')) extra.remove();
  }
  (well || dialog.querySelector('.permission-head')).after(...(parts.well.length ? parts.notes : []), ...(parts.line ? [parts.line] : []));
  return parts;
}
