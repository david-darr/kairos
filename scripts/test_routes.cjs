// Page addresses and window tabs (routes plan, 2026-12-09): plain-Node checks of static/js/routes.js (address <-> page,
// both ways), static/js/windowTabs.js (the open-tab model) and electron/lastAddress.js (the address kept for the next launch).
// Run: node scripts/test_routes.cjs
//   - every row of the route table parses to its page and formats back to the same address
//   - aliases and trailing slashes fold to one address; unknown and malformed addresses are unknown, never guessed
//   - every old link form (?chat=, ?agent=, ?ring=, ?room=, ?department=, ?view=, ?newchat=1, ?window=chat&session=,
//     #/library/makes/<id>, #/library/designs/<id>, #/design/<id>, #/studio[/<id>]) opens its page at its new address
//   - another origin, credentials in the address, protocol-relative and encoded tricks are refused
//   - the tab model: open, navigate, one item one tab, close, MRU order for Ctrl+Tab, save and restore (malformed
//     saved data dropped), the tab look
//   - the launch address: only a page of this backend, never another origin, a reserved path or a chat window
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const ORIGIN = 'http://127.0.0.1:8420';
const load = file => import(pathToFileURL(path.join(__dirname, '..', ...file.split('/'))).href);
const passed = [];
const check = (name, fn) => { fn(); passed.push(name); };
const A = '0123456789ab', B = 'abcdef012345';

(async () => {
  const R = await load('static/js/routes.js');
  const W = await load('static/js/windowTabs.js');
  const L = require('../electron/lastAddress.js');
  const parse = url => R.parseRoute(url, ORIGIN);

  // [address, tab, options]: the route table in routes-plan.md section 2, plus Teams (the legacy Teams tab).
  const TABLE = [
    ['/', 'home', {}],
    ['/chats', 'chat', {}],
    [`/chats/${A}`, 'chat', { sessionId: A }],
    [`/projects/${B}`, 'chat', { projectId: B }],
    ['/notes', 'notes', {}],
    ['/calendar', 'calendar', {}],
    ['/calendar/2026-12-09', 'calendar', { day: '2026-12-09' }],
    ['/email', 'email', {}],
    ['/automations', 'tasks', {}],
    ['/tool-store', 'tool-store', {}],
    ['/tool-store?q=crm+tab&category=Tabs', 'tool-store', { query: 'crm tab', category: 'Tabs' }],
    ['/cookbook', 'cookbook', {}],
    ['/library', 'library', {}],
    ...R.LIBRARY_SECTIONS.map(section => [`/library/${section}`, 'library', { section }]),
    [`/library/makes/${A}`, 'library', { section: 'makes', makeId: A }],
    [`/library/designs/${B}`, 'library', { section: 'designs', designId: B }],
    // Library tabs' items (Library Redesign phase 2): each open item keeps an address.
    ['/library/vault?note=Projects%2FKairos.md', 'library', { section: 'vault', vaultPath: 'Projects/Kairos.md' }],
    ['/library/vault/map', 'library', { section: 'vault', vaultMode: 'map' }],
    ['/library/sources?drive=drive-doc', 'library', { section: 'sources', driveId: 'drive-doc' }],
    [`/library/sources?chat=${A}&file=review.pdf`, 'library', { section: 'sources', chatId: A, fileName: 'review.pdf' }],
    [`/library/documents?doc=${B}`, 'library', { section: 'documents', docId: B }],
    ['/kip', 'kip', {}],
    ['/kip/chats/thread_1', 'kip', { sessionId: 'thread_1' }],
    ['/bots', 'botsHome', {}],
    ['/bots/a1b2c3d4e5', 'botsShell', { agentId: 'a1b2c3d4e5' }],
    ['/bots/a1b2c3d4e5/chats/t-9', 'botsShell', { agentId: 'a1b2c3d4e5', sessionId: 't-9' }],
    ['/bots/a1b2c3d4e5/chats/t-9?message=m2', 'botsShell', { agentId: 'a1b2c3d4e5', sessionId: 't-9', messageId: 'm2' }],
    ['/bots/a1b2c3d4e5/settings/memory', 'botsShell', { agentId: 'a1b2c3d4e5', panel: 'memory' }],
    ['/bots/a1b2c3d4e5/settings/overview', 'botsShell', { agentId: 'a1b2c3d4e5', panel: 'overview' }],
    ['/bots/automations', 'botsAutomations', {}],
    ['/bots/new', 'botsMake', {}],
    ['/bots/new/defaults', 'botsMakeDefaults', {}],
    ['/bots/archived', 'botsArchived', {}],
    ['/bots/templates', 'botsTemplates', {}],
    ['/bots/inbox', 'botsInbox', {}],
    ['/bots/settings', 'botsSettings', {}],
    ['/bots/rooms/new', 'botsNewRoom', {}],
    ['/bots/rooms/r1', 'botsRoom', { roomId: 'r1' }],
    ['/bots/rooms/r1/threads/th2', 'botsRoom', { roomId: 'r1', threadId: 'th2' }],
    ['/bots/rooms/r1/threads/th2?message=m3', 'botsRoom', { roomId: 'r1', threadId: 'th2', messageId: 'm3' }],
    ['/bots/team', 'botsTeamMap', {}],
    ['/bots/team/d1', 'botsTeamMap', { departmentId: 'd1' }],
    ['/forge', 'forgeHome', {}],
    [`/forge/sessions/${A}`, 'forgeShell', { sessionId: A }],
    [`/forge/projects/${B}`, 'forgeShell', { projectId: B }],
    ['/browse', 'browse', {}],
    ['/teams', 'swarm', {}],
    ['/teams/sys_1', 'swarm', { systemId: 'sys_1' }],
    ['/tab/crm', 'crm', {}],
    ['/tab/studio', 'studio', {}],
    [`/tab/studio/${A}`, 'studio', { tabPath: A, videoId: A }],
    ['/tab/roblox/place-7', 'roblox', { tabPath: 'place-7' }],
  ];

  check('every route parses to its page and formats back to the same address', () => {
    for (const [address, tab, options] of TABLE) {
      const route = parse(address);
      assert.equal(route.kind, 'page', address);
      assert.equal(route.tab, tab, address);
      assert.deepEqual(route.options, options, address);
      assert.equal(route.canonical, address.replace('crm+tab', 'crm+tab'), address);
      assert.equal(route.chatWindow, false, address);
      assert.equal(R.formatRoute(tab, options), address, `${tab} ${JSON.stringify(options)}`);
      // And the full address, as the browser bar has it.
      assert.equal(R.parseRoute(ORIGIN + address, ORIGIN).tab, tab, address);
    }
  });

  check('settings is an overlay address, not a page', () => {
    assert.deepEqual(parse('/settings'), { kind: 'settings', settings: '', chatWindow: false, canonical: '/settings' });
    assert.deepEqual(parse('/settings/appearance'), { kind: 'settings', settings: 'appearance', chatWindow: false, canonical: '/settings/appearance' });
    assert.equal(parse('/settings/bot-keys').settings, 'bot-keys');
    assert.equal(R.settingsRoute('appearance'), '/settings/appearance');
    assert.equal(R.settingsRoute(''), '/settings');
    for (const bad of ['../x', 'A', 'x y', 'a/b', '<x>']) assert.equal(R.settingsRoute(bad), '/settings', bad);
    for (const bad of ['/settings/a/b', '/settings/UPPER', '/settings/a%2fb']) assert.equal(parse(bad).kind, 'unknown', bad);
    assert.equal(R.formatRoute('settings', {}), null);
  });

  check('a popped-out chat window has its own address, old and new', () => {
    const now = parse(`/chats/${A}?window=chat`);
    assert.equal(now.kind, 'page'); assert.equal(now.chatWindow, true); assert.equal(now.canonical, `/chats/${A}?window=chat`);
    const old = parse(`/?window=chat&session=${A}`);
    assert.equal(old.kind, 'legacy'); assert.equal(old.chatWindow, true); assert.deepEqual(old.options, { sessionId: A });
    assert.equal(old.canonical, `/chats/${A}?window=chat`);
    assert.equal(R.chatWindowRoute(A), `/chats/${A}?window=chat`);
    assert.equal(R.chatWindowRoute('../x'), null);
    assert.equal(parse('/?window=chat&session=../etc').kind, 'unknown');
    assert.equal(parse('/calendar?window=chat').chatWindow, false);
  });

  check("a plain chat's address carries no message (its messages have no ids); a bot's chat keeps it", () => {
    const route = parse(`/chats/${A}?message=m_1`);
    assert.equal(route.tab, 'chat'); assert.equal(route.canonical, `/chats/${A}`);
    assert.equal(route.options.messageId, 'm_1', 'kept only to pass on if the chat turns out to be a bot conversation');
    assert.equal(R.formatRoute('chat', { sessionId: A, messageId: 'm_1' }), `/chats/${A}`);
    assert.equal(R.formatRoute('botsShell', { agentId: 'a1', sessionId: 's1', messageId: 'm_1' }), '/bots/a1/chats/s1?message=m_1');
  });

  check('aliases and trailing slashes fold to one address', () => {
    for (const [given, canonical, tab] of [['/mail', '/email', 'email'], ['/tasks', '/automations', 'tasks'], ['/home', '/', 'home'],
      ['/calendar/', '/calendar', 'calendar'], [`/chats/${A}/`, `/chats/${A}`, 'chat'], ['/bots/a1/settings', '/bots/a1/settings/overview', 'botsShell']]) {
      const route = parse(given);
      assert.equal(route.tab, tab, given); assert.equal(route.canonical, canonical, given);
    }
  });

  check('formatting normalizes old tab ids and drops what an address cannot carry', () => {
    assert.equal(R.formatRoute('design', { designId: A }), `/library/designs/${A}`);
    assert.equal(R.formatRoute('agents', { agentId: 'a1', sessionId: 's1' }), '/bots/a1/chats/s1');
    assert.equal(R.formatRoute('agents', {}), '/bots');
    assert.equal(R.formatRoute('forgeSession', { sessionId: A }), `/forge/sessions/${A}`);
    assert.equal(R.formatRoute('mobileLaunch', { mobilePage: 1 }), '/chats');
    assert.equal(R.formatRoute('home', { home: true, mobileNew: true }), '/');
    assert.equal(R.formatRoute('chat', { sessionId: 'not-an-id' }), '/chats');
    assert.equal(R.formatRoute('chat', { sessionId: A, mobileConversation: true, openDesign: B }), `/chats/${A}`);
    assert.equal(R.formatRoute('calendar', { day: '9 Dec' }), '/calendar');
    assert.equal(R.formatRoute('library', { section: 'makes', makeId: '../../x' }), '/library/makes');
    assert.equal(R.formatRoute('library', { section: 'nope' }), '/library');
    assert.equal(R.formatRoute('botsShell', { agentId: 'a1', panel: true }), '/bots/a1/settings');
    assert.equal(R.formatRoute('botsShell', { agentId: 'a1', panel: 'not-a-section' }), '/bots/a1');
    assert.equal(R.formatRoute('botsShell', { agentId: '../x' }), '/bots');
    assert.equal(R.formatRoute('botsRoom', {}), '/bots');
    assert.equal(R.formatRoute('swarm', { systemId: 'new' }), '/teams');
    assert.equal(R.formatRoute('tool-store', { query: 'a&b=c' }), '/tool-store?q=a%26b%3Dc');
    assert.deepEqual(parse(R.formatRoute('tool-store', { query: 'a&b=c' })).options, { query: 'a&b=c' });
    // Built-in ids never become an installed tab's address; a malformed id has none.
    for (const tab of ['settings', 'mobileLaunch', 'agents']) assert.notEqual(R.formatRoute(tab, {})?.startsWith('/tab/'), true, tab);
    for (const tab of ['', '1abc', 'a/b', '../x', 'a b', null, undefined, 42]) assert.equal(R.formatRoute(tab, {}), null, String(tab));
    assert.equal(R.formatRoute('crm', { tabPath: '../../api' }), '/tab/crm');
  });

  check('unknown and malformed addresses are unknown, never guessed', () => {
    for (const address of ['/nope', '/Calendar', '/chats/xyz', `/chats/${A}/more`, `/chats/${A.toUpperCase()}`, '/calendar/2026-1-9',
      '/library/makes/zz', '/library/nope', '/kip/x', '/bots/a1/x', '/bots/a1/settings/nope', '/bots/rooms', '/bots/rooms/r1/x/y',
      '/forge/sessions/x', '/forge/x', `/projects/${A}/x`, '/tab', '/tab/1x', '/tab/settings', '/tab/home', '/tab/crm/a/b',
      '/chats/..%2f..%2fapi', '/%2F%2Fevil.example', '/tool-store/x', '/notes/x', '/automations/x',
      '/api/sessions', '/static/js/app.js', `/chats/${A};x`]) {
      const route = parse(address);
      assert.equal(route.kind, 'unknown', address);
      assert.equal(route.canonical, '/', address);
    }
  });

  check('another origin, credentials and protocol-relative addresses are refused', () => {
    for (const address of ['https://evil.example/calendar', '//evil.example/calendar', 'http://127.0.0.1:9999/calendar',
      `http://user:pw@127.0.0.1:8420/chats/${A}`, 'javascript:alert(1)', 'data:text/html,x', 'http://[::1', '\\\\evil.example\\x']) {
      const route = parse(address);
      assert.equal(route.kind, 'unknown', address);
      assert.ok(route.foreign, address);
    }
    assert.equal(R.routeKey('https://evil.example/x?y=1'), '/x?y=1');
    // Dot segments, plain or encoded, are folded by the URL parser before anything reads them: they stay inside the app.
    for (const [address, canonical] of [['/chats/%2e%2e', '/'], ['/tab/crm/..', '/'], ['/settings/%2e%2e', '/'], ['/library/makes/../../api', '/']])
      assert.equal(parse(address).canonical, canonical, address);
  });

  check('every old link form opens its page at its new address', () => {
    const OLD = [
      [`/?chat=${A}`, 'chat', { sessionId: A }, `/chats/${A}`],
      ['/?agent=a1', 'botsShell', { agentId: 'a1' }, '/bots/a1'],
      ['/?agent=a1&chat=s1', 'botsShell', { agentId: 'a1', sessionId: 's1' }, '/bots/a1/chats/s1'],
      ['/?agent=a1&chat=s1&message=m1', 'botsShell', { agentId: 'a1', sessionId: 's1', messageId: 'm1' }, '/bots/a1/chats/s1?message=m1'],
      ['/?agent=a1&attention=inbox', 'botsShell', { agentId: 'a1', attention: 'inbox' }, '/bots/a1'],
      ['/?room=r1&thread=t1', 'botsRoom', { roomId: 'r1', threadId: 't1' }, '/bots/rooms/r1/threads/t1'],
      ['/?department=d1', 'botsTeamMap', { departmentId: 'd1' }, '/bots/team/d1'],
      ...['chat', 'home', 'library', 'notes', 'tasks', 'calendar'].map(view => [`/?view=${view}`, view, {}, R.formatRoute(view, {})]),
      ['/?newchat=1', 'chat', { mobileNew: true }, '/chats'],
      [`/#/library/makes/${A}`, 'library', { section: 'makes', makeId: A }, `/library/makes/${A}`],
      [`/#/library/designs/${A}`, 'library', { section: 'designs', designId: A }, `/library/designs/${A}`],
      [`/#/design/${A}`, 'library', { section: 'designs', designId: A }, `/library/designs/${A}`],
      ['/#/studio', 'studio', {}, '/tab/studio'],
      [`/#/studio/${A}`, 'studio', { videoId: A }, `/tab/studio/${A}`],
      [`/tab/studio#/studio/${A}`, 'studio', { videoId: A }, `/tab/studio/${A}`],
    ];
    for (const [address, tab, options, canonical] of OLD) {
      const route = parse(address);
      assert.equal(route.kind, 'legacy', address);
      assert.equal(route.tab, tab, address);
      assert.deepEqual(route.options, options, address);
      assert.equal(route.canonical, canonical, address);
    }
    // A plain chat link is looked up first (a bot's or Forge's chat opens in its own place).
    assert.equal(parse(`/?chat=${A}`).lookup, A);
    // The iPhone app's launches and the push links the server sends today (core/mobile_activity.py) all parse.
    for (const address of ['/?chat=0123456789ab', '/?agent=a1b2c3d4e5', '/?agent=a1b2c3d4e5&ring=' + 'f'.repeat(32) + '&exp=1765300000', '/'])
      assert.notEqual(parse(address).kind, 'unknown', address);
  });

  check('a ringing bot link carries its ring once and then opens the bot', () => {
    const ring = 'a'.repeat(32);
    const route = parse(`/?agent=a1&ring=${ring}&exp=1765300000`);
    assert.equal(route.kind, 'legacy'); assert.equal(route.ring, ring); assert.equal(route.exp, '1765300000');
    assert.equal(route.tab, 'botsShell'); assert.deepEqual(route.options, { agentId: 'a1' }); assert.equal(route.canonical, '/bots/a1');
    const bad = parse('/?agent=a1&ring=nope&exp=soon');
    assert.equal(bad.ring, null); assert.equal(bad.exp, null); assert.equal(bad.tab, 'botsShell');
    assert.equal(parse(`/?ring=${ring}`).tab, 'home');
  });

  check('malformed old links are unknown, not half-opened', () => {
    for (const address of ['/?chat=../x', '/?chat=', '/?agent=../x', '/?room=a/b', '/?session=' + A, '/?message=m1', '/?chat=ABCDEF012345'])
      assert.equal(parse(address).kind, 'unknown', address);
    const view = parse('/?view=settings');
    assert.equal(view.tab, 'home'); assert.equal(view.unknown, true);
    // Unrelated query words on "/" are Home as before.
    assert.equal(parse('/?utm=1').kind, 'page');
    assert.equal(parse('/#/nope').kind, 'page');
  });

  check("another account's last address is not reopened", () => {
    const saved = { address: '/bots/a1/settings/memory', account: 'ana' };
    assert.equal(R.foreignRestore(saved, '/bots/a1/settings/memory', 'ben'), true, "ana's last page under ben: Home");
    assert.equal(R.foreignRestore(saved, '/bots/a1/settings/memory', 'ana'), false, 'her own: restored');
    assert.equal(R.foreignRestore(saved, '/calendar', 'ben'), false, 'a different address is a link opened on purpose');
    assert.equal(R.foreignRestore({ address: '/', account: 'ana' }, '/', 'ben'), false);
    for (const bad of [null, {}, { address: 1, account: 'ana' }, { address: '/calendar' }]) assert.equal(R.foreignRestore(bad, '/calendar', 'ben'), false);
  });

  check('the tab look comes from the address', () => {
    assert.deepEqual(R.routeLook('/calendar'), { label: 'Calendar', icon: 'calendar' });
    assert.deepEqual(R.routeLook(`/chats/${A}`), { label: 'Chat', icon: 'chat' });
    assert.deepEqual(R.routeLook(`/library/makes/${A}`), { label: 'Make', icon: 'make' });
    assert.deepEqual(R.routeLook('/automations'), { label: 'Automations', icon: 'tasks' });
    assert.deepEqual(R.routeLook('/bots/a1'), { label: 'Bot', icon: 'bot' });
    assert.deepEqual(R.routeLook('/tab/crm'), { label: 'Crm', icon: 'tab' });
    assert.deepEqual(R.routeLook('/settings/appearance'), { label: 'Settings', icon: 'settings' });
    assert.deepEqual(R.routeLook('/nope'), { label: 'Home', icon: 'home' });
  });

  // --- windowTabs.js ---------------------------------------------------------------------------------------------
  let n = 0;
  const fresh = () => W.createTabs({ look: route => R.routeLook(route), newId: () => `id${++n}` });

  check('safe routes: this app\'s own path and query only', () => {
    assert.equal(W.safeRoute('/calendar'), '/calendar');
    assert.equal(W.safeRoute('/chats/x?y=1#frag'), '/chats/x?y=1');
    for (const bad of ['//evil.example/x', 'https://evil.example/', 'calendar', '/a\\b', '/a b', '/a\u0000', '', null, 42, '/' + 'x'.repeat(700)])
      assert.equal(W.safeRoute(bad), null, String(bad));
    assert.equal(W.storageKey('david', 'main'), 'kairos:tabs:david:main');
    assert.equal(W.storageKey('', ''), 'kairos:tabs:local:main');
  });

  check('opening, navigating and one item one tab', () => {
    const tabs = fresh();
    const changes = [];
    tabs.onChange(snapshot => changes.push(snapshot.active));
    const home = tabs.navigate('/');
    assert.equal(tabs.list().length, 1); assert.equal(home.title, 'Home'); assert.equal(home.icon, 'home');
    tabs.navigate('/calendar');   // inside a tab: the tab's address moves
    assert.equal(tabs.list().length, 1); assert.equal(tabs.active().route, '/calendar'); assert.equal(tabs.active().title, 'Calendar');
    const chat = tabs.open(`/chats/${A}`, { title: 'Plan the week' });
    assert.equal(tabs.list().length, 2); assert.equal(tabs.active().id, chat.id); assert.equal(chat.title, 'Plan the week');
    assert.equal(tabs.open(`/chats/${A}`).id, chat.id, 'one item, one tab');
    tabs.activate(home.id);
    tabs.navigate(`/chats/${A}`);   // navigating to an address another tab shows switches to it
    assert.equal(tabs.active().id, chat.id); assert.equal(tabs.list().find(t => t.id === home.id).route, '/calendar');
    tabs.navigate(`/chats/${A}`, { title: 'Renamed' });
    assert.equal(tabs.active().title, 'Renamed');
    const background = tabs.open('/notes', { activate: false });
    assert.equal(tabs.active().id, chat.id); assert.ok(background);
    assert.deepEqual(tabs.list().map(t => t.route), ['/calendar', `/chats/${A}`, '/notes'], 'a new tab opens after the open one');
    assert.equal(tabs.open('//evil.example'), null);
    assert.equal(tabs.navigate('https://evil.example/'), null);
    assert.ok(changes.length > 3);
  });

  check('a tab that is not open goes on to the chat made from it, and nothing else does', () => {
    const tabs = fresh(), home = tabs.navigate('/'), notes = tabs.open('/notes');
    assert.equal(tabs.readdress(notes.id, '/notes', `/chats/${A}`), null, 'the open tab is where the person is');
    assert.equal(tabs.readdress(home.id, '/calendar', `/chats/${A}`), null, 'it has gone somewhere else since');
    assert.equal(tabs.readdress('none', '/', `/chats/${A}`), null, 'closed');
    assert.equal(tabs.readdress(home.id, '/', 'https://evil.example/'), null);
    assert.equal(tabs.readdress(home.id, '/', '/notes'), null, 'one address, one tab');
    assert.deepEqual(tabs.list().map(t => t.route), ['/', '/notes']);
    assert.equal(tabs.readdress(home.id, '/', `/chats/${A}`, { title: 'Kiln' }).title, 'Kiln');
    assert.deepEqual([tabs.list().map(t => t.route), tabs.active().id], [[`/chats/${A}`, '/notes'], notes.id]);
  });

  check('close picks the most recently used and never closes the last tab', () => {
    const tabs = fresh();
    const a = tabs.navigate('/'), b = tabs.open('/calendar'), c = tabs.open('/notes');
    tabs.activate(a.id); tabs.activate(c.id);   // MRU: c, a, b
    assert.equal(tabs.close(c.id).id, a.id);
    assert.equal(tabs.close(b.id).id, a.id);
    assert.equal(tabs.close(a.id), null, 'the last tab stays');
    assert.equal(tabs.list().length, 1);
  });

  check('Ctrl+Tab order: most recently used first, both ways round', () => {
    const tabs = fresh();
    const a = tabs.navigate('/'), b = tabs.open('/calendar'), c = tabs.open('/notes');
    tabs.activate(a.id);           // MRU: a, c, b
    assert.equal(tabs.mruTarget(0), a.id);
    assert.equal(tabs.mruTarget(1), c.id);
    assert.equal(tabs.mruTarget(2), b.id);
    assert.equal(tabs.mruTarget(3), a.id);
    assert.equal(tabs.mruTarget(-1), b.id);
    const single = fresh(); single.navigate('/');
    assert.equal(single.mruTarget(1), null);
  });

  check('state dots, titles and moving', () => {
    const tabs = fresh();
    const a = tabs.navigate(`/chats/${A}`), b = tabs.open('/automations');
    tabs.setState(a.id, 'working'); tabs.setState(b.id, 'attention'); tabs.setState(b.id, 'bogus');
    assert.deepEqual(tabs.list().map(t => t.state), ['working', 'attention']);
    tabs.setTitle(a.id, 'x'.repeat(500));
    assert.equal(tabs.list()[0].title.length, 200);
    tabs.move(b.id, 0);
    assert.deepEqual(tabs.list().map(t => t.id), [b.id, a.id]);
  });

  check('save and restore: order, the open tab and MRU come back; malformed data is dropped', () => {
    const tabs = fresh();
    const a = tabs.navigate('/'), b = tabs.open('/calendar', { title: 'Calendar' }), c = tabs.open(`/chats/${A}`, { title: 'Plan' });
    tabs.setState(c.id, 'working');
    tabs.activate(b.id);
    const saved = JSON.parse(JSON.stringify(tabs.serialize()));
    assert.deepEqual(saved, { v: 1, tabs: [{ route: '/', title: 'Home', icon: 'home' }, { route: '/calendar', title: 'Calendar', icon: 'calendar' },
      { route: `/chats/${A}`, title: 'Plan', icon: 'chat' }], active: 1, mru: [1, 2, 0] });
    const back = fresh();
    assert.equal(back.restore(saved), true);
    assert.deepEqual(back.list().map(t => [t.route, t.title, t.state]), [['/', 'Home', ''], ['/calendar', 'Calendar', ''], [`/chats/${A}`, 'Plan', '']]);
    assert.equal(back.active().route, '/calendar');
    assert.equal(back.list().find(t => t.id === back.mruTarget(1)).route, `/chats/${A}`);
    for (const bad of [null, 'x', {}, { v: 2, tabs: [] }, { v: 1, tabs: 'x' }]) assert.equal(fresh().restore(bad), false, JSON.stringify(bad));
    const mixed = fresh();
    mixed.restore({ v: 1, tabs: [{ route: '//evil.example/' }, { route: 'https://evil.example/' }, { route: '/notes', title: 7 }, { route: '/notes' },
      null, { route: '/calendar', title: '<img src=x>' }], active: 99, mru: ['x', 5] });
    assert.deepEqual(mixed.list().map(t => [t.route, t.title]), [['/notes', 'Notes'], ['/calendar', '<img src=x>']]);
    assert.equal(mixed.active().route, '/notes', 'a missing open tab falls back to the first');
    const many = fresh();
    many.restore({ v: 1, tabs: Array.from({ length: 100 }, (_, i) => ({ route: `/calendar/2026-01-${String(i % 28 + 1).padStart(2, '0')}?n=${i}` })), active: 0 });
    assert.equal(many.list().length, W.MAX_TABS);
  });

  // --- electron/lastAddress.js -----------------------------------------------------------------------------------
  check('the launch address keeps only a page of this backend', () => {
    // Without the reserved list (a broken install) only "/" is a page; then the backend's one list is read.
    assert.equal(L.pageAddress(`${ORIGIN}/calendar`, ORIGIN, null), null);
    assert.equal(L.pageAddress(`${ORIGIN}/`, ORIGIN, null), '/');
    assert.deepEqual(L.reservedPrefixes(require('node:fs'), path, path.join(__dirname, '..')), require('../static/reserved-paths.json').prefixes);
    for (const [url, kept] of [[`${ORIGIN}/calendar`, '/calendar'], [`${ORIGIN}/chats/${A}?message=m1`, `/chats/${A}?message=m1`], [`${ORIGIN}/`, '/'],
      [`${ORIGIN}/chats/${A}?window=chat`, null], ['https://evil.example/calendar', null], [`${ORIGIN}/api/sessions`, null],
      [`${ORIGIN}/static/js/app.js`, null], [`${ORIGIN}/usage-overlay`, null], [`http://u:p@127.0.0.1:8420/calendar`, null],
      ['file:///C:/app/splash.html', null], ['not a url', null], [`${ORIGIN}/favicon.ico`, null], [`${ORIGIN}/${'x'.repeat(700)}`, null]])
      assert.equal(L.pageAddress(url, ORIGIN), kept, url);
    const files = new Map();
    const fs = { readFileSync: file => { if (!files.has(file)) throw new Error('none'); return files.get(file); }, writeFileSync: (file, text) => files.set(file, text) };
    const io = { fs, path, folder: '/profile', repoRoot: '/nowhere' };
    const file = path.join('/profile', L.FILE);
    assert.equal(L.launchUrl(ORIGIN, io), ORIGIN, 'first launch: the start page');
    files.set(file, JSON.stringify({ address: '/calendar/2026-12-09' }));
    assert.equal(L.launchUrl(ORIGIN, io), `${ORIGIN}/calendar/2026-12-09`);
    for (const address of ['//evil.example/x', 'https://evil.example/', '/api/sessions', '/?window=chat&session=' + A, 42, '/'])
      { files.set(file, JSON.stringify({ address })); assert.equal(L.launchUrl(ORIGIN, io), ORIGIN, String(address)); }
    files.set(file, '{not json');
    assert.equal(L.launchUrl(ORIGIN, io), ORIGIN);
    // Watching: in-page moves and full loads are kept, the last one wins, chat windows and other origins are not.
    const handlers = {};
    const contents = { on: (type, fn) => { handlers[type] = fn; }, once: (type, fn) => { handlers[type] = fn; } };
    L.watch(contents, ORIGIN, io);
    handlers['did-navigate-in-page']({}, `${ORIGIN}/notes`, true);
    handlers['did-navigate-in-page']({}, 'https://evil.example/x', true);
    handlers['did-navigate-in-page']({}, `${ORIGIN}/automations`, false);   // a frame inside the page: not the window's address
    handlers['did-navigate']({}, `${ORIGIN}/automations`, 200, 'OK');
    handlers.destroyed();
    assert.deepEqual(JSON.parse(files.get(file)), { address: '/automations' });
  });

  console.log(`PASS: ${passed.length} checks\n - ${passed.join('\n - ')}`);
})().catch(error => { console.error(error); process.exit(1); });
