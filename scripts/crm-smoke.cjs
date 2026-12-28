// Real CRM renderer, isolated synthetic API. No user account or outside network.
const { scriptSrc } = require('./app-page-policy.cjs');
const { app, BrowserWindow, session } = require('electron');
const { exitAfterFlush } = require('./electron-exit.cjs');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const assert = require('node:assert/strict');
const root = path.resolve(__dirname, '..');
const output = path.join(root, 'data', 'ui-review', 'crm-' + Date.now());
require('./run-isolation.cjs').sweepOldRuns(output);
const fixture = require('../demo/fixtures.js')({ state: { empty: false } }).fixture;
const errors = [], outside = [], writes = [];
const now = Date.now() / 1000;
const day = new Date().toISOString().slice(0, 10);
const original = { id: 'task1', owner: 'local', title: 'Send revised proposal', contact: 'customer@example.com', project: 'Proposal',
  priority: 'high', priority_reason: 'The proposal has a requested deadline.', status: 'active', due_date: day,
  deadline_text: 'Friday', deadline_kind: 'explicit', notes: '', source_id: 'source1', evidence: [
    { message_id: 'message1', quote: 'Please send the revised proposal by Friday.', label: 'Work inbox', sent_at: new Date().toISOString() }],
  overrides: [], snoozed_until: null, proposal: null };
const state = { tasks: [structuredClone(original)], sources: [{ id: 'source1', label: 'Work inbox', kind: 'email', enabled: true, last_scan_at: now }],
  settings: { endpoint_id: 'model1', timezone: 'America/New_York', review_all: false, auto_scan: false, lookback_days: 14, interval_minutes: 30 },
  runs: [], failed_messages: 0, can_connect: true, scanning: false };
const reply = { draft: '', last_reply: null };
const liveRuns = {}, liveClients = new Set();
const liveBroadcast = packet => { for (const client of liveClients) client.write(`data: ${JSON.stringify(packet)}\n\n`); };
const replyState = () => ({ ...reply, can_send: true,
  target: { to: 'customer@example.com', subject: 'Re: Proposal', account: 'work@example.com' } });
let openRequests = 0, lastRequest = 0;   // for settled(): the page's own requests, live streams left out
const server = http.createServer(async (req, res) => {
  if (!req.url.startsWith('/api/chat/live/events')) { openRequests++; lastRequest = Date.now(); res.on('close', () => { openRequests--; lastRequest = Date.now(); }); }
  const url = new URL(req.url, 'http://localhost');
  if (url.pathname.startsWith('/api/')) {
    if (url.pathname === '/api/chat/live/events') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' });
      liveClients.add(res); res.write(`data: ${JSON.stringify({ type: 'snapshot', runs: structuredClone(liveRuns) })}\n\n`);
      res.on('close', () => liveClients.delete(res)); return;
    }
    res.setHeader('Content-Type', 'application/json');
    let value;
    if (url.pathname === '/api/chat/live/snapshot') value = { type: 'snapshot', runs: structuredClone(liveRuns) };
    else if (url.pathname === '/api/system/custom-tabs') value = [{ id: 'crm', label: 'CRM', icon_svg: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="8"/></svg>', user_tab: false, format: 'folder', view_url: '/tab-files/crm/view.js', style_url: '/tab-files/crm/view.css' }];
    else if (url.pathname === '/api/tab-crm/connections') value = { connections: [{ kind: 'email', id: 'email1', label: 'Work inbox' }], models: [{ id: 'model1', name: 'Claude', kind: 'claude_cli' }, { id: 'model2', name: 'ChatGPT', kind: 'codex_cli' }, { id: 'model3', name: 'Antigravity', kind: 'antigravity_cli' }] };
    else if (url.pathname === '/api/tab-crm/models/model1') value = [{ id: 'claude-haiku-5-5', name: 'Haiku 5.5' }, { id: 'claude-sonnet-5', name: 'Sonnet 5' }];
    else if (url.pathname === '/api/tab-crm/models/model3') value = [{ id: 'gemini-3-pro', name: 'Gemini 3 Pro' }];
    else if (url.pathname === '/api/agents') value = [];
    else if (url.pathname === '/api/tab-crm/messages/message1') value = { subject: 'Proposal', sender: 'customer@example.com', account: 'work@example.com',
      sent_at: new Date().toISOString(), body: 'Please send the revised proposal by Friday.\n<script>steal()</script><img src="https://example.com/tracker">', url: null };
    else if (url.pathname === '/api/tab-crm/messages/message1/original') value = { url: 'https://mail.google.com/mail/u/?authuser=work%40example.com#all/11b9d7d41d395e91', direct: true };
    else if (url.pathname === '/api/tab-crm' && req.method === 'GET') value = state;
    else if (url.pathname === '/api/tab-crm/tasks/task1/reply' && req.method === 'GET') value = replyState();
    else if (url.pathname === '/api/sessions/crm-session') value = { id: 'crm-session', title: 'CRM: Send revised proposal', model_endpoint_id: 'm1',
      messages: [{ role: 'user', content: 'Context for this chat, from my CRM task. Help me work on it.\n\nTask: Send revised proposal', ts: now }] };
    else if (url.pathname === '/api/chat/live' && req.method === 'POST') {
      let body = ''; for await (const chunk of req) body += chunk;
      const fields = JSON.parse(body);
      writes.push({ path: url.pathname, fields });
      const id = fields.session_id;
      const run = liveRuns[id] = { turnId: 'crm-turn', sessionTitle: 'CRM', prompt: fields.message,
        text: '', startedAt: Date.now() / 1000, status: 'processing', stopping: false,
        permission: null, toolEvents: [], toolSteps: [], handoffs: null, runId: null, error: null, revision: 1 };
      liveBroadcast({ type: 'started', sessionId: id, run: structuredClone(run) });
      res.end(JSON.stringify({ turn_id: run.turnId }));
      setTimeout(() => {
        run.text = 'Here is a plan for the proposal.'; run.revision++;
        liveBroadcast({ type: 'chunk', sessionId: id, turnId: run.turnId, revision: run.revision, chunk: run.text });
        run.status = 'done'; run.revision++;
        liveBroadcast({ type: 'update', sessionId: id, turnId: run.turnId, revision: run.revision,
          changes: { status: 'done', stopping: false, permission: null, error: null } });
      }, 50);
      return;
    }
    else if (url.pathname.startsWith('/api/tab-crm/') && req.method !== 'GET') {
      let body = ''; for await (const chunk of req) body += chunk;
      const fields = body ? JSON.parse(body) : {};
      writes.push({ path: url.pathname, fields });
      if (url.pathname === '/api/tab-crm/tasks/task1/draft') { reply.draft = 'Thanks, I will send the revised proposal by Friday.'; value = replyState(); }
      else if (url.pathname === '/api/tab-crm/tasks/task1/reply') { reply.draft = fields.draft; value = replyState(); }
      else if (url.pathname === '/api/tab-crm/tasks/task1/send') { reply.draft = ''; reply.last_reply = { at: now, to: 'customer@example.com' }; value = replyState(); }
      else if (url.pathname === '/api/tab-crm/tasks/task1/chat') value = { session_id: 'crm-session' };
      else if (url.pathname === '/api/tab-crm/tasks' && req.method === 'POST') {
        value = { ...original, ...fields, id: 'created-' + writes.length, evidence: [], source_id: null };
        state.tasks.push(value);
      } else if (url.pathname.startsWith('/api/tab-crm/tasks/')) {
        const id = url.pathname.split('/')[4];
        value = state.tasks.find((t) => t.id === id);
        Object.assign(value, fields);
      } else if (url.pathname === '/api/tab-crm/settings') value = Object.assign(state.settings, fields);
      else if (url.pathname === '/api/tab-crm/scan') value = { started: true };
      else value = { ok: true };
    } else {
      try { value = fixture(url); }
      catch (error) { errors.push(error.message); res.writeHead(404); value = { detail: 'Missing fixture' }; }
    }
    res.end(JSON.stringify(value)); return;
  }
  const tabFile = url.pathname.match(/^\/tab-files\/crm\/(view\.js|view\.css)$/);
  const file = tabFile ? path.join(root, 'tabs', 'crm', tabFile[1])
    : path.resolve(root, url.pathname === '/' ? 'static/index.html' : '.' + decodeURIComponent(url.pathname));
  if (!tabFile && !file.startsWith(path.join(root, 'static') + path.sep)) { res.writeHead(404); res.end(); return; }
  try {
    res.setHeader('Content-Type', ({ '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.jpg': 'image/jpeg', '.png': 'image/png' })[path.extname(file)] || 'application/octet-stream');
    res.setHeader('Content-Security-Policy', `default-src 'self'; script-src ${scriptSrc(url.pathname)}; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:`);
    res.end(fs.readFileSync(file));
  } catch { res.writeHead(404); res.end(); }
});
app.setPath('userData', require('./run-isolation.cjs').perRunDir(path.join(root, 'data', 'crm-smoke-profile'), { removeAtExit: true }));  // per run (2026-12-10)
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
  // A click's answer is on the page: nothing asked for in the last 120 ms, and the page has drawn since. A fixed wait
  // failed on a busy PC.
  const settled = async () => {
    await delay(120);
    for (let n = 0; n < 80 && (openRequests > 0 || Date.now() - lastRequest < 120); n++) await delay(50);
    await js('new Promise(done => setTimeout(done, 30))');
  };
  const click = async (text) => { await js(`[...document.querySelectorAll('.crm-view button')].find(b=>b.textContent===${JSON.stringify(text)}).click()`); await settled(); };
  const capture = async (name) => { await delay(250); fs.writeFileSync(path.join(output, name + '.png'), (await win.webContents.capturePage()).toPNG()); };
  const overflow = () => js(`document.querySelector('.crm-view').scrollWidth > document.querySelector('.crm-view').clientWidth + 2`);
  try {
    await win.loadURL(base);
    await wait("!!document.querySelector('.nc-cards') && !document.querySelector('.nc-cards .skeleton')");
    await js("window.__crmOriginalLinks=[]; window.jarvis={browser:{onOpenRequest:()=>()=>{},openExternal:async url=>{window.__crmOriginalLinks.push(url);return {ok:true}}}}; void 0;");
    await js("document.getElementById('onboarding-overlay')?.classList.add('hidden')");
    // CRM_LOOK=parchment runs the same checks in Parchment (the app default is Night).
    if (process.env.CRM_LOOK === 'parchment') await js("import('/static/js/appearance.js').then(m => m.updateAppearance({ mode: 'default' }))");
    await js("import('/static/js/app.js').then(m=>m.switchTab('crm'))");
    await wait("document.querySelectorAll('.crm-task').length===1");
    assert.equal(await js("document.querySelector('.crm-task strong').textContent"), original.title);
    await capture('desktop-tasks');
    await js("document.querySelector('.crm-task').click()");
    await wait("!!document.querySelector('.crm-detail')");
    await capture('desktop-detail');
    await click('Open source');
    await wait("window.__crmOriginalLinks.length>0");   // the answer comes after the click returns
    assert.equal(await js("window.__crmOriginalLinks[0]"), 'https://mail.google.com/mail/u/?authuser=work%40example.com#all/11b9d7d41d395e91');
    assert.equal(await js("!!document.querySelector('.crm-source-modal')"), false, 'Open source launches original webmail, not the captured-text dialog');
    // Plain web mode reserves the new tab during the click and removes its
    // opener before navigating it, even when source resolution is asynchronous.
    await js("window.__crmNative=window.jarvis; window.jarvis=undefined; window.__crmOldOpen=window.open; window.__crmWebTab={opener:window,location:{replace:url=>window.__crmWebUrl=url},close:()=>{window.__crmWebClosed=true}}; window.open=()=>window.__crmWebTab; void 0;");
    await click('Open source');
    assert.equal(await js("window.__crmWebTab.opener===null"), true, 'webmail cannot navigate the original app through its opener');
    await wait("!!window.__crmWebUrl");   // the answer comes after the click returns
    assert.equal(await js("window.__crmWebUrl"), 'https://mail.google.com/mail/u/?authuser=work%40example.com#all/11b9d7d41d395e91');
    await js("window.open=window.__crmOldOpen; window.jarvis=window.__crmNative; void 0;");
    await click('View captured text');
    await wait("!!document.querySelector('.crm-source-modal')");
    assert.equal(await js("document.querySelectorAll('.crm-source-modal img,.crm-source-modal script').length"), 0);
    assert.ok(await js("document.querySelector('.crm-source-text').textContent.includes('<script>steal()</script>')"));
    await capture('desktop-source');
    await js("document.querySelector('.crm-source-modal button').click()");
    await click('Mark complete');
    assert.equal(state.tasks[0].status, 'done');
    await click('Reopen');
    assert.equal(state.tasks[0].status, 'active');
    state.tasks[0].status = 'done';
    state.tasks[0].completion = { kind: 'sent_email', actor: 'user', quote: 'Here is the revised proposal.',
      url: 'https://mail.google.com/mail/u/0/#all/123', at: Date.now() / 1000 };
    await delay(5500);
    assert.ok(await js("document.querySelector('.crm-completion').textContent.includes('daily Sent-mail check')"));
    await click('View completion email');
    await wait("window.__crmOriginalLinks.length>1");   // the answer comes after the click returns
    assert.equal(await js("window.__crmOriginalLinks.at(-1)"), 'https://mail.google.com/mail/u/0/#all/123');
    await capture('desktop-daily-completed');
    await js("[...document.querySelectorAll('.crm-detail button')].find(b=>b.textContent==='View completion email').scrollIntoView({block:'center'})");
    await capture('desktop-daily-evidence');
    await click('Reopen');
    assert.equal(await js("[...document.querySelectorAll('.crm-detail button')].find(b=>b.textContent==='View completion email').hidden"), true);
    // Draft a reply with AI, then send it after confirming where it goes.
    const sentBefore = writes.length;
    await js("document.querySelector('[data-work=draft]').open=true");
    await wait("!!document.querySelector('[data-work=draft] textarea')");
    assert.ok(await js("document.querySelector('[data-work=draft]').textContent.includes('Replies to customer@example.com from work@example.com')"));
    await click('Draft with AI');
    await wait("document.querySelector('[data-work=draft] textarea')?.value.includes('by Friday')");
    await click('Send');
    await wait("!!document.querySelector('.confirm-panel')");
    assert.ok(await js("document.querySelector('.confirm-panel').textContent.includes('customer@example.com')"), 'confirm names the recipient');
    await js("[...document.querySelectorAll('.confirm-panel button')].find((b)=>b.textContent==='Send email').click()");
    for (let i = 0; i < 60 && !writes.slice(sentBefore).some((w) => w.path === '/api/tab-crm/tasks/task1/send'); i++) await delay(50);
    const sent = writes.slice(sentBefore).find((w) => w.path === '/api/tab-crm/tasks/task1/send');
    assert.deepEqual(sent?.fields, { draft: 'Thanks, I will send the revised proposal by Friday.' }, 'only the text is sent; the server picks the recipient');
    await wait("document.querySelector('[data-work=draft]').textContent.includes('Last reply sent to customer@example.com')");
    // The task's chat: its context, a model choice, and a streamed reply.
    await js("document.querySelector('[data-work=chat]').open=true");
    await wait("document.querySelectorAll('.crm-chat .msg').length===1");
    assert.ok(await js("document.querySelector('.crm-chat .msg.user').textContent.includes('Context for this chat')"));
    await wait("!!document.querySelector('.crm-chat .session-chat-models .custom-select')");   // the answer comes after the click returns
    assert.ok(await js("!!document.querySelector('.crm-chat .session-chat-models .custom-select') && [...document.querySelectorAll('.crm-chat button')].some((b)=>b.textContent==='Open in Chats')"));
    await js("{ const t=document.querySelector('.crm-chat textarea'); t.value='Make me a plan'; t.dispatchEvent(new Event('input',{bubbles:true})); document.querySelector('.crm-chat .side-chat-send').click(); }");
    await wait("[...document.querySelectorAll('.crm-chat .msg.assistant')].some((m)=>m.textContent.includes('Here is a plan'))");
    assert.equal(writes.filter((w) => w.path === '/api/chat/live').pop()?.fields.session_id, 'crm-session');
    await js("document.querySelector('[data-work=draft]').scrollIntoView({block:'start'})");
    await capture('desktop-task-work');
    // An asynchronous completion updates status without replacing a live chat
    // or losing the person's unsent follow-up and focus.
    await js("window.__crmChat=document.querySelector('.crm-chat'); window.__crmComposer=document.querySelector('.crm-chat textarea'); window.__crmComposer.value='Keep this unsent follow-up'; window.__crmComposer.focus()");
    state.tasks[0].status = 'done';
    state.tasks[0].completion = { kind: 'chat', actor: 'user', quote: 'I sent the revised proposal.', at: Date.now() / 1000 };
    await delay(5500);
    assert.equal(await js("document.querySelector('.crm-chat')===window.__crmChat"), true, 'completion preserves chat controller');
    assert.equal(await js("window.__crmComposer.value"), 'Keep this unsent follow-up', 'completion preserves unsent text');
    assert.equal(await js("document.activeElement===window.__crmComposer"), true, 'completion preserves focus');
    assert.ok(await js("document.querySelector('.crm-completion').textContent.includes('Completed automatically from chat')"));
    assert.ok(await js("[...document.querySelectorAll('.crm-detail button')].some(b=>b.textContent==='Reopen')"));
    await capture('desktop-auto-completed');
    const chatOpens = () => writes.filter((w) => w.path === '/api/tab-crm/tasks/task1/chat').length;
    const cardButton = (text) => `[...document.querySelectorAll('.crm-detail button')].some(b=>b.textContent===${JSON.stringify(text)})`;
    const pollOnce = () => delay(5600);
    assert.equal(chatOpens(), 1, 'the task chat is opened once per open');
    // (C) Reopen while the chat composer has focus: the card shows the new status and the chat keeps its unsent text.
    await click('Reopen');
    assert.equal(state.tasks[0].status, 'active');
    await wait(cardButton('Mark complete'));
    assert.equal(await js("document.querySelector('.crm-chat')===window.__crmChat"), true, 'Reopen keeps the chat controller');
    assert.equal(await js("window.__crmComposer.value"), 'Keep this unsent follow-up', 'Reopen keeps unsent chat text');
    assert.equal(await js("document.activeElement===window.__crmComposer"), true, 'Reopen keeps focus in the chat field');
    assert.equal(chatOpens(), 1, 'Reopen does not open the chat again');
    // (A) A focused reply draft: a server-side status change shows on the card while the field keeps focus
    // and text; other changes wait until focus leaves, then the card catches up.
    await js("document.querySelector('[data-work=chat]').open=false");
    await wait("!document.querySelector('.crm-chat')");
    await wait("!!document.querySelector('[data-work=draft] textarea')");
    await js("{ const d=document.querySelector('[data-work=draft] textarea'); window.__crmDraft=d; d.value='Draft kept while polling'; d.focus(); }");
    state.tasks[0].status = 'done'; state.tasks[0].notes = 'server note while focused';
    state.tasks[0].completion = { kind: 'chat', actor: 'user', quote: 'Done elsewhere.', at: Date.now() / 1000 };
    await pollOnce();
    assert.ok(await js(cardButton('Reopen')), 'card shows the new status while the draft is focused');
    assert.equal(await js("document.querySelector('[data-work=draft] textarea')===window.__crmDraft && document.activeElement===window.__crmDraft"), true, 'draft keeps focus');
    assert.equal(await js("window.__crmDraft.value"), 'Draft kept while polling', 'draft keeps its text');
    assert.equal(await js("document.querySelector('.crm-notes')?.textContent||''"), '', 'other changes wait while the field is focused');
    // blur() alone does not fire focusout in this window, so send it the way a real blur does.
    await js("window.__crmDraft.blur(); window.__crmDraft.dispatchEvent(new FocusEvent('focusout',{bubbles:true}))");
    await wait("(document.querySelector('.crm-notes')?.textContent||'').includes('server note while focused')");
    await pollOnce();
    assert.ok(await js(cardButton('Reopen')), 'card stays correct after focus leaves and another poll');
    // (B) An unsaved pick in the editor survives a server change, and the editor stays open.
    await click('Edit');
    await wait("!!document.querySelector('.crm-form')");
    const priorityButton = "[...document.querySelectorAll('.crm-form .field')].find((f)=>f.querySelector('label')?.textContent==='Priority')?.querySelector('.custom-select-btn')";
    await js(`${priorityButton}.click()`);
    await wait("[...document.querySelectorAll('.custom-select-item')].some((o)=>o.textContent==='Urgent')");
    await js("[...document.querySelectorAll('.custom-select-item')].find((o)=>o.textContent==='Urgent').click()");
    await wait(`${priorityButton}.textContent.includes('Urgent')`);
    state.tasks[0].notes = 'changed again on the server';
    await pollOnce();
    assert.equal(await js("!!document.querySelector('.crm-form')"), true, 'the editor stays open across a poll');
    assert.ok(await js(`${priorityButton}.textContent.includes('Urgent')`), 'the unsaved Priority pick is kept');
    await click('Cancel');
    state.tasks[0].status = 'active'; state.tasks[0].notes = '';
    await click('New follow-up');
    await wait("document.querySelector('.crm-detail h3').textContent==='New follow-up'");
    await js("document.querySelector('.crm-detail input').value='Call the client'; document.querySelector('.crm-detail input').dispatchEvent(new Event('input',{bubbles:true}))");
    await click('Save task');
    assert.equal(state.tasks.length, 2);
    assert.equal(state.tasks[1].title, 'Call the client');
    await click('Contacts');
    await capture('desktop-contacts');
    await click('Sources');
    await wait("document.querySelector('.crm-settings')");
    assert.equal(await js("[...document.querySelectorAll('.crm-check')].find(l=>l.textContent.includes('Check Sent mail daily')).querySelector('input').checked"), true);
    await js("[...document.querySelectorAll('.crm-check')].find(l=>l.textContent.includes('Check Sent mail daily')).querySelector('input').click()");
    // The Model select loads the connection's choices; pick one the way a person does.
    const modelButton = "[...document.querySelectorAll('.crm-settings .field')].find((f)=>f.querySelector('label')?.textContent==='Model')?.querySelector('.custom-select-btn')";
    await wait(`${modelButton} && !${modelButton}.disabled`);
    await js(`${modelButton}.click()`);
    await wait("[...document.querySelectorAll('.custom-select-item')].some((o)=>o.textContent==='Haiku 5.5')");
    await js("[...document.querySelectorAll('.custom-select-item')].find((o)=>o.textContent==='Haiku 5.5').click()");
    await wait(`${modelButton}.textContent.includes('Haiku 5.5')`);
    // Every sign-in is offered for reading, Codex and Antigravity too. Look at Antigravity, then go back.
    const readerButton = "[...document.querySelectorAll('.crm-settings .custom-select-btn')].find((b)=>/Claude|Antigravity/.test(b.textContent))";
    const chooseReader = async (name) => {
      await js(`${readerButton}.click()`);
      await wait(`[...document.querySelectorAll('.custom-select-item')].some((o)=>o.textContent==='${name}')`);
      if (name === 'Antigravity') {
        assert.deepEqual(await js("[...document.querySelectorAll('.custom-select-item')].map((o)=>o.textContent).filter((t)=>/Claude|ChatGPT|Antigravity/.test(t))"), ['Claude', 'ChatGPT', 'Antigravity'], 'every sign-in is offered');
        await capture('desktop-readers');
      }
      await js(`[...document.querySelectorAll('.custom-select-item')].find((o)=>o.textContent==='${name}').click()`);
      await wait(`${modelButton} && !${modelButton}.disabled`);
    };
    const pickModel = async (name) => {
      await js(`${modelButton}.click()`);
      await wait(`[...document.querySelectorAll('.custom-select-item')].some((o)=>o.textContent==='${name}')`);
      await js(`[...document.querySelectorAll('.custom-select-item')].find((o)=>o.textContent==='${name}').click()`);
      await wait(`${modelButton}.textContent.includes('${name}')`);
    };
    await chooseReader('Antigravity');
    await pickModel('Gemini 3 Pro');
    await capture('desktop-antigravity');
    await chooseReader('Claude');
    await pickModel('Haiku 5.5');
    await click('At set times');
    await wait("!!document.querySelector('.crm-schedule-times input[type=time]')");
    await click('Sat'); await click('Sun');
    // What is chosen looks chosen: the schedule's kind and each day.
    const drawn = (selector) => js(`[...document.querySelectorAll('.crm-settings ${selector}')].map((n)=>({text:n.textContent,on:n.getAttribute('aria-pressed'),ground:getComputedStyle(n).backgroundColor,ink:getComputedStyle(n).color}))`);
    for (const [selector, chosen] of [['.segmented-tab', ['At set times']], ['.tab-build-chip', ['Mon', 'Tue', 'Wed', 'Thu', 'Fri']]]) {
      const all = await drawn(selector), on = all.filter((n) => n.on === 'true'), off = all.filter((n) => n.on === 'false');
      assert.deepEqual(on.map((n) => n.text), chosen, `${selector}: the page says which are chosen`);
      assert.ok(off.length, `${selector}: and which are not`);
      for (const a of on) for (const b of off) assert.notEqual(a.ground, b.ground, `${a.text} is drawn apart from ${b.text}`);
    }
    assert.ok(!(await js("document.querySelector('.crm-settings').textContent")).includes('Codex CLI is not offered'), 'nothing says that Codex cannot read: it is in the list');
    await click('Add time');
    await js("const t=document.querySelectorAll('.crm-schedule-times input[type=time]')[1]; t.value='17:00'; t.dispatchEvent(new Event('input',{bubbles:true}))");
    await wait("document.querySelector('.crm-settings [aria-live=polite]').textContent.includes('9:00 AM and 5:00 PM on weekdays')");
    await capture('desktop-sources');
    await click('Save scanning settings');
    const saved = writes.filter((w) => w.path === '/api/tab-crm/settings').pop();
    assert.ok(saved, 'settings saved');
    assert.equal(saved.fields.model, 'claude-haiku-5-5');
    assert.equal(saved.fields.daily_completion, false, 'daily completion checkbox is saved independently');
    assert.equal(saved.fields.schedule_mode, 'times');
    assert.deepEqual(saved.fields.schedule_times, ['09:00', '17:00']);
    assert.deepEqual(saved.fields.schedule_days, [0, 1, 2, 3, 4]);
    win.setContentSize(390, 844); await delay(200);
    await capture('mobile-sources');
    await js("document.querySelector('.crm-settings .tab-build-chips').scrollIntoView({block:'center'})");
    await capture('mobile-schedule');
    await js("[...document.querySelectorAll('.crm-check')].find(l=>l.textContent.includes('Check Sent mail daily')).scrollIntoView({block:'center'})");
    await capture('mobile-daily-settings');
    assert.equal(await overflow(), false, 'Sources fit a phone');
    await click('Follow-ups');
    await capture('mobile-tasks');
    assert.equal(await overflow(), false, 'Tasks fit a phone');
    await js("document.querySelector('.crm-task').click()");
    await capture('mobile-detail');
    await delay(400);
    assert.equal(chatOpens(), 1, 'no chat is opened while its panel is closed');
    assert.equal(await overflow(), false, 'Task editor fits a phone');
    state.tasks = []; state.sources = [];
    await js("import('/static/js/app.js').then(m=>m.switchTab('crm'))");
    await wait("document.querySelector('.crm-view').textContent.includes('Your follow-ups start here')");
    await capture('mobile-empty');
    assert.equal(errors.length, 0, errors.join('\n'));
    assert.equal(outside.length, 0, 'No outside requests, including tracking pixels');
    console.log(JSON.stringify({ ok: true, output, writes: writes.length, checks: ['render', 'source text safety', 'complete/reopen', 'manual create', 'settings save', 'desktop/mobile', 'empty state', 'offline'] }));
  } catch (error) {
    await capture('failure').catch(() => {});
    console.error(error.stack); console.error(JSON.stringify({ errors, outside, output }));
    process.exitCode = 1;
  } finally { win.destroy(); server.close(); exitAfterFlush(process.exitCode || 0); }
});
