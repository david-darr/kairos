// A read that failed is never told as "none" (AR94): the cards under Kip's More, a bot's Routines, its Work and Shared card,
// its archived conversations, and Kip's Today and Details. The real modules over a small page of plain objects; the server faked.
// Run: node scripts/test_failed_read_words.cjs
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const js = file => pathToFileURL(path.join(__dirname, '..', 'static', 'js', file)).href;

// The few parts of a page these modules touch. Selectors: a tag, #id, .class and [attr="value"], with descendants and commas.
const camel = name => name.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
class Node_ {
  constructor(tag) {
    this.tagName = tag.toUpperCase(); this.kids = []; this.dataset = {}; this.attrs = {}; this.on = {}; this.className = ''; this.words = ''; this.parentElement = null;
    this.style = { setProperty() {}, removeProperty() {} };
    const list = () => this.className.split(/\s+/).filter(Boolean), keep = names => { this.className = [...new Set(names)].join(' '); };
    this.classList = { add: (...n) => keep([...list(), ...n]), remove: (...n) => keep(list().filter(x => !n.includes(x))), contains: n => list().includes(n),
      toggle: (n, on = !list().includes(n)) => { keep(on ? [...list(), n] : list().filter(x => x !== n)); return on; } };
  }
  get children() { return this.kids.filter(k => k instanceof Node_); }
  get childNodes() { return this.kids; }
  get parentNode() { return this.parentElement; }
  get firstChild() { return this.kids[0] || null; }
  get firstElementChild() { return this.children[0] || null; }
  get isConnected() { return true; }
  set textContent(value) { this.words = String(value); this.kids = []; }
  get textContent() { return this.words + this.kids.map(k => k.textContent ?? String(k)).join(''); }
  set innerHTML(value) { this.markup = value; this.words = ''; this.kids = []; }
  get innerHTML() { return this.markup || ''; }
  take(nodes) { return nodes.map(n => (n instanceof Node_ || n?.text_ ? n : { text_: true, textContent: String(n) })).map(n => { if (n instanceof Node_) { n.remove(); n.parentElement = this; } return n; }); }
  append(...nodes) { this.kids.push(...this.take(nodes)); for (const n of nodes) if (n?.tagName === 'LINK') setTimeout(() => { n.onload?.(); n.dispatchEvent({ type: 'load' }); }, 0); }   // a stylesheet always loads
  prepend(...nodes) { this.kids.unshift(...this.take(nodes)); }
  appendChild(node) { this.append(node); return node; }
  insertBefore(node, before) { const [one] = this.take([node]), at = this.kids.indexOf(before); this.kids.splice(at < 0 ? this.kids.length : at, 0, one); return node; }
  replaceChildren(...nodes) { for (const k of this.children) k.parentElement = null; this.words = ''; this.kids = []; this.append(...nodes); }
  replaceWith(...nodes) { const p = this.parentElement; if (!p) return; const at = p.kids.indexOf(this); p.kids.splice(at, 1, ...p.take(nodes)); this.parentElement = null; }
  remove() { const p = this.parentElement; if (p) p.kids = p.kids.filter(k => k !== this); this.parentElement = null; }
  contains(node) { return this.all().includes(node); }
  setAttribute(name, value) { this.attrs[name] = String(value); if (name === 'class') this.className = String(value); if (name === 'id') this.id = String(value); if (name.startsWith('data-')) this.dataset[camel(name)] = String(value); }
  getAttribute(name) { return this.attrs[name] ?? null; }
  hasAttribute(name) { return name in this.attrs; }
  removeAttribute(name) { delete this.attrs[name]; }
  toggleAttribute(name, on) { if (on) this.attrs[name] = ''; else delete this.attrs[name]; }
  addEventListener(type, fn) { (this.on[type] ||= []).push(fn); }
  removeEventListener(type, fn) { this.on[type] = (this.on[type] || []).filter(f => f !== fn); }
  dispatchEvent(event) { for (const fn of this.on[event.type] || []) fn(event); return true; }
  focus() {} blur() {} scrollIntoView() {} setPointerCapture() {}
  getBoundingClientRect() { return { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 }; }
  getContext() { return null; }
  animate() { return { finished: Promise.resolve(), cancel() {} }; }
  all() { return [this, ...this.children.flatMap(c => c.all())]; }
  is(part) {
    if (part.includes(':')) return false;
    const tag = part.match(/^[a-z][\w-]*/i)?.[0], id = part.match(/#([\w-]+)/)?.[1];
    return (!tag || this.tagName === tag.toUpperCase()) && (!id || this.id === id) && [...part.replace(/\[[^\]]*\]/g, '').matchAll(/\.([\w-]+)/g)].every(m => this.classList.contains(m[1]))
      && [...part.matchAll(/\[([\w-]+)(?:="([^"]*)")?\]/g)].every(m => { const v = m[1].startsWith('data-') ? this.dataset[camel(m[1])] : this.attrs[m[1]]; return v !== undefined && (m[2] === undefined || v === m[2]); });
  }
  matches(selector) { return selector.split(',').some(one => { const parts = one.trim().split(/\s+/); if (!this.is(parts.pop())) return false; let up = this.parentElement;
    while (parts.length) { while (up && !up.is(parts.at(-1))) up = up.parentElement; if (!up) return false; parts.pop(); up = up.parentElement; } return true; }); }
  closest(selector) { let at = this; while (at && !at.matches(selector)) at = at.parentElement; return at; }
  querySelectorAll(selector) { return this.all().slice(1).filter(n => n.matches(selector)); }
  querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
  press() { return Promise.all((this.on.click || []).map(fn => fn({ type: 'click', isTrusted: true, detail: 1, currentTarget: this, target: this, preventDefault() {}, stopPropagation() {} }))); }
}
const documentElement = new Node_('html'), body = new Node_('body'), head = new Node_('head');
documentElement.append(head, body);
globalThis.Node = Node_; globalThis.HTMLElement = Node_; globalThis.Element = Node_;
globalThis.customElements = { get: () => true, define() {} };
globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
globalThis.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
globalThis.ResizeObserver = class { observe() {} disconnect() {} };
globalThis.MutationObserver = class { observe() {} disconnect() {} };
globalThis.requestAnimationFrame = fn => setTimeout(() => fn(Date.now()), 0);
globalThis.getComputedStyle = () => ({ getPropertyValue: () => '' });
globalThis.CSS = { escape: String };
globalThis.document = { createElement: tag => new Node_(tag), createElementNS: (n, tag) => new Node_(tag), createTextNode: text => ({ text_: true, textContent: String(text) }), createDocumentFragment: () => new Node_('fragment'),
  documentElement, body, head, activeElement: null, hidden: false, addEventListener() {}, removeEventListener() {}, dispatchEvent() {}, querySelector: s => documentElement.querySelector(s), querySelectorAll: s => documentElement.querySelectorAll(s),
  getElementById: id => documentElement.querySelector(`#${id}`) };
globalThis.window = globalThis;
globalThis.innerWidth = 1400; globalThis.innerHeight = 900;
globalThis.addEventListener ||= () => {};
globalThis.removeEventListener ||= () => {};
globalThis.location ||= { origin: 'http://127.0.0.1', pathname: '/', search: '', hash: '' };

const settle = async () => { for (let i = 0; i < 12; i += 1) await new Promise(resolve => setTimeout(resolve, 1)); };
const gone = () => { throw new TypeError('Failed to fetch'); };
const ROUTINE = { id: 'r1', bot_id: 'mara', name: 'Morning check', enabled: true, revision: '3', schedule: { kind: 'daily', time: '08:00' }, runs: [] };
const TOLD = 'Routines could not load. Try again in a moment.';
const alerts = node => node.all().filter(n => n.attrs.role === 'alert').map(n => n.textContent);

const cases = [];
const test = (name, run) => cases.push([name, run]);
const later = () => { let done, fail; const promise = new Promise((a, b) => { done = a; fail = b; }); return { promise, done, fail }; };
async function routinesCard(answer, options = {}) {
  const { drawRoutines } = await import(js('kipMore.js'));
  const host = new Node_('div');
  const card = drawRoutines(host, { api: answer, agentId: () => 'mara', ...options });
  await settle();
  return { host, card };
}

// -- The Routines card (kipMore.js drawRoutines), a bot's and Kip's --------------------------------------------------------
test('Routines: a failed read or no connection is not "No routines yet."', async () => {
  for (const fail of [gone, () => { throw new Error('500: Internal Server Error'); }]) {
    const { host } = await routinesCard(async () => fail());
    assert.ok(!host.textContent.includes('No routines yet.'), host.textContent);
    assert.deepEqual(alerts(host), [TOLD]);
    assert.ok(host.textContent.includes('New routine'), 'New routine stays');
  }
});
test('Routines: an answer without a list is not "No routines yet."', async () => {
  for (const answer of [{}, null, { detail: 'starting' }, { routines: null }]) {
    const { host } = await routinesCard(async () => answer);
    assert.ok(!host.textContent.includes('No routines yet.'), `${JSON.stringify(answer)}: ${host.textContent}`);
    assert.deepEqual(alerts(host), [TOLD]);
  }
  assert.ok((await routinesCard(async () => ({ routines: [] }))).host.textContent.includes('No routines yet.'), 'a list with nothing in it still says so');
});
test('Routines: an older answer that arrives last does not replace the newer one', async () => {
  for (const ending of ['done', 'fail']) {
    const reads = [];
    const { host } = await routinesCard((url, options = {}) => {
      if (options.method === 'PATCH') return Promise.resolve({});
      const read = later(); reads.push(read); return read.promise;
    });
    reads[0].done({ routines: [ROUTINE] }); await settle();
    const toggle = () => host.querySelector('.sp-switch');
    toggle().press(); toggle().press(); await settle();
    assert.equal(reads.length, 3, 'two switches, two more reads');
    reads[2].done({ routines: [{ ...ROUTINE, enabled: false, revision: '5' }] }); await settle();
    assert.equal(toggle().attrs['aria-checked'], 'false');
    if (ending === 'done') reads[1].done({ routines: [ROUTINE] }); else reads[1].fail(new Error('500: late'));
    await settle();
    assert.equal(toggle().attrs['aria-checked'], 'false', 'the newer answer stays');
    assert.deepEqual(alerts(host), []);
  }
});
test('Routines: after a good read the old error is gone, and a refused switch is told once', async () => {
  let broken = true;
  const { host, card } = await routinesCard(async (url, options = {}) => {
    if (options.method === 'PATCH') throw new Error('409: Changed');
    if (broken) gone();
    return { routines: [ROUTINE] };
  });
  assert.equal(alerts(host).length, 1);
  await card.refresh?.(); await settle();
  assert.ok(!host.textContent.includes('No routines yet.'), 'a second failed read is not an empty list either');
  broken = false;
  if (card.refresh) await card.refresh(); else { card.dispose(); }
  const shown = card.refresh ? host : (await routinesCard(async (url, options = {}) => { if (options.method === 'PATCH') throw new Error('409: Changed'); return { routines: [ROUTINE] }; })).host;
  await settle();
  assert.ok(shown.textContent.includes('Morning check'));
  assert.deepEqual(alerts(shown), [], 'the error went with the good read');
  await shown.querySelector('.sp-switch').press(); await settle();
  assert.deepEqual(alerts(shown), [], 'nothing stays under a list that was read');
  assert.ok(document.body.textContent.includes('That changed somewhere else. Reloaded.'), 'the refusal is a passing message, as on the Routines page');
});

// -- The two pages the card follows: a second failed read must not turn into "none" ------------------------------------------
// They read through api.js: the server is a fake fetch, `answers` maps a path's start to a function.
let answers = {};
const reply = value => ({ ok: true, status: 200, headers: { get: () => 'application/json' }, clone() { return this; }, json: async () => value, text: async () => JSON.stringify(value) });
globalThis.fetch = async url => {
  const found = Object.keys(answers).filter(key => String(url).startsWith(key)).sort((a, b) => b.length - a.length)[0];
  if (!found) return { ...reply({ detail: 'Not found' }), ok: false, status: 404, statusText: 'Not Found' };
  return reply(await answers[found](String(url)));
};
const freshly = async () => (await import(js('api.js'))).clearSharedReads();   // api.js shares a read for a moment
const unique = (() => { let n = 0; return () => `bot${n += 1}`; })();
test("Routines page and panel section: two failed reads in a row, or an answer without a list, are not an empty list", async () => {
  const { mountRoutines } = await import(js('botsPageRoutines.js'));
  const { mount: mountSection } = await import(js('botsSectionRoutines.js'));
  const changed = []; const listen = document.addEventListener;
  document.addEventListener = (type, fn) => { if (type === 'kairos:bots-automation-changed') changed.push(fn); };
  try {
    for (const answer of [gone, () => ({})]) {
      for (const mount of [host => { const id = unique(); return mountRoutines(host, { agent: () => ({ id, name: 'Mara' }) }); },
        host => mountSection(host, { agentId: unique() })]) {
        answers = { '/api/bot-routines': answer };
        changed.length = 0;
        const host = new Node_('div');
        const page = await mount(host); await settle();
        const read = page?.refresh || changed[0];
        for (let i = 0; i < 2; i += 1) {
          assert.ok(!/No routines( yet)?\b/.test(host.textContent), host.textContent);
          assert.ok(alerts(host).includes(TOLD), host.textContent);
          await freshly(); await read(); await settle();
        }
        (page?.dispose || page?.destroy || page)?.call?.(page);
      }
    }
  } finally { document.addEventListener = listen; }
});

test('The Routines calendar: a month that could not be read is not "Nothing that day"', async () => {
  const { mountRoutines } = await import(js('botsPageRoutines.js'));
  documentElement.classList.add('bots-v24');
  try {
    for (const bad of [gone, () => ({})]) {
      const id = unique(), host = new Node_('div');
      let broken = true;
      answers = { '/api/bot-routines?bot_id=': () => ({ routines: [ROUTINE] }), '/api/bot-routines?start=': () => (broken ? bad() : { routines: [], runs: [] }) };
      const page = mountRoutines(host, { agent: () => ({ id, name: 'Mara' }) }); await settle();
      page.showView('calendar');
      assert.ok(!host.textContent.includes('Nothing that day'), host.textContent);
      assert.deepEqual(alerts(host), ['This month could not load. Try again in a moment.']);
      broken = false; await freshly(); await page.refresh(); await settle();
      assert.ok(host.textContent.includes('Nothing that day')); assert.deepEqual(alerts(host), []);
      page.dispose();
    }
  } finally { documentElement.classList.remove('bots-v24'); }
});

// Each month read is held until the case answers it: `reads` in the order they were asked.
async function calendarPage(run) {
  const { mountRoutines } = await import(js('botsPageRoutines.js'));
  documentElement.classList.add('bots-v24');
  const id = unique(), host = new Node_('div'), reads = [];
  answers = { '/api/bot-routines?bot_id=': () => ({ routines: [ROUTINE] }), '/api/bot-routines?start=': url => { const read = later(); read.from = Number(url.match(/start=([\d.]+)/)[1]) * 1000; reads.push(read); return read.promise; } };
  const page = mountRoutines(host, { agent: () => ({ id, name: 'Mara' }) }); await settle();
  page.showView('calendar');
  // A month with one run on its 15th: the picked day says it, and any other day "Nothing that day".
  const good = read => read.done({ routines: [ROUTINE], runs: [], occurrences: [{ routine_id: 'r1', at: new Date(read.from + 14.4 * 86400000).toISOString() }] });
  const next = async () => { await host.all().find(n => n.attrs['aria-label'] === 'Next month').press(); await settle(); };
  const dots = () => host.querySelectorAll('.bv-cal-dots').reduce((sum, n) => sum + n.children.length, 0);
  try { await run({ host, page, reads, good, next, dots }); } finally { page.dispose(); documentElement.classList.remove('bots-v24'); }
}
test('The Routines calendar: only the newest month read counts (AR96)', async () => {
  for (const older of ['fails', 'answers']) await calendarPage(async ({ host, reads, good, next, dots }) => {
    good(reads[0]); await settle(); assert.ok(dots() > 0, 'the first month shows its run');
    await next(); await next();
    assert.equal(reads.length, 3, 'two presses, two reads');
    good(reads[2]); await settle();
    const shown = host.textContent; assert.ok(dots() > 0, `the newest month shows its run: ${shown}`);
    if (older === 'fails') reads[1].fail(new TypeError('Failed to fetch')); else good(reads[1]);
    await settle();
    assert.deepEqual([host.textContent, dots() > 0, alerts(host)], [shown, true, []], `the older read ${older} last`);
  });
});
test('The Routines calendar: a failed poll keeps the month that was read, and only that month (AR96)', async () => {
  await calendarPage(async ({ host, page, reads, good, next, dots }) => {
    good(reads[0]); await settle(); const shown = host.textContent;
    await freshly(); await page.refresh(); await settle();
    reads[1].fail(new TypeError('Failed to fetch')); await settle();
    assert.deepEqual([host.textContent, dots() > 0, alerts(host)], [shown, true, []]);
    await next(); await page.refresh(); await settle();
    assert.ok(!host.textContent.includes('Nothing that day'), 'the next month is not told by the last one');
    for (const read of reads.slice(2)) read.fail(new TypeError('Failed to fetch')); await settle();
    assert.deepEqual(alerts(host), ['This month could not load. Try again in a moment.']);
    assert.equal(dots(), 0);
  });
});

// -- The other cards under More ----------------------------------------------------------------------------------------------
test('Tasks, Make and Inbox: an answer without a list is not "none"', async () => {
  const more = await import(js('kipMore.js'));
  const NONE = /Nothing open|Nothing finished today|Nothing made yet|No notices yet|None here/;
  for (const draw of ['drawTasks', 'drawMake', 'drawInbox']) {
    for (const answer of [{}, null]) {
      const host = new Node_('div');
      const card = more[draw](host, { api: async () => answer }); await settle(); card.dispose();
      assert.ok(!NONE.test(host.textContent), `${draw} ${JSON.stringify(answer)}: ${host.textContent}`);
      assert.ok(host.textContent.includes('This could not load. Try again.'), `${draw}: ${host.textContent}`);
    }
  }
  const draw = async (name, answer) => { const host = new Node_('div'); const card = more[name](host, { api: async () => answer }); await settle(); card.dispose(); return host.textContent; };
  assert.match(await draw('drawTasks', { groups: {} }), /Nothing open\.[\s\S]*Nothing finished today\./);
  assert.match(await draw('drawMake', { items: [] }), /Nothing made yet/);
  assert.match(await draw('drawInbox', { notices: [] }), /No notices yet/);
});

test('Inbox: the answer for a filter left behind does not replace the one shown (AR97)', async () => {
  const { drawInbox } = await import(js('kipMore.js'));
  for (const older of ['answers', 'fails']) {
    const host = new Node_('div'), reads = [];
    const card = drawInbox(host, { api: url => { const read = later(); read.url = url; reads.push(read); return read.promise; } });
    const waiting = { notices: [{ key: 'k1', kind: 'needs', label: 'Needs you', title: 'Mara is waiting', unread: true }] };
    reads[0].done(waiting); await settle();
    const [all, , , ideas] = host.querySelectorAll('.km-filter');
    ideas.press(); all.press(); await settle();
    assert.deepEqual(reads.map(r => r.url.split('filter=')[1]), ['all', 'ideas', 'all']);
    reads[2].done(waiting); await settle();
    if (older === 'answers') reads[1].done({ notices: [] }); else reads[1].fail(new Error('500: late'));
    await settle();
    assert.ok(host.textContent.includes('Mara is waiting'), `the older read ${older} last: ${host.textContent}`);
    assert.ok(!host.textContent.includes('No notices yet.'));
    assert.equal(host.querySelectorAll('.km-filter').length, 4);
    card.dispose();
  }
});

// -- Kip's Today and Details --------------------------------------------------------------------------------------------------
test("Kip's Today: reminders that could not be read are not \"No reminders\"", async () => {
  const { drawKipToday } = await import(js('kipToday.js'));
  for (const bad of [gone, () => ({})]) {
    const host = new Node_('div');
    let broken = true;
    const card = drawKipToday(host, { reminders: true, api: async route => {
      if (route === '/api/front-desk/today') return { sections: [] };
      if (route === '/api/front-desk/reminders') return broken ? bad() : { reminders: [] };
      throw new Error('404: off');
    } });
    assert.ok(!host.textContent.includes('No reminders.'), 'nor before they are read');
    await settle();
    assert.ok(!host.textContent.includes('No reminders.'), host.textContent);
    assert.deepEqual(alerts(host), ['Reminders could not load. Try again in a moment.']);
    broken = false; await card.refresh();
    assert.ok(host.textContent.includes('No reminders. Press + to add one.'));
    assert.deepEqual(alerts(host), []);
    broken = true; await card.refresh();
    assert.deepEqual(alerts(host), [], 'what was read stays');
    card.dispose();
  }
});
test("Kip's Details: devices and activity that could not be read are not \"none\"", async () => {
  const { mountKipPanel } = await import(js('kipPanel.js'));
  const { createSidePanel } = await import(js('sidePanel.js'));
  for (const designed of [true, false]) {
    const shell = createSidePanel({ id: 'kc-panel', label: 'Details' });
    answers = { '/api/front-desk/panel': gone, '/api/models': () => [] };
    const record = { bot_id: 'kip', display_name: 'Kip', page: { designed }, avatar: {} };
    const panel = mountKipPanel(shell, { agent: () => ({ id: 'kip', name: 'Kip' }), record: () => record, todayHost: new Node_('div') });
    panel.show?.('details'); await settle();
    const words = shell.body.textContent;
    assert.ok(words.includes('Devices'), `the Details view is drawn: ${words}`);
    assert.ok(!/No devices yet|Nothing yet/.test(words), words);
    assert.ok(words.includes('Devices could not load. Try again in a moment.'), words);
    if (!designed) assert.ok(words.includes('Recent activity could not load. Try again in a moment.'), words);
    panel.dispose?.();
  }
});

// -- A bot's own card and its conversations -----------------------------------------------------------------------------------
async function botPage() {
  const { mountChatPage } = await import(js('botsChatPage.js'));
  const shell = new Node_('div'), page = new Node_('div'), id = unique();
  document.body.append(shell); shell.append(page);
  const button = () => new Node_('button');
  const chat = mountChatPage(shell, page, { agent: () => ({ id, name: 'Mara', role: '' }), threads: () => [{ id: 't1', title: 'One' }], currentId: () => 't1', approvalWord: () => '', modelLabel: () => '',
    faceBox: new Node_('span'), switchEl: new Node_('div'), callButton: button(), moreButton: button(), openThread() {}, newThread() {}, leaveThread() {}, refreshThreads: async () => {}, openSection() {}, openSettings() {}, openFiles() {}, call() {}, back() {}, scroller: () => null });
  return { chat, shell, page, id, side: () => shell.querySelector('.sp-body'), done() { chat.dispose(); shell.remove(); } };
}
test("A bot's Work and Shared card: a failed read is not \"Nothing this week\", 0 files or 0 notes", async () => {
  for (const bad of [gone, () => ({})]) {
    const page = await botPage();
    let broken = true;
    answers = { [`/api/bot-workbench/${page.id}/files`]: () => (broken ? bad() : { recent: [] }), '/api/bot-usage/runs': () => (broken ? bad() : { rows: [] }), [`/api/bots/${page.id}/memory`]: () => (broken ? bad() : { index: { notes: [] } }) };
    page.page.querySelector('.bv-panel-btn').press(); await settle();
    assert.ok(page.side().textContent.includes('Work history'), page.side().textContent);
    assert.ok(!page.side().textContent.includes('Nothing this week'), page.side().textContent);
    assert.deepEqual(alerts(page.side()), ['Work history could not load. Try again in a moment.']);
    const tab = name => page.shell.querySelector(`[data-view="${name}"][role="tab"]`);
    await tab('shared').press(); await settle();
    assert.deepEqual(alerts(page.side()), ['Files could not load. Try again in a moment.', 'Notes could not load. Try again in a moment.']);
    assert.ok(!/Files0|Notes0/.test(page.side().textContent), page.side().textContent);
    broken = false; await freshly(); page.chat.refreshSide(); await settle();
    assert.deepEqual(alerts(page.side()), []);
    assert.match(page.side().textContent, /Files0[\s\S]*Notes0/);
    await tab('work').press(); await settle();
    assert.ok(page.side().textContent.includes('Nothing this week'), 'a week with no runs still says so');
    broken = true; await freshly(); page.chat.refreshSide(); await settle();
    assert.deepEqual(alerts(page.side()), [], 'what was read stays when a later read fails');
    page.done();
  }
});
test('Archived conversations that could not be read are not "No archived conversations"', async () => {
  for (const [answer, told] of [[gone, 'Archived conversations could not load. Try again in a moment.'], [() => ({}), 'Archived conversations could not load. Try again in a moment.'], [() => ({ threads: [] }), 'No archived conversations']]) {
    const page = await botPage();
    answers = { [`/api/agents/${page.id}/threads`]: answer, [`/api/agents/${page.id}`]: () => ({ id: page.id, folders: [] }) };
    await page.page.querySelector('.bv-convo').press(); await settle();
    const item = document.body.all().findLast(n => n.tagName === 'BUTTON' && n.textContent.startsWith('Archived'));
    assert.ok(item, `the menu has Archived: ${document.body.textContent.slice(-300)}`);
    await item.press(); await settle();
    assert.ok(document.body.textContent.includes(told), document.body.textContent.slice(-300));
    if (answer === gone) assert.ok(!document.body.textContent.includes('No archived conversations'));
    page.done(); for (const menu of document.body.querySelectorAll('.bl-menu')) menu.remove();
  }
});

(async () => {
  let bad = 0, ended = false, now = '';
  const awake = setInterval(() => {}, 1000);   // a case that waits for ever must fail, not end the run quietly
let limit = 0;
  process.on('exit', code => { if (!ended && !code) process.exitCode = 1; });
  for (const [name, run] of cases) {
    now = name; const began = Date.now(); clearTimeout(limit);
    limit = setTimeout(() => { console.log(`FAIL ${now}\n     it did not finish`); process.exit(1); }, 60000);
    try { await run(); console.log(`PASS ${name}${process.argv.includes('--times') ? ` ${Date.now() - began} ms` : ''}`); } catch (error) { bad += 1; console.log(`FAIL ${name}\n     ${String(error.stack || error).split('\n').slice(0, 6).join('\n     ')}`); }
  }
  ended = true; clearInterval(awake); clearTimeout(limit);
  console.log(bad ? `${bad} of ${cases.length} failed` : `PASS: ${cases.length} cases`);
  process.exit(bad ? 1 : 0);
})();
