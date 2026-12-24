// "Let {name} look, not touch" (Kip K7, 2026-12-06): the one sheet where the person lets Kip read their Google and Microsoft accounts.
// A card per provider with four boxes (Mail, Calendar, Files, Contacts; Contacts unticked), Connect, then "Add another account". Skip is
// always there. At the top, the owner's "Full access" switch (on by default; POST /api/front-desk/companion {full_access}; Kip cannot
// change it). Kip's per-account switches live in Kip's panel (kipPanel.js). Nothing is requested until the person presses Connect, only
// the ticked read permissions are asked for, and no token ever reaches this page. The sheet is the shared dialog (api.js
// openPanelDialog), so it is a full-screen sheet on a phone. Styles: ../css/kip-access.css.
import { el, openPanelDialog } from './api.js';
import { panelRow, panelSwitch } from './sidePanel.js';
import { openOutside } from './browserPane.js';
import { loadBotsCss } from './botsUi.js';
import { desktopOnlyHere, hostName } from './hostCheck.js';
import { READS, DEFAULT_READS, providerCards, connectLabel, startBody, connectedCount, FULL_ACCESS, fullAccessOn } from './kipAccessModel.js';

const cleanError = error => String(error?.message || '').replace(/^\d+:\s*/, '') || 'Could not finish. Try again.';

async function openSignIn(provider, url) {
  if (provider === 'google' && window.jarvis?.openGoogleSignIn) { if (!await window.jarvis.openGoogleSignIn(url)) throw new Error('Could not open Google sign-in'); return; }
  await openOutside(url);
}

/**
 * Open the access sheet.
 *   name      what Kip is called now
 *   request   (path, options) -> Promise, the shared api() contract with toast off
 *   navigate  (tab, options) for the admin's "Settings > Connectors" link
 *   onChange  called with the fresh status whenever the accounts Kip can see change (a sign-in finished)
 *   onClose   called once, with whether at least one account is connected
 */
export function openKipAccess({ name = 'Kip', request, navigate, onChange, onClose, opener } = {}) {
  loadBotsCss('/static/css/kip-access.css');
  let status = null, disposed = false, waiting = '', problem = '', dialog = null;
  // Full access: the owner's switch at the top (null until the companion is read; saving disables it until the answer comes back).
  let full = null, savingFull = false;
  const picks = { google: new Set(DEFAULT_READS), microsoft: new Set(DEFAULT_READS) };
  const body = el('div', { class: 'ka-body' });
  const notice = el('p', { class: 'ka-problem', role: 'alert', hidden: true });
  const done = el('button', { type: 'button', class: 'btn primary ka-done', text: 'Skip for now' });
  const footer = el('div', { class: 'ka-foot' }, [done]);
  const intro = el('p', { class: 'ka-intro', text: `${name} reads what you tick so it can spot what needs you. It cannot send, change or delete anything here. Turn each one on or off later in Details.` });

  async function load() {
    try { const next = await request('/api/front-desk/access'); if (disposed) return; const before = status ? connectedCount(status) : null; status = next; if (before !== null && connectedCount(next) !== before) { waiting = ''; onChange?.(next); } }
    catch (error) { if (!disposed) problem = cleanError(error); }
    if (!disposed) draw();
  }
  async function loadFull() {
    try { const kip = await request('/api/front-desk/companion'); if (!disposed) full = fullAccessOn(kip); }
    catch (error) { if (!disposed) problem = cleanError(error); }
    if (!disposed) draw();
  }
  async function saveFull(on) {
    savingFull = true; problem = ''; draw();
    try { const kip = await request('/api/front-desk/companion', { method: 'POST', body: JSON.stringify({ full_access: on }) }); full = fullAccessOn(kip); }
    catch (error) { problem = cleanError(error); }
    savingFull = false; if (!disposed) draw();
  }
  function fullRow() {
    const control = panelSwitch({ label: FULL_ACCESS.title, on: !!full, disabled: full === null || savingFull, onToggle: saveFull });
    return el('div', { class: 'sp-rows ka-full', 'data-on': String(!!full) }, [panelRow({ title: FULL_ACCESS.title, detail: FULL_ACCESS.detail(name), tail: control, wrap: true })]);
  }
  async function connect(provider) {
    const sent = startBody([...picks[provider]]);
    if (!sent.reads.length) return;
    // Signing in to Google or Microsoft for the front desk is done on the computer Kairos runs on (a remote account cannot).
    if (desktopOnlyHere()) { problem = `Connect this in Kairos on ${hostName()}.`; draw(); return; }
    problem = ''; waiting = provider; draw();
    try { const result = await request(`/api/front-desk/access/${provider}/start`, { method: 'POST', body: JSON.stringify(sent) }); await openSignIn(provider, result.url); }
    catch (error) {
      waiting = '';
      // Google not set up on this install answers 409; the card then shows the one-time setup note from the fresh status.
      problem = /^409/.test(String(error?.message || '')) ? '' : cleanError(error);
      await load(); return;
    }
    draw();
  }
  const draw = () => {
    if (disposed) return;
    const cards = status ? providerCards(status) : [];
    const count = status ? connectedCount(status) : 0;
    done.textContent = count ? 'Done' : 'Skip for now';
    done.classList.toggle('primary', true);
    notice.textContent = problem; notice.hidden = !problem;
    body.replaceChildren(fullRow(), intro, notice, ...(status ? cards.map(card) : [el('p', { class: 'ka-note', text: 'Loading' })]),
      ...(status?.local_accounts?.length ? [el('p', { class: 'ka-note', text: 'Your mailboxes and the Kairos calendar are switched in Details.' })] : []));
  };
  function card(item) {
    const boxes = item.configured ? READS.map(([key, text]) => {
      const box = el('input', { type: 'checkbox', id: `ka-${item.id}-${key}`, checked: picks[item.id].has(key) });
      box.addEventListener('change', () => { if (box.checked) picks[item.id].add(key); else picks[item.id].delete(key); connectButton.disabled = !picks[item.id].size || !!waiting; });
      return el('label', { class: 'ka-box', for: `ka-${item.id}-${key}` }, [box, el('span', { text })]);
    }) : [];
    const connectButton = el('button', { type: 'button', class: `btn${item.accounts.length ? '' : ' primary'} ka-connect`, 'data-provider': item.id, disabled: !picks[item.id].size || !!waiting,
      text: waiting === item.id ? `Waiting for ${item.title}` : connectLabel(item), onclick: () => connect(item.id) });
    const accounts = item.accounts.map(account => el('div', { class: 'ka-account' }, [el('span', { class: 'ka-address', text: account.address || 'Account' }),
      el('small', { text: account.error ? 'Needs attention' : `${account.line}` })]));
    const setup = item.configured ? [] : [el('p', { class: 'ka-setup', text: `${item.setupNote}. ${item.adminLink ? '' : 'Ask an admin of this Kairos to set it up. You can start with the other one or skip.'}`.trim() }),
      ...(item.adminLink ? [el('button', { type: 'button', class: 'btn ka-link', text: 'Open Settings > Connectors', onclick: () => { dialog?.close(); navigate?.('settings', { section: 'connections' }); } })] : [])];
    return el('section', { class: 'ka-card', 'data-provider': item.id, 'aria-label': item.title }, [
      el('header', { class: 'ka-card-head' }, [el('span', { class: 'ka-mark', 'aria-hidden': 'true', text: item.letter }), el('div', {}, [el('h3', { text: item.title }), el('small', { text: item.note })])]),
      ...(accounts.length ? [el('div', { class: 'ka-accounts' }, accounts)] : []),
      ...item.blocked.map(text => el('p', { class: 'ka-setup', text })),
      ...setup,
      ...(item.configured ? [el('fieldset', { class: 'ka-boxes' }, [el('legend', { class: 'ka-legend', text: item.accounts.length ? `What to let ${name} read on the next account` : `What to let ${name} read` }), ...boxes]), connectButton] : [])]);
  }
  // A sign-in finishes in the browser, outside this page: read the accounts again when the window comes back.
  const back = () => { if (!document.hidden) load(); };
  window.addEventListener('focus', back); document.addEventListener('visibilitychange', back);
  dialog = openPanelDialog({ title: `Let ${name} look, not touch`, body, footer, className: 'kip-access-dialog', group: 'kip-access', opener,
    onClose: () => { disposed = true; window.removeEventListener('focus', back); document.removeEventListener('visibilitychange', back); onClose?.(!!status && connectedCount(status) > 0); } });
  done.addEventListener('click', () => dialog.close());
  draw(); load(); loadFull();
  return { close: () => dialog.close(), refresh: load };
}
