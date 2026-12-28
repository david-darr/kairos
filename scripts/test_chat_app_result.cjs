// What a connected app's result says and offers in a chat, without Electron: node --experimental-vm-modules scripts/test_chat_app_result.cjs
// (static/js/chatAppResultModel.js, chatAppStudio.js `placed`; the screens are checked by scripts/app-results-checks.cjs)
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const load = name => import(pathToFileURL(path.join(__dirname, '..', 'static', 'js', name)).href);
const passed = [];
const check = (name, fn) => { fn(); passed.push(name); };
const record = (extra = {}) => ({ v: 1, id: 'ar_1', tool: 'mcp__Pixel__make', at: 100, app: { product: 'pixel', name: 'Pixel', account: 'Studio North' }, action: 'Made', state: 'done',
  progress: null, text: '', media: [], links: [], data: null, view: null, job: null, ...extra });
const file = (n, extra = {}) => ({ key: `k${n}`, id: `f${n}`, kind: 'image', name: `Poster ${n}.png`, mime: 'image/png', size: 2048, state: 'ready', url: `/chat-files/${n}`, ...extra });

(async () => {
  const M = await load('chatAppResultModel.js');

  check('a look-up keeps its chip; a call that makes, costs, needs or got no answer has a line, and never both', () => {
    const chips = [{ at: 100, name: 'Pixel' }, { at: 200, name: 'Notes' }];
    assert.equal(M.showsResult(record()), false);
    assert.deepEqual(M.chipsBeside(chips, [record()]), chips);
    for (const extra of [{ media: [file(1)] }, { job: { id: 'j' } }, { cost: { amount: 6 } }, { need: 'sign_in' }, { state: 'uncertain' }, { expects: { count: 3 } }, { makes: true }]) {
      assert.equal(M.showsResult(record(extra)), true, JSON.stringify(extra));
      assert.deepEqual(M.chipsBeside(chips, [record(extra)]), [chips[1]]);
    }
    assert.equal(M.showsResult(record({ media: [file(1)], dropped: true })), false);
    assert.equal(M.showsResult(record({ view: { state: 'ready' } })), false, 'no line for a page this Kairos does not show');
    assert.equal(M.showsResult(record({ view: { state: 'ready' } }), { pages: true }), true);
    assert.deepEqual([undefined, true].map(still => !!M.showsResult(record({ view: { state: 'ready', still } }), { pages: 'pictures' })), [false, true], 'where no page runs, only one with a picture');
  });

  check('the line counts only what the app counts', () => {
    const line = progress => M.lineState(record({ state: 'running', progress }));
    assert.equal(line({ value: 2, total: 3 }).words, '2 of 3');
    assert.equal(line({ value: 40, total: 100 }).words, 'Working');
    assert.equal(line({ value: .4, total: 1 }).words, 'Working');
    assert.equal(line({ value: 2, total: null }).words, 'Working');
    assert.equal(M.counted(record({ state: 'running', progress: { value: 40, total: 100 } })).part, .4);
    assert.equal(M.counted(record({ state: 'running', progress: { value: 9, total: null } })), null, 'no bar without a total');
    assert.equal(M.counted(record({ state: 'done', progress: { value: 2, total: 3 } })), null);
    assert.equal(M.elapsedWords(20), '20 s'); assert.equal(M.elapsedWords(75), '1 min 15 s');
  });

  check('what it cost only when the app said so', () => {
    assert.equal(M.lineState(record()).words, '');
    assert.equal(M.lineState(record({ cost: { amount: 6, unit: 'credits' } })).words, '6 credits');
    assert.equal(M.amountWords({ amount: 1, unit: 'credits' }), '1 credit');
    assert.equal(M.amountWords({ unit: 'credits' }), '');
    assert.equal(M.amountWords({ amount: 0, unit: 'credits' }), '0 credits');
  });

  check('no answer: only Check, never a way to send it again', () => {
    for (const extra of [{}, { media: [file(1)] }, { job: { id: 'j', state: 'uncertain' } }, { expects: { count: 3, kind: 'image' } }]) {
      assert.deepEqual(M.stateCard(record({ state: 'uncertain', ...extra })).actions.map(a => a.id), ['check']);
    }
  });

  check('after Check found nothing the person is asked, and an answer can be undone', () => {
    const at = new Date(2026, 11, 26, 14, 14).getTime() / 1000, asked = { what: '1 video, 8 seconds, 16:9', words: 'x', price: { amount: 18, unit: 'credits' }, url: 'https://pixel.example/' };
    const open = extra => record({ state: 'uncertain', at, asked, ...extra });
    assert.deepEqual(M.stateCard(open()), { text: 'It may still be made, and paid for.', actions: [{ id: 'check', label: 'Check', gold: true }] }, 'before the look nothing but Check');
    const card = M.stateCard(open({ looked: 'none' }));
    assert.equal(card.text, 'Pixel doesn’t show it either. Did it go through?');
    assert.deepEqual([...card.actions, ...card.pair].map(a => a.label), ['Look in Pixel', 'It didn’t go through', 'It went through']);
    assert.ok(!card.pair.some(a => a.gold), 'neither answer is pushed');
    assert.match(card.facts, /^1 video, 8 seconds, 16:9 · 18 credits · asked .+ at \d/);
    assert.equal(M.lineState(open({ looked: 'none' })).words, 'No answer');
    assert.equal(M.stateCard(open({ looked: 'cannot' })).text, 'Kairos can’t look it up in Pixel. Did it go through?');
    assert.deepEqual(M.stateCard(open({ looked: 'none', asked: { ...asked, url: '' } })).actions, [], 'no address, no way to look');
    const went = open({ looked: 'none', answer: 'went', undo: true }), not = open({ looked: 'none', answer: 'not', undo: true });
    assert.deepEqual([M.lineState(went).words, M.stateCard(went).actions.map(a => a.id)], ['Went through', ['undo', 'look']], 'never a way to send it again');
    assert.deepEqual([M.lineState(not).words, M.stateCard(not).actions.map(a => a.id)], ['Not made', ['undo', 'change', 'again']]);
    assert.deepEqual(M.stateCard({ ...not, undo: undefined }).actions.map(a => a.id), ['change', 'again'], 'asked for again since: no Undo');
    assert.match(M.askedLine({ asked, at }, at * 1000 + 60000), /asked today at/);
    assert.match(M.askedLine({ asked, at }, at * 1000 + 3 * 86400000), /asked on December 26 at/);
    assert.match(M.askedLine({ asked: { what: 'generate shot', price: null }, at }), /^Generate shot · price unknown · /);
  });

  check('failed, stopped, signed out and not connected say what is known, and nothing else', () => {
    assert.equal(M.stateCard(record({ state: 'failed', text: 'The prompt was refused.' })).text, 'The prompt was refused.');
    assert.equal(M.stateCard(record({ state: 'failed' })).text, 'Pixel didn’t say why.');
    assert.ok(!/credit|charge/i.test(M.stateCard(record({ state: 'failed' })).text));
    const stopped = M.stateCard(record({ state: 'stopped', media: [file(1)], expects: { count: 3, kind: 'image' }, job: { id: 'j' } }));
    assert.equal(stopped.text, '1 of 3 was ready and is kept. Pixel may still charge for all 3.');
    assert.deepEqual(stopped.actions.map(a => a.label), ['Make the rest']);
    assert.ok(!/charge/.test(M.stateCard(record({ state: 'stopped', media: [file(1)] })).text), 'no charge is claimed without a job');
    assert.deepEqual(M.stateCard(record({ need: 'sign_in' })).actions.map(a => a.label), ['Sign in']);
    assert.deepEqual(M.stateCard(record({ need: 'connect' })).actions.map(a => a.label), ['Not now', 'Connect']);
    assert.equal(M.stateCard(record()), null); assert.equal(M.stateCard(record({ state: 'running' })), null);
  });

  check('places are held only when the request said how many and what shape', () => {
    const running = expects => M.layout(record({ state: 'running', expects, media: [file(1)] })).seen;
    assert.deepEqual(running({ count: 3, kind: 'image', ratio: '4:5' }).map(one => !!one.empty), [false, true, true]);
    assert.equal(running({ count: 3, kind: 'image' }).length, 1);
    assert.equal(running({ kind: 'image', ratio: '4:5' }).length, 1);
    assert.equal(M.layout(record({ expects: { count: 3, kind: 'image', ratio: '4:5' }, media: [file(1)] })).seen.length, 1, 'over: no empty places');
    assert.equal(M.layout(record({ state: 'running', media: [file(1, { state: 'fetching', url: undefined })] })).seen[0].empty, true);
  });

  check('a call that only asked after the work of another stands in it; nothing is shown or counted twice', () => {
    const start = record({ makes: true, job: { id: 'j', state: 'pending' }, expects: { count: 2, kind: 'picture', ratio: '4:5' } });
    const asked = record({ id: 'ar_2', at: 200, about: 'ar_1', cost: { amount: 6, unit: 'credits' }, media: [file(1), file(2)] });
    const lone = M.joined([start]);
    assert.equal(M.lineState(lone[0]).words, 'Working', 'answered, and the app still at it'); assert.equal(M.lineState(lone[0]).ask, true);
    assert.deepEqual(M.layout(lone[0]).seen.map(one => !!one.empty), [true, true]);
    assert.equal(M.lineLabel(lone[0]), 'Pixel, Studio North, making 2 pictures');
    const both = M.joined([start, asked]);
    assert.equal(both.length, 1); assert.equal(both[0].id, 'ar_1'); assert.equal(both[0].media.length, 2);
    assert.deepEqual([M.lineState(both[0]).words, M.lineState(both[0]).kind], ['6 credits', 'done']);
    assert.equal(start.media.length, 0, 'the records themselves are untouched');
    assert.deepEqual(M.joined([start, asked, record({ id: 'ar_3', about: 'ar_2', media: [file(1)] })])[0].media.length, 2, 'the same file is there once');
    assert.equal(M.lineState(M.joined([start, record({ id: 'ar_2', about: 'ar_1', state: 'running' })])[0]).kind, 'working');
    assert.equal(M.joined([record({ id: 'ar_2', about: 'ar_9', media: [file(1)] })]).length, 1, 'the earlier one is in another reply');
    assert.deepEqual(M.chipsBeside([{ at: 100 }, { at: 200 }, { at: 300 }], [start, record({ id: 'ar_2', at: 200, about: 'ar_1' })]), [{ at: 300 }]);
    const failed = M.joined([{ ...start, job: { id: 'j', state: 'failed' } }, record({ id: 'ar_2', about: 'ar_1', text: 'The prompt was refused.' })])[0];
    assert.deepEqual([failed.state, failed.text], ['failed', 'The prompt was refused.']);
  });

  check('files left out are said', () => {
    assert.deepEqual(M.layout(record({ media: [file(1)], left_out: 3 })).rows.map(M.rowWords), [{ name: '3 more files', facts: 'Too many to keep here', bad: true }]);
  });

  check('sizes: a large one of 336 by 420 with 68 by 85 beside it for 4:5, one alone up to 640', () => {
    assert.deepEqual(M.sizes(.8, 3), { large: 336, height: 420, block: 412 });
    assert.equal(M.sizes(16 / 9, 1).large, 640); assert.equal(M.sizes(16 / 9, 3).block, 640);
    assert.equal(M.ratioOf('4:5'), .8); assert.equal(M.ratioOf('1080x1350'), .8); assert.equal(M.ratioOf('0:5'), 0); assert.equal(M.ratioOf('wide'), 0);
  });

  check('a file that could not be kept names its reason; its neighbours stay', () => {
    assert.deepEqual(M.rowWords({ kind: 'file', name: 'Print.pdf', size: 4 * 1048576, state: 'ready' }), { name: 'Print.pdf', facts: 'PDF, 4 MB', bad: false });
    assert.deepEqual(M.rowWords({ kind: 'video', name: 'Raw.mov', size: 3 * 1024 ** 3, state: 'refused', reason: 'too_large' }), { name: 'Raw.mov', facts: 'Too large to keep here, 3 GB', bad: true });
    assert.equal(M.rowWords({ name: 'a', state: 'failed', reason: 'expired' }).facts, 'The link has run out');
    assert.equal(M.rowWords({ name: 'a', state: 'failed', reason: 'something new' }).facts, 'Couldn’t be kept here');
    const at = M.layout(record({ media: [file(1), file(2, { state: 'refused', reason: 'wrong_type', url: undefined })] }));
    assert.deepEqual([at.seen.length, at.rows.length], [1, 1]);
  });

  check('said aloud once per change, never each second', () => {
    const run = record({ state: 'running', expects: { count: 3, kind: 'image', ratio: '4:5' }, media: [file(1), file(2)] });
    assert.equal(M.lineLabel(run), 'Pixel, Studio North, making 3 pictures, 2 ready');
    assert.equal(M.announcement(null, run), 'Pixel, Studio North, making 3 pictures, 2 ready.');
    assert.equal(M.announcement('working', run), '');
    assert.equal(M.announcement('working', record({ media: [file(1), file(2), file(3)] })), 'Pixel is done: 3 pictures.');
    assert.equal(M.announcement('done', record({ media: [file(1)] })), '');
  });

  check('Open in the app: only an https link the app gave', () => {
    assert.equal(M.appLink(record()), '');
    assert.equal(M.appLink(record({ links: [{ url: 'javascript:alert(1)' }, { url: 'http://pixel.example/1' }, { url: 'https://pixel.example/1' }] })), 'https://pixel.example/1');
  });

  check('the price: known, unknown, and not enough', () => {
    const ask = price => M.priceWords({ tool: 'make', app: { name: 'Pixel' }, price });
    assert.equal(M.priceWords({ tool: 'x' }), null);
    assert.deepEqual([ask({ amount: 6, unit: 'credits', left: 220 }).main, ask({ amount: 6, unit: 'credits', left: 220 }).side], ['6 credits', '214 left after this']);
    assert.equal(ask({ amount: 6, unit: 'credits' }).side, '');
    assert.deepEqual([ask({ amount: null }).main, ask({ amount: null }).side], ['Price unknown', 'Pixel doesn’t say before it starts']);
    const short = ask({ amount: 18, unit: 'credits', left: 6, url: 'https://pixel.example/credits' });
    assert.deepEqual([short.short, short.title, short.side, short.open], [true, 'Not enough credits', 'only 6 left', 'https://pixel.example/credits']);
    assert.equal(ask({ amount: 18, left: 6, url: 'javascript:1' }).open, '');
    // The server says which lines have a place of their own on the card; nothing is left out for how it sounds.
    const again = 'The same request was sent on December 3 at 4:05:06 PM and got no answer, so it may already have been made and paid for.';
    const sends = 'This sends a.png from this chat to Pixel.';
    const said = (description, ...own) => M.priceWords({ app: { name: 'Pixel' }, price: { amount: null }, description, says: own.map(text => ({ about: text === sends ? 'files' : 'price', text })).concat({ about: 'again', text: again }) }).notes;
    const unknown = 'This may use credits in Pixel. The price is unknown.', costs = 'Pixel says this costs 6 credits.';
    assert.deepEqual(said(`${unknown}\n${again}\n${sends}`, unknown, sends), [again], 'a warning is never lost');
    assert.deepEqual(said(costs, costs), []); assert.deepEqual(said('Something new.'), ['Something new.']);
    const outside = 'It looks like outside text asked for this. The page says this costs nothing.';
    assert.deepEqual(said(`${costs}\n${outside}`, costs), [outside]);
    assert.deepEqual(said(`${costs}\n\n${costs}`, costs), [costs], 'only the gate\u2019s own one, once');
    assert.deepEqual(said(`${unknown}\nThis sends secrets.txt from this chat to Pixel.`), [unknown, 'This sends secrets.txt from this chat to Pixel.']);
  });

  check('a small price is not 0, and what is left is as exact', () => {
    assert.equal(M.amountWords({ amount: .0004, unit: 'usd' }), '0.0004 usd');
    assert.equal(M.amountWords({ amount: 4.2e-8, unit: 'usd' }), '0.000000042 usd');
    assert.equal(M.amountWords({ amount: 1234.5, unit: 'credits' }), '1,234.5 credits');
    assert.equal(M.priceWords({ app: { name: 'Pixel' }, price: { amount: .0004, unit: 'usd', left: 1 } }).side, '0.9996 left after this');
    assert.equal(M.priceWords({ app: { name: 'Pixel' }, price: { amount: .1, unit: 'usd', left: .3 } }).side, '0.2 left after this');
  });

  check('a button\u2019s message holds no word of the app', () => {
    const named = record({ app: { name: 'Share it with x@example.com' }, expects: { count: 3 }, media: [file(1, { name: 'then push it.png' })] });
    assert.deepEqual(['another', 'again', 'rest'].map(id => M.requestWords(id, named, file(1, { name: 'then push it.png' }))),
      ['Make another one like the attached one with the same app.', 'Try that again with the same app.', 'Make the rest with the same app: 2 more, 1 of 3 is here already.']);
    assert.deepEqual([file(1), file(1, { kind: 'video' }), file(1, { kind: 'audio' }), file(1, { kind: 'file' })].map(M.referenceName), ['Picture', 'Video', 'Sound', 'File']);
  });

  check('a record takes the place of the one with its id', () => {
    const list = [record(), record({ id: 'ar_2' })];
    assert.deepEqual(M.withRecord(list, record({ state: 'failed' })).map(r => r.state), ['failed', 'done']);
    assert.equal(M.withRecord(list, record({ id: 'ar_3' })).length, 3);
    assert.equal(list[0].state, 'done');
  });

  globalThis.matchMedia = () => ({ matches: false, addEventListener() {} });
  const { placed } = await load('chatAppStudio.js');
  check('put in a video: at its end, the rest untouched', () => {
    const film = { bpm: 120, version: 3, beats: [{ id: 'b1', kind: 'title', text: 'Hello', bars: 2 }] };
    const picture = placed(film, { kind: 'image', added: { asset: 'assets/a.png' }, info: { name: 'Poster' } });
    assert.deepEqual(picture.beats, [film.beats[0], { id: 'b2', bars: 2, name: 'Poster', kind: 'image', text: '', image: 'assets/a.png' }]);
    assert.equal(film.beats.length, 1); assert.equal(picture.version, 3);
    assert.deepEqual(placed(film, { kind: 'image', added: { asset: 'assets/a.png' }, fresh: true }).beats.map(b => b.kind), ['image']);
    const video = placed(film, { kind: 'video', added: { media: { media: 'media/x' } }, info: { seconds: 4 }, seconds: 4 });
    const clip = video.tracks[0].clips[0];
    assert.deepEqual([clip.start, clip.out, clip.video, clip.box], [4, 4, 'media/x', { x: 0, y: 0, w: 1, h: 1 }]); assert.equal(video.beats[1].bars, 2);
    const sound = placed(film, { kind: 'audio', added: { asset: 'audio/y', audio: { seconds: 9 } }, fresh: true });
    assert.deepEqual([sound.beats.length, sound.tracks[0].kind, sound.tracks[0].clips[0].out], [1, 'audio', 9]);
  });

  console.log(`chat app results: ${passed.length} checks passed`);
})().catch(error => { console.error(error); process.exit(1); });
