// A preview of the 2.4.0 Bots pages for hand testing: the real UI (static/) over the same in-memory backends the Bots
// checks use (demo/fixtures.js and scripts/fixtures/bots-*-backend.cjs), with the Bots host features on and sample bots
// seeded. Nothing reaches a real Kairos and no model is called.
//   node scripts/bots-preview.cjs [--port 8473]     then open http://127.0.0.1:<port>/bots
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { isAppPagePath } = require('./app-page-policy.cjs');

const root = path.resolve(__dirname, '..');
const port = Number((process.argv.find(a => a.startsWith('--port=')) || '').slice(7) || process.argv[process.argv.indexOf('--port') + 1] || 8473);
if ([8430, 8440].includes(port)) throw new Error('8430 and 8440 belong to real Kairos copies');
const now = Date.now() / 1000;
const state = { empty: false };
const { fixture, mutate, media, data } = require('../demo/fixtures.js')({ now, state });
const backends = fs.readdirSync(path.join(__dirname, 'fixtures')).filter(f => /^bots-.+-backend\.cjs$/.test(f)).sort()
  .map(f => require('./fixtures/' + f)({ state, data, now }));
const bots = call => { for (const b of backends) { const a = call(b); if (a !== undefined) return a; } return undefined; };

state.botsLive = true;
state.hostFeatures = { bots_redesign: true, bots_briefing: true, bots_room_review: true, bots_make_page: true };
function seed() {
  bots(b => b.read?.('/api/agents', {}));
  const store = state.botsCore;
  const seat = (id, fields) => { const found = store.agents.find(a => a.id === id); if (found) Object.assign(found, fields); else store.agents.push({ ...store.agents[0], id, ...fields }); };
  const t = Math.floor(now);
  seat('b-nora', { name: 'Nora', role: 'Team lead', color: '#9fb4d8', status: 'working', needs_you: 0, status_detail: 'Orbit launch', progress: { title: 'Orbit launch', done: 2, total: 3 }, enabled: true, hidden: false, order: 0, section: 'Orbit team', avatar: { version: 4, character: 'ajar', shape: 'ghost', color: '#B9D2E3', eyes: 'pill', glasses: 'none', extra: 'none', texture: 'flat' } });
  seat('b-pia', { name: 'Pia', role: 'Designer', color: '#e7a3a0', status: 'needs_you', needs_you: 1, enabled: true, hidden: false, order: 1, section: 'Orbit team', avatar: { version: 4, character: 'ajar', shape: 'scallop', color: '#D99A92', eyes: 'pill', glasses: 'none', extra: 'none', texture: 'flat' } });
  seat('b-milo', { name: 'Milo', role: 'Research', color: '#a8c49a', status: 'idle', needs_you: 0, enabled: true, hidden: false, order: 2, section: 'Orbit team', avatar: { version: 4, character: 'ajar', shape: 'round', color: '#B5C7A5', eyes: 'pill', glasses: 'none', extra: 'sprig', texture: 'flat' } });
  seat('b-indigo', { name: 'Indigo', role: 'Editor', color: '#8d86b8', status: 'off', needs_you: 0, enabled: false, hidden: false, order: 3, avatar: { version: 4, character: 'ajar', shape: 'dome', color: '#A7A3C9', eyes: 'pill', glasses: 'none', extra: 'none', texture: 'flat' } });
  seat('a1', { name: 'Scout', role: 'Job postings', color: '#d9b260', status: 'needs_you', needs_you: 1, enabled: true, hidden: false, order: 4, section: 'Desk', avatar: { version: 4, character: 'ajar', shape: 'squircle', color: '#D9B260', eyes: 'pill', glasses: 'none', extra: 'none', texture: 'flat' } });
  seat('a2', { name: 'Archivist', role: 'Files notes', color: '#b9d2e3', status: 'working', needs_you: 0, status_detail: 'Sorting inbox notes', enabled: true, hidden: false, order: 5, section: 'Desk', avatar: { version: 4, character: 'ajar', shape: 'round', color: '#B9D2E3', eyes: 'pill', glasses: 'none', extra: 'none', texture: 'flat' } });
  state.botsRooms = { listRooms: true };   // the rooms backend fills it; seedRoom() makes Orbit team through it
  state.botsAutomations = { owning: true, seed: { a: 'a1', b: 'a2' } };
  const item = (id, kind, bot, subject, body, ago, actions, status = 'open') => ({ id, kind, bot, subject, body, at: t - ago, status, actions });
  state.botsAttention = state.botsAttention || {};
  state.botsAttention.items = [
    item('item:cover', 'review', 'b-pia', 'Cover 4 is ready to review', 'The title moved up 18 px. Nora checked the date and colours.', 600, ['approve', 'reply']),
    item('item:postings', 'question', 'a1', 'Two new postings match', 'Backend Engineer at Acme, Platform Engineer at Initech', 2400, ['reply', 'close']),
    item('item:ring', 'approval', 'b-nora', 'Keep the ring clear in every cover?', 'From cover 4 · expires after launch', 4200, ['allow', 'deny']),
    item('item:weekly', 'report', 'a2', 'Weekly summary of notes', '14 notes filed, 3 merged', 8000, ['reply', 'open']),
    item('item:facts', 'report', 'b-milo', 'Launch facts checked', 'Date and venue match the brief', 90000, ['reply', 'open']),
    item('item:apps', 'report', 'a1', 'Applications this week', '', 95000, ['reply', 'open']),
    item('item:brief', 'review', 'b-nora', 'Launch brief, page 1', '', 100000, [], 'resolved'),
  ];
  state.botsAttention.prefs = { 'item:apps': { read: true } };
  // The cover under review, as the board shows it: a sun on the night sky (the backend's picture is /api/bot-attention/inbox/<id>/picture).
  const cover = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 240 152"><rect width="240" height="152" fill="#211a15"/><circle cx="172" cy="76" r="52" fill="#b86a2c"/><circle cx="172" cy="76" r="44" fill="#e9a04a"/><circle cx="172" cy="76" r="36" fill="#f6dfaa"/></svg>';
  state.botsAttention.items[0].picture = { url: 'data:image/svg+xml,' + encodeURIComponent(cover), alt: 'Cover 4' };
  state.botsAttention.items[6].outcome_label = 'Approved';
}
seed();
// Kip, named and set up, with its page as designed (host feature kip_page, read from the companion record), so Bots sits
// beside the current Kip. The same sample as scripts/bots-kippage-checks.cjs.
function seedKip() {
  const NOW = Math.floor(now);
  const post = (route, body) => bots(b => b.mutate?.(route, 'POST', body, {}));
  post('/api/front-desk/ensure', {});
  Object.assign(state.botsFdBot, {
    page: { designed: true, notices: true, reminders: true },
    notices: [{ key: 'n1', kind: 'needs', label: 'Needs you', title: 'Mara is waiting on the launch date', time_label: '9:41', unread: true },
      { key: 'n2', kind: 'reminder', label: 'Reminder', title: 'Call the venue', time_label: 'yesterday', unread: false }],
    reminders: [{ id: 'rem_a', title: 'Launch check-in', due_at: NOW + 900, repeat: 'none', when_label: '10:15 · today', status: 'open' }],
  });
  post('/api/front-desk/companion', { name: 'Juniper' });
  post('/api/front-desk/onboarding', { action: 'skip_all' });
  const main = bots(b => b.read?.('/api/front-desk/companion', {}))?.main_thread_id;
  if (main) require('./fixtures/bots-chat-backend.cjs').latest?.seed(main, [
    { role: 'user', content: 'Can you compare the three venues for the offsite?', ts: NOW - 960 },
    { role: 'assistant', content: 'On it. I will read each one and check the dates against your calendar.', ts: NOW - 950 },
    { role: 'assistant', kind: 'fd_card', type: 'fd_card', fd_kind: 'checkin', fd_key: 'checkin:c1', fd_status: 'open', ts: NOW - 120,
      fd_data: { title: 'Dana replied about the venue', lines: ['She can do the 12th and asked whether 14 people is final.'] } }]);
}
try { seedKip(); } catch (error) { console.log('Kip sample not seeded:', error.message); }

// Pia's conversations as the chat boards draw them (the sample of scripts/bots-chat24-checks.cjs); Nora gets one too.
const COVER = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 460 260"><rect width="460" height="260" fill="#211a15"/><circle cx="330" cy="130" r="94" fill="#7a3f22"/><circle cx="330" cy="130" r="80" fill="#e9a04a"/><circle cx="330" cy="130" r="66" fill="#f6dfa8"/></svg>';
function seedChats() {
  const chat = require('./fixtures/bots-chat-backend.cjs').latest;
  const thread = (agent, title) => bots(b => b.mutate?.(`/api/agents/${agent}/threads`, 'POST', { title }, {}))?.id;
  const sid = thread('b-pia', 'Launch cover');
  const older = thread('b-pia', 'Pitch deck pictures');
  thread('b-pia', 'Story tiles');
  chat?.root?.();
  chat?.seed(sid, [
    { role: 'user', content: 'Can you make a launch cover for Kairos?' },
    { role: 'assistant', content: "Here's a first pass. I kept the ring clear and used the launch palette.",
      attachments: [{ id: 'att-cover3', name: 'Cover 3.png', filename: 'Cover 3.png', mime: 'image/png', url: '/chat-files/aaaaaaaaaaaaaaaaaaaaaaaa', created_at: Math.floor(now) - 600 }] },
    { role: 'user', content: 'Can you bring the title up a little?' },
    { role: 'assistant', content: "Yes. I'll keep the ring clear and leave the colour alone." },
    // The three voice notes of the board (Seventh set): closed, transcript open, unavailable.
    { role: 'assistant', kind: 'voice_note', display_only: true, content: 'Voice note', voice_note: { url: '/api/bot-voice/notes/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa1/audio', transcript_url: '/api/bot-voice/notes/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa1/transcript', seconds: 42 } },
    { role: 'assistant', kind: 'voice_note', display_only: true, content: 'Voice note', voice_note: { url: '/api/bot-voice/notes/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa2/audio', transcript_url: '/api/bot-voice/notes/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa2/transcript', seconds: 42 } },
    { role: 'assistant', kind: 'voice_note', display_only: true, content: 'Voice note', voice_note: {} },
  ]);
  state.botsVoice = { ...(state.botsVoice || {}), notes: { 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa1': { transcript: 'The cover is ready. I moved the title up and kept the ring clear.' }, 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa2': { transcript: 'Two covers to choose from; the second has the darker ring.' } } };
  chat?.seed(older, [{ role: 'user', content: 'Pictures for the deck' }, { role: 'assistant', content: 'Six pictures, one per slide.' }]);
  const nora = thread('b-nora', 'Orbit launch');
  chat?.seed(nora, [{ role: 'user', content: 'Where are we on the launch?' }, { role: 'assistant', content: 'Two of three steps are done. Pia is finishing the cover.' }]);
}
try { seedChats(); } catch (error) { console.log('Chat sample not seeded:', error.message); }

// Orbit team's room, as scripts/bots-room24-checks.cjs makes it.
function seedRoom() {
  const room = bots(b => b.mutate?.('/api/bot-rooms', 'POST', { name: 'Orbit team', context: 'Orbit launch', bot_ids: ['b-nora', 'b-pia', 'b-milo'],
    default_responder: { kind: 'member', bot_id: 'b-nora' }, setup_done: true }, {}));
  if (!room?.id) return;
  const rows = state.botsRooms.messages[room.id] ||= [], tid = room.threads[0].id, at = Math.floor(now) - 1200;
  const add = (role, botId, text) => rows.push({ id: `m-pv-${rows.length + 1}`, room_id: room.id, thread_id: tid, seq: rows.length + 1, role, bot_id: botId, text, kind: 'text',
    reply_to_id: null, send_id: null, run_id: null, turn_id: null, meta: {}, created_at: at + rows.length * 60 });
  add('person', null, 'Team, we need the launch cover by Friday.');
  add('bot', 'b-nora', 'Milo checks the facts, Pia draws, Indigo edits the caption.');
  add('bot', 'b-pia', 'Cover 4 is up: the title sits 18 px higher.');
}
try { seedRoom(); } catch (error) { console.log('Room sample not seeded:', error.message); }

// The plain demo answers these empty when no Bots backend does (as ui-smoke.cjs does).
const idle = {
  '/api/bot-attention/notifications': { rows: [], unread: 0 }, '/api/bot-attention/needs-you': { rows: [] }, '/api/bot-pulse': {},
  '/api/bot-automations': { items: [] }, '/api/bot-limit-resets': { endpoints: [] }, '/api/bot-cards': { cards: [], pending: 0 },
  '/api/bot-automation-changes': { changes: [] }, '/api/auth/recovery': { email: null },
  '/api/front-desk/state': { bot_id: 'front-desk', main_thread_id: '', connected: {}, needs_input_count: 0 },
  '/api/bot-team/map': { departments: [], members: [], bots: [], rooms: [], handoffs: [] },
  '/api/bot-lifecycle/templates': { teams: [], ready: [] },
};
const mime = { '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.html': 'text/html', '.png': 'image/png',
  '.svg': 'image/svg+xml', '.webp': 'image/webp', '.jpg': 'image/jpeg', '.woff2': 'font/woff2', '.json': 'application/json', '.wasm': 'application/wasm' };

http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  const query = Object.fromEntries(url.searchParams);
  if (url.pathname.startsWith('/api/')) {
    if (url.pathname === '/api/bot-pulse/features') { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(state.hostFeatures)); return; }
    if (/\/events$/.test(url.pathname)) { res.writeHead(200, { 'Content-Type': 'text/event-stream' }); res.write(': idle\n\n'); return; }
    try {
      if (req.method === 'GET') {
        const file = media(url);
        if (file) { res.setHeader('Content-Type', file.type); res.end(file.base64 ? Buffer.from(file.base64, 'base64') : file.body); return; }
        let answer = bots(b => b.read?.(url.pathname, query));
        if (answer?._audioWav) { res.writeHead(200, { 'Content-Type': 'audio/wav' }); res.end(Buffer.from(answer._audioWav, 'base64')); return; }
        if (answer === undefined) answer = idle[url.pathname];
        if (answer === undefined) answer = fixture(url);
        res.setHeader('Content-Type', 'application/json');
        if (answer?._status) res.statusCode = answer._status;
        res.end(JSON.stringify(answer ?? null));
      } else {
        let body = ''; for await (const chunk of req) body += chunk;
        let parsed = {}; try { parsed = JSON.parse(body); } catch {}
        const answer = bots(b => b.mutate?.(url.pathname, req.method, parsed, query)) ?? mutate(url.pathname, req.method, parsed, query);
        res.setHeader('Content-Type', 'application/json');
        if (answer?._status) res.statusCode = answer._status;
        res.end(JSON.stringify(answer ?? {}));
      }
    } catch (error) { res.writeHead(404, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ detail: 'Missing fixture: ' + error.message })); }
    return;
  }
  if (url.pathname.startsWith('/chat-files/')) { res.setHeader('Content-Type', 'image/svg+xml'); res.end(COVER); return; }
  const file = path.resolve(root, isAppPagePath(url.pathname) ? 'static/index.html' : '.' + decodeURIComponent(url.pathname));
  if (!file.startsWith(path.join(root, 'static') + path.sep)) { res.writeHead(404); res.end(); return; }
  try {
    res.setHeader('Content-Type', mime[path.extname(file)] || 'application/octet-stream');
    res.setHeader('Cache-Control', 'no-store');
    res.end(fs.readFileSync(file));
  } catch { res.writeHead(404); res.end(); }
}).listen(port, '127.0.0.1', () => console.log(`Bots preview: http://127.0.0.1:${port}/bots`));
