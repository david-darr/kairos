// Settings > Connectors as drawn for connected apps (host feature chat_app_results; Designs/Chats/Connected apps, boards Settings,
// Set-none, Set-wait and Set-two): one row per app in a card per category; an open row says its accounts with their credits, "Look
// things up", what costs credits, and "Use in new chats". Everything the page could do before stays under the row's "More": the
// connector's own row with its tools, test, edit and removal. botsSectionConnections.js owns the data and the actions; this draws.
// The server's side is core/connector_use.py (GET and PUT /api/mcp-connectors/use).
import { api, el } from './api.js';
import { Button } from './botsUi.js';
import { icon } from './botsIcons.js';
import { connectorMark } from './connectorMarks.js';
import { switchButton } from './switchControl.js';

const LOOK = { allow: 'Allowed', ask: 'Ask', some: 'Some ask', off: 'Off' };
const KINDS = { picture: 'pictures', video: 'video', sound: 'sound', '3d': '3D models' };
const CHANGES = { allow: 'Allowed without asking', ask: 'Asks every time', some: 'Some ask, some do not', off: 'Off' };
// Under "Use in new chats" while it is off: the switch reaches further than its name says (core/connector_use.set_new_chats).
const NOT_NEW = 'Chats and bots that use every connector do not have it either. Chats with their own choice of connectors keep it.';
// In an app that counts credits everything asks that is not known to be a look (core/app_spend.py `spends`), renaming too.
const MAY_COST = 'This app counts credits, and these may use some too.';
// In any other app only the tools that speak of cost ask, and there it is money as often as credits.
const SOME_COST = 'Some of these may cost something and ask every time.';
const unsureText = (many, what) => many === 1 ? `One look-up may cost ${what} and asks every time.` : `${many} look-ups may cost ${what} and ask every time.`;
// A search that says it may use credits and runs all the same (core/app_spend.py `used_unasked`).
const lookUses = uses => uses ? `Searches may use ${uses.what}${uses.unasked ? ' and run without asking' : ''}.` : '';
// Under More: the person's own word for an app that says nothing of it (core/connector_use.set_credits). Where Kairos sees it itself it is no setting.
const COSTS = 'This app costs credits: ask me every time';
const COSTS_HINT = { off: 'For an app that charges and does not say so.', on: 'Everything asks, except what surely only looks something up.', fixed: 'Kairos sees itself that this app counts credits.' };
const GOOD = new Set(['connected', 'added']);

export const listed = words => words.length < 2 ? words.join('') : `${words.slice(0, -1).join(', ')} and ${words.at(-1)}`;
/** "Make pictures, video and sound", from the kinds the server found among the tools that cost credits. */
export const makesLabel = makes => makes.kinds.length ? `Make ${listed(makes.kinds.map(k => KINDS[k]))}` : 'Make things';
/** "220 credits", as the app said it when it was last asked. */
export const creditsText = left => {
  if (!left || typeof left.left !== 'number') return '';
  const unit = String(left.unit || '').trim() || 'credits';
  return `${left.left.toLocaleString('en-US')} ${left.left === 1 ? unit.replace(/^credits$/i, 'credit') : unit}`;
};

/** The page's rows: one per app; in a category the connected ones first, then those that need something, then those not added; and the categories that hold one before the rest. */
export function boardSections(inventory, uses) {
  const byId = new Map(inventory.apps.map(app => [app.id, app])), taken = new Set(), rows = [];
  for (const use of uses) {
    const apps = use.accounts.map(account => byId.get(account.id)).filter(Boolean);
    if (!apps.length) continue;
    apps.forEach(app => taken.add(app.id));
    rows.push({ id: use.key, use, apps, app: apps[0], label: use.product, category: apps[0].category,
      state: ['connected', 'pending', 'expired', 'failed', 'off'].find(state => apps.some(app => app.state === state)) || apps[0].state });
  }
  for (const app of inventory.apps) if (!taken.has(app.id)) rows.push({ id: app.id, use: null, apps: [app], app, label: app.label, category: app.category, state: app.state });
  const place = new Map(inventory.apps.map((app, i) => [app.id, i])), rank = row => GOOD.has(row.state) ? 0 : has(row) ? 1 : 2;
  const has = row => !['available', 'unavailable'].includes(row.state), order = [...new Set([...(inventory.categories || []), ...rows.map(row => row.category)])];
  return order.map(label => ({ label, rows: rows.filter(row => row.category === label).sort((a, b) => rank(a) - rank(b) || place.get(a.app.id) - place.get(b.app.id)) })).filter(section => section.rows.length)
    .sort((a, b) => b.rows.some(has) - a.rows.some(has));
}

/**
 * `page`: what the board needs of botsSectionConnections.js. State: busy(), full() (why none can be added, or ''), servers(),
 * waiting() ({ service, url } while a sign-in is open, or null), describe(row), stateLabel(state). Doing: run(label, call), reload(),
 * redraw(), tools(row) (reads its open lists of tools again), cancel(), connect(app), signIn(app), signOut(server), account(server, mode), reopen(). Drawing: chip(text, tone),
 * form(server), more(row), detail(app).
 */
export function createBoard(page) {
  const open = new Set(), more = new Set(), looking = new Set(), asked = new Set(), left = new Map();   // asked: open rows whose credits were asked; left: account -> writes its line
  let uses = [];

  const change = (id, label, path, body, then) => page.run(label, async () => {
    const answer = await api(`/api/mcp-connectors/${encodeURIComponent(id)}${path}`, { method: body ? 'PUT' : 'POST', toast: false, ...(body ? { body: JSON.stringify(body) } : {}) });
    uses = uses.map(use => use.key === answer.app.key ? answer.app : use);
    then?.();
  });
  // An open row asks its app what each account has left. The answer goes into the lines that stand there: nothing is drawn anew.
  function askCredits(row) {
    if (!row.use?.look || asked.has(row.id)) return;
    asked.add(row.id);
    api(`/api/mcp-connectors/${encodeURIComponent(row.app.id)}/credits`, { method: 'POST', toast: false }).then(({ app }) => {
      const now = new Map(app.accounts.map(account => [account.id, account.credits]));
      uses = uses.map(use => use.key !== app.key ? use : { ...use, accounts: use.accounts.map(account => ({ ...account, credits: now.get(account.id) })) });
      for (const [id, credits] of now) left.get(id)?.(credits);
    }).catch(() => {});   // the row is complete without it
  }
  const small = (label, act, onClick, props = {}) => { const button = Button({ label, onClick, ...props }); button.dataset.act = act; return button; };
  const text = (label, act, onClick, title = '') => el('button', { type: 'button', class: 'conn-text', 'data-act': act, disabled: page.busy(), onclick: onClick, text: label, ...(title ? { title } : {}) });
  const line = (kind, name, hint, end = []) => el('div', { class: 'conn-line', 'data-line': kind }, [
    el('span', { class: 'conn-line-main' }, [el('span', { class: 'conn-line-name', text: name }), hint ? el('span', { class: 'conn-line-hint', text: hint }) : null]), ...end]);

  function accountLines(row) {
    const many = row.use.accounts.length > 1, out = [];
    for (const account of row.use.accounts) {
      const server = page.servers().find(s => s.id === account.id);
      if (!server) continue;
      const wait = page.waiting()?.service === account.id, oauth = server.auth === 'oauth';
      const state = wait ? 'Finish signing in in your browser.' : oauth && !server.signed_in ? 'Signed out' : !server.enabled ? 'Off' : '';
      const hint = credits => [state || creditsText(credits), many && account.used_first ? 'used first' : ''].filter(Boolean).join(' · ').replace(/^used/, 'Used');
      const node = line('account', account.label, ' ', [
        many ? (account.used_first || !server.enabled || oauth && !server.signed_in ? null : text('Use first', 'use-first', () => change(account.id, 'use-first', '/first'), 'Taken when you do not say which account'))
          : server.rea_managed || server.mcp_type !== 'http' ? null : text('Rename', 'rename', () => page.account(server, 'rename')),
        wait ? ring() : null, wait ? small('Cancel', 'cancel', page.cancel)
          : oauth ? (server.signed_in ? small('Sign out', 'sign-out', () => page.signOut(server), { disabled: page.busy() })
            : small('Sign in', 'sign-in', () => page.signIn({ id: server.id, label: row.label }), { variant: 'primary', disabled: page.busy() })) : null,
      ].filter(Boolean));
      const said = node.querySelector('.conn-line-hint'), write = credits => { said.textContent = hint(credits); said.hidden = !said.textContent; };
      write(account.credits); left.set(account.id, write);
      node.dataset.account = account.id;
      out.push(node);
      const form = page.form(server); if (form) out.push(form);
    }
    return out;
  }

  // Tools the app added or changed wait here: no model is offered one until the person let it through (core/integrations.py).
  function heldLines(row) {
    if (!row.use.held) return [];
    const held = row.apps.flatMap(app => (page.servers().find(s => s.id === app.id)?.held_tools || []).map(tool => ({ ...tool, server: app.id })));
    const shown = looking.has(row.id), n = row.use.held;
    const accept = () => page.run('accept', async () => {
      for (const id of new Set(held.map(tool => tool.server))) {
        await api(`/api/integrations/${encodeURIComponent(id)}/tools/accept`, { method: 'POST', toast: false, body: JSON.stringify({ names: held.filter(t => t.server === id).map(t => t.name) }) });
      }
      looking.delete(row.id);
      await page.reload();
    });
    const out = [line('held', `${n} tool${n === 1 ? '' : 's'} to look over`, 'New or changed. None is used until you let it.', [
      small(shown ? 'Hide' : 'Look over', 'look-over', () => { if (!looking.delete(row.id)) looking.add(row.id); page.redraw(); }, shown ? {} : { variant: 'primary' })])];
    if (shown) {
      out.push(el('div', { class: 'conn-held', role: 'list', 'aria-label': `Tools of ${row.label} to look over` }, held.map(tool => el('div', { role: 'listitem', 'data-tool': tool.name }, [
        el('span', { class: 'conn-line-name', text: tool.name }), el('span', { class: 'conn-line-hint', text: tool.description || 'It has no description.' })]))));
      out.push(el('div', { class: 'conn-held-end' }, [small(n === 1 ? 'Let it be used' : `Let all ${n} be used`, 'accept', accept, { variant: 'primary', disabled: page.busy() })]));
    }
    return out;
  }

  function creditsLine(row) {
    const { credits } = row.use;
    if (!credits) return null;
    const node = line('credits', COSTS, COSTS_HINT[credits.fixed ? 'fixed' : credits.on ? 'on' : 'off'], [credits.fixed ? el('span', { class: 'conn-line-end', text: 'Always' })
      : switchButton({ checked: credits.on, disabled: page.busy(), labelledBy: `conn-credits-${row.app.id}`, className: 'bots-switch', onChange: on => change(row.app.id, 'credits', '/use', { credits: on }, () => page.tools(row)) })]);
    node.querySelector('.conn-line-name').id = `conn-credits-${row.app.id}`;
    node.querySelector('.conn-line-hint').id = `conn-credits-${row.app.id}-says`;
    node.querySelector('[role=switch]')?.setAttribute('aria-describedby', `conn-credits-${row.app.id}-says`);
    return node;
  }

  function opened(row) {
    const { use } = row, box = el('div', { class: 'conn-open' });
    if (!use) { box.append(page.detail(row.app)); return box; }
    const counts = !!use.credits?.counts;
    box.append(...accountLines(row), ...heldLines(row));
    if (use.look || use.unsure) box.append(line('look', 'Look things up', [use.look && lookUses(use.look_uses), use.look && use.unsure && unsureText(use.unsure, counts ? 'credits' : 'something')].filter(Boolean).join(' '), [!use.look ? el('span', { class: 'conn-line-end', text: CHANGES.ask }) :
      small(LOOK[use.look], 'look', () => change(row.app.id, 'look', '/use', { look: use.look === 'ask' ? 'allow' : 'ask' }), { disabled: page.busy() })]));
    if (use.change) box.append(line('change', 'Change things', use.may_cost ? (counts ? MAY_COST : SOME_COST) : '', [el('span', { class: 'conn-line-end', text: CHANGES[use.change] })]));
    if (use.makes) box.append(line('makes', makesLabel(use.makes), '', [el('span', { class: 'conn-line-end', text: 'Asks with the price, every time' })]));
    if (use.new_chats !== null) {
      const name = el('span', { class: 'conn-line-name', id: `conn-new-${row.app.id}`, text: 'Use in new chats' });
      const said = use.new_chats ? null : el('span', { class: 'conn-line-hint', id: `${name.id}-off`, text: NOT_NEW });
      const node = el('div', { class: 'conn-line', 'data-line': 'new-chats' }, [el('span', { class: 'conn-line-main' }, [name, said]),
        switchButton({ checked: use.new_chats, disabled: page.busy(), labelledBy: name.id, className: 'bots-switch', onChange: on => change(row.app.id, 'new-chats', '/use', { new_chats: on }) })]);
      if (said) node.querySelector('[role=switch]').setAttribute('aria-describedby', said.id);
      box.append(node);
    }
    const server = page.servers().find(s => s.id === row.app.id), isMore = more.has(row.id);
    const add = server && server.mcp_type === 'http' && !server.rea_managed ? el('button', { type: 'button', class: 'conn-add', 'data-act': 'add-account', disabled: page.busy() || !!page.full(), title: page.full(),
      onclick: () => page.account(server, 'add') }, [icon('plus', { size: 15 }), 'Add account']) : el('span');
    const moreButton = text(isMore ? 'Less' : 'More', 'more', () => { if (!more.delete(row.id)) more.add(row.id); page.redraw(); });
    moreButton.setAttribute('aria-expanded', String(isMore));
    box.append(el('div', { class: 'conn-foot' }, [add, moreButton]));
    if (isMore) box.append(el('div', { class: 'conn-more' }, [creditsLine(row), ...page.more(row)].filter(Boolean)));
    return box;
  }

  const ring = () => el('span', { class: 'conn-ring', role: 'status', 'aria-label': 'Waiting for the sign-in' });

  function rowNode(row) {
    const { app } = row, isOpen = open.has(row.id), opens = !['available', 'unavailable'].includes(row.state);
    // A sign-in under way is the whole row, closed, until it ends; with another account that works, only that account's line says it.
    const service = page.waiting()?.service, wait = !!service && !row.apps.some(a => GOOD.has(a.state)) && row.apps.some(a => a.id === service || a.integration_id === service);
    const toggle = () => { if (!open.delete(row.id)) open.add(row.id); asked.delete(row.id); page.redraw(); };
    const signedOut = row.state === 'pending' && app.auth === 'oauth' || row.state === 'expired';
    const said = wait ? 'Finish signing in in your browser.' : app.reason && ['unavailable', 'failed'].includes(row.state) ? app.reason : page.describe(row);
    const pill = wait ? ring() : row.state === 'available' ? page.chip('Not added') : signedOut ? page.chip('Signed out', 'warn')
      : GOOD.has(row.state) ? page.chip('Connected', 'good') : page.chip(page.stateLabel(row.state), row.state === 'failed' ? 'bad' : '');
    const button = wait ? small('Cancel', 'cancel', () => { open.delete(row.id); page.cancel(); })
      : row.state === 'unavailable' ? null
      : !opens ? small(app.id === 'email' ? 'Open Email' : ['x', 'highlevel'].includes(app.id) ? 'Add key' : 'Connect', 'primary', () => { open.add(row.id); page.connect(app); }, { variant: 'primary', disabled: page.busy() })
      : signedOut && !isOpen ? small('Sign in', 'primary', () => { open.add(row.id); if (row.use) page.signIn({ id: app.id, label: row.label }); else page.connect(app); }, { variant: 'primary', disabled: page.busy() })
      : small(isOpen ? 'Hide' : 'Open', 'open', toggle);
    const main = [el('span', { class: 'conn-app-name', text: row.label }), el('span', { class: 'conn-app-hint', text: said })];
    // The way back to the page when no window appeared, or it was closed.
    const again = wait && page.waiting().url ? el('button', { type: 'button', class: 'conn-text is-again', 'data-act': 'reopen', onclick: page.reopen, text: 'Open it again' }) : null;
    const node = el('div', { class: 'conn-app', 'data-app': row.id, 'data-state': wait ? 'waiting' : row.state, 'data-open': String(isOpen && !wait) }, [
      el('div', { class: 'conn-app-row' }, [connectorMark({ mark: app.connector?.mark || app.id, product: app.connector?.product, color: app.connector?.color, icon: page.servers().find(s => s.id === app.id)?.server_icon, name: row.label }, 34),
        opens && !wait ? el('button', { type: 'button', class: 'conn-app-main', 'aria-expanded': String(isOpen), onclick: toggle }, main) : el('span', { class: 'conn-app-main' }, main),
        again, pill, button].filter(Boolean)),
    ]);
    if (isOpen && opens && !wait) { node.append(opened(row)); if (row.state === 'connected') askCredits(row); }
    return node;
  }

  return {
    /** Reads the lines again: a tool set to another mode can change what they say. */
    async load() { uses = (await api('/api/mcp-connectors/use', { toast: false })).apps || []; },
    /** The cards, for what the search and the filter leave. `keep(row)` says which rows show. */
    sections: (inventory, keep = () => true) => boardSections(inventory, uses).map(section => ({ ...section, rows: section.rows.filter(keep) })).filter(section => section.rows.length)
      .map(section => el('section', { class: 'conn-section', 'aria-label': section.label }, [el('h2', { class: 'conn-section-name', text: section.label }), el('div', { class: 'conn-card' }, section.rows.map(rowNode))])),
    /** Opens the row of this connector, by its id or its product's id or name, and returns the row's own id ("" when there is none). */
    show(inventory, id) {
      const rows = boardSections(inventory, uses).flatMap(section => section.rows), said = String(id).toLowerCase();
      const row = rows.find(r => r.apps.some(app => app.id === id)) || rows.find(r => r.app.connector?.product_id === said || r.app.catalog_id === said || r.label.toLowerCase() === said);
      if (row && !['available', 'unavailable'].includes(row.state)) open.add(row.id);
      return row?.id || '';
    },
  };
}
