// A bot's profile on its Work card (host features bot_profile_v2 and bot_outward_switches): the last result that was
// checked, this month's spend, what it is doing, and three switches (Post publicly, Spend money, Delete for good) the person
// turns on one by one. Each switch is the person's change to the bot (PUT /api/agents/{id}/outward-switches); a bot cannot
// reach it. Returns the rows to draw, or [] when this Kairos does not have the feature.
import { api } from './api.js';
import { h, row, caps } from './botsChatPage.js';
import { workFeatures } from './botsRoomWork.js';
import { spendLine, verifiedLine, reachLine } from './botsRoomWorkModel.js';

const enc = encodeURIComponent;

export async function profileRows(agentId, refresh = () => {}) {
  const features = await workFeatures();
  if (!features.bot_profile_v2) return [];
  const card = await api(`/api/agents/${enc(agentId)}/profile-card`, { toast: false }).catch(() => null);
  if (!card) return [];
  const out = [caps('Profile', spendLine(card.spend_this_month))];
  out.push(row('check', 'Last verified result', verifiedLine(card.last_verified), null));
  if (card.last_verified?.excerpt) out.push(h('p', { class: 'bv-faint bv-profile-excerpt', text: card.last_verified.excerpt }));
  if (card.pending_decisions) out.push(row('shield', 'Waiting on you', `${card.pending_decisions} decision${card.pending_decisions === 1 ? '' : 's'}`, null));
  if (card.outward_enforced) {
    out.push(caps('Allowed to', 'Off until you turn it on'));
    for (const [key, sw] of Object.entries(card.outward)) {
      const button = h('button', { type: 'button', class: 'bv-outward-switch rd-press', role: 'switch', 'aria-checked': String(!!sw.on), 'data-switch': key, 'aria-label': sw.label, text: sw.on ? 'On' : 'Off',
        onclick: async () => { await api(`/api/agents/${enc(agentId)}/outward-switches`, { method: 'PUT', body: JSON.stringify({ [key]: !sw.on }) }).catch(() => {}); refresh(); } });
      out.push(h('div', { class: 'bv-outward-row' }, [h('span', { text: sw.label }), button]));
    }
  }
  // Host feature bot_edit_impact: what a change to this bot reaches (a change made in Settings checks the same list).
  if (features.bot_edit_impact) {
    const reach = await api(`/api/agents/${enc(agentId)}/edit-impact`, { method: 'POST', body: JSON.stringify({ changes: {} }), toast: false }).catch(() => null);
    if (reach) out.push(row('users', 'A change reaches', reachLine(reach), null));
  }
  // Host feature bot_voice_preview: hear the bot's voice (the local voice only; with none, the typed answer says so).
  if (features.bot_voice_preview && card.voice) out.push(voiceRow(card.voice));
  return out;
}

function voiceRow(voice) {
  const note = h('span', { class: 'bv-row-detail', role: 'status' });
  const button = h('button', { type: 'button', class: 'bv-btn rd-press', 'data-action': 'hear-voice', text: 'Hear it', onclick: async () => {
    button.disabled = true; note.textContent = '';
    try {
      const res = await fetch('/api/bot-voice/preview', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ voice: String(voice.id || voice) }) });
      if (!res.ok) { const out = await res.json().catch(() => ({})); note.textContent = out.unavailable?.reason || 'No sample available.'; return; }
      const audio = new Audio(URL.createObjectURL(await res.blob()));
      audio.addEventListener('ended', () => URL.revokeObjectURL(audio.src), { once: true });
      await audio.play();
    } catch { note.textContent = 'No sample available.'; } finally { button.disabled = false; }
  } });
  return h('div', { class: 'bv-outward-row' }, [h('span', { class: 'bv-faint' }, [h('span', { text: 'Voice' }), note]), button]);
}
