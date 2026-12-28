// + > Connectors (feat/connector-accounts, 2026-12-03; David: "the connector popup within + should look more like this
// image"): a rounded list over the composer, titled, one row per connector with its mark, its name in bold and a grey
// one-line description, and whether this chat can use it. A connector with several accounts (core/connector_accounts.py)
// lists each account under it, each switched on or off for this chat on its own. Built-in integrations with connected
// accounts (Google, and any registered through core/connector_products.register_product) are listed as always on;
// choosing one opens Settings > Connectors. Settings > Connectors still owns adding, removing and each tool's
// Allowed / Ask / Off; this is only which of them this chat may use (the session's enabled_integration_ids).
//
// Keyboard and focus are the popup family's (popupKit.js): arrow keys, Home and End move between rows, Space or Enter
// switches one, Escape closes and puts focus back on the + button. A row is at least 44 px tall on a phone.
import { api, el, toast } from './api.js';
import { menuKeys, iconButton } from './popupKit.js';
import { connectorMark } from './connectorMarks.js';
import { creativeSelectionButton } from './creativeConnections.js';

let closeOpen = null;
const motionMs = () => { const v = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--rd-dur-menu')); return Number.isFinite(v) ? v : 160; };

const STATE_HINT = { signed_out: 'Not signed in', down: 'Not answering', unchecked: 'Not checked yet' };

/** The groups to draw, from /api/mcp-connectors/accounts, or built from /api/integrations when that route is missing. */
async function readConnectors() {
  try {
    return await api('/api/mcp-connectors/accounts', { toast: false });
  } catch {
    const all = await api('/api/integrations').catch(() => []);
    return { builtin: [], connectors: all.filter(i => i.kind === 'mcp_server').map(i => ({
      key: i.id, product: i.name, description: '', mark: '', color: '',
      accounts: [{ id: i.id, label: i.name, display: i.name, default: true, name: i.name, enabled: i.enabled !== false,
        state: i.status?.state || 'unchecked', rea: !!i.rea_managed, opt_in: !!i.opt_in, icon: i.server_icon || null }] })) };
  }
}

export function closeConnectorsPopup() { closeOpen?.(); }

// Whether this chat uses an account: the session's enabled_integration_ids, null meaning every ordinary one. REA and an
// added account not yet on everywhere (opt_in, core/connector_accounts.py) are on only where chosen.
const chosenOnly = a => !!(a.rea || a.opt_in);
const accountOn = (enabled, a) => enabled === null ? !chosenOnly(a) : enabled.includes(a.id);

/** The + card's Connectors rows (Chats spec 2026-12-16): one per connector, its few words, and whether this chat uses it. */
export async function connectorSummary(sessionId) {
  const [data, session] = await Promise.all([readConnectors(), sessionId ? api(`/api/sessions/${sessionId}`).catch(() => null) : null]);
  const enabled = session ? (session.enabled_integration_ids ?? null) : null;
  return data.connectors.map(group => {
    const usable = group.accounts.filter(a => a.enabled);
    const single = group.accounts.length === 1 ? group.accounts[0] : null;
    return { key: single ? single.id : group.key, title: single ? (single.display || group.product) : group.product,
      hint: group.description || (single ? '' : `${group.accounts.length} accounts`),
      on: !!sessionId && usable.some(a => accountOn(enabled, a)),
      mark: { mark: group.mark, color: group.color, name: group.product, icon: group.accounts.find(a => a.icon)?.icon } };
  });
}

/**
 * Open the popup above the composer. `anchor` is the + button (focus goes back there); `sessionId()` the open chat or
 * null; `onManage()` opens Settings > Connectors.
 */
export async function openConnectorsPopup({ anchor, sessionId, onManage, focusKey = null }) {
  closeOpen?.();
  const host = anchor?.closest('.overflow-wrapper');
  if (!host?.isConnected) return null;
  const id = sessionId?.() || null;
  const [data, session] = await Promise.all([readConnectors(), id ? api(`/api/sessions/${id}`).catch(() => null) : null]);
  if (!host.isConnected) return null;

  const accounts = data.connectors.flatMap(g => g.accounts);
  // null = every ordinary connector, as the session stores it. REA and an added account not yet on everywhere (opt_in,
  // core/connector_accounts.py) are on only where chosen.
  let enabled = session ? (session.enabled_integration_ids ?? null) : null;
  const isOn = a => accountOn(enabled, a);
  const menu = el('div', { class: 'overflow-menu rd-menu connectors-popover', role: 'dialog', 'aria-label': 'Connectors' });
  const rows = el('div', { class: 'connectors-popover-rows', role: 'group', 'aria-label': 'Connectors for this chat' });
  let closing = false, saving = Promise.resolve();
  const close = () => {
    if (closing) return;
    closing = true;
    document.removeEventListener('click', outside);
    if (closeOpen === close) closeOpen = null;
    menu.classList.add('hidden');
    setTimeout(() => menu.remove(), motionMs());
  };
  const outside = event => { if (!menu.contains(event.target)) close(); };

  async function save(next) {
    const before = enabled;
    const ordinary = accounts.filter(a => !chosenOnly(a));
    // Every ordinary account on and nothing chosen-only: store null, so a connector added later is on here too (as before).
    enabled = next.length === ordinary.length && ordinary.every(a => next.includes(a.id)) && !accounts.some(a => chosenOnly(a) && next.includes(a.id)) ? null : next;
    draw();
    if (!id) return;
    saving = saving.then(() => api(`/api/sessions/${id}/integrations`, { method: 'POST', toast: false,
      body: JSON.stringify({ enabled_integration_ids: enabled }) })).catch(error => {
      enabled = before; draw();
      toast(`Couldn't change this chat's connectors: ${error.message}`, 'error');
    });
    await saving;
  }
  const current = () => accounts.filter(isOn).map(a => a.id);
  const setAccounts = (ids, on) => save(on ? [...new Set([...current(), ...ids])] : current().filter(x => !ids.includes(x)));

  function switchMark(on, mixed = false) {
    return el('span', { class: `connectors-switch${on ? ' is-on' : ''}${mixed ? ' is-mixed' : ''}`, 'aria-hidden': 'true' });
  }
  function row({ mark, title, hint, checked, mixed = false, disabled = false, sub = false, onToggle, key }) {
    const button = el('button', { type: 'button', role: 'menuitemcheckbox', class: `connectors-row${sub ? ' is-account' : ''}`,
      'aria-checked': mixed ? 'mixed' : String(!!checked), 'data-key': key });
    if (disabled) { button.setAttribute('aria-disabled', 'true'); button.classList.add('is-disabled'); }
    const text = el('span', { class: 'connectors-row-text' }, [el('strong', { text: title }), hint ? el('small', { text: hint }) : null]);
    button.append(...[mark, text, switchMark(checked, mixed)].filter(Boolean));
    button.title = hint ? `${title}: ${hint}` : title;
    button.addEventListener('click', event => { event.stopPropagation(); if (!disabled) onToggle(); });
    return button;
  }
  function accountHint(a, single = false) {
    if (!a.enabled) return 'Switched off in Settings';
    if (STATE_HINT[a.state]) return STATE_HINT[a.state];
    if (a.opt_in && enabled === null && !isOn(a)) return 'Off until you turn it on';
    return single ? (a.state === 'working' ? 'Connected' : '') : a.default ? 'Default account' : '';
  }

  function draw() {
    const focusedKey = document.activeElement?.closest?.('.connectors-row')?.dataset.key;
    rows.replaceChildren();
    if (!data.connectors.length && !data.builtin.length) {
      rows.append(el('div', { class: 'rd-menu-empty connectors-empty', text: 'No connectors yet. Add one in Settings > Connectors.' }));
    }
    for (const group of data.connectors) {
      const info = { mark: group.mark, color: group.color, name: group.product, icon: group.accounts.find(a => a.icon)?.icon };
      if (group.accounts.length === 1) {
        const a = group.accounts[0];
        rows.append(row({ key: a.id, mark: connectorMark(info, 18), title: a.display || group.product,
          hint: a.enabled && !STATE_HINT[a.state] ? group.description || accountHint(a, true) : accountHint(a, true),
          checked: isOn(a), disabled: !id || !a.enabled, onToggle: () => setAccounts([a.id], !isOn(a)) }));
        continue;
      }
      const usable = group.accounts.filter(a => a.enabled);
      const on = usable.filter(isOn).length;
      rows.append(row({ key: group.key, mark: connectorMark(info, 18), title: group.product,
        hint: `${group.accounts.length} accounts${group.description ? ' · ' + group.description : ''}`,
        checked: on > 0 && on === usable.length, mixed: on > 0 && on < usable.length, disabled: !id || !usable.length,
        onToggle: () => setAccounts(usable.map(a => a.id), on < usable.length) }));
      for (const a of group.accounts) {
        rows.append(row({ key: a.id, sub: true, mark: el('span', { class: 'connectors-account-dot', 'aria-hidden': 'true' }), title: a.label,
          hint: accountHint(a), checked: isOn(a), disabled: !id || !a.enabled, onToggle: () => setAccounts([a.id], !isOn(a)) }));
      }
    }
    if (data.builtin.length) {
      rows.append(el('div', { class: 'rd-menu-label connectors-label', text: 'Always on' }));
      for (const product of data.builtin) {
        const item = el('button', { type: 'button', role: 'menuitem', class: 'connectors-row is-builtin', 'data-key': `builtin:${product.id}` }, [
          connectorMark({ ...product }, 18),
          el('span', { class: 'connectors-row-text' }, [el('strong', { text: product.name }),
            el('small', { text: product.accounts.map(a => a.label).join(', ') || product.description })]),
          el('span', { class: 'connectors-row-end', text: 'Manage' }),
        ]);
        item.addEventListener('click', event => { event.stopPropagation(); close(); onManage?.(); });
        rows.append(item);
      }
    }
    if (focusedKey) rows.querySelector(`.connectors-row[data-key="${CSS.escape(focusedKey)}"]`)?.focus({ preventScroll: true });
  }

  const manage = el('button', { type: 'button', class: 'connectors-manage', text: 'Manage',
    onclick: event => { event.stopPropagation(); close(); onManage?.(); } });
  const head = el('div', { class: 'rd-menu-head connectors-head' }, [
    el('div', { class: 'rd-menu-head-text' }, [el('strong', { text: 'Connectors' }),
      el('small', { text: id ? 'Which ones this chat can use' : 'Send a message first, then choose for this chat' })]),
    manage,
    iconButton({ label: 'Close connectors', icon: 'close', onclick: event => { event.stopPropagation(); close(); anchor.focus(); } }),
  ]);
  const creative = creativeSelectionButton(() => ({ sessionId: id }), menu);
  creative.classList.add('connectors-creative');
  menu.append(head, rows, creative);
  menu.addEventListener('click', event => event.stopPropagation());
  menuKeys(menu, { close, opener: anchor });
  host.append(menu);
  draw();
  // As wide as the composer and lined up with it, as in the reference, whatever box the + button sits in (the phone's
  // composer puts it in a positioned wrapper of its own).
  const bar = host.closest('.chat-input-bar') || host;
  const rect = bar.getBoundingClientRect();
  const parent = (menu.offsetParent || host).getBoundingClientRect();
  const width = Math.min(rect.width, innerWidth - 24);
  const left = Math.max(12, Math.min(rect.left, innerWidth - 12 - width));
  Object.assign(menu.style, { left: `${left - parent.left}px`, right: 'auto', width: `${width}px` });
  menu.style.maxHeight = `${Math.max(180, Math.min(420, rect.top - 16))}px`;
  menu.dataset.opens = 'above';
  closeOpen = close;
  // Opened from a connector's row in the + card: that connector, scrolled into view.
  const wanted = focusKey ? rows.querySelector(`.connectors-row[data-key="${CSS.escape(focusKey)}"]`) : null;
  (wanted || rows.querySelector('.connectors-row:not(.is-disabled)') || manage).focus({ preventScroll: true, ...(wanted && { focusVisible: true }) });   // that one is framed after a mouse press too
  wanted?.scrollIntoView({ block: 'nearest' });
  setTimeout(() => { if (!closing && menu.isConnected) document.addEventListener('click', outside); }, 0);
  return { menu, close };
}
