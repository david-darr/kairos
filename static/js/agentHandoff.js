// Shared by every chat surface. Cards finish after the sending turn ends,
// so saved progress and replies are refreshed independently of that stream.
import { api, el, toast } from './api.js';
import { renderMessageBody } from './chatContent.js';
import * as chatStream from './chatStream.js';
import { agentAvatar as dotAvatar } from './agentAvatar.js';
import { renderBotCreatedCard } from './botCreatedCard.js';
import { renderBotChangesCard } from './botChangesCard.js';
import { renderChatArchiveCard } from './chatArchiveCard.js';
import { renderConnectorGrantCard } from './connectorGrantCard.js';
import { renderBotTeamDraftCard } from './botTeamDraftCard.js';
import { renderSettingChangeCard } from './settingChangeCard.js';

const STATUS = { queued: 'Queued', working: 'Working', needs_you: 'Needs you', done: 'Done', failed: 'Failed' };

export function agentAvatar(name, color, id, spec, size = 28) {
  const avatar = dotAvatar({ id: id || name, avatar: spec, color }, size);
  avatar.classList.add('handoff-avatar');
  return avatar;
}

export function renderAgentHandoff(message, sessionId) {
  // A bot made from this conversation (core/bot_maker_tools.py) shares the handoff rows' history and refresh.
  if (message.type === 'bot_created') return renderBotCreatedCard(message);
  // Proposed changes to the person's bots (core/bot_maker_tools.py manage_bots, host feature bot_manage_from_chat).
  if (message.type === 'bot_changes') return renderBotChangesCard(message);
  // Chats to archive, looked over and undone on one card (core/chat_archive_tools.py, host feature chat_archive_from_chat).
  if (message.type === 'chat_archive') return renderChatArchiveCard(message);
  // Connectors proposed for scheduled tasks (request_connector_grant): only the owner on the computer presses Allow.
  if (message.type === 'connector_grant') return renderConnectorGrantCard(message);
  // A setting changed by asking (core/settings_tools.py change_setting, host feature settings_from_chat).
  if (message.type === 'setting_change') return renderSettingChangeCard(message);
  // A bot team drafted in this conversation (core/bot_team_maker.py, 2.3.1), installed from its card.
  if (message.type === 'bot_team_draft') return renderBotTeamDraftCard(message);
  if (message.type !== 'handoff' && !message.agent_id) return null;
  const key = message.type === 'handoff' ? message.id : message.handoff_message_id;
  const card = el('div', { class: 'msg assistant agent-message', 'data-handoff-key': key || '',
    'data-handoff-signature': JSON.stringify(message) });
  const name = message.agent_name || 'Agent';
  const heading = el('div', { class: 'agent-message-heading' }, [agentAvatar(name, message.agent_color, message.agent_id, message.agent_avatar),
    el('span', { text: message.type === 'handoff' ? `Handed to ${name}` : name })]);
  card.append(heading);
  if (message.type === 'handoff') {
    card.classList.add('agent-handoff');
    card.dataset.status = message.handoff_status;
    heading.append(el('span', { class: 'agent-handoff-status', role: 'status', 'data-status': message.handoff_status || 'queued',
      text: STATUS[message.handoff_status] || 'Queued' }));
    if (message.note) card.append(el('div', { class: 'meta agent-handoff-note', text: message.note }));
  } else {
    const body = el('div', { class: 'msg-body' });
    renderMessageBody(body, message.content || '', sessionId, true);
    card.append(body);
    if (message.inbox_item_id && message.question_status === 'open') {
      const form = el('form', { class: 'agent-handoff-answer' });
      const input = el('textarea', { rows: '2', placeholder: `Answer ${name}`, 'aria-label': `Answer ${name}`, required: true });
      const send = el('button', { type: 'submit', class: 'btn', text: 'Answer' });
      form.append(input, send);
      form.addEventListener('submit', async event => {
        event.preventDefault();
        if (!input.value.trim()) return;
        send.disabled = true;
        try {
          await api(`/api/agents/inbox/${encodeURIComponent(message.inbox_item_id)}/answer`, { method: 'POST',
            body: JSON.stringify({ choice: 'reply', text: input.value.trim() }) });
          form.replaceWith(el('div', { class: 'meta', text: 'Answered' }));
        } catch (problem) { toast(problem.message, 'error'); send.disabled = false; }
      });
      card.append(form);
    } else if (message.inbox_item_id) card.append(el('div', { class: 'meta', text: message.question_status === 'dismissed' ? 'Dismissed' : 'Answered' }));
  }
  return card;
}

export function watchAgentHandoffs(messages, getSessionId, onChange = () => {}) {
  let disposed = false;
  let loading = false;
  let lastRun = Date.now();
  const refresh = async () => {
    const id = getSessionId();
    if (disposed || loading || !id || !messages.isConnected) return;
    loading = true;
    lastRun = Date.now();
    try {
      const session = await api(`/api/sessions/${encodeURIComponent(id)}`);
      if (disposed || id !== getSessionId() || !messages.isConnected) return;
      const saved = session.messages || [];
      for (const [index, message] of saved.entries()) {
        const key = ['setting_change', 'handoff', 'bot_created', 'bot_team_draft', 'bot_changes', 'chat_archive', 'connector_grant'].includes(message.type) ? message.id : message.handoff_message_id;
        if (!key) continue;
        const existing = [...messages.children].find(node => node.dataset.handoffKey === key);
        if (existing?.dataset.handoffSignature === JSON.stringify(message)) continue;
        // Keep an answer draft while another part of the run progresses.
        if (existing?.contains(document.activeElement) && message.question_status === 'open') continue;
        const node = renderAgentHandoff(message, id);
        if (!node) continue;
        const follow = messages.scrollHeight - messages.scrollTop - messages.clientHeight < 100;
        if (existing) existing.replaceWith(node);
        else {
          messages.querySelector('.agent-chat-empty')?.remove();
          // A bot card is saved before its turn's reply; once that reply is on screen, it goes above it.
          const replied = ['bot_created', 'bot_team_draft'].includes(message.type) && saved.slice(index + 1).some(m => m.role === 'assistant' && !m.type);
          const reply = replied ? [...messages.querySelectorAll(':scope > .msg.assistant:not(.agent-message):not(.bot-made-card):not(.bot-team-card)')].at(-1) : null;
          messages.insertBefore(node, messages.querySelector(':scope > .msg[aria-busy="true"], :scope > .msg[data-call-reply]') || reply);
        }
        onChange();
        if (follow) messages.scrollTop = messages.scrollHeight;
      }
    } catch { /* the saved transcript is recovered on the next refresh */ }
    finally { loading = false; }
  };
  // Poll fast only while a card on screen is unfinished or a turn is running; a stream
  // event refreshes at turn end, and a 30 s fallback catches anything else. Never while hidden.
  const unfinished = ':scope > .agent-handoff:not([data-status="done"]):not([data-status="failed"])';
  const timer = setInterval(() => {
    if (document.hidden) return;
    const id = getSessionId();
    if (messages.querySelector(unfinished) || (id && chatStream.getInFlight(id)?.status === 'processing') ||
        Date.now() - lastRun >= 30000) refresh();
  }, 2500);
  // A finished turn refreshes; the later tick that only drops the finished run from memory
  // (entry gone, nothing saved changed) does not, or a chat opened then reads its transcript twice.
  const unsubscribe = chatStream.subscribeAll((id, entry) => {
    if (id === getSessionId() && entry && entry.status !== 'processing') refresh();
  });
  return { refresh, dispose() { disposed = true; clearInterval(timer); unsubscribe(); } };
}
