// Pure gesture/routing checks. No browser, network, account or Electron needed.
// node --experimental-vm-modules scripts/test_mobile_shell.cjs
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
if (!vm.SourceTextModule) {
  const r = require('node:child_process').spawnSync(process.execPath, ['--experimental-vm-modules', '--no-warnings', __filename, ...process.argv.slice(2)], { stdio: 'inherit' });
  process.exit(r.status ?? 1);
}

class Surface {
  constructor() {
    this.handlers = new Map(); this.attrs = {}; this.clientWidth = 390;
    this.values = {}; this.style = { setProperty: (k, v) => { this.values[k] = v; } };
    const classes = new Set();
    this.classList = { add: (...vs) => vs.forEach(v => classes.add(v)), remove: (...vs) => vs.forEach(v => classes.delete(v)),
      contains: v => classes.has(v), toggle: (v, force) => { const on = force ?? !classes.has(v); on ? classes.add(v) : classes.delete(v); return on; } };
    this.style.removeProperty = k => { delete this.values[k]; };
    this.style.getPropertyValue = k => this.values[k] || '';
    this.contains = () => false;
  }
  addEventListener(type, action) { if (!this.handlers.has(type)) this.handlers.set(type, new Set()); this.handlers.get(type).add(action); }
  removeEventListener(type, action) { this.handlers.get(type)?.delete(action); }
  setAttribute(key, value) { this.attrs[key] = value; }
  focus() {}
  emit(type, event = {}) { for (const action of this.handlers.get(type) || []) action(event); }
}

(async () => {
  let enabled = true, modal = false;
  const reduced = Object.assign(new Surface(), { matches: false });
  const context = vm.createContext({
    document: { querySelector: () => modal, activeElement: {} },
    window: { getSelection: () => ({ isCollapsed: true }) },
    queueMicrotask: callback => callback(), innerWidth: 390, performance: { now: () => 1000 }, setTimeout: action => action(), AbortController,
  });
  const shared = { mobileOn: () => enabled, reduced, haptic() {}, phone: new Surface(), go() {},
    button(label, action, className = 'ms-glass') { const node = context.document.createElement('button'); node.textContent = label; node.className = className; node.addEventListener('click', action); return node; }, edgeBlur() {} };
  const stubs = {
    './mobileShared.js': shared,
    // The desktop card only positions itself in a real window.
    './menuFit.js': { fitMenu() {} },
    './api.js': { api: async () => ({ providers: [] }), modelMark: () => null, el(tag, attrs = {}, children = []) {
      const node = context.document.createElement(tag);
      for (const [key, value] of Object.entries(attrs)) {
        if (key === 'class') node.className = value;
        else if (key === 'text') { node.textContent = value; const text = context.document.createElement('#text'); text.textContent = value; node.append(text); }
        else if (key.startsWith('on')) node.addEventListener(key.slice(2), value);
        else if (key === 'value') node.value = value;
        else {
          node.setAttribute(key, value);
          if (key.startsWith('data-')) node.dataset[key.slice(5).replace(/-([a-z])/g, (_, letter) => letter.toUpperCase())] = value;
        }
      }
      node.append(...children); return node;
    } }, './brand.js': { ICON: '' }, './icons.js': { ICONS: {} },
    './mascot.js': { createMascot() { return context.document.createElement('kairos-mascot'); } },
    // chatStream.js attaches window and document listeners when it loads; this pure test needs only its two reads.
    './chatStream.js': { listInFlight: () => [], subscribeAll: () => () => {} },
    './mobileActions.js': { openNotifications() {} },
    './kipPicker.js': { wireKipSwitch: () => ({ sync() {}, dispose() {} }) },
    './homeCards.js': { mountHomeCards: () => ({ dispose() {} }) },
    './mobileHistory.js': { mountHistory() {} },
    './mobileTabSheet.js': { openMoreSheet() {}, initMoreSheet() {} },
    './mobileActivity.js': { initActivity() {}, attachActivity() {}, activityMetadata() {}, refreshActivity() {} },
  };
  const cache = new Map();
  async function load(name) {
    if (cache.has(name)) return cache.get(name);
    let mod;
    if (stubs[name]) {
      const values = stubs[name];
      mod = new vm.SyntheticModule(Object.keys(values), function () { for (const key of Object.keys(values)) this.setExport(key, values[key]); }, { context });
    } else {
      mod = new vm.SourceTextModule(fs.readFileSync(path.join(__dirname, '../static/js', name), 'utf8'), { context });
    }
    cache.set(name, mod); await mod.link(load); await mod.evaluate(); return mod;
  }
  const { mountPager } = (await load('./mobilePager.js')).namespace;
  const { phoneRoute } = (await load('./mobileShell.js')).namespace;
  assert.equal(phoneRoute('home', {}).tab, 'mobileLaunch', 'Home is the New chat screen: on a phone, the Chats launch page');
  assert.equal(phoneRoute('forgeShell', { projectId: 'project' }).tab, 'forgeHome', 'Phone project entry uses the shared project screen');
  assert.equal(phoneRoute('forgeShell', { projectId: 'project' }).options.mobilePage, 1, 'Project entry opens Sessions');
  assert.equal(phoneRoute('forgeShell', { sessionId: 'session' }).tab, 'forgeShell', 'Session entry pushes its conversation');
  assert.equal(phoneRoute('forgeShell', { projectId: 'project', mobileTool: 'explorer' }).tab, 'forgeShell', 'Project files remain reachable without a session');

  assert.equal(phoneRoute('chat', {}).tab, 'mobileLaunch');
  assert.equal(phoneRoute('chat', {}).options.mobilePage, 0);
  assert.equal(phoneRoute('chat', { mobileNew: true }).options.mobilePage, 0);
  assert.equal(phoneRoute('chat', { mobilePage: 1 }).options.mobilePage, 1, 'Conversation Back retains history page');
  for (const options of [{ sessionId: 's1' }, { projectId: 'p1' }, { mobileConversation: true }]) assert.equal(phoneRoute('chat', options).tab, 'chat');
  enabled = false;
  assert.equal(phoneRoute('chat', {}).tab, 'chat', 'Desktop and legacy routing stays unchanged');
  enabled = true;

  const host = new Surface(), pages = [new Surface(), new Surface()], tabs = [new Surface(), new Surface()];
  const pager = mountPager(host, pages, tabs);
  const target = { closest: () => null };
  function swipe(x, y, dx, dy, atTarget = target, cancelled = false) {
    const event = (px, py) => ({ target: atTarget, touches: [{ clientX: px, clientY: py }], cancelable: true, preventDefault() { this.prevented = true; } });
    host.emit('touchstart', event(x, y));
    const move = event(x + dx, y + dy); host.emit('touchmove', move);
    const progress = host.values['--ms-page'];
    host.emit(cancelled ? 'touchcancel' : 'touchend', {});
    return { move, progress };
  }
  assert.equal(pages[1].inert, true, 'Off-page controls cannot receive focus');
  let result = swipe(300, 200, -100, 2);
  assert.ok(result.progress > 0 && result.progress < 1, 'Thumb follows drag progress');
  assert.equal(host.values['--ms-page'], 1);
  assert.equal(tabs[1].attrs['aria-selected'], 'true');
  assert.equal(pages[0].inert, true);
  // 2026-11-03 (David): a swipe right opens the app's sidebar from either page; the switch goes back to New.
  swipe(80, 200, 100, 0);
  assert.equal(host.values['--ms-page'], 1, 'A swipe right is left to the sidebar');
  swipe(10, 200, 100, 0);
  assert.equal(host.values['--ms-page'], 1, 'System edge is untouched');
  const row = { closest: selector => selector === 'button' || selector === '.ms-history-main' ? {} : null };
  swipe(300, 200, 100, 0, row);
  assert.equal(host.values['--ms-page'], 1, 'A rightward row swipe does not page back either');
  tabs[0].emit('click', {}); assert.equal(host.values['--ms-page'], 0, 'The switch goes back to New');
  swipe(300, 200, -100, 150);
  assert.equal(host.values['--ms-page'], 0, 'Vertical scrolling never switches pages');
  swipe(300, 200, -100, 0, target, true);
  assert.equal(host.values['--ms-page'], 0, 'Touch cancellation restores the selected page');
  modal = true; swipe(300, 200, -100, 0);
  assert.equal(host.values['--ms-page'], 0, 'Sheets and permission dialogs own their gestures'); modal = false;
  reduced.matches = true;
  result = swipe(300, 200, -100, 0);
  assert.equal(result.progress, 0, 'Reduced motion has no interactive slide');
  assert.equal(host.values['--ms-page'], 1, 'Reduced motion still switches instantly at release');
  let prevented = false;
  tabs[1].emit('keydown', { key: 'Home', preventDefault() { prevented = true; } });
  assert.equal(prevented, true); assert.equal(host.values['--ms-page'], 0);
  pager.dispose();
  assert.ok([...host.handlers.values()].every(actions => actions.size === 0), 'View disposal removes gesture handlers');
  // A4-A7 use DOM doubles so listener identity, reparenting and cleanup are
  // exercised without Electron. The visual verifier still checks geometry.
  const mutationObservers = [];
  context.MutationObserver = class {
    constructor(callback) { this.callback = callback; this.active = false; mutationObservers.push(this); }
    observe() { this.active = true; } disconnect() { this.active = false; }
  };
  context.requestAnimationFrame = callback => { callback(); return 1; }; context.cancelAnimationFrame = () => {};
  context.setInterval = () => 1; context.clearInterval = () => {};
  context.Event = class { constructor(type) { this.type = type; } };
  context.innerHeight = 844;
  const doc = new Surface(); doc.activeElement = null;
  class Element extends Surface {
    constructor(tag) { super(); this.tagName = tag.toUpperCase(); this.children = []; this.hidden = false; this.disabled = false; this.tabIndex = 0; this.dataset = {}; this.value = ''; this.scrollHeight = 100; this.placeholder = ''; this.textContent = ''; this.isRoot = false;
      this.contains = node => this === node || this.children.some(child => child.contains(node)); }
    get isConnected() { return this.isRoot || !!this.parentNode?.isConnected; }
    get parentElement() { return this.parentNode; }
    get childElementCount() { return this.children.filter(child => child.tagName !== '#COMMENT').length; }
    get firstChild() { return this.children[0]; }
    get firstElementChild() { return this.children.find(node => !node.tagName.startsWith('#')); }
    get nextElementSibling() { return this.parentNode?.children[this.parentNode.children.indexOf(this) + 1]; }
    set className(value) { this._className?.split(' ').forEach(c => this.classList.remove(c)); this._className = value; value.split(' ').forEach(c => this.classList.add(c)); }
    get className() { return this._className || ''; }
    append(...nodes) { for (const node of nodes) { node.remove(); node.parentNode = this; this.children.push(node); } }
    prepend(...nodes) { [...nodes].reverse().forEach(node => { node.remove(); node.parentNode = this; this.children.unshift(node); }); }
    before(node) { const parent = this.parentNode; node.remove(); node.parentNode = parent; parent.children.splice(parent.children.indexOf(this), 0, node); }
    after(node) { const parent = this.parentNode; node.remove(); node.parentNode = parent; parent.children.splice(parent.children.indexOf(this) + 1, 0, node); }
    remove() { if (this.parentNode) this.parentNode.children.splice(this.parentNode.children.indexOf(this), 1); this.parentNode = null; }
    replaceChildren(...nodes) { [...this.children].forEach(node => node.remove()); this.append(...nodes); }
    matches(selector) { return selector.split(',').some(part => {
      part = part.trim();
      if (part === '[data-model-default="true"]') return this.dataset.modelDefault === 'true';
      if (part === '[data-page-search]') return !!this.dataset.pageSearch;
      if (part === '[data-mobile-row]') return !!this.dataset.mobileRow;
      if (part === '[hidden]') return this.hidden;
      if (part === '[inert]') return this.inert;
      if (part === '[tabindex]') return this.attrs.tabindex !== undefined;
      if (part.startsWith('.')) return part.slice(1).split('.').every(name => this.classList.contains(name));
      return this.tagName === part.toUpperCase();
    }); }
    closest(selector) { return this.matches(selector) ? this : this.parentNode?.closest(selector) || null; }
    querySelectorAll(selector) { return this.children.flatMap(child => [...(child.matches(selector) ? [child] : []), ...child.querySelectorAll(selector)]); }
    querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
    getClientRects() { return this.closest('[hidden], [inert]') ? [] : [{}]; }
    hasAttribute(key) { return this.attrs[key] !== undefined; }
    getAttribute(key) { return this.attrs[key]; }
    removeAttribute(key) { delete this.attrs[key]; }
    focus() { doc.activeElement = this; }
    click() { if (!this.disabled) this.emit('click', { target: this, preventDefault() {}, stopImmediatePropagation() {} }); }
    dispatchEvent(event) { this.emit(event.type, event); }
    scrollIntoView() { this.scrolled = true; }
    showModal() { this.open = true; } close() { this.open = false; }
    getAnimations() { return []; } animate() {}
    getBoundingClientRect() { return { left: 0, top: 100, right: 390, bottom: 844, width: 390, height: 744 }; }
  }
  doc.body = new Element('body'); doc.body.isRoot = true;
  doc.documentElement = new Element('html');
  doc.createDocumentFragment = () => new Element('#fragment');
  doc.createElement = tag => new Element(tag); doc.createComment = () => new Element('#comment');
  // The phone model sheet looks for a visible opener in the page (b36f6844): the document searches its body, as in a browser.
  doc.querySelector = selector => doc.body.querySelector(selector); doc.querySelectorAll = selector => doc.body.querySelectorAll(selector);
  context.document = doc;
  const win = new Surface(); win.visualViewport = Object.assign(new Surface(), { height: 500, offsetTop: 20 }); context.window = win;
  const { keyboardLift, watchKeyboard, mountGitDock } = (await load('./mobileDock.js')).namespace;
  assert.equal(keyboardLift(844, { height: 500, offsetTop: 20 }), 324);
  assert.equal(keyboardLift(500, { height: 600, offsetTop: 0 }), 0);
  assert.equal(keyboardLift(844, null), 0);
  // Sub-pixel visual viewport rounding is not a keyboard (2026-10-21).
  assert.equal(keyboardLift(793, { height: 792.4, offsetTop: 0 }), 0);
  assert.equal((await load('./mobileDock.js')).namespace.mountMobileDock, undefined, 'Retired dock API is gone');
  const { mountPageSearch } = (await load('./mobilePageSearch.js')).namespace;
  const view = new Element('section'), toolbar = new Element('div'), header = new Element('header');
  header.className = 'view-header'; doc.body.append(view); view.append(header, toolbar);
  const searchInput = new Element('input'); searchInput.dataset.pageSearch = 'true'; searchInput.value = 'retained query'; toolbar.append(searchInput);
  let searches = 0; searchInput.addEventListener('input', () => searches++);
  const disposeSearch = mountPageSearch(view, 'library');
  assert.equal(header.nextElementSibling.className, 'ms-page-search', 'Search pill is immediately under title');
  assert.equal(header.nextElementSibling.querySelector('input'), searchInput, 'Native field identity is retained');
  assert.equal(searchInput.value, 'retained query'); searchInput.emit('input'); assert.equal(searches, 1);
  assert.equal(doc.body.querySelector('.ms-dock'), null, 'No bottom dock exists');
  for (let cycle = 0; cycle < 3; cycle++) {
    enabled = false; shared.phone.emit('change');
    assert.equal(searchInput.parentNode, toolbar, 'Desktop restores native field');
    enabled = true; shared.phone.emit('change');
    assert.equal(searchInput.parentNode, header.nextElementSibling); assert.equal(searchInput.value, 'retained query');
    assert.equal(view.querySelectorAll('.ms-page-search').length, 1, 'Resize creates one pill');
  }
  disposeSearch(); assert.equal(searchInput.parentNode, toolbar);
  // Vault retains its header while Browse/Map replace the native search host.
  const disposeSubviewSearch = mountPageSearch(view, 'library');
  const oldPill = view.querySelector('.ms-page-search');
  const mapToolbar = new Element('div'), mapSearch = new Element('input');
  mapSearch.dataset.pageSearch = 'true'; mapToolbar.append(mapSearch);
  let mapSearches = 0; mapSearch.addEventListener('input', () => mapSearches++);
  toolbar.remove(); view.append(mapToolbar);
  for (const observer of mutationObservers.filter(o => o.active)) observer.callback();
  assert.equal(oldPill.isConnected, false, 'Subview replacement removes stale search pill');
  assert.equal(searchInput.isConnected, false, 'Removed subview field leaves the page');
  assert.equal(header.nextElementSibling.querySelector('input'), mapSearch, 'Retained header uses the new subview field');
  assert.equal(view.querySelectorAll('.ms-page-search').length, 1, 'Subview replacement keeps exactly one pill');
  mapSearch.value = 'Projects note 4'; mapSearch.emit('input');
  assert.equal(mapSearches, 1, 'Typing reaches the new subview listener');
  assert.equal(searches, 1, 'Typing no longer reaches the old subview listener');
  enabled = false; shared.phone.emit('change');
  assert.equal(mapSearch.parentNode, mapToolbar, 'Desktop restores search to the new subview');
  enabled = true; shared.phone.emit('change');
  const browseSearch = new Element('input'); browseSearch.dataset.pageSearch = 'true'; toolbar.append(browseSearch);
  mapToolbar.remove(); view.append(toolbar);
  for (const observer of mutationObservers.filter(o => o.active)) observer.callback();
  assert.equal(header.nextElementSibling.querySelector('input'), browseSearch, 'Returning to Browse mounts its new native search under the retained title');
  assert.equal(mapSearch.isConnected, false, 'Map field leaves with its subview');
  assert.equal(view.querySelectorAll('.ms-page-search').length, 1, 'Return transition also keeps exactly one pill');
  disposeSubviewSearch(); assert.equal(browseSearch.parentNode, toolbar); browseSearch.remove();
  for (const tab of ['notes', 'tasks', 'email', 'cookbook']) {
    searchInput.remove();
    const row = new Element('div'); row.dataset.mobileRow = 'true'; row.textContent = 'Matching item'; toolbar.append(row);
    const dispose = mountPageSearch(view, tab), field = view.querySelector('input'), pill = view.querySelector('.ms-page-search');
    const note = view.querySelector('.ms-page-search-note');
    field.value = 'matching'; field.emit('input'); assert.equal(row.classList.contains('ms-filtered-out'), false);
    field.value = 'absent'; field.emit('input'); assert.equal(row.classList.contains('ms-filtered-out'), true);
    assert.equal(note.hidden, false); assert.ok(note.textContent.includes('absent')); assert.equal(note.parentNode, header.parentNode, 'No-match note lives in page');
    const replacement = new Element('div'); replacement.dataset.mobileRow = 'true'; replacement.textContent = 'New item'; row.remove(); toolbar.append(replacement);
    for (const observer of mutationObservers.filter(o => o.active)) observer.callback();
    assert.equal(field.value, 'absent', 'Query survives row refresh'); assert.equal(replacement.classList.contains('ms-filtered-out'), true, 'Refresh reapplies query');
    assert.equal(view.querySelectorAll('.ms-page-search').length, 1);
    field.value = ''; field.emit('input'); assert.equal(replacement.classList.contains('ms-filtered-out'), false); assert.equal(note.hidden, true);
    field.value = 'new'; field.emit('input');
    enabled = false; shared.phone.emit('change'); assert.equal(pill.isConnected, false); assert.equal(view.querySelectorAll('.ms-filtered-out').length, 0);
    enabled = true; shared.phone.emit('change'); assert.equal(view.querySelector('input').value, 'new', 'Phone query survives desktop round trip');
    dispose(); replacement.remove();
  }
  assert.equal(mountPageSearch(view, 'calendar')(), undefined, 'Calendar keeps its existing header controls');
  const keyboardNode = new Element('div'), unwatch = watchKeyboard(keyboardNode);
  assert.equal(keyboardNode.values['--ms-keyboard'], '324px'); unwatch(); assert.equal(keyboardNode.values['--ms-keyboard'], undefined);
  const message = new Element('input'), commit = new Element('button'), push = new Element('button');
  let commits = 0, pushes = 0; commit.addEventListener('click', () => commits++); push.addEventListener('click', () => pushes++);
  const disposeLegacyGit = mountGitDock(view, { files: [{ staged: true }], message, commit, push });
  const gitDock = view.querySelector('.ms-git-dock'); gitDock.querySelector('button').click(); assert.equal(doc.activeElement, message);
  message.value = 'Fix'; gitDock.querySelector('button').click(); assert.equal(commits, 1); gitDock.querySelectorAll('button')[1].click(); assert.equal(pushes, 1);
  assert.equal(gitDock.values['--ms-keyboard'], '324px'); disposeLegacyGit(); assert.equal(gitDock.isConnected, false);
  const { composerExpanded, mountMobileComposer } = (await load('./mobileComposer.js')).namespace;
  for (const reason of ['focused', 'draft', 'attachments', 'recording', 'busy']) assert.equal(composerExpanded({ [reason]: true }), true);
  assert.equal(composerExpanded({}), false);
  const composer = new Element('div'), input = new Element('textarea'), attachments = new Element('div');
  input.placeholder = 'Original'; toolbar.append(attachments, composer); composer.append(input);
  const disposeComposer = mountMobileComposer({ composer, input, attachmentHost: attachments, context: 'Test project' });
  assert.equal(composer.classList.contains('ms-composer-expanded'), false);
  input.focus(); composer.emit('focusin'); assert.equal(composer.classList.contains('ms-composer-expanded'), true);
  assert.equal(doc.activeElement, input, 'Morph preserves focused input identity'); assert.equal(input.parentNode, composer);
  input.value = 'draft'; doc.activeElement = null; composer.emit('focusout'); assert.equal(composer.classList.contains('ms-composer-expanded'), true);
  input.value = ''; input.emit('input'); assert.equal(composer.classList.contains('ms-composer-expanded'), false);
  enabled = false; shared.phone.emit('change'); assert.equal(attachments.parentNode, toolbar); assert.equal(input.placeholder, 'Original');
  enabled = true; shared.phone.emit('change'); disposeComposer(); assert.equal(attachments.parentNode, toolbar);
  const { openMobileSheet } = (await load('./mobileSheet.js')).namespace;
  const opener = new Element('button'), sheetContent = new Element('section'); doc.body.append(opener);
  const sheet = openMobileSheet({ title: 'Detail', content: sheetContent, opener });
  assert.equal(sheet.dialog.open, true);
  const controls = sheet.dialog.querySelectorAll('button'); controls.at(-1).focus();
  let trapped = false; sheet.dialog.emit('keydown', { key: 'Tab', preventDefault() { trapped = true; } });
  assert.equal(trapped, true); assert.equal(doc.activeElement, controls[0]);
  sheet.dialog.emit('cancel', { preventDefault() {} }); assert.equal(sheet.dialog.isConnected, false); assert.equal(doc.activeElement, opener);
  const swipeSheet = openMobileSheet({ title: 'Swipe', content: new Element('section'), opener });
  const grabber = swipeSheet.dialog.querySelector('.ms-sheet-grabber');
  const mouse = (node, type, y, target = grabber) => swipeSheet.dialog.emit(type, { pointerType: 'mouse', button: 0, clientX: 100, clientY: y, pointerId: 1, target: node || target, cancelable: true, preventDefault() {} });
  // Swipe down: below a quarter of the sheet height it springs back and stays open, past it the same close() runs once.
  mouse(grabber, 'pointerdown', 20); mouse(grabber, 'pointermove', 60); mouse(grabber, 'pointerup', 60);
  assert.equal(swipeSheet.dialog.isConnected, true, 'A short drag springs back');
  assert.equal(swipeSheet.dialog.style.transform, '', 'The spring-back clears the drag transform');
  const body = swipeSheet.dialog.querySelector('.ms-sheet-body');
  mouse(body, 'pointerdown', 120); mouse(body, 'pointermove', 400); mouse(body, 'pointerup', 400);
  assert.equal(swipeSheet.dialog.isConnected, true, 'A mouse drag from the body does not dismiss (text selection stays usable)');
  mouse(grabber, 'pointerdown', 20); mouse(grabber, 'pointermove', 40); mouse(grabber, 'pointermove', 300); mouse(grabber, 'pointerup', 300);
  assert.equal(swipeSheet.dialog.isConnected, false, 'Dragging the handle down past a quarter of the height closes the sheet');
  const resizeSheet = openMobileSheet({ title: 'Resize', content: new Element('section'), opener }); enabled = false; shared.phone.emit('change'); assert.equal(resizeSheet.dialog.isConnected, false); enabled = true;
  const { quotaTone, knownQuota, renderMobileCatalogMenu, mountMobileModelSheet, appendEndpointCatalogs } = (await load('./mobileModelSheet.js')).namespace;
  assert.equal(quotaTone(79.99), 'normal'); assert.equal(quotaTone(80), 'warning'); assert.equal(quotaTone(89.99), 'warning'); assert.equal(quotaTone(90), 'danger');
  for (const value of [null, undefined, '', 'unknown', NaN]) assert.equal(knownQuota(value), false);
  for (const value of [0, 80, '90']) assert.equal(knownQuota(value), true);
  const modelTrigger = new Element('button'), modelMenu = new Element('div'), permission = new Element('select');
  toolbar.append(modelTrigger, modelMenu, permission); modelMenu.classList.add('hidden');
  let pickedConnection, pickedModel, pickedEffort;
  renderMobileCatalogMenu(modelMenu, { endpoints: [{ id: 'codex', name: 'Codex', kind: 'codex_cli', model: 'm1' }], endpointId: 'codex', model: 'm1', effort: null,
    catalog: [{ id: 'm1', display_name: 'Model One', supported_efforts: [{ effort: 'low' }, { effort: 'high' }] }, { id: 'custom', display_name: 'Other', supported_efforts: [] }],
    onConnection: id => { pickedConnection = id; }, onModel: id => { pickedModel = id; }, onEffort: effort => { pickedEffort = effort; } });
  const modelPicker = mountMobileModelSheet({ trigger: modelTrigger, menu: modelMenu, permission });
  assert.equal(modelPicker.open(), true); assert.equal(modelMenu.parentNode.classList.contains('ms-model-root'), true);
  modelMenu.querySelector('.model-connection-item').click(); assert.equal(pickedConnection, 'codex');
  modelMenu.querySelectorAll('.model-catalog-item')[1].click(); assert.equal(pickedModel, 'custom', 'Model selection delegates to the existing controller callback');
  const modelDialog = doc.body.querySelector('.ms-sheet');
  const optionsButton = modelDialog.querySelector('.ms-model-extras').querySelector('button'); optionsButton.click();
  const optionsPage = modelDialog.querySelector('.ms-model-options');
  assert.equal(permission.parentNode, optionsPage, 'The same permission control moves into Options');
  const slider = optionsPage.querySelector('input'); assert.equal(slider.attrs.max, '2', 'Slider derives its discrete bounds from the real effort buttons plus Default');
  slider.value = '2'; slider.emit('input'); assert.equal(slider.attrs['aria-valuetext'], 'high'); slider.emit('change'); assert.equal(pickedEffort, 'high');
  let sheetClickStopped = false;
  modelDialog.emit('click', { target: modelDialog.querySelector('input'), stopPropagation() { sheetClickStopped = true; } });
  assert.equal(sheetClickStopped, true, 'Sheet search/options clicks cannot reach the chat outside-click handler');
  modelPicker.dispose(); assert.equal(permission.parentNode, toolbar); assert.equal(modelMenu.parentNode, toolbar); assert.equal(modelMenu.classList.contains('hidden'), true);
  // Board controls still delegate to the real model/effort callbacks, and
  // unsupported efforts never appear. Exercise both presentations without Electron.
  doc.documentElement.classList.add('kairos-redesign');
  const boardMenu = new Element('div'), boardTrigger = new Element('button'); toolbar.append(boardMenu, boardTrigger);
  const fixture = { endpoints: [{ id: 'claude', name: 'My Claude', kind: 'claude_cli', model: 'sonnet' }, { id: 'local', name: 'Cookbook', kind: 'local', model: 'qwen' }],
    endpointId: 'claude', model: 'sonnet', effort: 'high', catalog: [{ id: 'sonnet', display_name: 'Sonnet 5.5', description: 'Balanced', supported_efforts: [{ effort: 'low' }, { effort: 'high' }] }],
    onConnection: id => { pickedConnection = id; }, onModel: id => { pickedModel = id; }, onEffort: effort => { pickedEffort = effort; } };
  renderMobileCatalogMenu(boardMenu, fixture);
  const boardPicker = mountMobileModelSheet({ trigger: boardTrigger, menu: boardMenu }); boardPicker.open();
  const providerTabs = boardMenu.querySelector('.ms-provider-tabs').querySelectorAll('button');
  assert.deepEqual(providerTabs.map(tab => tab.textContent), ['Claude', 'Local']);
  providerTabs[1].click(); assert.equal(pickedConnection, 'local');
  assert.equal(boardMenu.querySelector('.model-catalog-item').attrs['aria-checked'], 'true');
  const directEffort = boardMenu.querySelector('.model-effort-row');
  directEffort.querySelectorAll('button').find(node => node.textContent === 'high').click(); assert.equal(pickedEffort, 'high');
  assert.equal(directEffort.attrs['aria-label'], 'Effort');
  renderMobileCatalogMenu(boardMenu, { ...fixture, catalog: [{ id: 'sonnet', display_name: 'Sonnet', supported_efforts: [] }] });
  assert.equal(boardMenu.querySelector('.model-effort-row'), null);
  boardPicker.dispose();
  enabled = false;
  renderMobileCatalogMenu(boardMenu, fixture);
  let otherPick;
  appendEndpointCatalogs(boardMenu, [['local', [{ id: 'qwen', display_name: 'qwen3:8b', description: 'Cookbook' }]]], (id, model) => { otherPick = [id, model]; });
  const otherList = boardMenu.querySelector('.model-other-catalog-list'); otherList.dataset.endpointId = 'local';
  const desktopPicker = mountMobileModelSheet({ trigger: boardTrigger, menu: boardMenu });
  boardMenu.dispatchEvent(new context.Event('kairos:model-menu-updated'));
  assert.deepEqual(boardMenu.querySelectorAll('.rd-model-group').map(node => node.textContent), ['My Claude', 'Cookbook']);
  otherList.querySelector('button').click(); assert.deepEqual(otherPick, ['local', 'qwen']);
  assert.ok(boardMenu.querySelector('.model-manage-item'));
  const desktopSearch = boardMenu.querySelector('.rd-model-search'); desktopSearch.value = 'qwen'; desktopSearch.emit('input');
  assert.equal(boardMenu.querySelector('.model-catalog-item').hidden, true);
  assert.equal(otherList.querySelector('button').hidden, false);
  desktopPicker.dispose(); enabled = true; doc.documentElement.classList.remove('kairos-redesign');
  await Promise.resolve(); // The account request may settle after dismissal.
  const { mountMobileVoiceRow } = (await load('./mobileVoiceRow.js')).namespace;
  const voiceComposer = new Element('div'), voiceMic = new Element('button'), openMic = new Element('button'); doc.body.append(voiceComposer); voiceComposer.append(voiceMic, openMic);
  let dictationDone = 0, dictationCancel = 0; voiceMic.addEventListener('click', () => dictationDone++); voiceMic.addEventListener('kairos:cancel-dictation', () => dictationCancel++);
  const disposeVoice = mountMobileVoiceRow(voiceComposer, voiceMic, openMic);
  voiceMic.classList.add('recording'); mutationObservers.filter(observer => observer.active).forEach(observer => observer.callback());
  assert.equal(voiceComposer.classList.contains('ms-dictating'), true); const voiceRow = voiceComposer.querySelector('.ms-voice-row');
  voiceRow.querySelectorAll('button').at(-1).click(); assert.equal(dictationDone, 1, 'Done uses the existing dictation action');
  voiceRow.querySelector('button').click(); assert.equal(dictationCancel, 1);
  disposeVoice(); assert.equal(voiceComposer.querySelector('.ms-voice-row'), null);
  // The phone Git adapter moves live controls. Exercise staging delegation,
  // commit-sheet input identity and desktop restoration without a renderer.
  const { mountMobileForgeChanges } = (await load('./mobileForgeChanges.js')).namespace;
  const git = new Element('div'), branchStatus = new Element('p'), gitActions = new Element('div');
  doc.body.append(git); git.append(branchStatus, gitActions);
  const stageAll = new Element('button'), unstageAll = new Element('button');
  stageAll.textContent = 'Stage all'; unstageAll.textContent = 'Unstage all'; gitActions.append(stageAll, unstageAll);
  let stageCalls = 0, unstageCalls = 0, diffCalls = 0, commitCalls = 0;
  stageAll.addEventListener('click', () => stageCalls++); unstageAll.addEventListener('click', () => unstageCalls++);
  const fileSections = ['Staged', 'Unstaged'].map(title => {
    const section = new Element('section'), heading = new Element('strong'), row = new Element('div'), code = new Element('code');
    section.className = 'forge-git-files'; row.className = 'forge-git-file'; heading.textContent = title; code.textContent = 'app.js';
    row.append(code); section.append(heading, row); git.append(section); return section;
  });
  const gitMessage = new Element('textarea'), gitCommit = new Element('button'), gitPush = new Element('button'), gitPull = new Element('button');
  gitMessage.value = 'Keep the real draft'; gitCommit.addEventListener('click', () => commitCalls++);
  git.append(gitMessage, gitCommit, gitPush, gitPull);
  const disposeGit = mountMobileForgeChanges(git, { state: { branch: 'topic', ahead: 1, behind: 0, files: [{ path: 'app.js', staged: true }] }, message: gitMessage, commit: gitCommit, push: gitPush, pull: gitPull, onDiff: path => { assert.equal(path, 'app.js'); diffCalls++; } });
  assert.equal(stageAll.parentNode, fileSections[1]); assert.equal(unstageAll.parentNode, fileSections[0]);
  stageAll.click(); unstageAll.click(); assert.equal(stageCalls, 1); assert.equal(unstageCalls, 1);
  git.querySelector('.mf-file-open').click(); assert.equal(diffCalls, 1, 'Changed files delegate to the shell diff action');
  const gitPill = git.querySelector('.mf-git-dock');
  assert.equal(gitPill.querySelector('button').textContent, 'Commit 1');
  gitPill.querySelector('button').click();
  assert.ok(gitMessage.closest('.mf-commit'), 'Commit sheet contains the original textarea');
  assert.equal(gitMessage.value, 'Keep the real draft'); assert.equal(doc.activeElement, gitMessage);
  gitCommit.click(); assert.equal(commitCalls, 1, 'Commit keeps its existing listener');
  enabled = false; shared.phone.emit('change');
  assert.equal(gitMessage.parentNode, git, 'Desktop restores the live commit message');
  assert.equal(stageAll.parentNode, gitActions); assert.equal(unstageAll.parentNode, gitActions);
  assert.equal(git.querySelector('.mf-git-dock'), null); assert.equal(git.querySelector('.mf-file-open'), null);
  enabled = true; shared.phone.emit('change');
  assert.ok(git.querySelector('.mf-git-dock')); disposeGit();
  assert.equal(gitMessage.parentNode, git); assert.equal(git.querySelector('.mf-git-dock'), null);
  const css = fs.readFileSync(path.join(__dirname, '../static/css/redesign-mobile.css'), 'utf8');
  assert.match(css, /settings-nav-item \{ min-height: 52px/); assert.match(css, /border-radius: 22px/);
  assert.match(css, /prefers-reduced-motion: reduce/); assert.match(css, /transition: border-radius var\(--rd-dur-push\)/);
  // The composer's morph names the push token since 3fe23a3a (one motion language); the token is still 280 ms.
  assert.match(fs.readFileSync(path.join(__dirname, '../static/css/redesign-motion.css'), 'utf8'), /--rd-dur-push: 280ms;/);
  assert.ok(mutationObservers.every(observer => !observer.active), 'All mounted observers disconnect');
  const source = name => fs.readFileSync(path.join(__dirname, '../static/js', name), 'utf8');
  for (const dir of ['js', 'css']) {
    for (const file of fs.readdirSync(path.join(__dirname, '../static', dir), { recursive: true })) {
      if (!/\.(js|css)$/.test(file)) continue;
      const text = fs.readFileSync(path.join(__dirname, '../static', dir, file), 'utf8');
      assert.doesNotMatch(text, /ms-dock(?:[\s.:,>{]|$)|ms-dock-note|ms-has-dock|ms-history-dock|data-mobile-dock|dataset\.mobileDock|mountMobileDock/, 'No retired dock code or styles in ' + file);
    }
  }

  assert.doesNotMatch(source('app.js'), /registerMobileDrawer/);
  assert.match(source('mobileChrome.js'), /mountSidebar\(\)/);
  assert.doesNotMatch(source('mobileChrome.js') + source('mobileShell.js') + source('mobileForge.js') + source('app.js'), /openTabSheet|ms-avatar|mobile-menu-btn/, 'The avatar and its workspace sheet are gone');
  // The phone's sliding sidebar (2026-11-02) replaced the bottom tab bar: no bar module, no bar space.
  assert.ok(!fs.existsSync(path.join(__dirname, '../static/js/mobileTabBar.js')), 'The tab bar module is gone');
  const sidebarSource = source('mobileSidebar.js');
  const noButton = sidebarSource.match(/const NO_BUTTON = \[([\s\S]*?)\]\.join/)[1];
  // Pushed pages keep their own Back and full-screen views their own way out; neither shows the menu button.
  assert.deepEqual([...noButton.matchAll(/'([^']+)'/g)].map(m => m[1]), ['.ms-conversation:not(.ms-launch-chat)', '.ms-live-chat', '.mf-session', '.settings-mobile-page', '.library-editor',
    '.vault-phone-detail', '.bots-shell', '.design-focus', '#chat-sessions.open', '.agent-conversations-home.is-open', '#view-content .artifact-panel', '.bots-panel-aside', '.bots-attn:not([hidden])',
    '.bv-page-back', '#content > .bl-card.is-over']);
  assert.match(sidebarSource, /registerMobileDrawer\(\{ panel: drawer, backdrop: scrim/);
  assert.match(sidebarSource, /keyboardLift\(innerHeight, window\.visualViewport\) > 0/, 'The keyboard hides the menu button');
  for (const label of ['Home', 'Chats', 'Forge', 'Bots']) assert.match(sidebarSource, new RegExp(`label: '${label}'`), label + ' is a sidebar row');
  assert.match(sidebarSource, /row\('more', 'More'/);
  assert.match(sidebarSource, /<span>New chat<\/span>/);
  assert.match(sidebarSource, /\.sidebar-settings-btn'\)\?\.click\(\)/, 'The profile opens Settings');
  for (const dir of ['js', 'css']) for (const file of fs.readdirSync(path.join(__dirname, '../static', dir), { recursive: true })) {
    if (!/\.(js|css)$/.test(file)) continue;
    assert.doesNotMatch(fs.readFileSync(path.join(__dirname, '../static', dir, file), 'utf8'), /ms-tabbar|mobileTabBar|openQuickCreate|ms-launch-clearance/, 'No retired tab bar code or styles in ' + file);
  }
  assert.match(source('agentsMessenger.js'), /class: 'agents-conversation-back'/);
  assert.match(source('agentsMessenger.js'), /\[back, phoneOpen, phoneActions, viewTabs\]/, 'The Agents bar keeps Back and Open chats, then the v2 phone actions, before the view tabs');
  assert.match(source('mobileTabSheet.js'), /IN_SIDEBAR = new Set\(\['home', 'chat'\]\)/, 'More lists every Kairos tab the sidebar does not, in any mode');
  assert.match(source('mobileTabSheet.js'), /sidebarLayout\(listed\.map\(tab => tab\.id\)\)/);
  assert.match(source('mobileTabSheet.js'), /knownTabs\(\)/);
  assert.match(source('mobileTabSheet.js'), /forgeProjectActions/);
  assert.doesNotMatch(source('mobileShell.js'), /'Your workspace':/);
  assert.doesNotMatch(source('mobileShell.js'), /Your day|touchstart/);
  assert.match(css, /position: fixed; top: 0; left: 0; right: 0; height: calc/);
  assert.match(css, /line-height: 24px; padding-block: 10px/);
  console.log('PASS: A1-A3 routing/pager; A4 page search/filter persistence, keyboard, Git actions and desktop restore; A5 input/draft identity; A6 sheet focus/swipe/resize and quota boundaries; A7 grouped geometry and reduced-motion contract; Forge phone Git delegation, commit-sheet drafts and desktop restoration');
})().catch(error => { console.error(error); process.exitCode = 1; });
