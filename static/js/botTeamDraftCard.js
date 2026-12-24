// The card for a bot team drafted in a conversation (Kairos 2.3.1, core/bot_team_maker.py draft_bot_team).
// The tool saves an assistant message {type: 'bot_team_draft', bot_team_draft: {draft_id, team, description,
// bots: [{key, name, role, avatar, color, lead, routines, connections, model}], rooms: [{name, members}],
// monthly_cap_usd, setup_notes, connections_on}}. Classic chat draws it through agentHandoff.js, the Bots
// conversation through botsRowKinds.js (kind 'bot_team_draft'), the same as a single bot's card (botCreatedCard.js).
// Nothing is made until the person presses Install (POST /api/bot-lifecycle/team-drafts/{id}/install). After that
// the card offers Open team and Undo. It reads the draft's status once when drawn, so a reload shows the truth.
// Styled in static/css/chat.css (.bot-team-card), which every surface loads.
import { api, el, toast, confirmDialog, clearSharedReads } from './api.js';
import { agentAvatar } from './agentAvatar.js';

const go = detail => document.dispatchEvent(new CustomEvent('jarvis:navigate', { detail }));
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

// What the card says, from the saved card and (when read) the draft's status. Pure, for the Node tests.
export function botTeamDraftModel(card = {}, status = null) {
  const bots = Array.isArray(card.bots) ? card.bots : [];
  const rooms = Array.isArray(card.rooms) ? card.rooms : [];
  const state = status?.gone ? 'gone' : (status?.status || 'draft');
  const created = Array.isArray(status?.created) ? status.created : [];
  const lead = bots.find(b => b && b.lead) || bots[0] || null;
  const leadOk = status?.lead_ok !== false;
  const leadId = created.find(c => c && lead && c.key === lead.key)?.id || created[0]?.id || '';
  const named = bots.reduce((n, b) => n + (Array.isArray(b?.connections) ? b.connections.length : 0), 0);
  const switched = bots.reduce((n, b) => n + (Array.isArray(b?.connections_on) ? b.connections_on.length : 0), 0);
  const routines = bots.reduce((n, b) => n + (Array.isArray(b?.routines) ? b.routines.length : 0), 0);
  const label = { draft: 'Bot team draft', installed: 'Bot team installed', removed: 'Bot team removed',
    replaced: 'Replaced by a newer draft', expired: 'Draft expired', gone: 'Draft no longer available' }[state] || 'Bot team draft';
  // The policy section only lowers a cap: before install it is "at most", after it the cap really in force.
  const cap = state === 'installed' && typeof status?.cap_in_force === 'number' ? `spend cap $${status.cap_in_force} a month`
    : typeof card.monthly_cap_usd === 'number' ? `spend cap at most $${card.monthly_cap_usd} a month` : '';
  const facts = [plural(bots.length, 'bot'), rooms.length ? plural(rooms.length, 'room') : '',
    routines ? `${plural(routines, 'routine')} paused` : '',
    cap].filter(Boolean);
  return {
    id: String(card.draft_id || ''),
    state,
    label,
    team: String(card.team || 'Bot team'),
    description: String(card.description || ''),
    bots: bots.map(b => ({
      key: String(b?.key || ''), name: String(b?.name || 'Bot'), role: String(b?.role || ''), avatar: b?.avatar || null,
      color: b?.color || null, lead: Boolean(lead && b?.key === lead.key && leadOk), model: String(b?.model || ''),
      connections: (Array.isArray(b?.connections) ? b.connections.map(String) : []).map(name =>
        (Array.isArray(b?.connections_on) && b.connections_on.includes(name) ? name : `${name} (off)`)),
    })),
    rooms: rooms.map(r => ({ name: String(r?.name || 'Room'), members: Array.isArray(r?.members) ? r.members.map(String) : [] })),
    facts: facts.join(' · '),
    safety: 'Every bot starts at Ask: it asks before it changes or sends anything.',
    connections: !named ? '' : switched === named ? 'Connections switch on at install, as you asked.'
      : switched ? 'Only the connections you asked for switch on at install. The rest stay off.'
        : 'Connections stay off. Turn them on in each bot\'s settings, or ask for them in the chat.',
    notes: Array.isArray(card.setup_notes) ? card.setup_notes.map(String) : [],
    warnings: Array.isArray(status?.warnings) ? status.warnings.map(String) : [],
    leadId,
    canInstall: state === 'draft' && Boolean(card.draft_id),
    canOpen: state === 'installed' && Boolean(leadId),
    canUndo: state === 'installed',
  };
}

export function renderBotTeamDraftCard(message) {
  const card = message?.bot_team_draft;
  if (!card || !card.draft_id) return null;
  const node = el('div', { class: 'msg assistant bot-team-card', 'data-draft-id': card.draft_id,
    'data-handoff-key': message.id || `bot-team:${card.draft_id}`, 'data-handoff-signature': JSON.stringify(message),
    role: 'group', 'aria-label': `Bot team ${card.team || ''}`.trim() });
  let model = botTeamDraftModel(card);
  const paint = () => {
    node.dataset.state = model.state;
    const bots = el('ul', { class: 'bot-team-bots' }, model.bots.map(bot => el('li', { class: 'bot-team-bot' }, [
      el('span', { class: 'bot-team-face', 'aria-hidden': 'true' }, [agentAvatar({ id: bot.key, avatar: bot.avatar, color: bot.color }, 32)]),
      el('div', { class: 'bot-team-bot-text' }, [
        el('strong', { text: bot.name }, bot.lead ? [el('span', { class: 'bot-team-lead', text: 'Lead' })] : []),
        el('span', { class: 'bot-team-role', text: bot.role }),
        ...(bot.model || bot.connections.length ? [el('span', { class: 'bot-team-meta',
          text: [bot.model, bot.connections.length ? `Connections: ${bot.connections.join(', ')}` : ''].filter(Boolean).join(' · ') })] : []),
      ]),
    ])));
    const parts = [
      el('div', { class: 'bot-team-head' }, [
        el('span', { class: 'bot-made-label', text: model.label }),
        el('strong', { class: 'bot-team-name', text: model.team }),
        ...(model.description ? [el('span', { class: 'bot-team-desc', text: model.description })] : []),
        el('span', { class: 'bot-made-detail', text: model.facts }),
      ]),
      bots,
    ];
    if (model.rooms.length) parts.push(el('div', { class: 'bot-team-rooms' }, model.rooms.map(room =>
      el('span', { class: 'bot-team-room', title: room.members.join(', '), text: `# ${room.name}` }))));
    parts.push(el('p', { class: 'bot-team-safety', text: [model.safety, model.connections].filter(Boolean).join(' ') }));
    if (model.notes.length) parts.push(el('div', { class: 'bot-team-notes' }, [el('span', { class: 'bot-made-label', text: 'You set up' }),
      el('ul', {}, model.notes.map(note => el('li', { text: note })))]));
    if (model.warnings.length) parts.push(el('ul', { class: 'bot-team-warnings' }, model.warnings.map(w => el('li', { text: w }))));
    const actions = el('div', { class: 'bot-made-actions' });
    if (model.canInstall) {
      const install = el('button', { type: 'button', class: 'btn primary bot-team-install', text: 'Install team' });
      install.addEventListener('click', async () => {
        install.disabled = true;
        try {
          const status = await api(`/api/bot-lifecycle/team-drafts/${encodeURIComponent(model.id)}/install`, { method: 'POST' });
          clearSharedReads();
          model = botTeamDraftModel(card, status); paint();
          document.dispatchEvent(new CustomEvent('jarvis:agents-changed', { detail: {} }));
          toast(`${model.team} is installed`, 'success');
        } catch { refresh(); /* api() already said why; show the draft as it really is now */ }
      });
      actions.append(install);
    }
    if (model.canOpen) {
      const open = el('button', { type: 'button', class: 'btn primary bot-team-open', text: 'Open team' });
      open.addEventListener('click', () => go({ tab: 'botsShell', agentId: model.leadId }));
      actions.append(open);
    }
    if (model.canUndo) {
      const undo = el('button', { type: 'button', class: 'btn quiet bot-team-undo', text: 'Undo' });
      undo.addEventListener('click', async () => {
        const yes = await confirmDialog({ title: `Remove ${model.team}?`, message: 'This deletes the bots, the team and the rooms this install made, with their routines and chats. A bot you added to that team or those rooms since stays, but leaves them.', confirmLabel: 'Remove team' });
        if (!yes) return;
        undo.disabled = true;
        try {
          const status = await api(`/api/bot-lifecycle/team-drafts/${encodeURIComponent(model.id)}/undo`, { method: 'POST' });
          clearSharedReads();
          model = botTeamDraftModel(card, status); paint();
          document.dispatchEvent(new CustomEvent('jarvis:agents-changed', { detail: {} }));
          toast(`${model.team} was removed`, 'success');
        } catch { refresh(); /* api() already said why; show the draft as it really is now */ }
      });
      actions.append(undo);
    }
    actions.hidden = !actions.childElementCount;
    node.replaceChildren(...parts, actions);
  };
  // The draft as it is now: installed, removed or replaced since the card was saved. A draft that is gone (404:
  // another account's, or no longer kept) says so and offers nothing.
  function refresh() {
    api(`/api/bot-lifecycle/team-drafts/${encodeURIComponent(card.draft_id)}`)
      .then(status => { model = botTeamDraftModel(card, status); paint(); })
      .catch(error => { if (/^404:/.test(error?.message || '')) { model = botTeamDraftModel(card, { gone: true }); } paint(); });
  }
  paint();
  refresh();
  return node;
}
