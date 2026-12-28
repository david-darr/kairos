// What a person typed, chose or linked is never lost to a failed read, a refused send or a late save (beta review, 2026-12-24):
// the project dialog, the Workspace's line notes, the viewer's message box, Studio's draft and its editor. node scripts/test_window_keeps_work.cjs
const assert = require('node:assert/strict');
const { Node, document, el, load, between, run, later, wait, suite, page } = require('./fixtures/window-fakes.cjs');
const { check, run: go } = suite('window keeps work');

// -- the project dialog ------------------------------------------------------------------------------------------------
async function projectDialog(documents) {
  const asked = [], open = {};
  const api = async (path, init = {}) => {
    asked.push(`${init.method || 'GET'} ${path}`);
    if (path === '/api/documents') return documents();
    if (path.endsWith('/folder')) return { workspace_dir: null };
    return { id: 'p1', name: 'Garden', instructions: '', document_ids: ['d1', 'd2'] };
  };
  const openPanelDialog = ({ body, footer }) => { const panel = el('div', {}, [body, footer]); document.body.append(panel); open.panel = panel; return { panel, close() { open.closed = true; panel.remove(); } }; };
  const code = between('static/js/views/chat.js', 'async function openProjectModal(', '\n// True while a view opened on a conversation');
  const modal = run(code, { api, openPanelDialog, toast() {}, confirmDialog: async () => true, accountIsAdmin: true, refreshProjectPicker() {}, refreshSessions() {}, activeProjectFilter: null }, 'openProjectModal');
  await modal({ id: 'p1', name: 'Garden', instructions: '', document_ids: ['d1', 'd2'] }, null, { onSaved() {} });
  await wait();
  const press = async text => { await open.panel.querySelectorAll('button').find(b => b.textContent === text).click(); await wait(); };
  return { asked, open, press };
}
check('project: Save after a failed Library read leaves the linked documents alone', async () => {
  const { asked, open, press } = await projectDialog(() => { throw new Error('503: down'); });
  assert.match(open.panel.textContent, /The Library could not load\./); assert.doesNotMatch(open.panel.textContent, /No documents yet/);
  await press('Save');
  assert.ok(asked.includes('PATCH /api/projects/p1'), 'the name and instructions are saved');
  assert.deepEqual(asked.filter(a => a.includes('/documents/')), []); assert.equal(open.closed, true);
});
check('project: with the Library read, an unticked document is unlinked and a ticked one linked', async () => {
  const { asked, open, press } = await projectDialog(async () => [{ id: 'd1', title: 'One' }, { id: 'd2', title: 'Two' }, { id: 'd3', title: 'Three' }]);
  const boxes = open.panel.querySelectorAll('input').filter(i => i.getAttribute('type') === 'checkbox');
  assert.deepEqual(boxes.map(b => b.checked), [true, true, false]);
  boxes[0].checked = false; boxes[2].checked = true; await press('Save');
  assert.deepEqual(asked.filter(a => a.includes('/documents/')).sort(), ['DELETE /api/projects/p1/documents/d1', 'POST /api/projects/p1/documents/d3']);
});

// -- one send, told whether it went ------------------------------------------------------------------------------------
function composer({ draft = '', typing = [], blocked = false, disabled = false, running = false, attachmentsFail = false, queue = null, askFit = async () => null } = {}) {
  const input = Object.assign(new Node('textarea'), { value: draft }), sendBtn = Object.assign(new Node('button'), { disabled }), messages = new Node('div'), strip = new Node('div');
  document.body.append(input, sendBtn, messages, strip);
  const began = [], turns = [], heard = {}, drafts = {}, filesKept = new Map();
  const scope = { composerRefs: { input, sendBtn, messages, attachStrip: strip, ...(queue ? { fitHost: { hidden: true } } : {}) }, chatReferences: { getSelected: () => [], clear() {}, add() {} }, activeSessionId: 's1',
    chatStream: { getInFlight: () => (running ? { status: 'processing' } : null), answerFields: () => ({}) }, activeChatBot: { blocked: () => blocked, answerBy() {} }, chatDraft: { sent() {} }, resetDraft() {}, withReferenceLines: text => text,
    visiblePermission: () => null, draftCard: null, HOLD_LINE: '', toast() {}, queuedBySession: new Map(queue ? [['s1', queue.map(text => ({ text, references: [] }))]] : []), pausedQueues: new Set(), filesKept, askFit,
    readChatDraft: chat => drafts[chat] || '', writeChatDraft: (chat, text) => { drafts[chat] = text; }, renderQueue() {}, renderAttachStrip() {}, imageDataUrl: async () => 'data:', beginTurn: (m, b, turn) => { began.push(turn.text); turns.push(turn); }, arrived: async () => true,
    activeTab: () => ({ id: 't1', route: '/chats/s1' }),
    api: async () => { if (attachmentsFail) throw new Error('422: no'); return {}; }, URL: { createObjectURL: () => 'blob:1', revokeObjectURL() {} },
    document: { addEventListener: (type, fn) => { heard[type] = fn; } } };
  const place = between('static/js/views/chat.js', 'function placeNow(', '\n// Makes the chat, and opens it');
  const send = between('static/js/views/chat.js', 'async function sendMessage(', '\n// The question and its reply');
  const viewer = between('static/js/views/chat.js', "document.addEventListener('kairos:viewer-send'", '\n// chatStream subscriptions made');
  const notes = between('static/js/views/chat.js', 'const sendWorkspaceNotes = event', '\n  const questionHost');
  const view = run(`${place}\n${between('static/js/views/chat.js', 'function stillUnsent(', '\n// What went out')}\nlet stagedAttachments = [...held]; function clearStagedAttachments() { stagedAttachments = []; }\n${send}\n${between('static/js/views/chat.js', 'function sendNextQueued(', '\n// Drives a reply card')}\n${viewer}\n${notes}`, { ...scope, held: typing }, '{ sendMessage, sendNextQueued, staged: () => stagedAttachments, open: chat => { activeSessionId = chat; } }');
  const tell = async (type, detail) => { heard[type]({ detail }); const sent = await detail.sent; await wait(); return sent; };
  return { input, began, turns, drafts, filesKept, view, tell, queued: scope.queuedBySession, strip, sendBtn, messages };
}
const NOTES = 'Two notes on the garden plan';
check('line notes: a send the chat refuses says so, and the draft stays', async () => {
  const chat = composer({ draft: 'half a thought', blocked: true });
  assert.equal(await chat.tell('kairos:send-workspace-notes', { sessionId: 's1', text: NOTES }), false);
  assert.equal(chat.input.value, 'half a thought'); assert.deepEqual(chat.began, []);
});
check('line notes: Send busy for a moment is a refusal too', async () => {
  const chat = composer({ draft: 'half a thought', disabled: true });
  assert.equal(await chat.tell('kairos:send-workspace-notes', { sessionId: 's1', text: NOTES }), false); assert.equal(chat.input.value, 'half a thought');
});
check('line notes: sent, or waiting behind a running reply, counts as sent and keeps the draft', async () => {
  const chat = composer({ draft: 'half a thought' });
  assert.equal(await chat.tell('kairos:send-workspace-notes', { sessionId: 's1', text: NOTES }), true); assert.deepEqual(chat.began, [NOTES]); assert.equal(chat.input.value, 'half a thought');
  const busy = composer({ draft: 'half a thought', running: true });
  assert.equal(await busy.tell('kairos:send-workspace-notes', { sessionId: 's1', text: NOTES }), true); assert.equal(busy.queued.get('s1')[0].text, NOTES); assert.equal(busy.input.value, 'half a thought');
});
check('ask about a picture: refused, the question waits in the composer under what was being typed', async () => {
  const held = { id: 'a1', filename: 'mine.pdf' }, chat = composer({ draft: 'half a thought', typing: [held], attachmentsFail: true });
  await chat.tell('kairos:viewer-send', { sessionId: 's1', text: 'What is this?', staged: [{ id: 'pic', filename: 'p.png' }] });
  assert.equal(chat.input.value, 'half a thought\nWhat is this?'); assert.deepEqual(chat.view.staged().map(item => item.id), ['a1', 'pic']);
});
check('ask about a picture: sent, the draft and its file come back', async () => {
  const held = { id: 'a1', filename: 'mine.pdf' }, chat = composer({ draft: 'half a thought', typing: [held] });
  assert.equal(await chat.tell('kairos:viewer-send', { sessionId: 's1', text: 'What is this?', staged: [{ id: 'pic', filename: 'p.png' }] }), true);
  assert.deepEqual(chat.began, ['What is this?']); assert.equal(chat.input.value, 'half a thought'); assert.deepEqual(chat.view.staged(), [held]);
});

// A message that waited for the reply goes out while the next one is being written.
check('a waiting message goes out: the file attached for the next one stays, with its words', async () => {
  const mine = { id: 'a1', filename: 'mine.pdf' }, chat = composer({ draft: 'look at this', typing: [mine], queue: ['one'] });
  await chat.view.sendNextQueued('s1');
  assert.deepEqual(chat.began, ['one']); assert.deepEqual(chat.turns[0].attachmentIds, []); assert.deepEqual(chat.turns[0].sentAttachments, []);
  assert.deepEqual(chat.view.staged(), [mine]); assert.equal(chat.input.value, 'look at this');
});
check('a button of a connected app: its message goes without the file attached for the next one', async () => {
  const mine = { id: 'a1', filename: 'mine.pdf' }, chat = composer({ typing: [mine], queue: [] });
  await chat.tell('kairos:app-result-act', { sessionId: 's1', act: 'say', text: 'Make it blue' });
  assert.deepEqual(chat.turns.map(turn => [turn.text, turn.attachmentIds]), [['Make it blue', []]]); assert.deepEqual(chat.view.staged(), [mine]);
});
check('a waiting message is refused: it stands above what was being typed, and the file stays', async () => {
  const mine = { id: 'a1', filename: 'mine.pdf' }, chat = composer({ draft: 'half a thought', typing: [mine], queue: ['one'], blocked: true });
  await chat.view.sendNextQueued('s1');
  assert.deepEqual(chat.began, []); assert.equal(chat.input.value, 'one\nhalf a thought'); assert.deepEqual(chat.view.staged(), [mine]);
});
check('written on while the waiting message is on its way: nothing of it is lost, sent or refused', async () => {
  let go; const chat = composer({ draft: 'half a thought', queue: ['one'], askFit: () => new Promise(done => { go = done; }) });
  const sending = chat.view.sendNextQueued('s1'); chat.input.value += ' and more'; go(null); await sending;
  assert.deepEqual(chat.began, ['one']); assert.equal(chat.input.value, 'half a thought\nand more');
  const no = composer({ draft: 'half a thought', queue: ['one'], askFit: () => new Promise((done, fail) => { go = fail; }) });
  const refused = no.view.sendNextQueued('s1').catch(() => {}); no.input.value += ' and more'; go(new Error('500')); await refused;
  assert.deepEqual(no.began, []); assert.equal(no.input.value, 'one and more\nhalf a thought');
});
check('another chat opened while the waiting message is on its way: what was being written waits in its own chat', async () => {
  const mine = { id: 'a1', filename: 'mine.pdf' }; let go;
  const chat = composer({ draft: 'half a thought', typing: [mine], queue: ['one'], askFit: () => new Promise((done, fail) => { go = fail; }) });
  const sending = chat.view.sendNextQueued('s1').catch(() => {}); chat.view.open('s2'); chat.input.value = ''; go(new Error('500')); await sending;
  assert.equal(chat.input.value, '', 'not in the other chat'); assert.deepEqual(chat.view.staged(), []);
  assert.equal(chat.drafts.s1, 'half a thought'); assert.deepEqual(chat.filesKept.get('s1'), [mine]);
});

// -- Studio's Create draft ------------------------------------------------------------------------------------------------
async function create(put, from = null, unsent = null) {
  const calls = [], toasts = [], made = { opened: [] }; let model = null;
  const call = async (path, method = 'GET', body) => {
    calls.push([method, path.split('/').at(-1), body]);
    if (method === 'PUT') return put(body, calls.filter(c => c[0] === 'PUT').length);
    if (path.endsWith('/start')) return { video_id: 'v1' };
    if (path.endsWith('/drafts/unsent-0001')) return unsent;
    return { connections: [{ id: 'one' }, { id: 'two' }] };
  };
  const button = () => new Node('button');
  const { mountCreate } = load('static/js/studioCreate.js', {
    'api.js': { el, toast: text => toasts.push(text), api: async () => ({ packs: [], built_in: [] }) },
    'studioPages.js': { call, icon: () => new Node('i'), button, clock: String, menu() {}, row: button, popover() {} },
    'studioModelCard.js': { createStudioModel: options => { model = options; return { wrap: new Node('span'), paint() {}, close() {} }; } },
    'mascot.js': { createMascot: () => new Node('span') }, 'chatUsageRing.js': { mountUsageRing: () => null }, 'studioChatVideos.js': { FROM_CHAT: '', watchChatVideos: () => () => {}, paintChatVideo() {} },
  }, { localStorage: { getItem: key => (unsent && key.startsWith('kairos:studio-draft') ? 'unsent-0001' : null), setItem() {}, removeItem() {} }, document });
  const host = new Node('div'); document.body.append(host);
  await mountCreate(host, { from, user: 'sam', projects: [], features: { studio_drafts: true }, thumbnail() {}, openProject: id => made.opened.push(id), openPlan() {}, openLibrary() {}, briefChat() {} });
  const idea = host.querySelector('.stu-idea'), type = text => { idea.value = text; return idea.fire('input'); };
  return { calls, toasts, made, idea, type, model: () => model, send: () => host.querySelector('.stu-send').click() };
}
check('Studio: the video is not started when the draft could not be saved', async () => {
  const page = await create(() => { throw Object.assign(new Error('Service unavailable'), { status: 503 }); });
  page.type('A tour of the garden'); await page.send();
  assert.deepEqual(page.calls.filter(c => c[1] === 'start'), []); assert.deepEqual(page.made.opened, []);
  assert.equal(page.toasts.length, 1); assert.match(page.toasts[0], /Not saved/); assert.equal(page.idea.value, 'A tour of the garden');
});
check('Studio: saved, it starts', async () => {
  const page = await create(body => ({ ...body, revision: 1 })); page.type('A tour of the garden'); await page.send();
  assert.equal(page.calls.find(c => c[0] === 'PUT')[2].idea, 'A tour of the garden'); assert.deepEqual(page.made.opened, ['v1']);
});
const FAILED = { id: 'failed-0001', revision: 4, video_id: 'v9', session_id: 's9', idea: 'A soup kitchen on wheels', style: { kind: 'free' }, targets: [{ aspect: '9:16', seconds: 12 }],
  binding: { endpoint_id: 'one' }, references: [{ kind: 'link', url: 'https://example.test/film' }] };
check('Studio: back from a plan that failed, the same idea, style, format and references are a new draft', async () => {
  const page = await create(body => ({ ...body, revision: 1 }), FAILED);
  assert.equal(page.idea.value, 'A soup kitchen on wheels'); assert.deepEqual(page.model().get(), { endpoint_id: 'one' });
  await page.model().set({ endpoint_id: 'two' }); await page.send();
  const saved = page.calls.find(c => c[0] === 'PUT'), { expected_revision, ...body } = saved[2];
  assert.equal(expected_revision, 0, 'a new draft'); assert.notEqual(saved[1], 'failed-0001');
  assert.deepEqual(body, { idea: FAILED.idea, style: FAILED.style, targets: FAILED.targets, binding: { endpoint_id: 'two' }, references: FAILED.references });
  assert.deepEqual(page.made.opened, ['v1']);
});
check('Studio: an idea not sent yet is never written over by one from a failed plan, and that is said', async () => {
  const page = await create(body => body, FAILED, { id: 'unsent-0001', revision: 2, video_id: null, idea: 'A tour of the garden' });
  assert.equal(page.idea.value, 'A tour of the garden'); assert.equal(page.toasts.length, 1); assert.match(page.toasts[0], /not sent yet/);
  const same = await create(body => body, FAILED, { id: 'unsent-0001', revision: 2, video_id: null, idea: FAILED.idea }); assert.deepEqual(same.toasts, []);
  const empty = await create(body => body, FAILED, { id: 'unsent-0001', revision: 2, video_id: null, idea: ' ' }); assert.equal(empty.idea.value, FAILED.idea); assert.deepEqual(empty.toasts, []);
});
check("Studio: a slow save's answer leaves a choice made meanwhile", async () => {
  const slow = later(), page = await create((body, n) => (n === 1 ? slow.promise.then(() => ({ ...body, binding: null, revision: 1 })) : { ...body, revision: n }));
  page.type('A tour'); await wait(900);
  page.model().set({ endpoint_id: 'two' }); slow.done(); await wait();
  assert.deepEqual(page.model().get(), { endpoint_id: 'two' });
  await wait(900); assert.deepEqual(page.calls.filter(c => c[0] === 'PUT').at(-1)[2].binding, { endpoint_id: 'two' }); assert.equal(page.calls.filter(c => c[0] === 'PUT').at(-1)[2].expected_revision, 1);
});

// -- Studio's editor: the Shot tab ------------------------------------------------------------------------------------------
check('editor: the autosave leaves the field being typed in, and draws the tab once it is left', async () => {
  const shotBody = new Node('div'), field = new Node('textarea'), other = new Node('input'), elsewhere = new Node('button'); shotBody.append(field, other); document.body.append(shotBody, elsewhere);
  let drawn = 0;
  const code = between('tabs/studio/view.js', '    // -- the Shot tab after a save --', '    // -- end the Shot tab after a save --');
  const tab = run(code, { shotBody, disposed: false, tab: 'shot', section: 'tl', drawShotTab: () => { drawn++; } }, '{ refreshShotTab }');
  field.focus(); tab.refreshShotTab(); assert.equal(drawn, 0); assert.equal(document.activeElement, field);
  other.focus(); await wait(5); assert.equal(drawn, 0, 'moving to the next field of the tab');
  elsewhere.focus(); await wait(5); assert.equal(drawn, 1); tab.refreshShotTab(); assert.equal(drawn, 2, 'nobody is typing: at once');
  assert.match(between('tabs/studio/view.js', 'loupe: drawLoupe, clock:', '\n'), /refreshShotTab\(\)/);
});
go();
