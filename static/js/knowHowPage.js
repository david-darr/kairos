// Settings > Know-how, as the boards draw it (Designs/Know-how): the list with its search and filters, one card
// beside it, Write a card, and the states (off, nothing yet, nothing found, no helper). The person's own cards
// only; every read and write goes through /api/know-how, which answers for the signed-in account.
import { api, el, toast } from './api.js';
import { registerLeaveGuard } from './leaveGuard.js';
import * as model from './knowHowModel.js';
import { openModelSetup } from './modelSetup.js';
import { PAID_KEY } from './learningOfferModel.js';
import { button, calloutBox, choiceDialog, createCardPane, discardDialog, face, icon, botNameOf } from './knowHowCard.js';

const NARROW_WINDOW = 1100;   // under this the Settings list folds behind a button beside the title
const BESIDE = 860;           // the narrowest page that holds the list and a card side by side
const ROOMY = 1236;           // the window width the board draws, taken when the screen has it

let wanted = '';              // a card to open the next time the page is drawn (a chat's note asked for it)
export function requestCard(id) { wanted = id || ''; }

// The value on the Settings row: how many cards wait, or "Off". Empty when there is nothing to say.
export function navMark(node, status) {
  node.replaceChildren();
  node.classList.remove('kh-nav-count');
  if (!status) return;
  if (!status.on) { node.textContent = 'Off'; return; }
  if (status.waiting) {
    node.classList.add('kh-nav-count');
    node.textContent = String(status.waiting);
    node.setAttribute('aria-label', `${status.waiting} waiting for your OK`);
  }
}

export const readStatus = () => api('/api/know-how/status', { toast: false }).catch(() => null);

async function readBots() {
  const list = await api('/api/agents').catch(() => []);
  return new Map((Array.isArray(list) ? list : []).map(bot => [bot.id, bot]));
}

export async function exportCards() {
  const data = await api('/api/know-how/export');
  const link = el('a', { href: URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' })), download: 'kairos-know-how.json' });
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

/*
 * Draws the page into `body`. `hooks`: onStatus(status), openSection(id), openChat(sessionId), openBot(botId),
 * onLeave(fn), askFirst(fn) (asked before another page or closing Settings; resolves true when it may go), current() (false once another page is shown).
 */
export async function renderKnowHow(body, hooks) {
  const root = el('div', { class: 'kh-page' });
  const main = el('div', { class: 'kh-main' });
  const column = el('div', { class: 'kh-column' });
  main.append(column);
  root.append(main);
  body.replaceChildren(root);

  let status = null, cards = [], bots = new Map();
  let filter = 'all', query = '';
  let open = null;          // { id, pane, node }
  let menu = null;
  let filtersNode = null, listNode = null, searchBox = null;
  const abort = new AbortController();
  const listen = (target, type, fn, capture = false) => target.addEventListener(type, fn, { signal: abort.signal, capture });

  const panel = body.closest('.settings-window');
  const settingsBody = body.closest('.settings-body');
  const before = panel?.dataset.pinned ? { width: panel.style.width, left: panel.style.left } : null;
  if (before && window.innerWidth >= NARROW_WINDOW && panel.offsetWidth < ROOMY) {
    const width = Math.min(ROOMY, window.innerWidth - 32);
    panel.style.width = `${width}px`;
    panel.style.left = `${(window.innerWidth - width) / 2}px`;
  }
  const size = () => {
    if (!root.isConnected) return;
    const folded = !!panel && window.innerWidth < NARROW_WINDOW;
    settingsBody?.classList.toggle('kh-folded', folded);
    if (!folded) settingsBody?.classList.remove('kh-list-open');
    root.classList.toggle('kh-narrow', folded);
    root.classList.toggle('kh-over', folded || root.clientWidth < BESIDE);
  };
  const watcher = new ResizeObserver(() => requestAnimationFrame(size));
  watcher.observe(root);
  listen(window, 'resize', size);
  // The window goes back to its own size when this page is left or Settings is closed.
  let left = false;
  const leave = () => {
    if (left) return;
    left = true;
    unguard();
    abort.abort();
    watcher.disconnect();
    settingsBody?.classList.remove('kh-folded', 'kh-list-open');
    if (before) Object.assign(panel.style, before);
  };
  hooks.onLeave(leave);
  hooks.askFirst?.(mayDrop);
  const unguard = registerLeaveGuard(mayDrop);   // the app's own pages and tabs, Back included
  listen(document, 'kairos:settings-route', event => { if (!event.detail?.section) leave(); });

  // ---- the open card ------------------------------------------------------------------------------------------

  // A card being written or edited goes only after one question, however it is left. Resolves true when it may go.
  let asking = null;
  function mayDrop() {
    // Settings closes by hiding this page: what is out of sight is not asked about.
    if (!open?.pane?.dirty || !root.getClientRects().length) return Promise.resolve(true);
    asking ||= discardDialog().then(yes => { if (yes) closeCard(); return yes; }).finally(() => { asking = null; });
    return asking;
  }
  // `next` runs at once when nothing was typed.
  async function afterDrop(next) {
    if (open?.pane?.dirty && !await mayDrop()) return;
    next();
  }

  function closeCard({ focus = true } = {}) {
    if (!open) return;
    const { id, node, dim } = open;
    open = null;
    node.remove();
    dim.remove();
    markSelected();
    if (focus) (listNode?.querySelector(`[data-card="${CSS.escape(id)}"] .kh-row-hit, button[data-card="${CSS.escape(id)}"]`) || searchBox)?.focus();
  }

  function showCard(card) {
    closeCard({ focus: false });
    closeMenu();
    const node = el('aside');
    const dim = el('div', { class: 'kh-dim', onclick: () => afterDrop(closeCard) });
    root.append(dim, node);
    open = { id: card?.id || '', node, dim };
    open.pane = createCardPane(node, {
      card, bots,
      onClose: () => afterDrop(closeCard),
      onChanged: async (next, was) => {
        if (open && (open.id === was || !open.id)) open.id = next.id;
        await reload();
      },
      onForgotten: async () => { closeCard({ focus: false }); await reload(); searchBox?.focus(); },
      onOpenChat: current => hooks.openChat(current.source.ref),
      onChangeBot: botId => hooks.openBot(botId),
    });
    size();
    markSelected();
    (node.querySelector('input') || node.querySelector('.kh-x'))?.focus({ preventScroll: true });
  }

  function markSelected() {
    for (const node of column.querySelectorAll('[data-card]')) node.classList.toggle('kh-selected', !!open && node.dataset.card === open.id);
  }

  // ---- the More menu ------------------------------------------------------------------------------------------

  function closeMenu() {
    menu?.node.remove();
    menu?.anchor.setAttribute('aria-expanded', 'false');
    menu = null;
  }

  function showMenu(anchor) {
    if (menu) { closeMenu(); return; }
    const toggle = el('button', { type: 'button', class: 'kh-switch', role: 'menuitemcheckbox', 'aria-checked': String(!!status.learn),
      'aria-label': 'Learn from finished work' }, [el('i')]);
    toggle.addEventListener('click', async () => {
      const learn = toggle.getAttribute('aria-checked') !== 'true';
      status = await api('/api/know-how/status', { method: 'PUT', body: JSON.stringify({ learn }) });
      toggle.setAttribute('aria-checked', String(!!status.learn));
      draw();     // on with only an API key left: the page asks first
    });
    const item = (name, text, run, look = '') => el('button', { type: 'button', class: `kh-menu-item ${look}`, role: 'menuitem',
      onclick: () => { closeMenu(); run(); } }, [icon(name), el('span', { text })]);
    const node = el('div', { class: 'kh-menu', role: 'menu', 'aria-label': 'Know-how' }, [
      el('div', { class: 'kh-menu-item' }, [icon('book'), el('span', { text: 'Learn from finished work' }), toggle]),
      item('download', 'Export all cards', exportCards),
      cards.length ? el('hr') : null,
      cards.length ? item('trash', 'Forget everything', forgetEverything, 'kh-red') : null,
    ]);
    anchor.parentElement.append(node);
    anchor.setAttribute('aria-expanded', 'true');
    menu = { node, anchor };
    node.querySelector('button')?.focus();
  }

  async function forgetEverything() {
    const total = cards.length;
    const choice = await choiceDialog({
      title: 'Forget everything?', message: model.forgetAllText(total),
      quiet: ['export', 'Export first'], confirm: ['forget', total === 1 ? 'Forget 1 card' : `Forget ${total} cards`],
    });
    if (choice === 'export') return exportCards();
    if (choice !== 'forget') return;
    await api('/api/know-how', { method: 'DELETE' });
    closeCard({ focus: false });
    await reload();
  }

  listen(document, 'pointerdown', event => {
    if (menu && !menu.node.contains(event.target) && !menu.anchor.contains(event.target)) closeMenu();
    if (settingsBody?.classList.contains('kh-list-open') && !event.target.closest?.('.settings-nav, .kh-fold')) settingsBody.classList.remove('kh-list-open');
  }, true);
  // Escape closes what is open here before it closes Settings.
  listen(document, 'keydown', event => {
    if (event.key !== 'Escape' || !root.isConnected || !root.getClientRects().length) return;
    if (document.querySelector('.kh-dialog, .confirm-panel')) return;
    if (menu) { const { anchor } = menu; closeMenu(); anchor.focus(); }
    else if (open) afterDrop(closeCard);
    else if (settingsBody?.classList.contains('kh-list-open')) settingsBody.classList.remove('kh-list-open');
    else return;
    event.preventDefault();
    event.stopImmediatePropagation();
  }, true);

  // ---- the page -----------------------------------------------------------------------------------------------

  function header(withKeys) {
    const fold = el('button', { type: 'button', class: 'kh-fold', 'aria-label': 'Settings list',
      onclick: () => settingsBody?.classList.toggle('kh-list-open') }, [icon('panel', 16)]);
    const keys = withKeys ? el('div', { class: 'kh-keys' }, [
      el('button', { type: 'button', class: 'kh-more', 'aria-label': 'More', 'aria-haspopup': 'menu', 'aria-expanded': 'false',
        onclick: event => showMenu(event.currentTarget) }, [icon('more', 16)]),
      button('Write a card', 'gold', { onclick: () => afterDrop(() => showCard(null)) }),
    ]) : null;
    return el('div', { class: 'kh-header' }, [
      fold,
      el('div', { class: 'kh-titles' }, [el('h1', { text: 'Know-how' }), el('p', { text: 'How to do things, learned from work that went well.' })]),
      keys,
    ]);
  }

  function offState() {
    const turnOn = button('Turn on', 'gold kh-btn-tall', { onclick: async () => {
      status = await api('/api/know-how/status', { method: 'PUT', body: JSON.stringify({ on: true, use_key: !!status.paid_key }) });
      await reload(true);
    } });
    return [header(false),
      el('div', { class: 'kh-off' }, [
        el('span', { class: 'kh-off-tile' }, [icon('book')]),
        el('div', { class: 'kh-off-words' }, [el('h2', { text: 'Know-how is off' }),
          el('p', { text: 'Turn it on and Kairos writes a short card when work goes well, then uses it the next time you ask for something like it.' })]),
        turnOn,
      ]),
      el('p', { class: 'kh-off-foot', text: 'You can read, change or forget any card. ' + (status.paid_key ? PAID_KEY.replace('It uses', 'Learning uses') : 'Learning uses a little of a model you have connected.') })];
  }

  function noHelper() {
    if (!status.learn) return null;
    if (status.helper && status.ask_key) {    // they never said yes to a paid key: nothing is learned until they do
      return calloutBox({ tone: 'gold', icon: 'failed', title: 'Learning is waiting for you', text: `Only your API key can do it now, and that costs money: at most ${status.daily_limit || 20} short requests a day, billed by the provider.` },
        el('div', { class: 'kh-callout-tools' }, [button('Choose a model', '', { onclick: () => hooks.openSection('bot-keys') }),
          button('Use the key', 'gold', { onclick: async () => {
            status = await api('/api/know-how/status', { method: 'PUT', body: JSON.stringify({ use_key: true }) });
            await reload(true);
          } })]));
    }
    if (status.helper && status.paid_key) {   // nothing free can write the cards: say what it costs
      return calloutBox({ tone: 'gold', icon: 'failed', title: 'Learning uses your API key', text: `It costs money: at most ${status.daily_limit || 20} short requests a day, billed by the provider.` },
        button('Choose a model', 'gold', { onclick: () => hooks.openSection('bot-keys') }));
    }
    if (status.helper) return null;
    if (status.learner === 'connect') {
      return calloutBox({ tone: 'gold', icon: 'failed', title: 'Connect a model', text: 'Kairos needs a model to chat, work and learn. Any one will do: Claude, ChatGPT, Gemini, an API key or a model on this computer.' },
        button('Connect a model', 'gold', { onclick: () => openModelSetup({ onConnected: () => reload(true) }) }));
    }
    return calloutBox({ tone: 'gold', icon: 'failed', title: 'Nothing new is being learned', text: 'Learning needs a helper model. You can still use and write cards.' },
      button('Choose a model', 'gold', { onclick: () => hooks.openSection('bot-keys') }));
  }

  function emptyState() {
    return [header(true), noHelper(), el('div', { class: 'kh-nothing' }, [
      el('span', { class: 'kh-mark kh-mark-big', 'aria-hidden': 'true' }, [el('i'), el('i')]),
      el('h2', { text: 'Nothing learned yet' }),
      el('p', { text: 'Kairos writes these down as it works.' }),
    ])];
  }

  function rowNode(card, waiting) {
    const name = botNameOf(card, bots);
    const words = el('span', { class: 'kh-row-words' }, [
      el('span', { class: 'kh-row-title', text: card.title }),
      el('span', { class: 'kh-row-line', text: model.rowLine(card, name) }),
    ]);
    if (waiting) {
      return el('li', { class: 'kh-row', 'data-card': card.id }, [face(card, bots), words,
        button('Review', 'gold', { class: 'kh-btn kh-btn-gold kh-row-hit', 'aria-label': `Review ${card.title}`, onclick: () => afterDrop(() => showCard(card)) })]);
    }
    const mark = model.rowMark(card, name);
    const right = el('span', { class: 'kh-row-right' }, [
      mark ? el('span', { class: `kh-row-mark kh-mark-${mark.icon} kh-tone-${mark.tone}` }, [icon(mark.icon, 13, mark.icon === 'lock' ? 1.9 : 2), el('span', { text: mark.text })]) : null,
      el('span', { class: 'kh-row-used', text: model.usedText(card.times_used) }),
    ]);
    return el('li', {}, [el('button', { type: 'button', class: `kh-row${card.status === 'retired' ? ' kh-row-retired' : ''}`, 'data-card': card.id,
      onclick: () => afterDrop(() => showCard(card)) }, [face(card, bots), words, right])]);
  }

  function update() {
    const view = model.listView(cards, filter, query);
    for (const radio of filtersNode.children) {
      const id = radio.dataset.filter;
      radio.setAttribute('aria-checked', String(id === filter));
      radio.tabIndex = id === filter ? 0 : -1;
      const count = radio.querySelector('b');
      count.textContent = String(view.counts[id]);
      count.classList.toggle('kh-gold-count', id === 'waiting' && view.counts[id] > 0);
    }
    const parts = [];
    if (view.waiting.length) {
      parts.push(el('h2', { class: 'kh-h', text: 'Waiting for your OK' }),
        el('ul', { class: 'kh-list kh-list-waiting' }, view.waiting.map(card => rowNode(card, true))));
    }
    if (view.rest.length) {
      parts.push(el('h2', { class: 'kh-h', text: model.restHeading(filter) }), el('ul', { class: 'kh-list' }, view.rest.map(card => rowNode(card, false))));
    }
    if (!parts.length) {
      parts.push(el('div', { class: 'kh-nomatch', role: 'status' }, [el('span', { text: 'Nothing found' }),
        query ? button('Clear', 'quiet', { onclick: () => { setQuery(''); searchBox.focus(); } }) : null]));
    }
    listNode.replaceChildren(...parts);
    markSelected();
  }

  function setQuery(value) {
    query = value;
    if (searchBox.value !== value) searchBox.value = value;
    searchBox.parentElement.classList.toggle('kh-searching', !!value);
    update();
  }

  function listState() {
    searchBox = el('input', { type: 'text', class: 'kh-query', placeholder: 'Search know-how', 'aria-label': 'Search know-how' });
    searchBox.value = query;
    searchBox.addEventListener('input', () => setQuery(searchBox.value));
    const clear = el('button', { type: 'button', class: 'kh-clear', 'aria-label': 'Clear search', onclick: () => { setQuery(''); searchBox.focus(); } }, [icon('close', 12)]);
    const search = el('div', { class: `kh-search${query ? ' kh-searching' : ''}`, role: 'search' }, [icon('search'), searchBox, clear]);
    filtersNode = el('div', { class: 'kh-filters', role: 'radiogroup', 'aria-label': 'Filter' },
      model.FILTERS.map(([id, label]) => el('button', { type: 'button', role: 'radio', 'data-filter': id, onclick: () => { filter = id; update(); } },
        [el('span', { text: label }), el('b')])));
    filtersNode.addEventListener('keydown', event => {
      const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[event.key];
      if (!step) return;
      event.preventDefault();
      const ids = model.FILTERS.map(([id]) => id);
      filter = ids[(ids.indexOf(filter) + step + ids.length) % ids.length];
      update();
      filtersNode.querySelector('[aria-checked="true"]').focus();
    });
    listNode = el('div', { class: 'kh-results' });
    return [header(true), noHelper(), search, filtersNode, listNode];
  }

  let shape = '';
  function draw(force = false) {
    const next = !status.on ? 'off' : !cards.length ? 'empty' : 'list';
    const helper = status.on && !status.helper && status.learn;
    const key = `${next}:${helper}:${status.learner || ''}:${status.on && status.learn && status.paid_key ? status.ask_key ? 'ask' : 'paid' : ''}`;
    if (force || key !== shape) {
      shape = key;
      closeMenu();
      column.replaceChildren(...(next === 'off' ? offState() : next === 'empty' ? emptyState() : listState()).filter(Boolean));
    }
    if (next === 'list') update();
  }

  let reading = 0;
  async function reload(force = false) {
    const mine = ++reading;
    const [nextStatus, listing] = await Promise.all([readStatus(), api('/api/know-how', { toast: false }).catch(() => null)]);
    if (mine !== reading || !hooks.current()) return;
    if (!nextStatus || !listing) { toast('Know-how could not be read. Try again.', 'error'); return; }
    status = nextStatus;
    cards = listing.cards;
    hooks.onStatus(status);
    draw(force);
    if (open?.id) {
      const card = cards.find(item => item.id === open.id);
      if (card) open.pane.update(card);
      else if (!open.pane.editing) closeCard({ focus: false });
    }
    if (!status.on && !open?.pane.dirty) closeCard({ focus: false });
    markSelected();
  }

  bots = await readBots();
  await reload(true);
  size();
  const asked = cards.find(card => card.id === wanted);
  wanted = '';
  if (asked && status?.on) showCard(asked);
}
