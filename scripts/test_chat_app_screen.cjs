// The rules and words of a connected app's own screen in a chat (static/js/chatAppScreenModel.js), and what its frame tells the
// page around it: a press that went nowhere, and Escape (static/js/appFrame.js). Run: node scripts/test_chat_app_screen.cjs
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const load = name => import(pathToFileURL(path.join(__dirname, '..', 'static', 'js', name)).href);

(async () => {
  const S = await load('chatAppScreenModel.js');
  const now = Date.UTC(2026, 11, 25, 12), app = { name: 'Fernway', product: 'fernway', account: 'Personal' };
  const record = { app, at: now / 1000, state: 'done', view: { state: 'ready', can_call: true, domains: ['https://fernway.example'] } };

  // Its own screen only when Kairos has it, and never while the call still runs.
  assert.equal(S.hasScreen(record), true);
  assert.equal(S.hasScreen({ ...record, state: 'running' }), false);
  assert.equal(S.hasScreen({ ...record, view: { state: 'unavailable' } }), false);
  assert.equal(S.hasScreen({ ...record, view: null }), false);
  assert.equal(S.frameTitle(record), 'Fernway, app screen');

  // An old chat shows the still picture.
  assert.equal(S.isOld(record, now + 3600e3), false);
  assert.equal(S.isOld(record, now + 13 * 3600e3), true);
  assert.match(S.dayWords(Date.UTC(2025, 11, 3, 12) / 1000, new Date(now)), /2025/);
  assert.doesNotMatch(S.dayWords(Date.UTC(2026, 11, 3, 12) / 1000, new Date(now)), /2026/);

  // At most 420 px in the chat; more is cut, and said.
  assert.deepEqual(S.fit(0), { height: S.EMPTY, whole: S.SHORTEST, cut: false });
  assert.deepEqual(S.fit(300.2), { height: 301, whole: 301, cut: false });
  assert.deepEqual(S.fit(10), { height: S.SHORTEST, whole: S.SHORTEST, cut: false });
  assert.deepEqual(S.fit(900), { height: 420, whole: 900, cut: true });
  assert.equal(S.fit(NaN).height, S.EMPTY);

  // What the app's face says.
  assert.deepEqual(S.aboutLines(record).map(line => line.text), ['Sees only what Kairos sends it', 'Changes ask you first', 'Loads from fernway.example']);
  assert.equal(S.aboutLines({ ...record, view: { ...record.view, can_call: false } })[1].text, 'View only');
  assert.equal(S.loadsFrom([]), 'Loads nothing from the internet');
  assert.equal(S.loadsFrom(['https://a.example', 'b.example', 'https://c.example/x', 'https://*.d.example', 'https://a.example/y']), 'Loads from a.example, b.example and 2 more');

  // A press: its name and plain values; what is long or nested stays in the full request.
  assert.equal(S.pressWords('book_pine_hut', { people: 2, day: 'Saturday 27 December', extra: { a: 1 }, long: 'x'.repeat(200) }), 'Book pine hut, 2 people, Saturday 27 December');
  const asked = S.pressRequest({ id: 'p', choices: [] }, record, { tool: 'book_pine_hut', args: {} });
  assert.equal(asked.from_page, true);
  assert.equal(asked.app, app);
  assert.equal(asked.pressed, 'You pressed “Book pine hut” in Fernway.');
  // Kairos never says that the person pressed what the app asked for by itself.
  assert.equal(S.pressRequest({}, record, { tool: 'book_pine_hut', mine: false }).pressed, 'Fernway’s screen asks for “Book pine hut”.');
  // Only what the server marks as the page's own question gets the page's words: anything else stays what it is.
  const mail = { id: 'q', title: 'Send an email to sam@example.com', choices: [] };
  assert.equal(S.askedCard(mail, record, { tool: 'app_save', args: {}, mine: true }), mail);
  assert.equal(S.askedCard({ ...mail, from_page: 'yes' }, record, { tool: 'app_save' }).pressed, undefined);
  assert.equal(S.askedCard({ ...mail, from_page: true }, record, { tool: 'book_pine_hut' }).pressed, 'You pressed “Book pine hut” in Fernway.');
  assert.doesNotMatch(require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'static', 'js', 'chatAppScreen.js'), 'utf8'), /pressRequest/);
  const paid = { what: '3 posters', words: 'a ridge' };
  assert.equal(S.pressRequest({ makes: paid }, record, { tool: 'x' }).makes, paid);

  // The frame: a tool call that may not be made says so to the page around it; Escape comes out too, only from this frame.
  const F = await load('appFrame.js');
  // Kairos's own script in the page answers whether it is there (core/app_views.py _WATCH).
  const KEY = 'a key only Kairos and its own script know', heard = [], dead = []; let escapes = 0;
  const win = { postMessage: message => { if (message.kairos === 'pulse') say({ kairos: 'pulse', key: KEY, ask: message.ask }); else heard.push(message); } };
  const host = F.createAppHost({ getWindow: () => win, opening: { state: 'done', can_call: false, result: {} }, callTool: async () => ({}), onDead: name => dead.push(name), onEscape: () => { escapes++; } });
  const say = (data, from = {}) => host.handle({ source: win, origin: 'null', data: { jsonrpc: '2.0', ...data }, ...from });
  await say({ kairos: 'hello', key: KEY });
  await say({ id: 1, method: 'ui/initialize', params: {} }); await say({ method: 'ui/notifications/initialized' });
  await say({ id: 2, method: 'tools/call', params: { name: 'book', arguments: {} } });
  await new Promise(done => setTimeout(done, 20));
  assert.deepEqual(dead, ['book']);
  assert.ok(heard.at(-1).error);
  await say({ kairos: 'escape', key: KEY });
  await say({ kairos: 'escape', key: KEY }, { source: {} });
  await say({ kairos: 'escape', key: 'guessed' });
  assert.equal(escapes, 1); host.destroy();
  console.log('PASS: an app\'s own screen, its rules and words');
})().catch(error => { console.error(error); process.exit(1); });
