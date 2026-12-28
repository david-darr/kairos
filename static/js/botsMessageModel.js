// Message bots (host feature bots_message_card; Designs/Bots/Message bots and pinned bots/spec.md): the rules behind the Team map's
// side card, with no page in them. Who is chosen (a bot, a team, Everyone, or "@name" in the message), the words of a result, and
// the sending itself: one message to each bot's own main conversation, a few at once, each bot with one send id for good, so
// trying again can never send twice (core/bot_chat_store.py receipt answers a repeat with the first result).
// The card is botsMessageCard.js; scripts/test_bots_message_card.cjs.
import { taggedBots, tagSlug } from './botsTeamMapModel.js';

const lower = text => String(text || '').trim().toLowerCase();
const nameOf = item => item?.name || 'Bot';
export const botsOf = team => (team?.members || []);

// -- Choosing ------------------------------------------------------------------------------------------------------------
// `ids` holds what was picked; a bot named with @ in the message counts too, unless its chip was taken away (`dropped`) while
// its name is still in the text.
export function createChoice() {
  const ids = new Set(), dropped = new Set();
  let text = '', now = new Set();   // now: who the text names
  const named = data => taggedBots(text, [], data).map(bot => bot.id);
  const chosen = data => {
    const from = new Set([...ids, ...named(data).filter(id => !dropped.has(id))]);
    return data.bots.filter(bot => from.has(bot.id)).map(bot => bot.id);
  };
  return {
    chosen,
    setText(next, data) { text = String(next || ''); now = new Set(named(data)); for (const id of dropped) if (!now.has(id)) dropped.delete(id); },
    set(list, on) { for (const id of list) { if (on) { ids.add(id); dropped.delete(id); } else { ids.delete(id); if (now.has(id)) dropped.add(id); } } },
    only(list) { ids.clear(); dropped.clear(); for (const id of list) ids.add(id); },
    // The message has gone: whoever it went to stays in To, now without the text that named them.
    settle(data) { const all = chosen(data); ids.clear(); dropped.clear(); now.clear(); text = ''; for (const id of all) ids.add(id); },
    keep(data) { for (const id of ids) if (!data.bots.some(bot => bot.id === id)) ids.delete(id); },
  };
}
// A box's state: 'true', 'false', or 'mixed' for some of a team.
export function boxState(members, chosen) {
  const on = members.filter(bot => chosen.includes(bot.id)).length;
  return !on ? 'false' : on === members.length ? 'true' : 'mixed';
}
// To's chips: Everyone; else each whole team as one chip and the other bots by name, in the map's order. A team of one reads as its bot.
export function chips(chosen, data) {
  if (!chosen.length) return [];
  if (data.bots.length > 1 && data.bots.every(bot => chosen.includes(bot.id))) return [{ kind: 'everyone', name: 'Everyone', ids: data.bots.map(bot => bot.id) }];
  return data.departments.flatMap(team => {
    const members = botsOf(team);
    if (members.length > 1 && boxState(members, chosen) === 'true') return [{ kind: 'team', name: team.name, ids: members.map(bot => bot.id) }];
    return members.filter(bot => chosen.includes(bot.id)).map(bot => ({ kind: 'bot', name: nameOf(bot), ids: [bot.id], bot }));
  });
}
// The rows of To's list: Everyone, then each team with its bots; typing (with or without @) keeps the names that match.
export function listRows(data, query = '') {
  const q = lower(query).replace(/^@/, '');
  const hit = name => !q || lower(name).includes(q) || tagSlug(name).includes(q);
  const rows = [];
  if (data.bots.length && hit('Everyone')) rows.push({ kind: 'everyone', name: 'Everyone', note: String(data.bots.length), members: data.bots });
  for (const team of data.departments) {
    const members = botsOf(team);
    if (!members.length) continue;
    if (hit(team.name)) rows.push({ kind: 'team', name: team.name, note: String(members.length), members });
    for (const bot of members) if (hit(nameOf(bot))) rows.push({ kind: 'bot', name: nameOf(bot), note: bot.title || bot.role || '', members: [bot], bot });
  }
  return rows;
}
export const countWords = n => (n ? `${n} ${n === 1 ? 'bot' : 'bots'}` : '');

// -- A result's words ----------------------------------------------------------------------------------------------------
const TRIES = ['', '', 'second', 'third', 'fourth', 'fifth'];
const status = error => Number(error?.status) || Number(/^(\d{3}):/.exec(String(error?.message || ''))?.[1]) || 0;
// Whether the message may have arrived although the answer did not: nothing came back, or the server failed on the way.
export const maybeArrived = error => { const code = status(error); return !code || code >= 500; };
// Why a bot did not get it, in one line that fits its row. `step` is where it stopped: its settings, its chat (found, then
// read), or the message.
export function reason(error, step = 'send') {
  const code = status(error), said = String(error?.message || '');
  if (step === 'settings') return 'Its settings are not saved.';
  if (error?.late) return 'Kairos did not answer.';
  if (!code || [502, 503, 504].includes(code)) return 'Kairos could not be reached.';
  if (code === 401) return 'Sign in again first.';
  if (code === 403) return 'You cannot message it.';
  if (code === 404) return step === 'chat' ? 'This bot is gone.' : 'Its chat is gone.';
  if (code === 409 && /Usage and spend/i.test(said)) return 'Spending limit reached.';
  if (code === 409 && step === 'send') return 'Its chat just changed.';
  if (code === 413) return 'The message is too long.';
  if (code === 422) return 'It was not accepted.';
  if (code === 429) return 'Too many at once.';
  return step === 'chat' ? 'Its chat could not start.' : step === 'read' ? 'Its chat did not open.' : 'Something went wrong.';
}
const good = row => row.state === 'got' || row.state === 'queued';
// The first round of a message is still going out: until it is through, Send waits.
export const going = batch => batch.rows.some(row => row.state === 'sending' && row.tries < 2);
export const settled = batch => batch.rows.every(row => row.state !== 'sending');
export const allSent = batch => batch.rows.every(good);
// Every one of two or more failed for one reason: one button at the top in place of the rows' own.
export const sameFailure = batch => batch.rows.length > 1 && batch.rows.every(row => row.state === 'failed' && row.why === batch.rows[0].why && !!row.unsure === !!batch.rows[0].unsure);
export const againLabel = batch => (batch.rows.length === 2 ? 'Try both again' : 'Try all again');
export function titleOf(batch) {
  const n = batch.rows.length, sent = batch.rows.filter(good).length;
  if (going(batch) || (!sent && !settled(batch))) return `Sending to ${countWords(n)}`;
  if (!sent) return batch.rows.some(row => row.unsure) ? 'Not confirmed' : 'Not sent';
  if (sent < n) return `Sent to ${sent} of ${n}`;
  return n === 1 ? `Sent to ${batch.rows[0].name}` : `Sent to all ${n}`;
}
export function rowWords(row, batch) {
  if (row.state === 'sending') return 'Sending…';
  if (row.state === 'failed') return sameFailure(batch) ? row.why : `${row.unsure ? 'Not confirmed' : 'Not sent'}. ${row.why}`;   // unsure: it may have it (maybeArrived)
  if (row.state === 'queued') return row.waits === 'model-hold' ? 'Sent. Waits for its model.' : 'Sent. Answers after this job.';
  return row.tries < 2 ? 'Got it' : TRIES[row.tries] ? `Got it on the ${TRIES[row.tries]} try` : 'Got it after some tries';
}
// Failed ones first, and they keep that place once they have it; nothing moves while the first round is still going out.
export function rowsInOrder(batch) {
  if (going(batch)) return batch.rows;
  return [...batch.rows.filter(row => row.missed), ...batch.rows.filter(row => !row.missed)];
}
// What the map shows on a bot after a send: check, clock or warning.
export const markOf = row => ({ got: 'check', queued: 'clock', failed: 'circle-alert' }[row.state] || '');

// -- Sending -------------------------------------------------------------------------------------------------------------
export const AT_ONCE = 4, LATE_MS = 30000, READ_AGAIN = 3;
export function createSends({ request, flush = async () => ({ ok: true }), newId = () => crypto.randomUUID(), onChange = () => {}, lateMs = LATE_MS } = {}) {
  const path = id => `/api/agents/${encodeURIComponent(id)}/threads`;
  // One try for one bot. A try that ran out of time is `over`: whatever of it still answers later sends nothing more.
  async function deliver(row, text, turn) {
    const alive = () => { if (turn.over) throw Object.assign(new Error('late'), { late: true }); };
    turn.step = 'settings';
    const saved = await flush(row.id); alive();
    if (saved?.ok === false) throw saved.error || new Error('settings');
    turn.step = 'chat';
    if (!row.sid) {
      let sid = (await request(path(row.id)))?.main_id; alive();
      if (!sid) { sid = (await request(path(row.id), { method: 'POST', body: {} }))?.id; alive(); }
      if (!sid) throw new Error('500: no conversation');
      row.sid = sid;
    }
    for (let read = 1; ; read++) {
      turn.step = 'read';
      const leaf = (await request(`/api/bot-chat/${encodeURIComponent(row.sid)}/state`))?.active_leaf_id || null; alive();
      turn.step = 'send';
      try { return await request(`/api/bot-chat/${encodeURIComponent(row.sid)}/send`, { method: 'POST', body: { text, pressed: false, send_id: row.sendId, expected_leaf_id: leaf } }); }
      catch (error) {
        alive();
        // A bot that is writing moves its chat on between the read and the send: read again, with the same send id.
        if (status(error) === 409 && /changed/i.test(String(error.message)) && read < READ_AGAIN) continue;
        throw error;
      }
    }
  }
  async function attempt(batch, row) {
    const turn = { step: 'settings', over: false };
    let timer = 0;
    try {
      const late = new Promise((_, no) => { timer = setTimeout(() => { turn.over = true; no(Object.assign(new Error('late'), { late: true })); }, lateMs); });
      const answer = await Promise.race([deliver(row, batch.text, turn), late]);
      row.state = answer?.queued ? 'queued' : 'got'; row.waits = answer?.reason || ''; row.why = row.said = '';
    } catch (error) {
      row.state = 'failed'; row.missed = true; row.why = reason(error, turn.step); row.said = String(error?.message || '').replace(/^\d+:\s*/, '');
      if (turn.step === 'send' && maybeArrived(error)) row.unsure = true;
      // The chat it was meant for is gone and never got it: the next try finds the bot's main conversation again. When it may have
      // got it, the chat stays the same for good, for only there does the send id answer for the first try.
      else if (status(error) === 404 && !row.unsure) row.sid = '';
    } finally { clearTimeout(timer); }
    onChange(batch);
  }
  async function run(batch, rows) {
    const waiting = rows.filter(row => row.state !== 'sending' && !good(row));
    for (const row of waiting) { row.state = 'sending'; row.tries++; }
    if (!waiting.length) return batch;
    onChange(batch);
    const next = async () => { while (waiting.length) await attempt(batch, waiting.shift()); };
    await Promise.all(Array.from({ length: Math.min(AT_ONCE, waiting.length) }, next));
    return batch;
  }
  return {
    start(bots, text) {
      const once = [...new Map(bots.map(bot => [bot.id, bot])).values()];
      const batch = { id: newId(), text, rows: once.map(bot => ({ id: bot.id, name: nameOf(bot), bot, sendId: newId(), sid: '', state: 'waiting', tries: 0, missed: false, unsure: false, why: '', said: '', waits: '' })) };
      return { batch, done: run(batch, batch.rows) };
    },
    again: (batch, id = '') => run(batch, batch.rows.filter(row => !id || row.id === id)),
  };
}
