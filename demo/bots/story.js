// The website demo's made-up story: Kip (here "Juniper") and a small team working towards an app launch.
// Sample data only: no real person, company or address.

export const REPLIES = {
  kip: 'Demo reply: in your own Kairos I would act on this, and ask before anything leaves your computer. Here nothing is sent anywhere.',
  other: 'Demo reply: on your own Kairos I would do this with the model you choose and report back here. This page only shows sample work.',
};

const TEAM = [
  { id: 'b-nora', name: 'Nora', role: 'Team lead', color: '#9fb4d8', order: 0, section: 'Orbit team' },
  { id: 'b-pia', name: 'Pia', role: 'Designer', color: '#e7a3a0', order: 1, section: 'Orbit team' },
  { id: 'b-milo', name: 'Milo', role: 'Research', color: '#a8c49a', order: 2, section: 'Orbit team' },
];

const TALK = {
  'b-nora': [['user', 'Where are we on the launch?'], ['assistant', 'Two things left: the store pictures and the price line. Pia has the pictures, Milo is checking what similar apps charge.'], ['user', 'Good. Tell me when both are in.'], ['assistant', 'I will. I put the date at the top of the team notes.']],
  'b-pia': [['user', 'Can the first picture show the calendar view?'], ['assistant', 'Yes. I made two: one light, one dark. The light one reads better at phone size, so I set it first.']],
  'b-milo': [['user', 'What do similar apps charge?'], ['assistant', 'Of the eight I read, five charge between 3 and 5 a month, and three are free with a paid tier. A single price of 4 sits in the middle.']],
  a1: [['user', 'Anything new for me today?'], ['assistant', 'Two new remote roles match your list. I saved both and drafted no replies, as you asked.']],
  a2: [['user', 'Tidy the reference notes when you can.'], ['assistant', 'Done: 14 notes filed, 2 duplicates merged. The list of what moved is in the activity log.']],
};

// What each bot did this week (name, hours ago, cost) and the files it shared (name, hours ago, text).
const WEEK = {
  'b-nora': [['Launch checklist', 3, 1.2], ['Morning stand-up', 20, .9], ['Launch checklist', 27, 1.1]],
  'b-pia': [['Store pictures', 2, 3.4], ['Icon sizes', 46, 1.7]],
  'b-milo': [['Price comparison', 5, 1.1], ['Sources for the store page', 24, .7]],
  a1: [['Morning search', 4, 1.2], ['Morning search', 28, 1.1]],
  a2: [['Sort inbox notes', 1, 0], ['Merge duplicates', 30, 0]],
};
const FILES = {
  'b-nora': [['Launch checklist.md', 3, '# Launch checklist\n\n- [x] Store words\n- [x] Sources checked\n- [ ] Store pictures\n- [ ] Price line\n']],
  'b-pia': [['Picture notes.md', 2, '# Store pictures\n\n1. The calendar, in light. Reads best at phone size.\n2. The same view, in dark.\n']],
  'b-milo': [['Prices compared.csv', 5, 'App,Price a month\nApp A,3\nApp B,4\nApp C,5\nApp D,Free with a paid tier\n'], ['Sources.md', 24, '# Sources\n\nTwo claims on the store page needed a source. Both have one now.\n']],
  a1: [['Matching roles.md', 4, '# New today\n\n- National Research Bureau: Data Engineer\n- Northwind Labs: Platform Engineer\n']],
  a2: [['What moved.md', 1, '# Filed today\n\n14 notes filed, 2 duplicates merged.\n']],
};
const opened = {};
export const filesOf = (id, now) => (FILES[id] || []).map(([name, hours, text]) => ({ name, bytes: text.length, at: now - hours * 3600, shared: false,
  url: opened[id + name] ||= URL.createObjectURL(new Blob([text], { type: 'text/plain;charset=utf-8' })) }));

export function seed({ state, read, mutate, chat, now }) {
  const at = minutes => now - minutes * 60;
  read('/api/agents', {});                                   // builds the store from the demo's own two bots
  const core = state.botsCore;
  const base = core.agents[0];
  for (const bot of TEAM) core.agents.push({ ...structuredClone(base), ...bot, color: bot.color, avatar: { ...base.avatar, color: bot.color.toUpperCase() }, enabled: true, hidden: false, status: 'idle', needs_you: 0, runs_today: 2 });
  Object.assign(core.agents.find(a => a.id === 'a1'), { order: 3, section: 'Desk' });
  Object.assign(core.agents.find(a => a.id === 'a2'), { order: 4, section: 'Desk' });
  for (const [id, lines] of Object.entries(TALK)) {
    let thread = core.threads.find(t => t.agent_id === id && t.thread.main);
    if (!thread) { const made = mutate(`/api/agents/${id}/threads`, 'POST', { title: 'Main' }, {}); thread = core.threads.find(t => t.id === made?.id); }
    if (!thread) continue;
    thread.thread.main = true;
    chat.seed(thread.id, lines.map(([role, content], i) => ({ role, content, ts: at(90 - i * 7) })));
    Object.assign(thread, { message_count: lines.length, preview: lines.at(-1)[1], updated_at: at(20) });
  }
  seedWork({ state, now, at });
  seedRoom({ state, mutate, now });
  // The Inspector: what each conversation's last reply did.
  for (const [i, thread] of core.threads.entries()) {
    const id = `demo-run-${i}`, began = at(30 + i * 9);
    state.botsAttention.runs[thread.id] = [{ id, title: thread.title, started_at: began, ended_at: began + 24, outcome: 'done', model: 'Claude', input_tokens: 5200, output_tokens: 380, cost_usd: 0.03 }];
    state.botsAttention.events[thread.id] = [{ id: `${id}-1`, bot: thread.agent_id, at: began + 4, source: 'tool', data: { run_id: id, type: 'tool', name: 'Read', title: 'Read the notes', duration_s: 3 } }];
  }
  seedKip({ state, read, mutate, chat, now, at });
}

// What the bots have been doing: routines, Kip's tasks, spend and their computers.
function seedWork({ state, now, at }) {
  const note = (id, kind, bot, subject, body, minutes, actions) => ({ id: `item:${id}`, kind, bot, subject, body, at: at(minutes), status: 'open', actions });
  state.botsAttention = { events: {}, runs: {},
    items: [note('i1', 'question', 'a1', "Ready for you: press 'Send' at example.com", 'The form is filled in and waiting on my computer. Shall I leave the last step to you?', 5, ['reply', 'open']),
      note('i2', 'report', 'a1', 'New postings', 'Two new remote roles match: Backend Engineer at Acme, Platform Engineer at Initech.', 58, ['open'])],
    feed: [{ id: 'nt1', kind: 'report', agent_id: 'a1', title: 'New postings', body: 'Two new remote roles match your list.', at: at(58), read: false, pinned: false, target: { tab: 'botsShell', agentId: 'a1' } }] };
  state.botsAutomations = { owning: true, seed: { a: 'b-nora', b: 'b-pia' } };
  state.botsFdWork = { log: [], coming_up: [], up_next: [],
    tasks: [{ id: 'kt1', title: 'Compare three venues for the offsite', state: 'ready_for_review', bot_name: 'Milo', turn_count: 3, created_at: at(16), updated_at: at(10) },
      { id: 'kt2', title: 'Store pictures for the launch', state: 'working', bot_name: 'Pia', turn_count: 1, created_at: at(60), updated_at: at(5) }],
    reports: { kt1: { updates: [{ kind: 'update', text: 'Read the three venue pages', at: at(14) }, { kind: 'update', text: 'Checked the dates against your calendar', at: at(12) },
      { kind: 'update', text: 'The lake house fits all 14 people on the 12th and costs the least.', at: at(10) }] } },
    watch: { state: 'idle', enabled: true, last_check_at: at(5), last_result: 'ok' } };
  // What a bot may use: two connected apps (the checks' list also has a broken one).
  const tool = (name, effect, description = '') => ({ name, effect, description, available: true });
  state.botsGrants = { revisions: {}, hashes: {}, failNext: null, bump: {},
    apps: [{ id: 'gh1', name: 'GitHub', kind: 'mcp', available: true, reason: null, tools: [tool('list_issues', 'read'), tool('create_issue', 'write')] },
      { id: 'google', name: 'Google', kind: 'native', available: true, reason: null, tools: [tool('google_calendar', 'write')] }],
    native: [tool('Bash', 'write', 'Run shell commands.'), tool('Read', 'read', 'Read a file.'), tool('search_sessions', 'read', 'Search past chats.'), tool('send_email', 'write', 'Send an email.')] };
  state.botsUsage = { runs: Object.entries(WEEK).flatMap(([bot_id, list]) => list.map(row => [bot_id, ...row])).map(([bot_id, routine_name, hours, cost_usd], i) => ({ id: `run-${i}`, run_id: `run-${i}`, bot_id, routine_id: `${bot_id}-${routine_name}`, routine_name, at: at(hours * 60), outcome: 'done', cost_usd, tokens: 1000, steps: 1, tools: 0, errors: 0, duration_s: 10 })),
    budget: { monthly_usd: 40, warn_percent: 80 }, prices_override: {}, housekeeping: { event_retention_days: 30, event_size_cap_mb: 500 }, plan: { providers: [] }, writes: [] };
  const computer = (name, running) => ({ phase: running ? 'ready' : 'asleep', running, lease_id: null, taken_over: false, url: 'about:blank', help: null, settled: [], browser_enabled: true, browser_profile: 'own', sites: [], name });
  state.botsDelegation = { assignments: [] };
  state.botsWorkbench = { bots: { 'b-pia': computer('Pia', true), a1: computer('Scout', false) }, profiles: [], settings: { max_running: 2, idle_minutes: 30 }, counter: 0, log: [] };
}

// One room, so Rooms is not empty.
function seedRoom({ state, mutate, now }) {
  state.botsRooms = { listRooms: true };
  const room = mutate('/api/bot-rooms', 'POST', { name: 'Launch room', context: 'Everything for the launch.', bot_ids: ['b-nora', 'b-pia', 'b-milo'],
    default_responder: { kind: 'member', bot_id: 'b-nora' }, setup_done: true }, {});
  const rows = state.botsRooms.messages[room.id] = [];
  const add = (role, bot_id, text) => rows.push({ id: `demo-room-${rows.length}`, room_id: room.id, thread_id: room.threads[0].id, seq: rows.length + 1, role, bot_id, text, kind: 'text',
    reply_to_id: null, send_id: null, run_id: null, turn_id: null, meta: {}, created_at: now - 1800 + rows.length * 90 });
  add('person', null, 'Team, the store page needs its words and pictures this week.');
  add('bot', 'b-nora', 'Milo checks what the page says, Pia makes the pictures, and I put it together.');
  add('bot', 'b-milo', 'Two claims needed a source. Both have one now.');
  add('bot', 'b-pia', 'The first picture is ready: the calendar, in light.');
}

function seedKip({ state, read, mutate, chat, now, at }) {
  mutate('/api/front-desk/ensure', 'POST', {}, {});
  const lane = state.botsFdBot;
  lane.page = { designed: true, notices: true, reminders: true, contact_rules: true, prep_status: true };
  lane.prepStatus = { checked_at: at(5), paused: null };
  lane.contactRules = { sms: false, urgent_call: false };
  lane.today = { date_label: 'Today', sections: [
    { id: 'needs', label: 'Needs you', rows: [{ id: 'm1', text: 'Dana asked whether the 12th still works', note: '', actions: [{ kind: 'draft', label: 'Draft a reply', arg: 'm1' }] }], more: 0, empty: 'Nothing needs you right now.' },
    { id: 'day', label: 'Your day', rows: [{ id: 'event:e1', text: '10:30, Launch check-in', note: 'Video call', actions: [] }], more: 0, empty: 'Nothing on your calendar.' },
    { id: 'mail', label: 'Important emails', rows: [], more: 0, empty: 'No important emails right now.' },
    { id: 'routines', label: 'Routines', rows: [], more: 0, empty: '' }, { id: 'ideas', label: 'Ideas', rows: [], more: 0, empty: '' }], tabs: [] };
  lane.make = { items: [{ id: 'design:d1', kind: 'document', title: 'Weekly update', updated_at: at(10), open: { tab: 'design', id: 'd1' } },
    { id: 'design:d2', kind: 'table', title: 'Venue options', updated_at: at(1500), open: { tab: 'design', id: 'd2' } }], making: [] };
  lane.notices = [{ key: 'n1', kind: 'needs', label: 'Needs you', title: 'Dana is waiting on the date', time_label: '9:41', unread: true },
    { key: 'n2', kind: 'reminder', label: 'Reminder', title: 'Book the train', time_label: 'yesterday', unread: false }];
  lane.reminders = [{ id: 'r1', title: 'Call the venue back', due_at: now - 60, repeat: 'none', when_label: 'Now', status: 'open' },
    { id: 'rem_a', title: 'Launch check-in', due_at: now + 900, repeat: 'none', when_label: '10:15 · today', status: 'open' }];
  lane.decisions = [];
  // Built on first read; then Kip gets a routine of its own, and the samples' usage-limit warning is left out.
  read('/api/bot-automations', {});
  const lately = state.botsAutomations;
  const routines = lately.routines = lately.routines.filter(routine => !['r3', 'r4'].includes(routine.id));
  Object.assign(lately.webhooks[0], { name: 'New sign-up', prompt_template: 'Say hello to each new sign-up.' });
  Object.assign(lately.app[0], { name: 'Email about the offsite', prompt_template: 'Tell me what changed.', problem: null });
  // The checks' own names (a failing sync, a paused digest) read as faults on a website: the same rows, as everyday work.
  const everyday = { r1: ['Morning summary', 'Say what the team is doing today.'], r2: ['Launch list check', 'Check what is left before the launch.'],
    r5: ['Evening digest', 'Sum up the day.'], r6: ['Team stand-up', 'Run the stand-up.'], r7: ['Tidy the picture folder', 'File the finished pictures.'] };
  for (const routine of routines) {
    const [name, prompt] = everyday[routine.id] || [];
    if (name) Object.assign(routine, { name, prompt });
    if (routine.id === 'r2' || routine.id === 'r7') Object.assign(routine, { recent_runs: [], failure_streak: 0 });
  }
  routines.push({ ...structuredClone(routines[0]), id: 'r-kip', agent_id: lane.bot_id, name: 'Morning note', prompt: 'Say what is on today.', recent_runs: [] });
  state.botsAutomations.limit = [];
  mutate('/api/front-desk/companion', 'POST', { name: 'Juniper' }, {});
  mutate('/api/front-desk/onboarding', 'POST', { action: 'skip_all' }, {});
  const main = state.botsCore.threads.find(t => t.agent_id === lane.bot_id && t.thread.main);
  if (!main) return;
  chat.seed(main.id, [
    { role: 'assistant', kind: 'fd_card', type: 'fd_card', fd_kind: 'reminder', fd_key: 'reminder:r1', fd_status: 'open', ts: at(90), fd_data: { title: 'Call the venue back', when_label: 'Now', lines: ['They asked you to confirm Thursday.'], reminder_id: 'r1' } },
    { role: 'user', content: 'Can you compare the three venues for the offsite?', ts: at(16) },
    { role: 'assistant', content: 'On it. I will read each one and check the dates against your calendar.', ts: at(15) },
    { role: 'assistant', content: 'The lake house fits all 14 people on the 12th and costs the least. Shall I hold it until Monday?', ts: at(10) },
    { role: 'user', content: 'Yes, hold it.', ts: at(9) },
    { role: 'assistant', content: 'Held until Monday. I will remind you on Sunday evening.', ts: at(8) },
  ]);
  Object.assign(main, { message_count: 6, preview: 'Held until Monday. I will remind you on Sunday evening.', updated_at: at(8) });
}
