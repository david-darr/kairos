// One of a bot's skills as the side card (2.4.0 "Last screens" rows 7 and 8, host feature skill_sharing_by_level): what it
// is, who has it, Stop sharing, Share again and Use the old version; or, for a skill the bot asks to share, the whole text
// with Don't share and Share. Words: botsSkillShareModel.js. Routes: routes/bot_skills_routes.py (skill-shares).
//
//   drawSkillCard(host, { botId, name, card, ask, onChanged })   the card's body and foot in a host that has its own header;
//     ask: null, or { deny(), share() }, each a promise that settles when the answer is saved. Returns { dispose }.
//   openSkillCard(parent, { bot, ... })   the same in a card of its own at the page's right edge (the Inbox page).
import { api } from './api.js';
import { h, loadBotsCss } from './botsUi.js';
import { icon } from './botsIcons.js';
import { createSidePanel } from './sidePanel.js';
import { agentAvatar } from './agentAvatar.js';
import { botKip } from './botsKip.js';
import { cardStatus, cardRows, outsideWords } from './botsSkillShareModel.js';

const CSS = '/static/css/bots-skill-share.css';
export const loadSkillShareCss = () => loadBotsCss(CSS);
export const spinner = () => h('span', { class: 'bss-spin', 'aria-hidden': 'true' });
export const sharesOf = (botId, name) => `/api/bots/${encodeURIComponent(botId)}/skill-shares/${encodeURIComponent(name)}`;
export const skillFace = (bot, size = 26) => (bot?.avatar_image ? agentAvatar(bot, size) : botKip(bot || {}, { size, state: 'idle' }));

function skillText(card) {
  return h('div', { class: 'bss-text', tabindex: '0', role: 'group', 'aria-label': `What /${card.name} says` }, (card.sections || []).flatMap(part => [
    part.title ? h('h3', { text: part.title }) : null,
    ...(part.steps ? [h('ol', {}, part.steps.map((step, i) => h('li', {}, [h('b', { 'aria-hidden': 'true', text: `${i + 1}.` }), h('span', { text: step })])))] : [h('div', { text: part.text || '' })]),
  ]).filter(Boolean));
}

const FAILED = { stop: 'Could not stop sharing. Try again.', share: 'Could not share it. Try again.', old: 'Could not change the version. Try again.', deny: 'Could not save that. Try again.' };

export function drawSkillCard(host, { botId, name, card = null, ask = null, onChanged } = {}) {
  loadSkillShareCss();
  const root = h('div', { class: 'bss' });
  host.replaceChildren(root);
  let gone = false, busy = '', error = '', reading = false, loadError = '';

  const button = (label, onclick, { gold = false, iconName = '', action = '', attrs = {} } = {}) => h('button', { type: 'button', class: `bss-btn rd-press${gold ? ' is-gold' : ''}`,
    'data-action': action || undefined, disabled: busy ? true : undefined, onclick, ...attrs }, [busy && busy === action ? spinner() : iconName ? icon(iconName, { size: 14 }) : null, h('span', { text: label })]);

  async function run(action, call) {
    if (busy) return;
    busy = action; error = ''; draw();
    let next = null;
    try { next = await call(); }
    catch (problem) { error = /^409\b|already|changed|no longer/i.test(problem?.message || '') ? String(problem.message).replace(/^\d+: /, '') : FAILED[action]; }
    if (gone) return;
    busy = '';
    if (next?.name) card = next;
    draw();
    if (!error) onChanged?.(action, card);
    if (root.isConnected) (root.querySelector(`[data-action="${action}"]`) || root.querySelector('.bss-foot button'))?.focus({ preventScroll: true });
  }
  const change = (action, body) => run(action, () => api(`${sharesOf(botId, name)}/${action}`, { method: 'POST', toast: false, body: JSON.stringify(body || {}) }));

  function draw() {
    if (gone) return;
    if (!card) {
      root.replaceChildren(loadError ? h('p', { class: 'bss-bad', role: 'alert', text: loadError }) : h('p', { class: 'bss-dim', role: 'status', text: 'Loading…' }),
        ...(loadError ? [button('Try again', load)] : []));
      return;
    }
    const parts = [], foot = [], why = ask ? outsideWords(card) : '';
    if (why) parts.push(h('div', { class: 'bss-outside' }, [h('strong', {}, [icon('globe', { size: 15 }), h('span', { text: 'It came from outside' })]), h('span', { text: why })]));
    if (!ask) { const now = cardStatus(card); parts.push(h('p', { class: 'bss-status', role: 'status', 'data-state': card.state }, [h('span', { class: `bss-${now.tone}` }, [icon(now.icon, { size: 16 })]), h('span', { text: now.text })])); }
    if (card.description) parts.push(h('p', { class: 'bss-what', text: card.description }));
    if (ask) {
      parts.push(skillText(card), h('p', { class: 'bss-dim', text: 'A skill is only instructions. It gives no new access.' }));
      foot.push(button('Don’t share', () => run('deny', ask.deny), { action: 'deny' }), button('Share with every bot', () => run('share', ask.share), { gold: true, action: 'share' }));
    } else {
      const rows = cardRows(card);
      if (rows.length) parts.push(h('dl', { class: 'bss-rows' }, rows.map(([label, words]) => h('div', {}, [h('dt', { text: label }), h('dd', { text: words })]))));
      if (!error || reading) parts.push(button('Read the skill', () => { reading = !reading; draw(); root.querySelector('[data-action="read"]')?.focus({ preventScroll: true }); }, { action: 'read', attrs: { 'aria-expanded': String(reading) } }));
      if (reading) parts.push(skillText(card));
      if (card.can_use_old) foot.push(button('Use the old version', () => change('old'), { action: 'old' }));
      if (card.state === 'shared') foot.push(button('Stop sharing', () => change('stop'), { action: 'stop', iconName: 'undo-2' }));
      else if (card.can_share) foot.push(button(card.state === 'stopped' ? 'Share again' : 'Share', () => change('share', { sha256: card.sha256 }), { action: 'share' }));
    }
    if (error) parts.push(h('p', { class: 'bss-bad', role: 'alert' }, [icon('circle-alert', { size: 14 }), h('span', { text: error })]));
    if (foot.length) parts.push(h('footer', { class: 'bss-foot' }, foot));
    root.replaceChildren(...parts);
  }
  async function load() {
    loadError = ''; draw();
    try { card = await api(sharesOf(botId, name), { toast: false }); }
    catch (problem) { loadError = String(problem?.message || 'This skill could not load.').replace(/^\d+: /, ''); }
    draw();
  }
  if (card) draw(); else load();
  return { dispose() { gone = true; root.remove(); } };
}

// The Inbox page's own side card. One at a time: opening another replaces it. Returns { close, key }.
let shown = null;
export function openSkillCard(parent, { bot, key = '', onClose, ...options }) {
  shown?.close(false);
  const opener = document.activeElement;
  const panel = createSidePanel({ id: 'bss-card', label: `/${options.name}`, title: `/${options.name}`, onClose: () => handle.close() });
  panel.root.classList.add('bss-side');
  panel.head.prepend(h('span', { class: 'bss-face', 'aria-hidden': 'true' }, [skillFace(bot)]));
  const body = drawSkillCard(panel.body, options);
  const handle = { key, close(restore = true) {
    if (shown !== handle) return;
    shown = null; body.dispose(); panel.dispose(); onClose?.();
    if (restore && opener?.isConnected) opener.focus({ preventScroll: true });
  } };
  shown = handle;
  parent.append(panel.root);
  panel.open({ focus: true });
  return handle;
}
