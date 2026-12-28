// Real School renderer, isolated synthetic API. No user account or outside network.
// SCHOOL_LOOK=parchment runs the checks in Parchment (the app default is Night).
// SCHOOL_SHOTS=<folder> only takes pictures (overview, a course, an assignment, the empty state) in Night and Parchment,
// at desktop and phone width, and saves them there; SCHOOL_DIR=<folder> points the renderer at another copy of the tab.
const { scriptSrc } = require('./app-page-policy.cjs');
const { app, BrowserWindow, session } = require('electron');
const { exitAfterFlush } = require('./electron-exit.cjs');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const assert = require('node:assert/strict');
const root = path.resolve(__dirname, '..');
const tabDir = process.env.SCHOOL_DIR ? path.resolve(process.env.SCHOOL_DIR) : path.join(root, 'tabs', 'school');
const shotsDir = process.env.SCHOOL_SHOTS ? path.resolve(process.env.SCHOOL_SHOTS) : null;
const output = shotsDir || path.join(root, 'data', 'ui-review', 'school-' + Date.now());
require('./run-isolation.cjs').sweepOldRuns(output);
const fixture = require('../demo/fixtures.js')({ state: { empty: false } }).fixture;
const errors = [], outside = [], writes = [];
const now = Date.now() / 1000;
// A moment `days` from now, at 23:59 local, the way Canvas sends a deadline.
const at = (days, hour = 23, minute = 59) => { const d = new Date(); d.setDate(d.getDate() + days); d.setHours(hour, minute, 0, 0); return d.toISOString(); };
const seed = () => [
  { id: 'a1', course: 'Database Systems', title: 'Problem set 4', due: at(-2), completed: false, url: '', description: '', attachment_links: ['https://example.com/ps4.pdf'] },
  { id: 'a2', course: 'Modern History', title: 'Reading response: the Industrial Revolution', due: at(0), completed: false, url: 'https://school.example.com/a2', description: 'Write 500 words on one primary source.\nCite it.', attachment_links: [] },
  { id: 'a3', course: 'Database Systems', title: 'Lab report 3', due: at(2), completed: false, url: '', description: '', attachment_links: [] },
  { id: 'a4', course: 'Software Design', title: 'Midterm project proposal', due: at(5), completed: false, url: 'https://school.example.com/a4',
    description: 'One page on what you will build, who it is for and how you will test it.', attachment_links: ['https://example.com/rubric.pdf', 'https://example.com/template.docx'] },
  { id: 'a5', course: 'Modern History', title: 'Final essay', due: at(20), completed: false, url: '', description: '', attachment_links: [] },
  { id: 'a6', course: 'Software Design', title: 'Quiz 3', due: at(-5), completed: true, url: '', description: '', attachment_links: [] },
  { id: 'a7', course: 'Software Design', title: 'Participation journal', due: null, completed: false, url: '', description: '', attachment_links: [] },
];
let assignments = seed();
const drafts = {};
const settings = { canvas_base_url: '', ics_url: '', canvas_api_token_configured: false, last_synced_at: now - 3600, last_sync_source: 'canvas_api' };
const liveRuns = {}, liveClients = new Set();
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  if (url.pathname.startsWith('/api/')) {
    if (url.pathname === '/api/chat/live/events') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' });
      liveClients.add(res); res.write(`data: ${JSON.stringify({ type: 'snapshot', runs: liveRuns })}\n\n`);
      res.on('close', () => liveClients.delete(res)); return;
    }
    res.setHeader('Content-Type', 'application/json');
    let value;
    const method = req.method;
    let fields = {};
    if (method !== 'GET') { let body = ''; for await (const chunk of req) body += chunk; fields = body ? JSON.parse(body) : {}; }
    const find = (id) => assignments.find((a) => a.id === id);
    if (url.pathname === '/api/chat/live/snapshot') value = { type: 'snapshot', runs: liveRuns };
    else if (url.pathname === '/api/system/custom-tabs') value = [{ id: 'school', label: 'School', icon_svg: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="8"/></svg>', user_tab: false, format: 'folder',
      view_url: '/tab-files/school/view.js', style_url: fs.existsSync(path.join(tabDir, 'view.css')) ? '/tab-files/school/view.css' : null }];
    else if (url.pathname === '/api/sessions/school-session') value = { id: 'school-session', title: 'School: Software Design', model_endpoint_id: 'm1',
      messages: [{ role: 'user', content: 'Context for this course chat.', ts: now }] };
    else if (url.pathname === '/api/tab-school/settings') {
      if (method === 'PUT') { writes.push({ path: url.pathname, fields }); Object.assign(settings, { canvas_base_url: fields.canvas_base_url, ics_url: fields.ics_url }); }
      value = settings;
    }
    else if (url.pathname === '/api/tab-school/sync') { writes.push({ path: url.pathname, fields }); value = { count: assignments.length, source: 'canvas_api' }; }
    else if (url.pathname === '/api/tab-school/courses') {
      // The server's own course list (service.list_courses); the new view derives the same counts from the assignments.
      const nowIso = new Date().toISOString();
      value = [...new Set(assignments.map((a) => a.course))].sort().map((name) => {
        const items = assignments.filter((a) => a.course === name), open = items.filter((a) => !a.completed);
        return { name, assignment_count: items.length, upcoming_count: open.filter((a) => a.due && a.due >= nowIso).length, overdue_count: open.filter((a) => a.due && a.due < nowIso).length };
      });
    }
    else if (url.pathname === '/api/tab-school/courses/session') value = { session_id: 'school-session' };
    else if (url.pathname === '/api/tab-school/assignments') {
      let items = [...assignments];
      const course = url.searchParams.get('course');
      if (course) items = items.filter((a) => a.course === course);
      if (url.searchParams.get('include_completed') !== 'true') items = items.filter((a) => !a.completed);
      value = items;
    }
    else if (/^\/api\/tab-school\/assignments\/[^/]+$/.test(url.pathname)) {
      const a = find(url.pathname.split('/')[4]);
      if (method === 'PATCH') { writes.push({ path: url.pathname, fields }); Object.assign(a, fields); }
      value = a;
    }
    else if (/\/draft$/.test(url.pathname)) {
      const id = url.pathname.split('/')[4];
      if (method === 'PUT') { writes.push({ path: url.pathname, fields }); drafts[id] = fields.content; }
      value = { content: drafts[id] || '' };
    }
    else if (/\/sync-memory$/.test(url.pathname)) { writes.push({ path: url.pathname, fields }); value = { updated: false }; }
    else {
      try { value = fixture(url); }
      catch (error) { errors.push(error.message); res.writeHead(404); value = { detail: 'Missing fixture' }; }
    }
    res.end(JSON.stringify(value)); return;
  }
  const tabFile = url.pathname.match(/^\/tab-files\/school\/(view\.js|view\.css)$/);
  const file = tabFile ? path.join(tabDir, tabFile[1])
    : path.resolve(root, url.pathname === '/' ? 'static/index.html' : '.' + decodeURIComponent(url.pathname));
  if (!tabFile && !file.startsWith(path.join(root, 'static') + path.sep)) { res.writeHead(404); res.end(); return; }
  try {
    res.setHeader('Content-Type', ({ '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.jpg': 'image/jpeg', '.png': 'image/png' })[path.extname(file)] || 'application/octet-stream');
    res.setHeader('Content-Security-Policy', `default-src 'self'; script-src ${scriptSrc(url.pathname)}; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:`);
    res.setHeader('Cache-Control', 'no-store');
    res.end(fs.readFileSync(file));
  } catch { res.writeHead(404); res.end(); }
});
app.setPath('userData', require('./run-isolation.cjs').perRunDir(path.join(root, 'data', 'school-smoke-profile'), { removeAtExit: true }));  // per run (2026-12-10)
app.commandLine.appendSwitch('force-device-scale-factor', '1');
const delay = (ms) => new Promise((r) => setTimeout(r, ms));
app.whenReady().then(async () => {
  fs.mkdirSync(output, { recursive: true });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = 'http://127.0.0.1:' + server.address().port;
  session.defaultSession.webRequest.onBeforeRequest((details, cb) => {
    if (details.url.startsWith(base + '/')) return cb({});
    outside.push(details.url); cb({ cancel: true });
  });
  const win = new BrowserWindow({ width: 1440, height: 1000, show: false, useContentSize: true,
    webPreferences: { offscreen: true, contextIsolation: true, nodeIntegration: false } });
  win.webContents.on('console-message', (details) => { if (details.level === 'error') errors.push(details.message); });
  const js = (code) => win.webContents.executeJavaScript(code);
  const wait = async (condition) => {
    for (let n = 0; n < 80; n++) { if (await js(condition)) return; await delay(50); }
    throw new Error('Timed out: ' + condition);
  };
  const capture = async (name) => { await delay(450); fs.writeFileSync(path.join(output, name + '.png'), (await win.webContents.capturePage()).toPNG()); };
  const overflow = () => js(`document.querySelector('.school-view').scrollWidth > document.querySelector('.school-view').clientWidth + 2`);
  // Leave and come back, so the tab always loads its data again.
  const openTab = async () => { await js("import('/static/js/app.js').then(m=>m.switchTab('home'))"); await delay(150); await js("import('/static/js/app.js').then(m=>m.switchTab('school'))"); await wait("!!document.querySelector('#school-body') && !document.querySelector('.school-loading')"); };
  const look = (mode) => js(`import('/static/js/appearance.js').then(m => m.updateAppearance({ mode: ${JSON.stringify(mode)} }))`);
  const text = (selector) => js(`[...document.querySelectorAll(${JSON.stringify(selector)})].map(n=>n.textContent.trim())`);
  const clickText = async (selector, label) => { await js(`[...document.querySelectorAll(${JSON.stringify(selector)})].find(b=>b.textContent.includes(${JSON.stringify(label)})).click()`); await delay(150); };
  try {
    await win.loadURL(base);
    await wait("!!document.querySelector('.nc-cards') && !document.querySelector('.nc-cards .skeleton')");
    await js("document.getElementById('onboarding-overlay')?.classList.add('hidden')");

    if (shotsDir) {
      for (const [lookName, mode] of [['night', 'night'], ['light', 'default']]) {
        await look(mode);
        for (const [size, w, h] of [['desktop', 1440, 1000], ['phone', 390, 844]]) {
          win.setContentSize(w, h); await delay(300);
          assignments = seed();
          await openTab(); await capture(`school-overview-${lookName}-${size}`);
          await js("document.querySelector('#view-content').scrollTo(0, 99999); window.scrollTo(0, 99999)"); await capture(`school-overview-bottom-${lookName}-${size}`);
          await js("document.querySelector('#view-content').scrollTo(0, 0); window.scrollTo(0, 0)");
          await js("document.querySelector('.school-settings summary, .disclosure-panel summary').click()"); await capture(`school-connect-${lookName}-${size}`);
          await js("document.querySelector('.school-settings summary, .disclosure-panel summary').click()");
          await clickText('.school-course-row, .school-course-card, .school-course-card', 'Software Design'); await wait("document.querySelector('#school-body').textContent.includes('Midterm project proposal')");
          await capture(`school-course-${lookName}-${size}`);
          await js("[...document.querySelectorAll('#school-body *')].find(n=>n.children.length===0&&n.textContent.trim()==='Midterm project proposal').click()");
          await wait("!!document.querySelector('.school-course-chat .session-chat .side-chat-input')");
          await capture(`school-assignment-${lookName}-${size}`);
          assignments = []; await openTab(); await capture(`school-empty-${lookName}-${size}`);
        }
      }
      console.log(JSON.stringify({ ok: true, output, errors }));
      return;
    }

    if (process.env.SCHOOL_LOOK === 'parchment') await look('default');
    await openTab();
    const rowTitles = () => text('.school-row .school-task-title strong');
    assert.deepEqual(await text('.school-stat'), ['1Due today', '1Overdue', '3Due this week', '1Completed'].map((t) => t + '›'), 'tiles count each category');
    assert.deepEqual((await rowTitles()).sort(), ['Final essay', 'Lab report 3', 'Midterm project proposal', 'Participation journal', 'Problem set 4', 'Reading response: the Industrial Revolution'].sort(), 'All open lists every open assignment');
    assert.equal((await rowTitles())[0], 'Problem set 4', 'overdue work comes first');
    assert.deepEqual(await text('.school-chip'), ['All open6', 'Overdue1', 'Today1', 'This week3', 'Later1', 'No date1', 'Completed1', 'Everything7'], 'chips carry counts');
    assert.ok(await js("document.querySelector('.school-next').textContent.includes('Reading response')"), 'next due shows the nearest open deadline');
    assert.equal(await js("document.querySelector('.school-view').textContent.includes('\\u2014')"), false, 'no em dash in the copy');
    await capture('desktop-overview');
    assert.equal(await overflow(), false, 'overview fits');

    // A tile filters; a chip filters; search narrows.
    await clickText('.school-stat', 'Overdue'); assert.deepEqual(await rowTitles(), ['Problem set 4']);
    assert.equal(await js("document.querySelector('.school-stat.active .school-stat-name').textContent"), 'Overdue');
    await clickText('.school-chip', 'This week'); assert.equal((await rowTitles()).length, 3);
    await clickText('.school-chip', 'Completed'); assert.deepEqual(await rowTitles(), ['Quiz 3']);
    await clickText('.school-chip', 'All open');
    await js("{ const s=document.querySelector('.school-search'); s.value='lab'; s.dispatchEvent(new Event('input',{bubbles:true})); }");
    assert.deepEqual(await rowTitles(), ['Lab report 3']);
    await js("{ const s=document.querySelector('.school-search'); s.value=''; s.dispatchEvent(new Event('input',{bubbles:true})); }");

    // One-tap tick: completes through the same PATCH the details sheet uses.
    const before = writes.length;
    await js("[...document.querySelectorAll('.school-row')].find(r=>r.textContent.includes('Lab report 3')).querySelector('.school-tick').click()");
    await wait("!([...document.querySelectorAll('.school-row')].some(r=>r.textContent.includes('Lab report 3')))");
    assert.deepEqual(writes.slice(before).map((w) => [w.path, w.fields]), [['/api/tab-school/assignments/a3', { completed: true }]]);
    assert.equal(await js("document.querySelectorAll('.school-stat')[3].querySelector('strong').textContent"), '2', 'Completed tile follows the tick');
    await clickText('.school-chip', 'Completed');
    await js("[...document.querySelectorAll('.school-row')].find(r=>r.textContent.includes('Lab report 3')).querySelector('.school-tick').click()");
    await wait("[...document.querySelectorAll('.school-chip')].find(c=>c.textContent.startsWith('Completed')).textContent.endsWith('1')");
    assert.equal(assignments.find((a) => a.id === 'a3').completed, false, 'the tick reopens it');
    await clickText('.school-chip', 'All open');

    // Attachments stay one tap away from the list.
    assert.ok(await js("[...document.querySelectorAll('.school-row')].find(r=>r.textContent.includes('Problem set 4')).querySelector('.school-row-links a').href.endsWith('ps4.pdf')"));

    // The Canvas connection: save and sync keep working, and the header button syncs too.
    await js("document.querySelector('.school-settings summary').click()");
    await js("{ const i=document.querySelector('.school-settings input'); i.value='https://school.example.com'; i.dispatchEvent(new Event('input',{bubbles:true})); }");
    await clickText('.school-settings .btn', 'Save');
    await wait("document.querySelector('.school-status').textContent==='Saved.'");
    assert.equal(writes.filter((w) => w.path === '/api/tab-school/settings').pop().fields.canvas_base_url, 'https://school.example.com');
    await clickText('.school-actions .btn', 'Sync Canvas');
    await wait("!!document.querySelector('#school-body .school-row')");
    assert.equal(writes.filter((w) => w.path === '/api/tab-school/sync').length, 1, 'the header button syncs');

    // A course opens its own table; the tiles count that course only.
    await clickText('.school-course-row', 'Software Design');
    await wait("document.querySelector('.school-course-title')?.textContent==='Software Design'");
    assert.deepEqual((await rowTitles()).sort(), ['Midterm project proposal', 'Participation journal']);
    assert.deepEqual(await text('.school-stat'), ['0Due today', '0Overdue', '1Due this week', '1Completed'].map((t) => t + '›'));
    await capture('desktop-course');

    // The assignment: details sheet, gold action, editor and the course chat.
    await js("[...document.querySelectorAll('.school-task')].find(r=>r.textContent.includes('Midterm project proposal')).click()");
    await wait("!!document.querySelector('.school-course-chat .session-chat .side-chat-input')");
    assert.equal(await js("document.querySelector('.school-detail-title').textContent"), 'Midterm project proposal');
    assert.equal(await js("document.querySelectorAll('.school-info a').length"), 2, 'both attachments are listed');
    assert.ok(await js("!!document.querySelector('.school-detail-actions a[href=\"https://school.example.com/a4\"]')"), 'Open assignment link');
    await wait("!!document.querySelector('.school-course-chat .session-chat-models .custom-select')");   // drawn after the chat, once its models are read
    assert.ok(await js("!!document.querySelector('.school-course-chat .session-chat-models .custom-select') && [...document.querySelectorAll('.school-course-chat button')].some(b=>b.textContent==='Open in Chats')"));
    await clickText('.school-detail-actions .btn', 'Mark complete');
    await wait("document.querySelector('.school-detail-actions .btn').textContent==='Reopen'");
    assert.equal(assignments.find((a) => a.id === 'a4').completed, true);
    assert.equal(await js("document.querySelector('.school-detail-pills .school-pill').textContent"), 'Done');
    await clickText('.school-detail-actions .btn', 'Reopen');
    await wait("document.querySelector('.school-detail-actions .btn').textContent==='Mark complete'");
    assert.equal(assignments.find((a) => a.id === 'a4').completed, false);
    await js("{ const t=document.querySelector('.school-editor'); t.value='My outline'; t.dispatchEvent(new Event('input',{bubbles:true})); }");
    await wait("document.querySelector('.school-pane-head .meta').textContent==='Saved'");
    assert.equal(drafts.a4, 'My outline');
    await capture('desktop-assignment');
    assert.equal(await overflow(), false, 'assignment fits');

    // Back to the course, then every course.
    await clickText('.school-actions .btn', '‹ Software Design');
    await wait("document.querySelector('.school-course-title')?.textContent==='Software Design'");
    await clickText('.school-actions .btn', '‹ All courses');
    await wait("!!document.querySelector('.school-course-row')");

    // Phone.
    win.setContentSize(390, 844); await delay(300);
    await openTab();
    await capture('mobile-overview'); assert.equal(await overflow(), false, 'overview fits a phone');
    assert.ok(await js("getComputedStyle(document.querySelector('.school-summary')).overflowX==='auto'"), 'tiles scroll sideways on a phone');
    assert.ok(await js("getComputedStyle(document.querySelector('.school-chips')).overflowX==='auto'"), 'chips scroll sideways on a phone');
    assert.equal(await js("getComputedStyle(document.querySelector('.school-table-head')).display"), 'none');
    assert.equal(await js("[...document.querySelectorAll('.school-course-row')].filter(r=>r.offsetParent).length"), 3, 'three courses show until See all');
    assert.equal(await js("[...document.querySelectorAll('.school-tick,.school-task,.school-course-row')].filter(n=>n.offsetParent && n.getBoundingClientRect().height<44).length"), 0, 'rows are touch size');
    await js("document.querySelector('.school-task').click()");
    await wait("!!document.querySelector('.school-course-chat .session-chat .side-chat-input')");
    await capture('mobile-assignment'); assert.equal(await overflow(), false, 'assignment fits a phone');

    // Nothing synced yet.
    assignments = [];
    await openTab();
    await wait("document.querySelector('.school-view').textContent.includes('Your classes belong here')");
    await capture('mobile-empty');
    assert.equal(errors.length, 0, errors.join('\n'));
    assert.equal(outside.length, 0, 'No outside requests');
    console.log(JSON.stringify({ ok: true, output, writes: writes.length, checks: ['tiles', 'chips', 'search', 'tick', 'details sheet', 'editor draft', 'settings', 'sync', 'desktop/mobile', 'empty state'] }));
  } catch (error) {
    await capture('failure').catch(() => {});
    console.error(error.stack); console.error(JSON.stringify({ errors, outside, output }));
    process.exitCode = 1;
  } finally { win.destroy(); server.close(); exitAfterFlush(process.exitCode || 0); }
});
