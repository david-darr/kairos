// A read that failed is never shown as "nothing", "off" or "gone", and a press that failed says so (beta review, 2026-12-24).
// node scripts/test_window_failed_reads.cjs
const assert = require('node:assert/strict');
const { Node, document, el, load, between, run, wait, suite } = require('./fixtures/window-fakes.cjs');
const { check, run: go } = suite('window failed reads');
const down = () => { throw new Error('503: Service unavailable'); }, gone = () => { throw new Error('404: Not found'); }, dropped = () => { throw new TypeError('Failed to fetch'); };

// -- the cards for made things ---------------------------------------------------------------------------------------------
const deliverables = api => load('static/js/chatDeliverableCard.js', { 'api.js': { api, el }, 'chatFileMarks.js': { fileMark: () => new Node('i') }, 'makesFeatures.js': { makesFeatures: async () => ({}), forgetMakesFeatures() {} },
  'chatDeliverableModel.js': load('static/js/chatDeliverableModel.js') });
const cardsOf = D => ({ make: () => D.makeCard({ sessionId: 's1', makeId: 'm1', title: 'Garden plan', open() {} }), design: () => D.designCard({ designId: 'g1', title: 'Garden plan', open() {} }), video: () => D.videoCard({ videoId: 'v1', title: 'Garden plan', studio() {} }) });
check('a made thing is "no longer available" only when it is gone', async () => {
  for (const kind of ['make', 'design', 'video']) {
    const missing = cardsOf(deliverables(async () => gone()))[kind](); await wait(5); assert.match(missing.textContent, /NO LONGER AVAILABLE/, kind);
    for (const fail of [down, dropped]) {
      const card = cardsOf(deliverables(async () => fail()))[kind](); await wait(5);
      assert.doesNotMatch(card.textContent, /NO LONGER AVAILABLE/, kind); assert.match(card.textContent, /COULD NOT LOAD/, kind);
    }
  }
});
check('Retry on such a card reads it again', async () => {
  const answers = { '/api/makes/m1': { type: 'document', title: 'Garden plan', latest: 1, versions: [] }, '/api/makes/m1/versions/1': { content: '# Beds' }, '/api/designs/g1': { title: 'Garden plan', version: 2, boards: { one: {} } },
    '/api/videos/v1': { title: 'Garden plan', beats: [] }, '/api/system/custom-tabs': [], '/api/tab-studio/videos/v1/resources': {} };
  for (const kind of ['make', 'design', 'video']) {
    let fail = true; const card = cardsOf(deliverables(async path => (fail ? down() : answers[path])))[kind](); await wait(5);
    fail = false; await card.querySelectorAll('button').find(b => b.textContent === 'Retry').click(); await wait(5);
    assert.doesNotMatch(card.textContent, /COULD NOT LOAD/, kind); assert.ok(card.querySelectorAll('button').some(b => b.textContent === 'Open'), kind);
  }
});
check("an app without a picture shows its placeholder; only a picture that failed to render says so", async () => {
  for (const [why, failed] of [['No picture', false], ['The picture failed', true]]) {
    const D = deliverables(async path => { if (path.includes('/thumb')) throw new Error(`404: ${why}`); return { type: 'app', title: 'Seed counter', latest: 2, versions: [] }; });
    const card = cardsOf(D).make(); await wait(5); await card.querySelector('.dv-shot').fire('error'); await wait(5);
    assert.equal(card.dataset.state === 'failed', failed, why); assert.equal(/couldn't render/.test(card.textContent), failed, why);
    if (!failed) { assert.match(card.querySelector('.dv-window-empty').textContent, /Seed counter/); assert.match(card.textContent, /Saved/); }
  }
});

// -- Studio's Content --------------------------------------------------------------------------------------------------------
const toasts = [], M = load('static/js/studioContentModel.js');
const V2 = load('static/js/studioContentV2.js', { 'api.js': { el, toast: text => toasts.push(text), openPanelDialog() {} }, 'icons.js': { ICONS: {} }, 'studioContentModel.js': M });
check('Content: a button and a switch that failed say why', async () => {
  toasts.length = 0; await V2.gold('Approve', async () => down()).click(); assert.deepEqual(toasts, ['Service unavailable']);
  const box = V2.toggle('Pause team', false, async () => down()); box.checked = true; await box.fire('change'); assert.equal(box.checked, false); assert.deepEqual(toasts, ['Service unavailable', 'Service unavailable']);
  toasts.length = 0; const no = V2.toggle('Pause team', false, async () => false); no.checked = true; await no.fire('change'); assert.deepEqual([no.checked, toasts.length], [false, 0], 'Cancel is not a failure');
});
const content = 'static/js/studioContent.js';
check('Content: the Team page is not drawn with its switches off when they could not be read', async () => {
  const team = async (readHandsOff, data, get = down) => {
    let shown = null; const code = `${between(content, 'function pageViews(ctx) {', '\n      setup: () => V2.setupPage')}\n}; }`;
    const views = run(code, { data, get: async path => get(path), page: null, features: {}, M, V2: { teamPage: (ctx, t) => { shown = t; return []; } }, __import: async () => ({ readHandsOff }), setupSteps: () => [], setRoutines() {}, runCycle() {}, draw() {} }, 'pageViews({})');
    await views.team(); return shown;
  };
  const whole = () => ({ settings: { batch_approval: true }, setup: { team: { bots: [] } }, channels: [], failed: [] });
  await assert.rejects(team(async () => down(), whole()), /503/); await assert.rejects(team(async () => dropped(), whole()), /fetch/);
  assert.equal((await team(async () => gone(), whole())).handsOff, false, 'an older Kairos has none: off');
  assert.deepEqual(await team(async () => ({ on: true, paused: true }), whole()).then(t => [t.handsOff, t.paused, t.batch]), [true, true, true]);
  await assert.rejects(team(async () => ({ on: true }), { ...whole(), settings: {}, failed: ['settings'] }), /503/, 'nor the third switch');
  const late = { ...whole(), settings: {}, failed: ['settings'] }; assert.equal((await team(async () => ({ on: true }), late, () => ({ batch_approval: true }))).batch, true, 'Try again reads it'); assert.deepEqual(late.failed, []);
});
check('Content: a video whose notes could not be read cannot be approved past its question', async () => {
  let shown = null; const code = between(content, 'async function watchPageView(ctx) {', '\n  // The style\'s sample beside');
  const view = get => run(code, { data: { approvals: [{ id: 4, title: 'Beds' }] }, page: { arg: 4 }, get: async () => get(), M, V2: { watchPage: (ctx, w) => { shown = w; } } }, 'watchPageView');
  await assert.rejects(view(down)({}), /503/); assert.equal(shown, null);
  await view(() => ({ notes: [{ id: 1 }] }))({}); assert.equal(shown.notes.length, 1);
});

// -- the Workspace card --------------------------------------------------------------------------------------------------------
const pane = 'static/js/chatWorkspacePane.js', LINE = /The changes could not be read\. They are read again after the next reply\./;
function repository(read) {
  const changesView = new Node('div'), calls = { read: 0 }; document.body.append(changesView);
  const state = { mode: 'changes', repo: undefined, repoActions: false, commitDraft: '', changes: { files: [], turns: [] }, rootId: 'folder', rootPath: '/garden', showChanges: new Set() };
  const code = `${between(pane, 'let repoTicket = 0', '\n  // Discard all (and Discard one file)')}\n${between(pane, 'function paintChanges() {', '\n    const byPath = new Map();')} }`;
  const out = run(code, { state, changesView, read: async () => { calls.read++; return read(calls.read); }, disposed: false, rootQuery: () => '', current: { refresh() {} }, newFile: {}, tree: { setRepo() {} }, paintHead() {}, render() {}, working: { paintChanges: () => false, afterChanges() {} },
    initializing: false, icon: () => new Node('i'), COMMIT_ICON: '', place: () => ({}), offerLaunch: () => false, baseName: p => p, dirName: () => '', tabKey: String, askDiscardAll() {}, goto() {}, api: async () => ({}), base: '', toast() {} }, '{ loadRepo, paintChanges }');
  return { ...out, state, calls, view: changesView };
}
const REPO = { folder: '/garden', repo: { name: 'garden', branch: 'main' }, files: [{ path: 'beds.md', status: 'M', added: 1, removed: 0 }], totals: {} };
check('Changes: a repository that could not be read says so, once, and is read again later', async () => {
  const card = repository(n => (n === 1 ? down() : REPO));
  card.paintChanges(); await wait(5); assert.match(card.view.textContent, LINE); assert.equal(card.calls.read, 1);
  await card.loadRepo(); assert.ok(card.view.querySelector('.cw-repo-commit'));
});
check('Changes: a failed read again leaves the list, Commit and editing as they were', async () => {
  const card = repository(n => (n === 1 ? REPO : dropped())); await card.loadRepo(); await card.loadRepo();
  assert.ok(card.view.querySelector('.cw-repo-commit')); assert.equal(card.state.repoActions, true);
});
check('Changes: no such route, or a folder that is no repository, shows this chat\'s own changes', async () => {
  for (const answer of [gone, () => ({ folder: '/garden', repo: null })]) { const card = repository(answer); await card.loadRepo(); assert.match(card.view.textContent, /Nothing has changed in this chat yet/); }
});
check('the commit message keeps the focus, the caret and its words while the list is drawn again', async () => {
  const card = repository(() => REPO); await card.loadRepo();
  const box = card.view.querySelector('.cw-repo-message'); box.focus(); box.value = 'Move the beds'; await box.fire('input'); box.setSelectionRange(4, 7);
  await card.loadRepo(); const now = card.view.querySelector('.cw-repo-message');
  assert.notEqual(now, box); assert.equal(document.activeElement, now); assert.equal(now.value, 'Move the beds'); assert.deepEqual([now.selectionStart, now.selectionEnd], [4, 7]);
  document.body.focus(); await card.loadRepo(); assert.equal(document.activeElement, document.body, 'and never takes it');
});
check('This turn: a failed read is not "changed no file"', async () => {
  const file = 'static/js/chatWorkingFiles.js', shown = async (read, before = null) => {
    const p = { state: { mode: 'changes', rootId: 'folder' }, changesView: new Node('div'), read: async () => read(), paintChanges: () => made.paintTurn() }; document.body.append(p.changesView);
    const code = `let turnTicket = 0, areaOrder = [];\n${between(file, 'async function loadTurn() {', '\n  const seg = ')}\n${between(file, 'function paintTurn() {', '\n    const entry = chatStream')} }`;
    const made = run(`let turnData = before;\n${code}`, { before, p, disposed: false, scope: { turn: 't1', filter: 'all', open: null }, M: { filterCounts: () => ({}), stableAreas: () => [] }, statusOf: () => null, seg: () => new Node('span'), showSwitch: () => new Node('span') }, '{ loadTurn, paintTurn, data: () => turnData }');
    await made.loadTurn(); return { text: p.changesView.textContent, data: made.data() };
  };
  assert.match((await shown(down)).text, LINE); assert.match((await shown(() => ({ found: false }))).text, /This turn changed no file/); assert.match((await shown(gone)).text, /This turn changed no file/);
  const had = { found: true, turn: { files: [{ path: 'beds.md' }] }, areas: [] }; assert.equal((await shown(dropped, had)).data, had, 'the files on show stay');
});

// -- the Chats list --------------------------------------------------------------------------------------------------------------
async function chats(api) {
  const kept = {}; const H = load('static/js/chatHistoryPopout.js', { 'api.js': { api, apiRecent: api, el, confirmDialog() {}, modelMark: () => new Node('i') }, 'chatStream.js': { listInFlight: () => [], subscribeAll: () => () => {} },
    'chatTrash.js': { chatTrashToggle: () => ({ button: new Node('button'), isOpen: () => false, sync() {}, dispose() {} }), chatTrashChanged() {} }, 'chatFamilyTree.js': { familyBlocks: () => new Map(), onFoldChange: () => () => {} }, 'redesignConversations.js': { conversationGroups: () => [] },
    'chatArchive.js': { archiveOn: async () => false, icon: () => new Node('i'), placeArchiveNotice() {}, ARCHIVE_EVENT: 'a' }, 'chatBot.js': { chatBotIsOn: () => false, BOT_EVENT: 'b' }, 'motionTokens.js': { motionMs: () => 0 } }, { localStorage: { getItem: () => null, setItem() {} } });
  await H.openChatHistory({ switchTab() {} }); const panel = document.getElementById('rd-history'); kept.chats = panel.textContent; await panel.querySelector('[data-mode="projects"]').click(); kept.projects = panel.textContent; H.closeChatHistory(); return kept;
}
check('Chats: a list that could not be read is not "No chats yet"', async () => {
  const bad = await chats(async () => down()); assert.match(bad.chats, /Chats could not load\./); assert.doesNotMatch(bad.chats, /No chats yet/); assert.match(bad.projects, /Projects could not load\./); assert.doesNotMatch(bad.projects, /No projects yet/);
  document.body.replaceChildren(); const none = await chats(async () => []); assert.match(none.chats, /No chats yet/); assert.match(none.projects, /No projects yet/);
});

// -- which features are on --------------------------------------------------------------------------------------------------------
check('a feature check that failed is asked again; an answer, or no such route, is kept', async () => {
  const on = { on: ['x', 'home_scenes'], x: true, bots_redesign: true, chat_calls: true, deliverable_cards: true, side_card: true, evict_hidden: true, reply_media: true, turn_card: true }, has = f => (f.has ? f.has('x') : !!f.x);
  const cases = {
    'makesFeatures.js': m => m.makesFeatures().then(has), 'callFeatures.js': m => m.callFeatures().then(has), 'fieldFeatures.js': m => m.fieldFeatureOn('x'), 'botsRoomWork.js': m => m.workFeatures().then(has), 'usageScreens.js': m => m.usageFeatures().then(has),
    'chatCall.js': m => m.chatCallsOn(), 'chatMediaFeatures.js': m => m.loadMediaFeatures().then(f => f.reply_media), 'chatWorkingFiles.js': m => m.workingFeatures('s1').then(f => f.turn_card),
    'botsRedesign.js': m => m.botsRedesignReady(), 'homeScenes.js': m => m.loadHomeScenes(),
    'chatDeliverableCard.js': m => m.deliverablesOn(), 'makesSideCard.js': m => m.sideCardOn(), 'studioPages.js': m => m.studioFeatures().then(has),
  };
  for (const [file, ask] of Object.entries(cases)) for (const [first, again] of [[down, true], [dropped, true], [gone, false]]) {
    let calls = 0; const answer = async () => { calls++; return calls === 1 ? first() : on; };
    const api = answer, fetch = async () => { calls++; if (calls > 1) return { ok: true, json: async () => on }; if (first === dropped) dropped(); return { ok: false, status: first === gone ? 404 : 503, statusText: 'x', json: async () => ({}) }; };
    const makes = load('static/js/makesFeatures.js', { 'api.js': { api, el } });
    const m = load(`static/js/${file}`, { 'api.js': { api, el, toast() {} }, 'makesFeatures.js': makes, 'fieldFeatures.js': load('static/js/fieldFeatures.js', { 'api.js': { api } }) }, { fetch });
    assert.equal(await ask(m), false, file); assert.equal(await ask(m), again, `${file} after ${first.name}`); const n = calls; await ask(m); assert.equal(calls, n, `${file}: an answer is asked for once`);
  }
});
check('hidden apps are let go, and the side card is drawn, once a later check answers', async () => {
  let calls = 0; const makes = load('static/js/makesFeatures.js', { 'api.js': { api: async () => { calls++; return calls === 1 ? down() : { evict_hidden: true }; } } });
  const S = load('static/js/makesSideCard.js', { 'api.js': { el }, 'makesFeatures.js': makes }); await wait(5); assert.equal(S.evictOn(), false); await wait(5); assert.equal(S.evictOn(), true);
});
check("Email's Important today says what it runs on only when that asks something of the person", () => {
  const line = run(between('static/js/views/email.js', 'function triageLine(', '\n// "Show the messages'), {}, 'triageLine');
  assert.match(line({}), /each morning at 5:50/);
  const none = line({ connect: 'Connect a model first.' }); assert.match(none, /Connect a model first/); assert.doesNotMatch(none, /automatically/, 'it does not run then');
  assert.match(line({ generated_at: 1, scanned: 3, key: 'OpenAI' }), /3 unread scanned · It runs on OpenAI, an API key, which costs money each time\./);
});
go();
