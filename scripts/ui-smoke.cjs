// Run: node scripts/run-electron-test.cjs scripts/ui-smoke.cjs   (the full run: parts 1 to 4; --part N for one)
// Isolated renderer checks. All API responses are synthetic, all writes stay
// in this process, and no request can reach the running JARVIS backend.
const { scriptSrc, isAppPagePath } = require('./app-page-policy.cjs');
const { app, BrowserWindow, session, nativeTheme } = require("electron");
const { exitAfterFlush: exitNow } = require('./electron-exit.cjs');
// With --record-coverage, the last read of what each window used is written before the process exits.
let coverageFinish = null;
const exitAfterFlush = code => { Promise.resolve(coverageFinish?.()).catch(() => {}).finally(() => exitNow(code)); };
const designChecks = require('./design-canvas-checks.cjs');
const makesApps = require('./makes-app-checks.cjs');  // Makes unit B: a chat's apps, documents, diagrams and code
const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const assert = require("node:assert/strict");
const shell = require('./shell-support.cjs');
const root = path.resolve(__dirname, "..");
const output = path.join(root, "data", "ui-review", "run-" + Date.now());
require('./run-isolation.cjs').sweepOldRuns(output);
// 2026-10-14: baseline captures read HEAD without rewriting the worktree.
const layoutBefore = process.argv.includes('--agents-layout-before');
const baselineFiles = layoutBefore ? new Map([
  'static/js/views/agents.js', 'static/js/agentChat.js', 'static/js/sessionChat.js',
  'static/js/permissionPrompt.js', 'static/js/routinesPanel.js', 'static/js/agentProfile.js', 'static/css/interface.css',
].map(file => [path.join(root, file), fs.readFileSync(path.join(root, '.scratch-layout', 'baseline', file))])) : new Map();
// 2026-11-30: the full run is parts, each its own Electron process (scripts/ui-smoke-parts.cjs). --part N runs
// part N alone; with no --part (Electron started on this file directly) all of them run in this one process.
const part = require('./ui-smoke-parts.cjs').partOf(process.argv);
const inPart = n => !part || part === n;
const updateDocImages = process.argv.includes("--update-doc-images");
const updateChatImage = process.argv.includes("--update-chat-image");
let unavailable = false;
// The synthetic backend, shared with the website's demo (demo/fixtures.js).
const demoState = { empty: false };
let stage = 'startup';  // the check running now, printed with each renderer error (2026-12-02: part 3 errors named no check)
let sessionDelay = 0;
let authStatusDelay = 0;
const writes = [];
const reads = [];
const now = Date.now() / 1000;
const { fixture, mutate, media, data: calendarFixtures } = require("../demo/fixtures.js")({ now, state: demoState });
const g4Backend = require('./g4-backend.cjs')({ state: demoState, notes: calendarFixtures.notes });
// The Bots redesign (2026-10-28), generic: every scripts/fixtures/bots-*-backend.cjs answers routes first while
// demoState.botsLive is set (read(path, query) and mutate(path, method, body, query); undefined = not mine), every
// scripts/bots-<name>-checks.cjs runs behind --bots-<name>-only, and the full run includes them all.
const botsBackends = fs.readdirSync(path.join(__dirname, 'fixtures')).filter(file => /^bots-.+-backend\.cjs$/.test(file)).sort()
  .map(file => require('./fixtures/' + file)({ state: demoState, data: calendarFixtures, now }));
const roomFilesServe = require('./fixtures/room-files-serve.cjs')(demoState);
const imageBackend = require('./fixtures/bots-identity-backend.cjs')({ state: demoState, data: calendarFixtures, now });
// The family and rail answers carry a chat's design and make counts, as the real ones do (routes/session_routes.py _outputs),
// counted from the same stand-ins the lists come from; for a chat a check put makes in they are left out (the page reads the lists).
demoState.chatOutputs = id => makesApps.hasMakes(id) ? undefined : { designs: designChecks.designCount(id), makes: 0 };
const botsChecks = fs.readdirSync(__dirname).filter(file => /^bots-.+-checks\.cjs$/.test(file)).sort();
const botsAnswer = (call) => { if (!demoState.botsLive) return undefined; for (const backend of botsBackends) { const answer = call(backend); if (answer !== undefined) return answer; } return undefined; };
const computerImage = fs.readFileSync(path.join(root, 'static', 'img', 'computer-fixture.jpg')).toString('base64');
demoState.computerImage = computerImage;
const errors = [];
// What a make's sandboxed frame logs (its own errors, the policy refusing what it tried) is the app's, not Kairos's: kept apart.
const appConsole = [];
const liveRuns = {};
const liveClients = new Set();
let liveCounter = 0;
const liveSnapshot = () => ({ type: 'snapshot', runs: structuredClone(liveRuns) });
const liveBroadcast = packet => { for (const client of liveClients) client.write(`data: ${JSON.stringify(packet)}\n\n`); };
function liveChange(id, changes) {
  const run = liveRuns[id]; if (!run || run.status !== 'processing') return;
  Object.assign(run, changes); run.revision++;
  liveBroadcast({ type: 'update', sessionId: id, turnId: run.turnId, revision: run.revision, changes });
}
function liveChunk(id, chunk) {
  const run = liveRuns[id]; if (!run || run.status !== 'processing') return;
  run.text += chunk; run.revision++;
  liveBroadcast({ type: 'chunk', sessionId: id, turnId: run.turnId, revision: run.revision, chunk });
}
function liveEvent(id, type, value) {
  const run = liveRuns[id]; if (!run || run.status !== 'processing') return;
  run[type === 'tool_event' ? 'toolEvents' : 'toolSteps'].push(value); run.revision++;
  liveBroadcast({ type, sessionId: id, turnId: run.turnId, revision: run.revision, value });
}
function liveFinish(id, status = 'done') { liveChange(id, { status, stopping: false, permission: null, error: null }); }
// The artifact continuity check's handle on server-owned turns (artifact-continuity-checks.cjs).
const artifactLiveControls = { emit(id, packet) {
  if (packet.chunk) liveChunk(id, packet.chunk);
  if (packet.permission) liveChange(id, { permission: packet.permission });
  if (packet.error) liveChange(id, { status: 'failed', error: packet.error, permission: null });
  if (packet.done) liveFinish(id);
} };
// The header's controls in plain words (text-controls-checks.cjs): its stand-in server answers only while demoState.textControls is set.
const textControls = require('./text-controls-checks.cjs');
const textControlsBackend = textControls.backend({ state: demoState, liveRuns, liveBroadcast, liveChange, liveChunk, liveFinish });
// Nested chats and the Session Rail (chat-family-checks.cjs): its stand-in family answers only while demoState.chatFamily is set.
const chatFamily = require('./chat-family-checks.cjs');
const chatFamilyBackend = chatFamily.backend({ state: demoState, fixture, liveRuns, liveBroadcast, now });
// The sidebar's Recent chats and their menu (sidebar-recent-checks.cjs): its chats answer only while demoState.sidebarRecent is set.
const sidebarRecent = require('./sidebar-recent-checks.cjs');
const sidebarRecentBackend = sidebarRecent.backend({ state: demoState, fixture });
// Recently deleted chats (chat-trash-checks.cjs): its stand-in backend answers only while demoState.chatTrash is set.
const chatTrash = require('./chat-trash-checks.cjs');
const chatTrashBackend = chatTrash.backend({ state: demoState, fixture, now });
// A connected app chosen for one message (chat-apps-checks.cjs): its stand-in backend answers only while demoState.chatApps is set.
const chatApps = require('./chat-apps-checks.cjs');
const connectorsBoard = require('./connectors-board-checks.cjs');   // Settings > Connectors as drawn for connected apps
const chatAppsBackend = chatApps.backend({ state: demoState, now });
// Archived chats (chat-archive-checks.cjs): its stand-in backend answers only while demoState.chatArchive is set.
const chatArchive = require('./chat-archive-checks.cjs');
const chatArchiveBackend = chatArchive.backend({ state: demoState, fixture, liveBroadcast, now });
// A bot that answers in a chat (chat-bot-checks.cjs): its stand-in backend answers only while demoState.chatBot is set.
const chatBot = require('./chat-bot-checks.cjs');
const chatBotBackend = chatBot.backend({ state: demoState, liveRuns, liveBroadcast, liveChunk, liveFinish, now });
// The always-on Session Rail (chat-rail-checks.cjs): its background tasks answer only while demoState.chatRail is set.
const chatRail = require('./chat-rail-checks.cjs');
const chatRailBackend = chatRail.backend({ state: demoState });
// The work strip under a reply (chat-work-checks.cjs): its saved and live chats answer only while demoState.chatWork is set.
const chatWork = require('./chat-work-checks.cjs');
const chatWorkBackend = chatWork.backend({ state: demoState, liveRuns, liveBroadcast });
// A call in a chat (chat-call-checks.cjs): its saved chat answers only while demoState.chatCalls is set.
const chatCall = require('./chat-call-checks.cjs');
// The 2.4.0 field-report screens (field-reports-checks.cjs): their routes answer only while demoState.fieldReports names them.
const fieldReports = require('./field-reports-checks.cjs');
// The 2.4.0 send-safety screens in Settings > Safety (send-safety-checks.cjs): their routes answer only while demoState.sendSafety names them.
const sendSafety = require('./send-safety-checks.cjs');
const chatCallBackend = chatCall.backend({ state: demoState });
// What one sees and moves in a call (call-screen-checks.cjs): its long chat answers only while demoState.callScreen is set.
const callScreen = require('./call-screen-checks.cjs');
const callScreenBackend = callScreen.backend({ state: demoState });
// Switching, opening and closing window tabs, frame by frame (tab-motion-checks.cjs).
const tabMotion = require('./tab-motion-checks.cjs');
const tabMotionBackend = tabMotion.backend({ state: demoState, liveRuns, liveBroadcast, liveChange, liveChunk, liveFinish });
const jumpLatest = require('./jump-latest-checks.cjs');
// Find in chat brings its hit into view in a long chat (chat-find-checks.cjs).
const chatFindView = require('./chat-find-checks.cjs');
const chatFindBackend = chatFindView.backend({ state: demoState });
const homeScenes = require('./home-scenes-checks.cjs');
const jumpLatestBackend = jumpLatest.backend({ state: demoState, liveRuns, liveBroadcast, liveChunk, liveFinish });
// Kairos working on files (working-files-checks.cjs): its chat and workspace answer only while demoState.workingFiles is set.
const workingFiles = require('./working-files-checks.cjs');
const workingFilesBackend = workingFiles.backend({ state: demoState, liveRuns, liveBroadcast });
// Combined check 05 (gate-05-checks.cjs): its chat with 284 changed files answers only while demoState.gate05 is set.
const gate05 = require('./gate-05-checks.cjs');
const gate05Backend = gate05.backend({ state: demoState, liveRuns, liveBroadcast });
const callTop = require('./call-top-checks.cjs');   // The small call window on top, in a browser.
const chatCallSetup = require('./chat-call-setup-checks.cjs');   // The call setup card, on the same saved chat.
const desktopStates = require('./desktop-states-checks.cjs');   // Peek, the Workspace filling the window, back in the chat: working-files' chat.
// One card for each thing Kairos makes (deliverables-checks.cjs): its chat and makes answer only while demoState.deliverables is set.
const deliverables = require('./deliverables-checks.cjs');
const deliverablesBackend = deliverables.backend({ state: demoState });
// What connected apps made, in the reply that asked (app-results-checks.cjs): its chats answer only while demoState.appResults is set.
const appResults = require('./app-results-checks.cjs');
const appResultsBackend = appResults.backend({ state: demoState, liveRuns, liveBroadcast });
// A connected app's own screen in a reply and beside the chat (app-screen-checks.cjs): the same way.
const appScreen = require('./app-screen-checks.cjs');
const appScreenBackend = appScreen.backend({ state: demoState, liveRuns, liveBroadcast, liveChange, liveFinish });
// What they cost in a long chat (app-load-checks.cjs): the same way.
const appLoad = require('./app-load-checks.cjs');
const appLoadBackend = appLoad.backend({ state: demoState, pageOf: res => appScreenBackend.page(res) });
// Chats that are opened and left again (closed-chat-checks.cjs): the same way.
const closedChats = require('./closed-chat-checks.cjs');
const closedChatsBackend = closedChats.backend({ state: demoState });
// Home 1:1 with the Prompt bar boards (home-1to1-checks.cjs): its project routes answer only while it runs.
const home1to1 = require('./home-1to1-checks.cjs');
const home1to1Backend = home1to1.backend({ state: demoState });
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, "http://localhost");
  // The site (docs/) may read GitHub's public release data; nothing else leaves.
  const site = url.pathname.startsWith("/docs/") || url.pathname.startsWith("/kairos/") || /^\/(assets|fonts)\//.test(url.pathname);
  res.setHeader('Content-Security-Policy', "default-src 'self'; style-src 'self' 'unsafe-inline'; script-src " + scriptSrc(url.pathname) + "; frame-src 'self' https: http://127.0.0.1:* http://localhost:*; img-src 'self' data: blob:; media-src 'self' blob:; connect-src 'self' data:" + (site ? " https://api.github.com" : ""));
  if (url.pathname === "/__github-latest") {
    // Stands in for api.github.com/repos/david-darr/kairos/releases/latest.
    res.setHeader("Content-Type", "application/json"); res.setHeader("Access-Control-Allow-Origin", "*");
    res.end(JSON.stringify({ tag_name: "v2.0.0", assets: [
      { name: "Kairos-Setup-2.0.0.exe", size: 405922807, browser_download_url: "https://github.com/david-darr/kairos/releases/download/v2.0.0/Kairos-Setup-2.0.0.exe" },
      { name: "Kairos-Setup-2.0.0.exe.blockmap", size: 431000, browser_download_url: "https://github.com/david-darr/kairos/releases/download/v2.0.0/Kairos-Setup-2.0.0.exe.blockmap" },
      { name: "Kairos-2.0.0-arm64.dmg", size: 398000000, browser_download_url: "https://github.com/david-darr/kairos/releases/download/v2.0.0/Kairos-2.0.0-arm64.dmg" }] }));
    return;
  }
  if (url.pathname.startsWith("/api/")) {
    if (req.method === 'GET') reads.push({ path: url.pathname, query: Object.fromEntries(url.searchParams) });
    const held = tabMotionBackend.held(url, req); if (held) await held;
    if (roomFilesServe(url, req, res)) return;  // A picture on a room's message (bots-roomfiles-checks.cjs).
    if (designChecks.serve(url, req, res)) return;  // The Design canvas (design-canvas-checks.cjs).
    if (deliverablesBackend.serve(url, req, res)) return;  // The chat and makes of deliverables-checks.cjs, only while it runs (before the real makes).
    if (appLoadBackend.serve(url, req, res)) return;     // The chats of app-load-checks.cjs, only while it runs.
    if (appScreenBackend.serve(url, req, res)) return;   // The chats of app-screen-checks.cjs, only while it runs.
    if (closedChatsBackend.serve(url, req, res)) return;  // The chats of closed-chat-checks.cjs, only while it runs.
    if (appResultsBackend.serve(url, req, res)) return;  // The chats of app-results-checks.cjs, only while it runs.
    if (makesApps.serve(url, req, res)) return;  // A chat's makes and an app's sandboxed frame (makes-app-checks.cjs).
    if (chatFamilyBackend.serve(url, req, res)) return;  // Nested chats (chat-family-checks.cjs), only while it runs.
    if (sidebarRecentBackend.serve(url, req, res)) return;  // The sidebar's Recent chats (sidebar-recent-checks.cjs), only while it runs.
    if (home1to1Backend.serve(url, req, res)) return;  // Home's New project (home-1to1-checks.cjs), only while it runs.
    if (chatTrashBackend.serve(url, req, res)) return;  // Recently deleted chats (chat-trash-checks.cjs), only while it runs.
    if (chatBotBackend.serve(url, req, res)) return;  // A bot in a chat (chat-bot-checks.cjs), only while it runs.
    if (chatAppsBackend.serve(url, req, res)) return;  // A connected app in a chat (chat-apps-checks.cjs), only while it runs.
    if (chatArchiveBackend.serve(url, req, res)) return;  // Archived chats (chat-archive-checks.cjs), only while it runs.
    if (chatWorkBackend.serve(url, req, res)) return;  // The work strip's chats (chat-work-checks.cjs), only while it runs.
    if (tabMotionBackend.serve(url, req, res)) return;  // The long chats of tab-motion-checks.cjs, only while it runs.
    if (chatFindBackend.serve(url, req, res)) return;  // The long chats of chat-find-checks.cjs, only while it runs.
    if (jumpLatestBackend.serve(url, req, res)) return;  // The long chats of jump-latest-checks.cjs, only while it runs.
    if (workingFilesBackend.serve(url, req, res)) return;  // The chat and workspace of working-files-checks.cjs, only while it runs.
    if (gate05Backend.serve(url, req, res)) return;  // Combined check 05's chat (gate-05-checks.cjs), only while it runs.
    if (callScreenBackend.serve(url, req, res)) return;  // The long chat of call-screen-checks.cjs, only while it runs.
    if (chatCallBackend.serve(url, req, res)) return;  // A call's chat (chat-call-checks.cjs), only while it runs.
    if (chatRailBackend.serve(url, req, res)) return;  // The Session Rail's background tasks (chat-rail-checks.cjs), only while it runs.
    // A chat's background tasks (static/js/backgroundTasks.js): none in the demo.
    if (/^\/api\/chat\/background\/[^/]+$/.test(url.pathname)) {
      res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify({ items: [], notes: [] })); return;
    }
    if (url.pathname === '/api/chat/live/snapshot') {
      res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(liveSnapshot())); return;
    }
    // A team's live events (static/js/swarmEvents.js): an idle stream, held
    // open, so the team page renders in the demo without errors (2026-10-14).
    if (/^\/api\/swarm\/systems\/[^/]+\/events$/.test(url.pathname)) {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' });
      res.write(': idle' + String.fromCharCode(10, 10)); return;
    }
    if (url.pathname === '/api/chat/live/events') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' });
      liveClients.add(res); res.write(`data: ${JSON.stringify(liveSnapshot())}\n\n`);
      res.on('close', () => liveClients.delete(res)); return;
    }
    if (req.method === 'GET' && /\/terminals\/[^/]+\/output$/.test(url.pathname)) {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' });
      let cursor = Number(url.searchParams.get('after') || 0);
      const send = () => {
        if (demoState.forgeTerminalDrop) { demoState.forgeTerminalDrop = false; clearInterval(timer); res.destroy(); return; }  // g10: server drops the stream
        url.searchParams.set('after', String(cursor));
        const result = fixture(url);
        for (const event of result.events) { cursor = event.id; res.write(`id: ${event.id}\ndata: ${JSON.stringify({ output: event.data })}\n\n`); }
        if (result.ended) { clearInterval(timer); res.end('event: closed\ndata: {}\n\n'); }
      };
      const timer = setInterval(send, 50); send(); res.on('close', () => clearInterval(timer)); return;
    }
    if (/^\/api\/computer\/[^/]+\/frames$/.test(url.pathname) && req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' });
      const send = () => {
        const frame = fixture(url);
        if (!frame.owner) { res.write('event: closed\ndata: {}\n\n'); res.end(); clearInterval(timer); return; }
        res.write(`event: frame\ndata: ${JSON.stringify({ ...frame, image: computerImage })}\n\n`);
      };
      const timer = setInterval(send, 500);
      req.on('close', () => clearInterval(timer));
      send();
      return;
    }
    if (url.pathname === "/api/sessions" && sessionDelay) await delay(sessionDelay);
    // chat-open-race-checks.cjs: one chat's record and the model choices answer slowly, so a switch lands mid-load.
    if (demoState.sessionOpenDelay && req.method === 'GET' && /^\/api\/sessions\/[^/]+$/.test(url.pathname)) await delay(demoState.sessionOpenDelay);
    if (demoState.sessionOpenDelay && url.pathname === '/api/models/choices') await delay(demoState.sessionOpenDelay);
    if (url.pathname === "/api/auth/status" && authStatusDelay) await delay(authStatusDelay);
    if (demoState.sidebarDelay && (url.pathname === "/api/auth/status" || url.pathname === "/api/system/custom-tabs")) await delay(demoState.sidebarDelay);   // shell-speed-checks.cjs: a slow server behind the sidebar
    if (['/api/chat/artifacts', '/api/chat/artifacts/content'].includes(url.pathname) && (demoState.staleArtifacts || []).includes(url.searchParams.get('url'))) {
      res.writeHead(404, { 'Content-Type': 'application/json' }); res.end('{"detail":"File no longer available"}'); return;
    }
    const file = req.method === 'GET' && media(url);
    if (file) { res.setHeader('Content-Type', file.type); res.end(file.base64 ? Buffer.from(file.base64, 'base64') : file.body); return; }
    res.setHeader("Content-Type", "application/json");
    // Home's Model usage card reads /api/models/quotas (2026-11-17), so "unavailable" fails it too.
    if (unavailable && (url.pathname === "/api/system/status" || url.pathname === "/api/models/quotas")) { res.writeHead(503); res.end('{"detail":"Unavailable"}'); return; }
    // Settings > Connections (2026-11-17) reads the Bots half too. Outside the Bots lanes that half is down, as the full run means
    // it to be (settings-integrations-checks.cjs, shared = false): answer as a backend that is down, not as a missing fixture.
    if (!demoState.botsLive && req.method === 'GET' && ['/api/bots/connections', '/api/bots/mcp'].includes(url.pathname)) { res.writeHead(503); res.end('{"detail":"Unavailable"}'); return; }
    if (demoState.homeCardsUnavailable && url.pathname === '/api/home/tab-cards') { res.writeHead(503); res.end('{"detail":"Unavailable"}'); return; }
    if (req.method !== "GET") {
      let body = ""; for await (const chunk of req) body += chunk;
      const write = { path: url.pathname, query: Object.fromEntries(url.searchParams), method: req.method, body };
      writes.push(write);
      res.on('finish', () => { write.status = res.statusCode; });  // so a check can require the answer was OK
      if (url.pathname === '/api/settings/computer-use') demoState.computerUse = JSON.parse(body);
      let parsed = {}; try { parsed = JSON.parse(body); } catch {}
      if (url.pathname === '/api/chat/live/stop') {
        const active = liveRuns[parsed.session_id]?.status === 'processing';
        if (active) liveFinish(parsed.session_id, 'stopped');
        res.end(JSON.stringify({ stopping: active })); return;
      }
      const typedControl = textControlsBackend.mutate(url.pathname, req.method, parsed);
      if (typedControl !== undefined) { res.end(JSON.stringify(typedControl)); return; }
      const updated = (url.pathname.startsWith('/api/image-provider') && imageBackend.mutate(url.pathname, req.method, parsed)) || botsAnswer(backend => backend.mutate?.(url.pathname, req.method, parsed, Object.fromEntries(url.searchParams)))
        || (demoState.g4Live && g4Backend.mutate(url.pathname, req.method, parsed)) || mutate(url.pathname === '/api/chat/live' ? '/api/chat/stream' : url.pathname,
        req.method, parsed, Object.fromEntries(url.searchParams));
      if (updated?._appStart) {
        res.setHeader('Content-Type', 'text/event-stream');
        res.write(`data: ${JSON.stringify(updated._appStart)}\n\n`);
        if (updated._appStart.permission) {
          const request = updated._appStart.permission;
          const timer = setInterval(() => {
            const answer = demoState.forgeAppAnswers[request.id];
            if (!answer) return;
            clearInterval(timer);
            const result = answer === 'once' ? mutate(updated._approvedPath || url.pathname.replace(/\/(start|restart)$/, '/approved'), 'POST', {})._appStart : { error: 'The action was not approved.' };
            res.end(`data: ${JSON.stringify(result)}\n\n`);
          }, 50);
          res.on('close', () => clearInterval(timer));
        } else res.end();
        return;
      }
      if (updated?._status) res.statusCode = updated._status;
      if (url.pathname === "/api/chat/live") {
        if (updated?._status) { res.end(JSON.stringify(updated)); return; }
        const id = parsed.session_id;
        const run = liveRuns[id] = { turnId: `demo-${++liveCounter}`, sessionTitle: 'Chat', prompt: parsed.message,
          text: '', startedAt: Date.now() / 1000, status: 'processing', stopping: false,
          permission: null, toolEvents: [], toolSteps: [], handoffs: null, runId: null, error: null, revision: 1 };
        liveBroadcast({ type: 'started', sessionId: id, run: structuredClone(run) });
        res.end(JSON.stringify({ turn_id: run.turnId }));
        setTimeout(async () => {
          if ((demoState.liveHoldIds || []).includes(id)) return;
          if (id === 'patch-progress') return;
          if (demoState.artifactHold && id === 's1') return;
          if (await makesApps.turn(id, parsed, { liveChunk, liveFinish, liveBroadcast })) return;  // makes-flow's scripted model
          if (demoState.computerTurn) {
            liveChange(id, { runId: 'r-computer' });
            const send = (kind, detail) => liveEvent(id, 'tool_event', {
              at: now, kind, name: 'computer', ok: true, detail: JSON.stringify(detail) });
            send('tool_started', { action: 'open', url: 'https://example.com/' });
            send('tool_finished', { action: 'open', url: 'https://example.com/', image: computerImage });
            let extra = false;
            const timer = setInterval(() => {
              if (liveRuns[id]?.status !== 'processing') { clearInterval(timer); return; }
              if (demoState.moreComputerActions && !extra) { extra = true; send('tool_started', { action: 'read', url: 'https://example.com/' }); }
              if ((demoState.stoppedOwners || []).includes('chat:s1')) {
                send('tool_finished', { action: 'done', url: 'https://example.com/' });
                liveFinish(id); clearInterval(timer);
              }
            }, 100);
            return;
          }
          for (const packet of updated?._forgePackets || []) {
            if (packet.run_id) liveChange(id, { runId: packet.run_id });
            if (packet.tool_step) liveEvent(id, 'tool_step', packet.tool_step);
            if (packet.tool_event) liveEvent(id, 'tool_event', packet.tool_event);
            if (packet.chunk) liveChunk(id, packet.chunk);
            await delay(150);
          }
          if (demoState.forgeHeldSession === id) {
            liveChunk(id, 'Checking the shell entry point.');
            const timer = setInterval(() => {
              if (liveRuns[id]?.status !== 'processing') { clearInterval(timer); return; }
              if (demoState.forgeRelease) { liveFinish(id); clearInterval(timer); }
            }, 50);
            return;
          }
          if (updated?.handoffs) liveChange(id, { handoffs: updated.handoffs });
          else liveChunk(id, 'Tab build request received.');
          liveFinish(id);
        }, 0);
        return;
      }
      res.end(JSON.stringify(updated || (url.pathname === "/api/sessions" ? { id: "s1" } : { ok: true }))); return;
    }
    try {
      const botsRead = url.pathname === '/api/image-provider' ? imageBackend.read(url.pathname) : botsAnswer(backend => backend.read?.(url.pathname, Object.fromEntries(url.searchParams)));
      // A voice note's audio (Phase 6 voice lane): served as a real WAV, not JSON.
      // It answers byte ranges, because the media player only seeks when the server does.
      if (botsRead?._audioWav) {
        const bytes = Buffer.from(botsRead._audioWav, 'base64');
        const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
        if (range) {
          const start = range[1] ? Number(range[1]) : Math.max(0, bytes.length - Number(range[2]));
          const end = range[1] && range[2] ? Math.min(Number(range[2]), bytes.length - 1) : bytes.length - 1;
          res.writeHead(206, { 'Content-Type': 'audio/wav', 'Cache-Control': 'no-store', 'Accept-Ranges': 'bytes', 'Content-Range': `bytes ${start}-${end}/${bytes.length}`, 'Content-Length': end - start + 1 });
          res.end(bytes.subarray(start, end + 1));
        } else {
          res.writeHead(200, { 'Content-Type': 'audio/wav', 'Cache-Control': 'no-store', 'Accept-Ranges': 'bytes', 'Content-Length': bytes.length });
          res.end(bytes);
        }
        return;
      }
      if (botsRead?._status) res.statusCode = botsRead._status;
      const g4Read = botsRead === undefined && demoState.g4Live ? g4Backend.read(url.pathname) : undefined;
      // The attention host (app.js) polls these on every page; the plain demo answers them empty. The Bots backend answers them for real.
      const attentionIdle = botsRead === undefined && url.pathname === '/api/bot-attention/notifications' ? { rows: [], unread: 0 }
        // The Bots sidebar's Inbox count (2026-11-02).
        : botsRead === undefined && url.pathname === '/api/bot-attention/needs-you' ? { rows: [] }
        // The sidebar's one poll (routes/bot_pulse_routes.py, 2026-11-10): no versions here, so the rail reads each list whole.
        : botsRead === undefined && url.pathname === '/api/bot-pulse' ? {}
        : botsRead === undefined && url.pathname === '/api/bot-automations' && !demoState.fieldRoutines ? { items: [] }
        : botsRead === undefined && url.pathname === '/api/bot-limit-resets' ? { endpoints: [] }
        // The rail's team map and the templates page can still be reading when a check leaves Bots mode (Phases 4 and 6).
        : botsRead === undefined && url.pathname === '/api/bot-team/map' ? { departments: [], members: [], bots: [], rooms: [], handoffs: [] }
        : botsRead === undefined && url.pathname === '/api/bot-lifecycle/templates' ? { teams: [], ready: [] }
        // An open chat's approval cards can still be loading when a check leaves Bots mode.
        : botsRead === undefined && url.pathname === '/api/bot-cards' ? { cards: [], pending: 0 }
        // ...and so can its routine-change receipts (botsAutomationChangeCard.js, the card's sibling, which only
        // bots-cards-backend.cjs answers). 2026-12-02: part 3 failed once on "No fixture for /api/bot-automation-changes".
        : botsRead === undefined && url.pathname === '/api/bot-automation-changes' ? { changes: [] }
        // ...and so can the chat's own state, only between two checks (a chat that still asks during one is reported): part 3's one renderer error on 2026-12-24.
        : stage.startsWith('after ') && /^\/api\/bot-chat\/[^/]+\/state$/.test(url.pathname) ? { active_leaf_id: null, branch_revision: 0 }
        // Bots home asks whether the front desk exists (Phase 5); outside the Bots lanes it does, so no notice shows.
        : botsRead === undefined && url.pathname === '/api/front-desk/state' ? { bot_id: 'front-desk', main_thread_id: '', connected: {}, needs_input_count: 0 }
        // Your account's recovery address (security fixes, 2026-12-12): none set here.
        : botsRead === undefined && url.pathname === '/api/auth/recovery' ? { email: null }
        // A design's Share sheet (Share build, 2026-12-13): no Kairos address here, so People and Link say where to set it up.
        : botsRead === undefined && url.pathname.startsWith('/api/shares/design/') ? { people: [], links: [], mail: { can_send: false, from: null, accounts: [] },
          address: { configured: false, origin: null, live: false, message: 'Set up your Kairos address first: Settings, then Remote access, then Kairos address.' } } : undefined;
      const answer = botsRead !== undefined ? botsRead : attentionIdle !== undefined ? attentionIdle : g4Read !== undefined ? g4Read : fixture(url);
      if (answer?._status) res.statusCode = answer._status;  // a fixture can answer a refusal, as the server would
      // demoState.slow = { '/api/...': ms } answers those addresses late, as a slow server would (window-tabs-checks.cjs).
      const late = demoState.slow?.[url.pathname];
      if (late) setTimeout(() => res.end(JSON.stringify(answer)), late); else res.end(JSON.stringify(answer));
    }
    catch (error) { errors.push(error.message); res.writeHead(404); res.end('{"detail":"Missing fixture"}'); }
    return;
  }
  // /kairos/ is the site's address on GitHub Pages (404.html uses it).
  // The Orbit site's pages name their files from the site's root (/assets/css/orbit.css, /fonts/), which is docs/ (2026-12-12).
  const pathname = url.pathname.startsWith("/kairos/") ? "/docs/" + url.pathname.slice("/kairos/".length)
    : /^\/(assets|fonts)\//.test(url.pathname) ? "/docs" + url.pathname : url.pathname;
  // A folder serves its index.html, as GitHub Pages does (docs/demo/).
  const tabFile = pathname.match(/^\/tab-files\/([a-z][a-z0-9_]*)\/(view\.(?:js|css))$/);
  const file = path.resolve(root, tabFile ? `tabs/${tabFile[1]}/${tabFile[2]}` :
    // Every page address (/calendar, /chats/<id>) is the app page, as app.py's fallback serves it (core/app_pages.py).
    isAppPagePath(pathname) && !/^\/(docs|kairos)(\/|$)/.test(pathname) ? "static/index.html" : "." + decodeURIComponent(pathname) + (pathname.endsWith("/") ? "index.html" : ""));
  if (!tabFile && !["static", "docs"].some(dir => file.startsWith(path.join(root, dir) + path.sep))) { res.writeHead(404); res.end(); return; }
  try {
    // .mjs and .wasm for the PDF viewer (pdf.js): a module script served as
    // octet-stream is refused, so the viewer would never fetch its file.
    const mime = { ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css", ".html": "text/html", ".png": "image/png",
      ".svg": "image/svg+xml", ".webp": "image/webp", ".jpg": "image/jpeg", ".woff2": "font/woff2", ".wasm": "application/wasm" };
    res.setHeader("Content-Type", mime[path.extname(file)] || "application/octet-stream");
    res.setHeader("Cache-Control", "no-store");
    res.end(baselineFiles.get(file) || fs.readFileSync(file));
  } catch { res.writeHead(404); res.end(); }
});
app.commandLine.appendSwitch("force-device-scale-factor", "1");
// A crashed/parallel renderer must not lock another run's Chromium profile.
app.setPath("userData", path.join(output, "profile"));
const delay = (ms) => new Promise(r => setTimeout(r, ms));
app.whenReady().then(async () => {
  fs.mkdirSync(output, { recursive: true });
  await new Promise(r => server.listen(0, "127.0.0.1", r));
  const base = "http://127.0.0.1:" + server.address().port;
  const outside = [];
  const docsOnDisk = require("node:url").pathToFileURL(path.join(root, "docs")).href + "/";  // the demo opened from disk
  // --record-coverage=<file> (Changed-Only Tests, 2026-11-05): every app file this run loads, for
  // scripts/test_changed.py to pick the checks a change touches. The app serves .js and .css uncached
  // (core/middleware.py), so every load is a request here, page reloads and dynamic imports included.
  const coverageFile = process.argv.find(arg => arg.startsWith('--record-coverage='))?.slice('--record-coverage='.length);
  // A split full run's later parts add to the file the earlier parts wrote.
  const covered = new Set(part > 1 && coverageFile && fs.existsSync(coverageFile) ? JSON.parse(fs.readFileSync(coverageFile, 'utf8')) : []);
  const cover = url => {
    if (!coverageFile) return;
    const file = decodeURIComponent(new URL(url).pathname).replace(/^\//, '');
    if (!/^(static|tabs|demo|docs)\//.test(file) || covered.has(file)) return;
    covered.add(file);
    fs.writeFileSync(coverageFile, JSON.stringify([...covered].sort(), null, 1));
  };
  // And, for the files every unit loads, which script lines ran and which classes, ids and attributes its pages showed
  // (scripts/ui-coverage-recorder.cjs, 2026-12-16), beside it as <file>.detail.json.
  const recorder = coverageFile ? require('./ui-coverage-recorder.cjs').createRecorder({ root, base, app,
    detailFile: coverageFile + '.detail.json', fresh: !(part > 1) }) : null;
  session.defaultSession.webRequest.onBeforeRequest((details, cb) => {
    if (details.url.startsWith(base + "/")) cover(details.url);
    if (details.url.startsWith(base + "/") || details.url.startsWith(docsOnDisk)) return cb({});
    outside.push(details.url);
    if (details.url === "https://api.github.com/repos/david-darr/kairos/releases/latest") return cb({ redirectURL: base + "/__github-latest" });
    cb({ cancel: true });
  });
  // Makes unit B (fix pass 2, review N1): as in the desktop app, apps run in <webview> guests of their own guarded session,
  // set up app-wide before the window loads (electron/makesFrameGuard.js); the window has webviewTag only for them.
  await require('../electron/makesFrameGuard.js').installMakesHost({ app, session, origin: base, onRequest: details => { if (details.url.startsWith(base + '/')) cover(details.url); } });
  const win = new BrowserWindow({ width: 1440, height: 900, show: false, useContentSize: true, webPreferences: { offscreen: true, contextIsolation: true, nodeIntegration: false, webviewTag: true } });
  if (recorder) {
    recorder.setMain(win.webContents);
    // On a blank page first: a window with no page answers no CDP command, and the app's start-up code must be counted.
    await win.loadURL('about:blank');
    await recorder.attachMain(win.webContents);
    const destroy = win.destroy.bind(win);
    coverageFinish = () => recorder.finish();
    win.destroy = () => { recorder.finish().finally(destroy); };
  }
  let lastCapture = 'startup';
  let gpuGone = 0;  // times Chromium's GPU process ended during this run (2026-12-02: seen under load with a renderer 'Failed to fetch')
  app.on('child-process-gone', (_event, details) => { if (details.type === 'GPU') { gpuGone++; console.log(`(Chromium's GPU process ended during ${stage}: ${details.reason})`); } });
  win.webContents.on("console-message", (details) => {
    if (details.frame?.url?.includes('/api/makes/')) { appConsole.push(details.message); return; }
    // Electron 43 logs this from its own <webview> code whenever a webview leaves the page (a make's app closing or
    // changing version), whatever the page does first (measured 2026-11-30: removing, blanking or hiding it first all log it).
    // It is Electron's, not Kairos's, so it is kept apart like an app's own console. Exactly that line, nothing wider.
    if (/^Uncaught Error: Invalid guestInstanceId: \d+$/.test(details.message)) { appConsole.push(details.message); return; }
    // Its promise form (a <webview> removed while Electron's own code still loads its src; Makes unit D fix pass) is
    // Electron's only when Electron's own bundle logged it; from anywhere else (Kairos's code) it counts, with its source.
    if (/^Uncaught \(in promise\) Error: Invalid guestInstanceId: \d+$/.test(details.message)) {
      if (/^node:electron\/js2c\//.test(details.sourceId || '')) { appConsole.push(details.message); console.log(`(Electron's own webview code logged: ${details.message} at ${details.sourceId})`); return; }
      errors.push(`${details.message} (${details.sourceId}:${details.lineNumber})`); return;
    }
    if (details.level === 'error' || /ResizeObserver/i.test(details.message)) console.log(`(renderer error during ${stage}: ${details.message} at ${details.sourceId}:${details.lineNumber})`);
    if (details.level === 'error' || /ResizeObserver/i.test(details.message))
      errors.push(/ResizeObserver/i.test(details.message) ? `${details.message} after ${lastCapture} (${details.sourceId}:${details.lineNumber})` : details.message);
  });
  // A check that edits demoState or the fixture data changed the "server" behind the app's back. The app shares identical
  // GETs for a moment and keeps slow-changing ones for 30 s (api.js), dropping them on writes and
  // change events; a fixture edit sends neither, so the next renderer call drops them first, exactly
  // when the fixtures changed (whatever the check does next: navigate, click or dispatch an event).
  let lastFixtures;
  const fixturesChanged = () => {
    let now; try { now = JSON.stringify([demoState, calendarFixtures]); } catch { return false; }
    if (lastFixtures === undefined) { lastFixtures = now; return false; }
    if (now === lastFixtures) return false;
    lastFixtures = now; return true;
  };
  const js = async (code) => {
    if (fixturesChanged()) await win.webContents.executeJavaScript("import('/static/js/api.js').then(m => m.clearSharedReads()).catch(() => {})").catch(() => {});
    try { return await win.webContents.executeJavaScript(code); }
    catch (error) { throw new Error(error.message + '\nRenderer expression: ' + code); }
  };
  const waitFor = async (condition, timeout = 10000) => {
    for (const end = Date.now() + timeout; Date.now() < end; await delay(50)) if (await js(condition)) return;
    if (await js(condition)) return;
    throw new Error("Timed out: " + condition);
  };
  const capture = async (name) => {
    lastCapture = name;
    await delay(250);
    const picture = await win.webContents.capturePage();
    fs.writeFileSync(path.join(output, name + ".png"), picture.toPNG());
  };
  const navigate = async (tab, options = {}) => {
    await js("import('/static/js/app.js').then(m => m.switchTab(" + JSON.stringify(tab) + "," + JSON.stringify(options) + "))");
    await delay(100);
    // A tab change animates (a view transition: tab-fade, or tab-transition); captures wait for it to end.
    await waitFor("!document.documentElement.classList.contains('tab-transition') && !document.documentElement.classList.contains('tab-fade')");
    // A desktop's Bots shows its rail in the Bots popup beside the Kairos sidebar (botsPopout.js, 2026-11-20). The
    // checks read and drive that rail, so on a Bots page it is opened and kept open, as with its Keep open button.
    await js("document.documentElement.dataset.appMode === 'bots' && matchMedia('(min-width: 769px)').matches ? import('/static/js/botsPopout.js').then(m => { try { localStorage.setItem('kairos:bots-popout-keep-open', 'true'); } catch {} m.openBotsPopout(); return true; }) : false");
  };
  // A phone Settings page pushes in over 280ms; its width is only meaningful once it has settled.
  // Settled layout first: a finite animation inside what is measured (a page slide, a pane's entrance such as the
  // Makes overlay's 24px slide-in at 1100px) overflows only while it runs. Endless ones (spinners) never settle.
  const overflow = async () => { await waitFor("document.getAnimations().filter(a => (a.playState === 'running' || a.pending) && Number.isFinite(a.effect?.getComputedTiming?.().endTime) && a.effect?.target?.closest?.('.settings-mobile-page, #view-content, .panel-dialog')).length === 0"); return js(`Array.from(document.querySelectorAll('#view-content, #view-content .view-constrained, .chat-input-bar, .settings-content, .cal-left, .panel-dialog, .panel-dialog .modal-body, .forge-project-sidebar, .forge-workspace, .forge-pane, .forge-composer')).filter(e => e.clientWidth > 0 && e.scrollWidth > e.clientWidth + 2).map(e => ({class: e.className, width:e.clientWidth, scroll:e.scrollWidth}))`); };
  const openPopup = async (opener, ready, label) => {
    // The open dialog, not the first .modal-panel: hidden panels (the Calendar
    // Archive) stay in the page after closing.
    await js(`window.OPEN_PANEL = '.modal-panel[role="dialog"][aria-modal="true"]'`);
    await js(`window.__popupOpener = ${opener}; window.__popupOpener.focus(); window.__popupOpener.click()`);
    await waitFor(`!!document.querySelector('.modal-panel[role="dialog"][aria-modal="true"]') && (${ready})`);
    await delay(220);
    assert.equal(await js("window.__popupOpener.getAttribute('aria-haspopup')"), 'dialog', label + ' opener announces a dialog');
    assert.equal(await js("window.__popupOpener.hasAttribute('aria-expanded')"), false, label + ' has no inline expanded state');
    assert.equal(await js("document.querySelectorAll('.panel-dialog').length"), 1, label + ' opens one panel');
    assert.ok(await js("document.querySelector(OPEN_PANEL).contains(document.activeElement)"), label + ' moves focus inside');
    assert.ok(await js("!!document.querySelector(OPEN_PANEL + ' button[aria-label=Close]')"), label + ' has a close button');
    assert.ok(await js("getComputedStyle(document.getElementById('view-content')).overflowY === 'hidden'"), label + ' locks page scrolling');
    assert.ok(await js("getComputedStyle(document.querySelector(OPEN_PANEL + ' .modal-body')).overflowY === 'auto'"), label + ' scrolls the panel body');
    await js(`(() => {
      const panel = document.querySelector(OPEN_PANEL);
      const controls = [...panel.querySelectorAll('button, input, textarea, select, a[href], summary, [tabindex]')].filter(n => !n.disabled && n.tabIndex >= 0 && n.getClientRects().length);
      controls.at(-1).focus();
      document.dispatchEvent(new KeyboardEvent('keydown', {key:'Tab', bubbles:true, cancelable:true}));
      window.__trapForward = document.activeElement === controls[0];
      document.dispatchEvent(new KeyboardEvent('keydown', {key:'Tab', shiftKey:true, bubbles:true, cancelable:true}));
      window.__trapBackward = document.activeElement === controls.at(-1);
    })()`);
    assert.ok(await js("window.__trapForward && window.__trapBackward"), label + ' traps focus in both directions');
    if (await js('innerWidth <= 768')) {
      // Measure the settled panel. Dialogs rise into place over 200ms from
      // transform: translateY(6px) scale(.985) (@starting-style, style.css),
      // so reading the rect immediately measures the animation, not the
      // layout: a 390px panel reports 384.15px mid-flight. This raced on
      // dev too and only started losing once the merged mobile stylesheet
      // made the page heavier.
      await waitFor("getComputedStyle(document.querySelector(OPEN_PANEL)).transform === 'none'");
      assert.ok(await js("(() => { const r = document.querySelector(OPEN_PANEL).getBoundingClientRect(); return Math.abs(r.left)<1 && Math.abs(r.top)<1 && Math.abs(r.width-innerWidth)<1 && Math.abs(r.height-innerHeight)<1; })()"), label + ' fills the phone viewport');
    }
    assert.deepEqual(await overflow(), [], label + ' popup overflow');
  };
  const closePopup = async (mode, label) => {
    await js(mode === 'backdrop' ? "document.querySelector('.panel-dialog').parentElement.click()" : mode === 'button'
      ? "document.querySelector(OPEN_PANEL + ' button[aria-label=Close]').click()"
      : "document.dispatchEvent(new KeyboardEvent('keydown', {key:'Escape', bubbles:true, cancelable:true}))");
    await waitFor("!document.querySelector('.panel-dialog')");
    // A phone's Tool Store keeps its actions in a closed "+" menu and its card buttons in a sheet
    // (redesignToolStoreMobile.js). Those openers have no box once the dialog opens, so no one can
    // focus them; the check applies to every opener that is on screen.
    assert.ok(await js("window.__popupOpener.getClientRects().length === 0 || document.activeElement === window.__popupOpener"), label + ' returns focus after ' + mode);
    assert.ok(await js("!document.documentElement.classList.contains('panel-dialog-open')"), label + ' unlocks scrolling');
  };
  const popupDismissals = async (opener, ready, label) => {
    await openPopup(opener, ready, label);
    await closePopup('escape', label);
    await openPopup(opener, ready, label);
    await closePopup('backdrop', label);
  };
  try {
    await win.loadURL(base);
    // Offscreen windows do not receive native focus. Once a page exists,
    // emulate it for real DOM focus/keyboard events.
    if (!win.webContents.debugger.isAttached()) win.webContents.debugger.attach("1.3");  // the coverage recorder attaches first
    await win.webContents.debugger.sendCommand("Emulation.setFocusEmulationEnabled", { enabled: true });
    // The Session Rail opens by itself from 1400 px (R1); every older check measures the chat without it. The rail's own checks
    // (chat-rail, chat-family, chat-work) set what they need and put this back.
    await js("localStorage.setItem('kairos:chat-rail', 'closed')");
    // With no model connected, Chat and Home ask once per session in a popup (chat.js promptModelSetup, 2026-12-10). Every
    // other check runs as someone who already answered it; model-setup-checks clears this itself to see the popup.
    await js("sessionStorage.setItem('kairos:model-setup-asked', '1'); document.querySelector('.panel-dialog.model-setup-prompt .btn:not(.primary)')?.click(); true");
    await waitFor("!!document.querySelector('.nc-cards') && !document.querySelector('.nc-cards .skeleton')");
    // --mascot-off runs the suite with Settings > Appearance > Show the mascot off (saved, so reloads keep it).
    const mascotOff = () => process.argv.includes('--mascot-off') ? js("import('/static/js/appearance.js').then(m => { m.updateAppearance({ mascot: false }); return true; })") : null;
    await mascotOff();
    // --boot-only (Changed-Only Tests): the app starts, Home fills, a new chat opens, and nothing logs an error.
    // scripts/test_changed.py runs it with every selection, so a change that breaks everything never slips through.
    if (process.argv.includes('--boot-only')) {
      await js("document.querySelector('#sidebar .nav-item[data-tab=home], #sidebar .nav-item[data-tab=chat]')?.click(); true");
      await waitFor("!!document.getElementById('chat-input') && document.getElementById('chat-input').getClientRects().length > 0");
      await capture('boot-chat');
      assert.deepEqual(errors, [], 'Boot renderer errors');
      fs.writeFileSync(path.join(output, 'result.json'), JSON.stringify({ passed: true, checks: ['boot'], errors }, null, 2));
      console.log('PASS: boot (Home filled, a chat opened, no renderer errors).'); return;
    }
    if (process.argv.includes('--design-only')) {  // The Design canvas alone (design-canvas-checks.cjs).
      await designChecks.run({ js, waitFor, delay, navigate, win, capture, liveBroadcast, overflow, liveRuns, liveFinish, writes, demoState });
      assert.deepEqual(errors, [], 'Design canvas renderer errors');
      fs.writeFileSync(path.join(output, 'result.json'), JSON.stringify({ passed: true, checks: ['design canvas'], errors }, null, 2));
      console.log('PASS: design canvas.'); console.log('Screenshots: ' + output); return;
    }
    if (process.argv.includes('--chat-open-race-only')) {  // Switching chats while one is still loading (chat-open-race-checks.cjs).
      await require('./chat-open-race-checks.cjs')({ js, waitFor, delay, navigate, demoState, errors });
      assert.deepEqual(errors, [], 'Chat open race renderer errors');
      fs.writeFileSync(path.join(output, 'result.json'), JSON.stringify({ passed: true, checks: ['chat open race'], errors }, null, 2));
      console.log('Screenshots: ' + output); return;
    }
    if (process.argv.includes('--side-chat-only')) {  // Two chats side by side in one tab (side-chat-checks.cjs).
      await require('./side-chat-checks.cjs')({ js, win, waitFor, delay, navigate, writes, root });
      assert.deepEqual(errors, [], 'Side chat renderer errors');
      fs.writeFileSync(path.join(output, 'result.json'), JSON.stringify({ passed: true, checks: ['side chat'], errors }, null, 2));
      return;
    }
    if (process.argv.includes('--artifact-continuity-only')) {  // Documents across chats, navigation and restart alone (artifact-continuity-checks.cjs).
      await require('./artifact-continuity-checks.cjs')({ js, win, waitFor, capture, base, delay, navigate, writes, demoState, reads, liveControls: artifactLiveControls });
      assert.deepEqual(errors, [], 'Artifact continuity renderer errors');
      fs.writeFileSync(path.join(output, 'result.json'), JSON.stringify({ passed: true, checks: ['artifact continuity'], errors }, null, 2));
      console.log('Screenshots: ' + output); return;
    }
    if (process.argv.includes('--makes-only')) {  // The Makes pane alone: one pane for a chat's designs and files (artifact-pane-checks.cjs makes, design-canvas-checks.cjs makes).
      await require('./artifact-pane-checks.cjs').makes({ js, win, waitFor, capture, base, delay, navigate, errors });
      await designChecks.makes({ js, waitFor, delay, navigate, win, capture, base, errors, overflow });
      await makesApps.run({ js, win, waitFor, capture, delay, navigate, errors, writes, liveBroadcast, appConsole, base, liveFinish, demoState });
      await require('./makes-stream-checks.cjs').run({ js, win, waitFor, capture, delay, navigate, errors, liveBroadcast, liveRuns, liveFinish });  // Makes unit C: live drafts
      await require('./makes-gallery-checks.cjs').run({ js, win, waitFor, capture, delay, navigate, errors, base });  // Makes unit D
      assert.deepEqual(errors, [], 'Makes pane renderer errors');
      fs.writeFileSync(path.join(output, 'result.json'), JSON.stringify({ passed: true, checks: ['makes pane'], errors }, null, 2));
      console.log('PASS: makes pane (one pane, picker, Preview/Code, stepper, full screen, restore; apps in their sandbox, isolation, Try fixing, auto-open, the scripted tip-calculator flow; live drafts while the model writes, and a stopped one; Library > Makes, remix, delete and restore, app storage; Night and Parchment, desktop and 1100px).'); console.log('Screenshots: ' + output); return;
    }
    if (process.argv.includes('--makes-gallery-only')) {  // Library > Makes alone (Makes unit D, makes-gallery-checks.cjs).
      await require('./makes-gallery-checks.cjs').run({ js, win, waitFor, capture, delay, navigate, errors, base });
      assert.deepEqual(errors, [], 'Makes gallery renderer errors');
      fs.writeFileSync(path.join(output, 'result.json'), JSON.stringify({ passed: true, checks: ['makes gallery'], errors }, null, 2));
      console.log('PASS: makes gallery (Library > Makes, filter, remix, duplicate, delete and restore, app storage).'); console.log('Screenshots: ' + output); return;
    }
    if (process.argv.includes('--makes-stream-only')) {  // Makes unit C alone: live drafts in the pane (makes-stream-checks.cjs); --makes-only runs it too.
      await require('./makes-stream-checks.cjs').run({ js, win, waitFor, capture, delay, navigate, errors, liveBroadcast, liveRuns, liveFinish });
      assert.deepEqual(errors, [], 'Makes stream renderer errors');
      fs.writeFileSync(path.join(output, 'result.json'), JSON.stringify({ passed: true, checks: ['makes stream'], errors }, null, 2));
      console.log('PASS: makes stream.'); console.log('Screenshots: ' + output); return;
    }
    if (process.argv.includes('--makes-shots')) {  // Pictures of the Makes pane for the report (the same script runs on the build before it, with MAKES_PHASE=before).
      await designChecks.makesShots({ js, waitFor, delay, navigate, win, capture, base, phase: process.env.MAKES_PHASE || 'after' });
      assert.deepEqual(errors, [], 'Makes pictures renderer errors');
      console.log('Screenshots: ' + output); return;
    }
    if (process.argv.includes('--browse-only')) {  // Browse mode's screen alone (browse-ui-checks.cjs, Kairos Browser Phase 1).
      const count = await require('./browse-ui-checks.cjs')({ js, base, output, fs });
      assert.deepEqual(errors, [], 'Browse check renderer errors');
      fs.writeFileSync(path.join(output, 'result.json'), JSON.stringify({ passed: true, checks: ['Browse mode screen'], errors }, null, 2));
      console.log(`PASS: Browse mode screen (${count} steps).`); console.log('Screenshots: ' + output); return;
    }
    if (process.argv.includes('--google-only')) {  // Library's Google Drive and accounts alone (google-workspace-checks.cjs).
      for (const [label, width, height] of [['desktop', 1440, 900], ['mobile', 390, 844]]) {
        win.setContentSize(width, height);
        await delay(100);
        await require('./google-workspace-checks.cjs')({ js, waitFor, capture, navigate, overflow, reads, writes, label });
      }
      assert.deepEqual(errors, [], 'Google Workspace renderer errors');
      fs.writeFileSync(path.join(output, 'result.json'), JSON.stringify({ passed: true, checks: ['google workspace'], errors }, null, 2));
      console.log('PASS: Google Workspace desktop and mobile.'); console.log('Screenshots: ' + output); return;
    }
    if (process.argv.includes('--setup-remote-only')) {  // First-run setup's two ways to reach Kairos from elsewhere (setup-remote-checks.cjs).
      await require('./setup-remote-checks.cjs')({ js, win, waitFor, delay, capture, writes });
      assert.deepEqual(errors, [], 'Setup remote step renderer errors');
      fs.writeFileSync(path.join(output, 'result.json'), JSON.stringify({ passed: true, checks: ['setup: reach Kairos from anywhere'], errors }, null, 2));
      console.log('PASS: first-run setup offers a Kairos address and Tailscale.'); console.log('Screenshots: ' + output); return;
    }
    if (process.argv.includes('--model-setup-only')) {  // The model setup guide, the popup that offers it, and a model list that could not be read (model-setup-checks.cjs).
      await require('./model-setup-checks.cjs')({ js, win, waitFor, capture, delay, navigate, demoState, writes });
      assert.deepEqual(errors, [], 'Model setup renderer errors');
      fs.writeFileSync(path.join(output, 'result.json'), JSON.stringify({ passed: true, checks: ['model setup guide', 'a model list that could not be read'], errors }, null, 2));
      console.log('PASS: model setup guide, and a list that could not be read asks for nothing.'); console.log('Screenshots: ' + output); return;
    }
    if (process.argv.includes('--setting-change-only')) {  // A setting changed by asking in a chat: its card, and every setting kept on the device.
      await require('./setting-change-checks.cjs')({ js, win, waitFor, delay, capture });
      assert.deepEqual(errors, [], 'Setting card renderer errors');
      fs.writeFileSync(path.join(output, 'result.json'), JSON.stringify({ passed: true, checks: ['a setting changed from a chat'], errors }, null, 2));
      console.log('PASS: a setting changed from a chat.'); console.log('Screenshots: ' + output); return;
    }
    if (process.argv.includes('--gold-text-only')) {  // Gold words can be read in both looks (gold-text-checks.cjs).
      await require('./gold-text-checks.cjs')({ js, win, waitFor, delay, navigate, root });
      assert.deepEqual(errors, [], 'No renderer errors');
      fs.writeFileSync(path.join(output, 'result.json'), JSON.stringify({ passed: true, checks: ['gold text'], errors }, null, 2));
      console.log('PASS: gold text can be read (the effort name, background tasks, the traits of a reference; Night and Parchment).');
      return;
    }
    if (process.argv.includes('--two-step-only')) {  // Two-step sign-in: Settings, a recovery code in the app's place, signing in (two-step-checks.cjs).
      await require('./two-step-checks.cjs')({ js, win, waitFor, delay, capture });
      assert.deepEqual(errors, [], 'Two-step sign-in renderer errors');
      fs.writeFileSync(path.join(output, 'result.json'), JSON.stringify({ passed: true, checks: ['two-step sign-in'], errors }, null, 2));
      console.log('PASS: two-step sign-in (Settings, a recovery code in place of the app, signing in; Night and Parchment, desktop and phone).'); console.log('Screenshots: ' + output); return;
    }
    if (process.argv.includes('--pair-notices-only')) {  // Whether iPhone notifications work, said on the pairing page (pair-notices-checks.cjs).
      await require('./pair-notices-checks.cjs')({ js, win, waitFor, delay, capture });
      assert.deepEqual(errors, [], 'Pairing page renderer errors');
      fs.writeFileSync(path.join(output, 'result.json'), JSON.stringify({ passed: true, checks: ['pair the iPhone app: notifications'], errors }, null, 2));
      console.log('PASS: the pairing page says whether notifications work.'); console.log('Screenshots: ' + output); return;
    }
    if (process.argv.includes('--microsoft-only')) {  // Microsoft 365 accounts in Library and Settings > Connectors (microsoft-accounts-checks.cjs).
      await require('./microsoft-accounts-checks.cjs')({ js, waitFor, capture, navigate, overflow, writes, demoState, win, delay, label: 'microsoft' });
      assert.deepEqual(errors, [], 'Microsoft 365 renderer errors');
      fs.writeFileSync(path.join(output, 'result.json'), JSON.stringify({ passed: true, checks: ['microsoft 365 accounts'], errors }, null, 2));
      console.log('PASS: Microsoft 365 accounts, desktop and phone, Night and Parchment.'); console.log('Screenshots: ' + output); return;
    }
    if (process.argv.includes('--g3-only')) {  // Part 2 A07: phone and appearance modules, notification click, idle reads (g3-checks.cjs).
      const bench = await require('./g3-checks.cjs')({ js, waitFor, delay, navigate, win, capture, reads, demoState, base, inbox: calendarFixtures.agentInbox });
      assert.deepEqual(errors, [], 'g3 renderer errors');
      fs.writeFileSync(path.join(output, 'result.json'), JSON.stringify({ passed: true, checks: ['agents phone', 'agents appearance', 'bot notification opens the bot', 'idle reads'], bench, errors }, null, 2));
      console.log('PASS: g3 Agents phone audit, appearance, notification click, idle reads.'); console.log('Screenshots: ' + output); return;
    }
    if (process.argv.includes('--agents-call-only')) {
      await require('./agents-call-checks.cjs')({ js, waitFor, delay, navigate, win, capture, writes, demoState, liveChange, base });
      assert.deepEqual(errors, [], 'Agents call renderer errors');
      fs.writeFileSync(path.join(output, 'result.json'), JSON.stringify({ passed:true, errors }, null, 2));
      console.log('Screenshots: ' + output); return;
    }
    if (process.argv.includes('--agents-ecosystem-only')) {
      await require('./agents-ecosystem-checks.cjs')({ js, waitFor, delay, navigate, win, capture, writes, demoState, agents: calendarFixtures.agentsFixture });
      assert.deepEqual(errors, [], 'Agents ecosystem renderer errors');
      fs.writeFileSync(path.join(output, 'result.json'), JSON.stringify({ passed:true, errors }, null, 2));
      console.log('Screenshots: ' + output); return;
    }
    if (process.argv.includes('--agents-messenger-only')) {
      await require('./agents-messenger-checks.cjs')({ js, waitFor, delay, navigate, win, capture, writes, demoState, base });
      assert.deepEqual(errors, [], 'Agents messenger renderer errors');
      fs.writeFileSync(path.join(output, 'result.json'), JSON.stringify({ passed:true, errors }, null, 2));
      console.log('Screenshots: ' + output); return;
    }
    if (layoutBefore || process.argv.includes('--agents-layout-only') || process.argv.includes('--agents-layout-captures')) {
      const result = await require('./agents-layout-checks.cjs')({ js, waitFor, delay, navigate, win, capture, writes, demoState, base,
        inbox: calendarFixtures.agentInbox, capturesOnly: layoutBefore || process.argv.includes('--agents-layout-captures'), stage: layoutBefore ? 'before' : 'after' });
      assert.deepEqual(errors, [], 'UI-3 renderer errors');
      fs.writeFileSync(path.join(output, 'result.json'), JSON.stringify({ passed:true, ...result, errors }, null, 2));
      console.log('Screenshots: ' + output); return;
    }
    if (process.argv.includes('--agents-birth-only')) {
      await require('./agents-birth-checks.cjs')({ js, waitFor, delay, navigate, writes, demoState, agents: calendarFixtures.agentsFixture, base,
        win, liveChunk, liveEvent, liveFinish, liveRuns, liveBroadcast, capture });
      assert.deepEqual(errors, [], 'Agent birth renderer errors');
      fs.writeFileSync(path.join(output, 'result.json'), JSON.stringify({ passed: true, checks: ['Agent birth and turns: 12 cases'], errors }, null, 2));
      return;
    }
    if (process.argv.includes('--agents-phone-only')) {
      await require('./agents-phone-checks.cjs')({ js, waitFor, delay, navigate, win, demoState, base });
      assert.deepEqual(errors, [], 'Bots phone renderer errors');
      fs.writeFileSync(path.join(output, 'result.json'), JSON.stringify({ passed: true, checks: ['bots phone'], errors }, null, 2));
      console.log('PASS: Bots surfaces on a phone.'); return;
    }
    if (process.argv.includes('--agents-phone-report')) {
      const found = await require('./agents-phone-checks.cjs')({ js, waitFor, delay, navigate, win, demoState, base, report: true });
      console.log('PHONE AUDIT ' + found.length + ' problem(s)');
      for (const line of found) console.log('  ' + line);
      exitAfterFlush(0); return;
    }
    // The mascot (Kairos Mascot build spec, 2026-10-22): scripts/mascot-checks.cjs.
    if (process.argv.includes('--mascot-only')) {
      await require('./mascot-checks.cjs')({ js, waitFor, delay, navigate, win, capture, demoState, writes, fixtures: calendarFixtures });
      assert.deepEqual(errors, [], 'Mascot renderer errors');
      fs.writeFileSync(path.join(output, 'result.json'), JSON.stringify({ passed: true, checks: ['mascot'], errors }, null, 2));
      console.log('PASS: mascot on Home, empty states, Agents, the call, the village and notifications.');
      console.log('Screenshots: ' + output); return;
    }
    // The Bots redesign (2026-10-28): --bots-<name>-only runs scripts/bots-<name>-checks.cjs; the full run does them all.
    const runBotsCheck = (file) => require('./' + file)({ js, waitFor, delay, navigate, win, capture, writes, reads, demoState, base, overflow,
      agents: calendarFixtures.agentsFixture, fixtures: calendarFixtures, liveChunk, liveEvent, liveFinish, liveChange, liveBroadcast, liveRuns, openPopup, closePopup });
    const botsFlag = process.argv.map(arg => arg.match(/^--bots-([a-z0-9-]+)-only$/)?.[1]).find(Boolean) || (process.argv.includes('--kip-only') ? 'kip' : undefined);  // --kip-only: Kip's row, page and panel
    if (botsFlag) {
      const file = `bots-${botsFlag}-checks.cjs`;
      assert.ok(botsChecks.includes(file), 'No such Bots check: scripts/' + file);
      await runBotsCheck(file);
      assert.deepEqual(errors, [], 'Bots ' + botsFlag + ' renderer errors');
      fs.writeFileSync(path.join(output, 'result.json'), JSON.stringify({ passed: true, checks: ['bots ' + botsFlag], errors }, null, 2));
      console.log('PASS: Bots ' + botsFlag + ' checks.'); console.log('Screenshots: ' + output); return;
    }
    if (process.argv.includes('--bots-only')) {  // Every Bots check in one window, as the full run does them (2026-11-05, for --changed).
      for (const file of botsChecks) {
        win.setContentSize(1440, 900);
        await win.loadURL(base);
        await waitFor("!!document.querySelector('.nc-cards')");
        stage = file;
        const runsBefore = new Set(Object.keys(liveRuns));  // as in part 3: a check's streamed replies end with it
        try { await runBotsCheck(file); }
        finally { delete demoState.botsLive; delete demoState.botsCore; for (const id of Object.keys(liveRuns)) if (!runsBefore.has(id)) delete liveRuns[id]; stage = 'after ' + file; }
        console.log('PASS: ' + file);
      }
      assert.deepEqual(errors, [], 'Bots renderer errors');
      fs.writeFileSync(path.join(output, 'result.json'), JSON.stringify({ passed: true, checks: botsChecks, errors }, null, 2));
      console.log('PASS: every Bots check.'); console.log('Screenshots: ' + output); return;
    }
    if (process.argv.includes('--agents-profile-only')) {
      await require('./agents-profile-checks.cjs')({ js, waitFor, delay, navigate, writes, demoState, agents: calendarFixtures.agentsFixture, win, capture, base });
      assert.deepEqual(errors, []);
      console.log('PASS: Agents profile checks.');
      fs.writeFileSync(path.join(output, 'result.json'), JSON.stringify({ passed: true, checks: ['Agents profile and draft retention'], errors }, null, 2));
      return;
    }
    if (process.argv.includes('--interface-only') || process.argv.includes('--interface-details-only') || process.argv.includes('--mobile-chrome-only')) {
      await require(process.argv.includes('--mobile-chrome-only') ? './mobile-chrome-checks.cjs' : process.argv.includes('--interface-details-only') ? './interface-detail-checks.cjs' : './interface-checks.cjs')({ js, win, waitFor, capture, delay, navigate, overflow, demoState });
      assert.deepEqual(errors, []);
      console.log('PASS: shared interface on desktop, phone and small phone; chat model, tools, composer, drawers and Settings.');
      console.log('Screenshots: ' + output);
      fs.writeFileSync(path.join(output, 'result.json'), JSON.stringify({ passed: true, checks: ['shared interface'], errors }, null, 2));
      return;
    }
    if (process.argv.includes('--agents-appearance-only')) {  // Agents themes and reduced motion (agents-appearance-checks.cjs).
      await require('./agents-appearance-checks.cjs')({ js, win, waitFor, navigate, capture, demoState, base, delay });
      assert.deepEqual(errors, []);
      console.log('PASS: Agents appearance checks.');
      fs.writeFileSync(path.join(output, 'result.json'), JSON.stringify({ passed: true, checks: ['agents appearance'], errors }, null, 2));
      return;
    }
    if (process.argv.includes('--page-head-only')) {  // Every page's title line at one height and one size (page-head-checks.cjs).
      await require('./page-head-checks.cjs')({ js, win, waitFor, delay, base });
      if (!process.env.PAGE_HEAD_MEASURE) assert.deepEqual(errors, [], 'No page head renderer errors');
      fs.writeFileSync(path.join(output, 'result.json'), JSON.stringify({ passed: true, checks: ['page heads'], errors }, null, 2));
      return;
    }
    if (process.argv.includes('--home-1to1-only')) {  // Home 1:1 with the Prompt bar boards (home-1to1-checks.cjs).
      await home1to1({ js, win, waitFor, delay, navigate, home: home1to1Backend, writes });
      assert.deepEqual(errors, [], 'No Home 1:1 renderer errors');
      fs.writeFileSync(path.join(output, 'result.json'), JSON.stringify({ passed: true, checks: ['home 1:1'], errors }, null, 2));
      return;
    }
    if (process.argv.includes('--home-centre-only')) {  // Home's heading and cards centred in the page (home-centre-checks.cjs).
      await require('./home-centre-checks.cjs')({ js, win, waitFor, delay, navigate, base });
      assert.deepEqual(errors, [], 'No Home centring renderer errors');
      fs.writeFileSync(path.join(output, 'result.json'), JSON.stringify({ passed: true, checks: ['home centre'], errors }, null, 2));
      return;
    }
    if (process.argv.includes('--window-tabs-only')) {  // The window's tabs drawn: T1 strip, T3 shelf, Ctrl+Tab switcher, Go to (window-tabs-checks.cjs).
      await require('./window-tabs-checks.cjs')({ js, win, waitFor, delay, navigate, base, demoState });
      await tabMotion({ js, win, waitFor, delay, base, demoState });
      assert.deepEqual(errors, [], 'No window tabs renderer errors');
      fs.writeFileSync(path.join(output, 'result.json'), JSON.stringify({ passed: true, checks: ['window tabs'], errors }, null, 2));
      return;
    }
    if (process.argv.includes('--tab-typing-only')) {  // Letters typed right after a change of chat (typing-after-switch-checks.cjs), with the chats and the tabs of tab-motion-checks.cjs.
      await tabMotion({ js, win, waitFor, delay, base, demoState, typing: true });
      assert.deepEqual(errors, [], 'No tab typing renderer errors');
      fs.writeFileSync(path.join(output, 'result.json'), JSON.stringify({ passed: true, checks: ['tab typing'], errors }, null, 2));
      return;
    }
    if (process.argv.includes('--tab-motion-only')) {  // Window tabs moving, frame by frame (tab-motion-checks.cjs); --window-tabs-only runs it too.
      await tabMotion({ js, win, waitFor, delay, base, demoState });
      assert.deepEqual(errors, [], 'No tab motion renderer errors');
      fs.writeFileSync(path.join(output, 'result.json'), JSON.stringify({ passed: true, checks: ['tab motion'], errors }, null, 2));
      return;
    }
    if (process.argv.includes('--routes-only')) {  // Page addresses, Back/Forward, Settings' address and the open tabs (routes-checks.cjs).
      await require('./routes-checks.cjs')({ js, win, waitFor, delay, navigate, base });
      assert.deepEqual(errors, [], 'routes renderer errors');
      fs.writeFileSync(path.join(output, 'result.json'), JSON.stringify({ passed: true, checks: ['routes'], errors }, null, 2));
      console.log('PASS: page addresses and open tabs.'); return;
    }
    if (process.argv.includes('--app-shell-only')) {
      await require('./app-shell-checks.cjs')({ js, win, waitFor, delay, navigate, capture, base, demoState, fixtures: calendarFixtures });
      assert.deepEqual(errors, []);
      console.log('PASS: app shell palette, nested Escape, short screens, Profile and launch links.');
      fs.writeFileSync(path.join(output, 'result.json'), JSON.stringify({ passed: true, checks: ['app shell'], errors }, null, 2));
      return;
    }
    if (process.argv.includes('--chrome-shell-only')) {  // The chrome round (2026-11-24): no top bar, clear window buttons, Bots on the shared backdrop (chrome-shell-checks.cjs).
      await require('./chrome-shell-checks.cjs')({ js, win, waitFor, delay, navigate, capture, demoState, output, base, fs });
      assert.deepEqual(errors, [], 'Chrome shell renderer errors');
      console.log('PASS: chrome shell (no top bar, window buttons, Bots backdrop).');
      fs.writeFileSync(path.join(output, 'result.json'), JSON.stringify({ passed: true, checks: ['chrome shell'], errors }, null, 2));
      return;
    }
    if (process.argv.includes('--layout-jank-only')) {  // Sidebar, Chats list, Bots list and window tabs stay smooth (2026-12-16, layout-jank-checks.cjs).
      await require('./layout-jank-checks.cjs')({ base, output, fs });
      fs.writeFileSync(path.join(output, 'result.json'), JSON.stringify({ passed: true, checks: ['layout jank'], errors }, null, 2));
      return;
    }
    if (process.argv.includes('--shell-speed-only')) {  // Tab switch speed and the Browse logo (2026-11-29, shell-speed-checks.cjs).
      await require('./shell-speed-checks.cjs')({ js, win, waitFor, delay, navigate, capture, demoState, output, base, fs });
      assert.deepEqual(errors, [], 'Shell speed renderer errors');
      console.log('PASS: shell speed (tab switches under budget, Browse logo animates).');
      fs.writeFileSync(path.join(output, 'result.json'), JSON.stringify({ passed: true, checks: ['shell speed'], errors }, null, 2));
      return;
    }
    if (process.argv.includes('--shell-only')) {  // The round-2 shell: app switcher, marks, sidebar, rail, history popout, tab fades, Solid chrome (shell-checks.cjs).
      await require('./shell-checks.cjs')({ js, win, waitFor, delay, navigate, capture, demoState, output });
      assert.deepEqual(errors, [], 'Shell renderer errors');
      console.log('PASS: shell (app switcher, marks, sidebar, rail, history popout, tab fades, Solid chrome).');
      fs.writeFileSync(path.join(output, 'result.json'), JSON.stringify({ passed: true, checks: ['shell'], errors }, null, 2));
      return;
    }
    if (process.argv.includes('--g8-only')) {  // Part 2 group g8: A21 admin panels (g8-checks.cjs).
      await require('./g8-checks.cjs')({ js, win, waitFor, delay, navigate, capture, writes, reads, demoState, base, fixtures: calendarFixtures });
      assert.deepEqual(errors, [], 'g8 renderer errors');
      console.log('PASS: g8 admin panels checks.');
      fs.writeFileSync(path.join(output, 'result.json'), JSON.stringify({ passed: true, checks: ['g8'], errors }, null, 2));
      return;
    }
    if (process.argv.includes('--g10-only')) {  // Part 2 A16: Forge Home and sessions gaps (scripts/g10-checks.cjs).
      await require('./g10-checks.cjs')({ js, win, waitFor, delay, navigate, capture, writes, reads, demoState, base, overflow, liveControls: { release: () => { demoState.forgeRelease = true; } } });
      assert.deepEqual(errors, [], 'g10 renderer errors');
      console.log('PASS: g10 Forge Home and session gap checks.');
      fs.writeFileSync(path.join(output, 'result.json'), JSON.stringify({ passed: true, checks: ['g10'], errors }, null, 2));
      return;
    }
    if (process.argv.includes('--g1-only')) {  // Part 2 group g1: Kip, appearance and Home (scripts/g1-checks.cjs).
      await require('./g1-checks.cjs')({ js, win, waitFor, delay, navigate, capture, writes, reads, demoState, base, fixtures: calendarFixtures });
      assert.deepEqual(errors, [], 'g1 renderer errors');
      console.log('PASS: g1 Kip, appearance and Home checks.');
      fs.writeFileSync(path.join(output, 'result.json'), JSON.stringify({ passed: true, checks: ['g1'], errors }, null, 2));
      return;
    }
    if (process.argv.includes('--g4-only')) {  // Notes and Email (g4-checks.cjs); not in the default run.
      await require('./g4-checks.cjs')({ js, win, waitFor, delay, navigate, capture, overflow, reads, writes, demoState, fixtures: calendarFixtures });
      assert.deepEqual(errors, [], 'Notes and Email renderer errors');
      fs.writeFileSync(path.join(output, 'result.json'), JSON.stringify({ passed: true, checks: ['notes and email'], errors }, null, 2));
      console.log('PASS: Notes and Email desktop and phone.'); console.log('Screenshots: ' + output); return;
    }
    if (process.argv.includes('--g4-calendar-only')) {  // Calendar lifecycle/repeat checks, desktop and phone (lifecycle-calendar-checks.cjs); not in the default run.
      for (const [label, width, height] of [['desktop', 1440, 900], ['mobile', 390, 844]]) {
        win.setContentSize(width, height);
        await delay(100);
        await require('./lifecycle-calendar-checks.cjs')({ js, waitFor, capture, navigate, overflow, reads, writes, label });
      }
      assert.deepEqual(errors, [], 'Calendar lifecycle renderer errors');
      fs.writeFileSync(path.join(output, 'result.json'), JSON.stringify({ passed: true, checks: ['calendar lifecycle'], errors }, null, 2));
      console.log('PASS: Calendar lifecycle desktop and phone.'); console.log('Screenshots: ' + output); return;
    }
    if (process.argv.includes('--g5-only')) {  // Part 2 group g5 / A10: Library documents (library-docs-checks.cjs) and the Vault (vault-checks.cjs) at both sizes. Design: --design-only.
      await require('./library-docs-checks.cjs')({ js, win, waitFor, delay, navigate, capture, writes, reads, demoState, overflow });
      for (const [label, width, height] of [['desktop', 1440, 900], ['mobile', 390, 844]]) {
        win.setContentSize(width, height);
        await delay(400);
        await require('./vault-checks.cjs').run({ js, win, waitFor, delay, navigate, capture, overflow, writes, demoState, label });
        console.log('PASS: ' + label + ' Vault checks');
      }
      assert.deepEqual(errors, []);
      fs.writeFileSync(path.join(output, 'result.json'), JSON.stringify({ passed: true, checks: ['library documents', 'vault'], errors }, null, 2));
      console.log('PASS: g5 Library documents and Vault.'); console.log('Screenshots: ' + output);
      return;
    }
    if (process.argv.includes('--g6-only')) {  // Part 2 g6: Tasks form/draft/phone sheet, Tool Store and Cookbook first loads.
      let findings = null;
      try { await require('./g6-checks.cjs')({ js, win, waitFor, delay, navigate, capture, reads, writes, demoState }); }
      catch (error) { if (/^g6 findings/.test(error.message)) findings = error.message; else throw error; }
      assert.deepEqual(errors, [], 'No renderer errors');
      fs.writeFileSync(path.join(output, 'result.json'), JSON.stringify({ passed: !findings, checks: ['g6'], findings, errors }, null, 2));
      if (findings) { console.error(findings); process.exitCode = 1; } else console.log('PASS: g6 Tasks, Tool Store and Cookbook checks.');
      win.destroy(); server.close(); exitAfterFlush(process.exitCode || 0); return;
    }
    if (process.argv.includes('--a13-detail-only')) {  // Part 2 A13: Tool Store detail sheets show true state and valid actions (a13-detail-checks.cjs).
      let findings = null;
      try { await require('./a13-detail-checks.cjs')({ js, win, waitFor, delay, navigate, capture, reads, writes, demoState }); }
      catch (error) { if (/^a13 findings/.test(error.message)) findings = error.message; else throw error; }
      assert.deepEqual(errors, [], 'a13 renderer errors');
      fs.writeFileSync(path.join(output, 'result.json'), JSON.stringify({ passed: !findings, checks: ['a13 detail'], findings, errors }, null, 2));
      if (findings) { console.error(findings); process.exitCode = 1; } else console.log('PASS: a13 Tool Store detail sheets.');
      win.destroy(); server.close(); exitAfterFlush(process.exitCode || 0); return;
    }
    // The two Settings checks that only ran inside the full run, now on their own (2026-11-17).
    if (process.argv.includes('--settings-patch-only')) {  // window size recovery, compact layout and the catalog's row styling (settings-patch-checks.cjs)
      demoState.botsLive = true;
      await require('./settings-integrations-checks.cjs').seedSharedServers({ js, demoState });
      await require('./settings-patch-checks.cjs')({ js, win, waitFor, delay, capture });
      assert.deepEqual(errors, [], 'settings patch renderer errors');
      fs.writeFileSync(path.join(output, 'result.json'), JSON.stringify({ passed: true, checks: ['settings patch'], errors }, null, 2));
      console.log('PASS: Settings patch checks.'); return;
    }
    if (process.argv.includes('--settings-integrations-only')) {  // the tool-server and catalog rows on Connections (settings-integrations-checks.cjs)
      demoState.botsLive = true;
      const integrations = require('./settings-integrations-checks.cjs');
      await integrations.seedSharedServers({ js, demoState });
      await integrations.run({ js, waitFor, capture, overflow, label: 'desktop', shared: true });
      assert.deepEqual(errors, [], 'settings integrations renderer errors');
      fs.writeFileSync(path.join(output, 'result.json'), JSON.stringify({ passed: true, checks: ['settings integrations'], errors }, null, 2));
      console.log('PASS: Settings integrations rows.'); return;
    }
    if (process.argv.includes('--g7-only')) {  // A14 Settings window: search, gating, drag/resize, close-during-load, panel cost.
      // Settings' Bots sections (Connections and the rest) read /api/bots/*, which the Bots fixtures answer.
      demoState.botsLive = true;
      try { await require('./settings-access-checks.cjs')({ js, win, waitFor, delay, navigate, capture, demoState, reads, writes }); }
      finally { delete demoState.botsLive; }
      assert.deepEqual(errors, []);
      console.log('PASS: Settings search, member/admin sections, window drag/resize/minimize, close during load, retired controls, panel cost.');
      fs.writeFileSync(path.join(output, 'result.json'), JSON.stringify({ passed: true, checks: ['settings access'], errors }, null, 2));
      return;
    }
    if (process.argv.includes('--settings-desk-only')) {  // the Settings window laid out like the phone app, in both looks at two widths (settings-desk-checks.cjs)
      try { await require('./settings-desk-checks.cjs')({ js, win, waitFor, delay, navigate, capture, demoState, overflow, errors }); }
      finally { delete demoState.botsLive; }
      fs.writeFileSync(path.join(output, 'result.json'), JSON.stringify({ passed: true, checks: ['settings desk'], errors }, null, 2));
      console.log('PASS: Settings desk (grouped list, every section, every control, both looks, two widths).');
      return;
    }
    if (process.argv.includes('--remote-accounts-only')) {  // accounts on other computers' Kairos, bridge stubbed: the switcher, the sign-in, "Change this on <host>", the first launch (remote-accounts-ui-checks.cjs)
      const checks = require('./remote-accounts-ui-checks.cjs');
      await checks({ js, waitFor, delay, capture, demoState });
      await checks.shellPage({ BrowserWindow, nativeTheme, root, output, delay });
      assert.deepEqual(errors, [], 'Remote accounts renderer errors');
      fs.writeFileSync(path.join(output, 'result.json'), JSON.stringify({ passed: true, checks: ['remote accounts'], errors }, null, 2));
      console.log('PASS: remote accounts (switcher, sign-in with two-step code, remote window, Allow setting, first launch; Night and Light).');
      return;
    }
    if (process.argv.includes('--model-accounts-only')) {  // several Claude and ChatGPT sign-ins: Settings and the model menu, desktop and phone (model-accounts-checks.cjs)
      await require('./model-accounts-checks.cjs')({ js, win, waitFor, capture, delay, navigate, demoState, writes, overflow });
      assert.deepEqual(errors, [], 'model accounts renderer errors');
      fs.writeFileSync(path.join(output, 'result.json'), JSON.stringify({ passed: true, checks: ['model accounts'], errors }, null, 2));
      console.log('PASS: model sign-ins (Settings list, email, plan, usage, add, sign in, default, rename, remove asks; the model menu names them; desktop and phone).');
      console.log('Screenshots: ' + output); return;
    }
    if (process.argv.includes('--usage-accounts-only')) {  // model usage per account: Home's card, the chat's usage ring and its popover (usage-accounts-checks.cjs)
      await require('./usage-accounts-checks.cjs')({ js, win, waitFor, capture, delay, navigate, demoState, overflow });
      assert.deepEqual(errors, [], 'usage accounts renderer errors');
      fs.writeFileSync(path.join(output, 'result.json'), JSON.stringify({ passed: true, checks: ['usage accounts'], errors }, null, 2));
      console.log('PASS: model usage per account (Home rows labelled, default first; the ring names the chat\'s account; the popover lists each; Night and Light).');
      console.log('Screenshots: ' + output); return;
    }
    if (process.argv.includes('--composer-voice-only')) {  // Dictate and Open Mic beside Send, in every composer with voice (composer-voice-checks.cjs, 2026-11-30)
      await require('./composer-voice-checks.cjs')({ js, win, waitFor, capture, delay, navigate, writes, demoState, base, errors });
      if (process.env.COMPOSER_VOICE_SHOTS_ONLY !== '1') assert.deepEqual(errors, [], 'No composer voice renderer errors');
      fs.writeFileSync(path.join(output, 'result.json'), JSON.stringify({ passed: true, checks: ['composer voice'], errors }, null, 2));
      return;
    }
    if (process.argv.includes('--a14-settings-only')) {  // A14 Settings panels save/revert/reset (settings-panels-checks.cjs); not in the default run.
      await require('./settings-panels-checks.cjs')({ js, win, waitFor, delay, navigate, demoState, writes, base });
      assert.deepEqual(errors, [], 'a14 settings renderer errors');
      console.log('PASS: Settings panels save, revert and reset.');
      fs.writeFileSync(path.join(output, 'result.json'), JSON.stringify({ passed: true, checks: ['settings panels'], errors }, null, 2));
      return;
    }
    if (process.argv.includes('--mobile-only')) {
      await require('./mobile-ui-checks.cjs')({ js, win, waitFor, capture, delay, navigate, writes, overflow });
      assert.deepEqual(errors, []);
      console.log('PASS: mobile drawer focus, coordination and breakpoints; IME, Return/Send; touch targets and responsive layouts.');
      console.log('Screenshots: ' + output);
      fs.writeFileSync(path.join(output, 'result.json'), JSON.stringify({ passed: true, checks: ['mobile UI'], errors }, null, 2));
      return;
    }
    if (process.argv.includes('--mobile-shell-only')) {
      await require('./mobile-shell-checks.cjs')({ js, win, waitFor, capture, delay, navigate, writes, overflow, demoState });
      assert.deepEqual(errors, []);
      console.log('PASS: phone launch surface, New/Chats pager, history gestures, tab sheet, player and deck, morphing composer, dictation row, reduced motion, sizes and breakpoints.');
      console.log('Screenshots: ' + output);
      fs.writeFileSync(path.join(output, 'result.json'), JSON.stringify({ passed: true, checks: ['phone shell'], errors }, null, 2));
      return;
    }
    if (process.argv.includes('--studio-lookfix-only')) {  // Look and fix's question: who can look, Test, the estimate (studio-lookfix-checks.cjs).
      await require('./studio-lookfix-checks.cjs')({ js, win, waitFor, delay, navigate, output });
      assert.deepEqual(errors.filter(e => !/409/.test(JSON.stringify(e))), [], 'No Look and fix renderer errors');
      fs.writeFileSync(path.join(output, 'result.json'), JSON.stringify({ passed: true, checks: ['studio look and fix'], errors }, null, 2));
      console.log('PASS: Look and fix says who can look and why not, tests on a press, and quotes its estimate.');
      return;
    }
    if (process.argv.includes('--usage-panel-only')) {  // Chat details' next context in the chat's own side panel (usage-panel-checks.cjs).
      await require('./usage-panel-checks.cjs')({ js, win, waitFor, delay, navigate, output });
      assert.deepEqual(errors, [], 'No renderer errors');
      fs.writeFileSync(path.join(output, 'result.json'), JSON.stringify({ passed: true, checks: ['usage panel'], errors }, null, 2));
      console.log('PASS: the next context reads well in the chat\'s side panel, Night and Parchment; queued, undone and closed.');
      return;
    }
    if (process.argv.includes('--chat-fit-only')) {  // A message too big for the chat: parts, references, whole (chat-fit-checks.cjs).
      await require('./chat-fit-checks.cjs')({ js, win, waitFor, delay, navigate, demoState, output, writes });
      assert.deepEqual(errors.filter(e => !/404/.test(JSON.stringify(e))), [], 'No renderer errors');
      fs.writeFileSync(path.join(output, 'result.json'), JSON.stringify({ passed: true, checks: ['chat fit'], errors }, null, 2));
      console.log('PASS: a message too big for the chat is asked about; parts, chosen references and whole each go as picked.');
      return;
    }
    if (process.argv.includes('--side-by-side-only')) {  // Each model's saved replies to the same prompts, side by side (side-by-side-checks.cjs).
      await require('./side-by-side-checks.cjs')({ js, win, waitFor, delay, navigate, demoState, root });
      assert.deepEqual(errors, [], 'No side by side renderer errors');
      fs.writeFileSync(path.join(output, 'result.json'), JSON.stringify({ passed: true, checks: ['side by side'], errors }, null, 2));
      console.log('PASS: the same prompts from every model, drawn alike, in Night and Parchment.');
      return;
    }
    if (process.argv.includes('--reply-format-only')) {  // Formulas and note boxes in replies (reply-format-checks.cjs).
      await require('./reply-format-checks.cjs')({ js, win, waitFor, delay, navigate, demoState, root });
      assert.deepEqual(errors, [], 'No reply format renderer errors');
      fs.writeFileSync(path.join(output, 'result.json'), JSON.stringify({ passed: true, checks: ['reply format'], errors }, null, 2));
      console.log('PASS: formulas and note boxes in replies: drawn, written live, copied, safe, in four themes and three widths.');
      return;
    }
    if (process.argv.includes('--media-reply-only')) {  // Replies laid out like a document and the viewer's tools (media-reply-checks.cjs).
      await require('./media-reply-checks.cjs')({ js, win, waitFor, delay, navigate, demoState, root });
      assert.deepEqual(errors, [], 'No media reply renderer errors');
      fs.writeFileSync(path.join(output, 'result.json'), JSON.stringify({ passed: true, checks: ['media reply'], errors }, null, 2));
      console.log('PASS: replies laid out like a document, the viewer, its tools through the gate (Night and Parchment at 1440, 900, 500 px).');
      return;
    }
    if (process.argv.includes('--media-viewer-only')) {  // The in-chat media viewer alone (media-viewer-checks.cjs).
      await require('./media-viewer-checks.cjs')({ js, win, waitFor, capture, delay, navigate, demoState });
      assert.deepEqual(errors, [], 'No media viewer renderer errors');
      fs.writeFileSync(path.join(output, 'result.json'), JSON.stringify({ passed: true, checks: ['media viewer'], errors }, null, 2));
      console.log('Screenshots: ' + output);
      return;
    }
    if (process.argv.includes('--text-controls-only')) {  // The header's controls in plain words, both looks, desktop and phone (text-controls-checks.cjs).
      await textControls.run({ js, win, waitFor, delay, navigate, capture, demoState, writes, liveRuns });
      assert.deepEqual(errors, [], 'Text controls renderer errors');
      fs.writeFileSync(path.join(output, 'result.json'), JSON.stringify({ passed: true, checks: ['text controls'], errors }, null, 2));
      console.log('PASS: text controls (raising only by the confirm button, Undo, the model by text, an approval answered by typing yes naming its card, focus kept in the composer, the card hidden in another chat and back, a draft answering only the card it began under (begun before the card, card A replaced by B, a failed send then B, a queued message brought back with Edit, a key pressed as the window came back), typing over a held draft, a header command after its turn ended shown as applied, the Full access offer ending and never offered from history, phone sheet answered by typing; Night and Parchment).');
      console.log('Screenshots: ' + output); return;
    }
    if (process.argv.includes('--chat-family-only')) {  // Nested chats and the Session Rail (chat-family-checks.cjs).
      await chatFamily({ js, win, waitFor, delay, navigate, writes, family: chatFamilyBackend, root });
      assert.deepEqual(errors, [], 'No nested chats renderer errors');
      fs.writeFileSync(path.join(output, 'result.json'), JSON.stringify({ passed: true, checks: ['nested chats'], errors }, null, 2));
      console.log('Screenshots: ' + output);
      return;
    }
    if (process.argv.includes('--sidebar-recent-only')) {  // The sidebar's Recent chats and their menu (sidebar-recent-checks.cjs).
      await sidebarRecent({ js, win, waitFor, delay, navigate, recent: sidebarRecentBackend, root });
      assert.deepEqual(errors, [], 'No sidebar Recent renderer errors');
      fs.writeFileSync(path.join(output, 'result.json'), JSON.stringify({ passed: true, checks: ['sidebar recent'], errors }, null, 2));
      console.log('Screenshots: ' + output);
      return;
    }
    if (process.argv.includes('--chat-trash-only')) {  // Recently deleted chats (chat-trash-checks.cjs).
      await chatTrash({ js, win, waitFor, delay, navigate, trash: chatTrashBackend, root });
      assert.deepEqual(errors, [], 'No Recently deleted chats renderer errors');
      fs.writeFileSync(path.join(output, 'result.json'), JSON.stringify({ passed: true, checks: ['recently deleted chats'], errors }, null, 2));
      console.log('Screenshots: ' + output);
      return;
    }
    if (process.argv.includes('--chat-bot-only')) {  // A bot that answers in a chat (chat-bot-checks.cjs).
      await chatBot({ js, win, waitFor, delay, navigate, bot: chatBotBackend, demoState, root });
      assert.deepEqual(errors, [], 'No chat bot renderer errors');
      fs.writeFileSync(path.join(output, 'result.json'), JSON.stringify({ passed: true, checks: ['a bot in a chat'], errors }, null, 2));
      console.log('Screenshots: ' + output);
      return;
    }
    if (process.argv.includes('--chat-apps-only')) {  // A connected app chosen for one message (chat-apps-checks.cjs).
      await chatApps({ js, win, waitFor, delay, navigate, apps: chatAppsBackend, demoState, writes, root });
      assert.deepEqual(errors, [], 'No connected app renderer errors');
      fs.writeFileSync(path.join(output, 'result.json'), JSON.stringify({ passed: true, checks: ['a connected app in a chat'], errors }, null, 2));
      console.log('Screenshots: ' + output);
      return;
    }
    if (process.argv.includes('--connectors-board-only')) {  // Settings > Connectors for connected apps (connectors-board-checks.cjs).
      await connectorsBoard({ js, win, waitFor, delay, navigate, demoState, writes, root });
      assert.deepEqual(errors, [], 'No connectors page renderer errors');
      fs.writeFileSync(path.join(output, 'result.json'), JSON.stringify({ passed: true, checks: ['Settings > Connectors for connected apps'], errors }, null, 2));
      console.log('Screenshots: ' + output);
      return;
    }
    if (process.argv.includes('--chat-archive-only')) {  // Archived chats (chat-archive-checks.cjs).
      await chatArchive({ js, win, waitFor, delay, navigate, archive: chatArchiveBackend, demoState, root });
      assert.deepEqual(errors, [], 'No archived chats renderer errors');
      fs.writeFileSync(path.join(output, 'result.json'), JSON.stringify({ passed: true, checks: ['archived chats'], errors }, null, 2));
      console.log('Screenshots: ' + output);
      return;
    }
    if (process.argv.includes('--chat-rail-only')) {  // The always-on Session Rail (chat-rail-checks.cjs).
      await chatRail({ js, win, waitFor, delay, navigate, reads, rail: chatRailBackend, root });
      assert.deepEqual(errors, [], 'No Session Rail renderer errors');
      fs.writeFileSync(path.join(output, 'result.json'), JSON.stringify({ passed: true, checks: ['session rail'], errors }, null, 2));
      console.log('Screenshots: ' + output);
      return;
    }
    if (process.argv.includes('--window-controls-only')) {  // The rail is always there; nothing under the Windows window buttons (window-controls-checks.cjs).
      await require('./window-controls-checks.cjs')({ js, win, waitFor, delay, navigate, root });
      assert.deepEqual(errors, [], 'No window controls renderer errors');
      fs.writeFileSync(path.join(output, 'result.json'), JSON.stringify({ passed: true, checks: ['window controls'], errors }, null, 2));
      console.log('Screenshots: ' + output);
      return;
    }
    if (process.argv.includes('--mac-lights-only')) {  // Nothing under or beside a Mac's traffic lights (mac-lights-checks.cjs).
      await require('./mac-lights-checks.cjs')({ js, win, waitFor, delay, navigate });
      assert.deepEqual(errors, [], 'No Mac traffic light renderer errors');
      fs.writeFileSync(path.join(output, 'result.json'), JSON.stringify({ passed: true, checks: ['mac traffic lights'], errors }, null, 2));
      return;
    }
    if (process.argv.includes('--top-bar-only')) {  // The desktop top bar and the Makes tabs (top-bar-checks.cjs).
      await require('./top-bar-checks.cjs')({ js, win, waitFor, delay, navigate, root });
      assert.deepEqual(errors, [], 'No top bar renderer errors');
      fs.writeFileSync(path.join(output, 'result.json'), JSON.stringify({ passed: true, checks: ['top bar'], errors }, null, 2));
      console.log('Screenshots: ' + output);
      return;
    }
    if (process.argv.includes('--chat-work-only')) {  // The work strip and file cards (chat-work-checks.cjs).
      await chatWork({ js, win, waitFor, delay, navigate, work: chatWorkBackend, root });
      assert.deepEqual(errors, [], 'No work strip renderer errors');
      fs.writeFileSync(path.join(output, 'result.json'), JSON.stringify({ passed: true, checks: ['work strip'], errors }, null, 2));
      console.log('Screenshots: ' + output);
      return;
    }
    if (process.argv.includes('--call-top-only')) {  // The small call window on top, in a browser (call-top-checks.cjs).
      await callTop({ js, win, waitFor, delay, navigate, root });
      assert.deepEqual(errors, [], 'No small call window renderer errors');
      fs.writeFileSync(path.join(output, 'result.json'), JSON.stringify({ passed: true, checks: ['call on top'], errors }, null, 2));
      return;
    }
    if (process.argv.includes('--chat-call-setup-only')) {  // The call setup card above the prompt bar (chat-call-setup-checks.cjs).
      await chatCallSetup({ js, win, waitFor, delay, navigate, demoState, root });
      assert.deepEqual(errors, [], 'No call setup renderer errors');
      fs.writeFileSync(path.join(output, 'result.json'), JSON.stringify({ passed: true, checks: ['chat call setup'], errors }, null, 2));
      return;
    }
    if (process.argv.includes('--gate-05-only')) {  // Combined check 05: 284 files change while a person reads, works and calls (gate-05-checks.cjs).
      await gate05({ js, win, waitFor, delay, navigate, demoState, root });
      assert.deepEqual(errors, [], 'No combined check 05 renderer errors');
      fs.writeFileSync(path.join(output, 'result.json'), JSON.stringify({ passed: true, checks: ['combined check 05'], errors }, null, 2));
      return;
    }
    if (process.argv.includes('--working-files-only')) {  // Kairos working on files: the turn card, This turn, Following, marks, line notes (working-files-checks.cjs).
      await workingFiles({ js, win, waitFor, delay, navigate, demoState, root, writes });
      assert.deepEqual(errors, [], 'No working on files renderer errors');
      fs.writeFileSync(path.join(output, 'result.json'), JSON.stringify({ passed: true, checks: ['working on files'], errors }, null, 2));
      console.log('PASS: working on files (off, turn card, This turn, Following, marks, line notes, never a guess; Night and Parchment).');
      return;
    }
    if (process.argv.includes('--deliverables-only')) {  // One card for each thing Kairos makes (deliverables-checks.cjs).
      await deliverables({ js, win, writes, waitFor, delay, navigate, demoState, root, liveFinish });
      assert.deepEqual(errors, [], 'No deliverable card renderer errors');
      fs.writeFileSync(path.join(output, 'result.json'), JSON.stringify({ passed: true, checks: ['deliverable cards'], errors }, null, 2));
      console.log('PASS: deliverable cards (off, four kinds, newest revision, final, Open; Night and Parchment).');
      return;
    }
    if (process.argv.includes('--app-screen-only')) {  // A connected app's own screen, in a reply and beside the chat (app-screen-checks.cjs).
      await appScreen({ js, win, writes, waitFor, delay, navigate, demoState, root, live: appScreenBackend });
      assert.deepEqual(errors, [], 'No app screen renderer errors');
      fs.writeFileSync(path.join(output, 'result.json'), JSON.stringify({ passed: true, checks: ['connected app screens'], errors }, null, 2));
      console.log('PASS: a connected app\'s own screen (off, open, about, a press, a note, keys, beside, view only, failed, old, narrow; Night and Parchment).');
      return;
    }
    if (process.argv.includes('--app-load-only')) {  // What connected apps' results and pages cost in a long chat (app-load-checks.cjs).
      await appLoad({ js, win, app, waitFor, delay, navigate, demoState, root, live: appLoadBackend });
      assert.deepEqual(errors, [], 'No app load renderer errors');
      fs.writeFileSync(path.join(output, 'result.json'), JSON.stringify({ passed: true, checks: ['connected apps in a long chat'], errors }, null, 2));
      console.log('PASS: connected apps in a long chat (near the view only, nothing moves, all ends, an endless page is stopped).');
      return;
    }
    if (process.argv.includes('--closed-chat-only')) {  // A closed chat is let go: nodes and listeners after 30 openings (closed-chat-checks.cjs).
      await closedChats({ js, win, waitFor, delay, navigate, demoState });
      assert.deepEqual(errors, [], 'No closed chat renderer errors');
      fs.writeFileSync(path.join(output, 'result.json'), JSON.stringify({ passed: true, checks: ['a closed chat is let go'], errors }, null, 2));
      console.log('PASS: a closed chat is let go (30 openings, left for another chat and for Home; the sidebar on the way to Bots and back).');
      return;
    }
    if (process.argv.includes('--app-results-only')) {  // What a connected app made, in a reply, and its price (app-results-checks.cjs).
      await appResults({ js, win, writes, waitFor, delay, navigate, demoState, root, live: appResultsBackend, liveChange, liveChunk, liveFinish });
      assert.deepEqual(errors, [], 'No connected app result renderer errors');
      fs.writeFileSync(path.join(output, 'result.json'), JSON.stringify({ passed: true, checks: ['connected app results'], errors }, null, 2));
      console.log('PASS: connected app results (switched off again, saved, every state, live, the price, narrow, less motion; Night and Parchment).');
      return;
    }
    if (process.argv.includes('--desktop-states-only')) {  // Peek at progress, the Workspace filling the window, back in the chat (desktop-states-checks.cjs).
      await desktopStates({ js, win, waitFor, delay, navigate, demoState, root, writes });
      assert.deepEqual(errors, [], 'No desktop states renderer errors');
      fs.writeFileSync(path.join(output, 'result.json'), JSON.stringify({ passed: true, checks: ['desktop states'], errors }, null, 2));
      console.log('PASS: desktop states (off, peek A, full window, back in the chat; Night and Parchment).');
      return;
    }
    if (process.argv.includes('--chat-find-only')) {  // Find in chat brings its hit into view (chat-find-checks.cjs).
      await chatFindView({ js, win, waitFor, delay, navigate, demoState, base });
      assert.deepEqual(errors, [], 'No Find in chat renderer errors');
      fs.writeFileSync(path.join(output, 'result.json'), JSON.stringify({ passed: true, checks: ['find in chat'], errors }, null, 2));
      console.log('PASS: Find in chat (64 and 200 messages, a bot\'s chat and Kip\'s page: every hit in the window, standing still; steps, movement, someone who scrolls meanwhile).');
      return;
    }
    if (process.argv.includes('--jump-latest-only')) {  // Jump to latest, the one scroll-down control of every chat (jump-latest-checks.cjs).
      await jumpLatest({ js, win, waitFor, delay, navigate, demoState, root });
      assert.deepEqual(errors, [], 'No jump to latest renderer errors');
      fs.writeFileSync(path.join(output, 'result.json'), JSON.stringify({ passed: true, checks: ['jump to latest'], errors }, null, 2));
      console.log('PASS: jump to latest (states, press, count, keys, motion, place, side and Studio chats; Night and Parchment at 1440, 900, 600, 380 px).');
      return;
    }
    if (process.argv.includes('--home-scenes-only')) {  // Home scenes: the picker, the paintings, Rotate (home-scenes-checks.cjs).
      await homeScenes({ js, win, waitFor, delay, navigate, root });
      assert.deepEqual(errors, [], 'No home scenes renderer errors');
      fs.writeFileSync(path.join(output, 'result.json'), JSON.stringify({ passed: true, checks: ['home scenes'], errors }, null, 2));
      console.log('PASS: home scenes (default, picker, scenes, fallback, rotate; Night and Parchment).');
      return;
    }
    if (process.argv.includes('--send-safety-only')) {  // The 2.4.0 send-safety screens (send-safety-checks.cjs).
      await sendSafety({ js, win, waitFor, delay, demoState, root });
      assert.deepEqual(errors, [], 'No send-safety renderer errors');
      fs.writeFileSync(path.join(output, 'result.json'), JSON.stringify({ passed: true, checks: ['send safety'], errors }, null, 2));
      console.log('PASS: send-safety screens (Night and Parchment).');
      return;
    }
    if (process.argv.includes('--know-how-only')) {  // Shared know-how screens (know-how-checks.cjs).
      await require('./know-how-checks.cjs')({ js, win, waitFor, delay, navigate, demoState, writes, reads, liveBroadcast, base, root });
      assert.deepEqual(errors, [], 'No know-how renderer errors');
      fs.writeFileSync(path.join(output, 'result.json'), JSON.stringify({ passed: true, checks: ['know-how'], errors }, null, 2));
      console.log('PASS: shared know-how screens.');
      return;
    }
    if (process.argv.includes('--field-reports-only')) {  // The 2.4.0 field-report screens (field-reports-checks.cjs).
      await fieldReports({ js, win, waitFor, delay, navigate, demoState, root });
      assert.deepEqual(errors, [], 'No field-report renderer errors');
      fs.writeFileSync(path.join(output, 'result.json'), JSON.stringify({ passed: true, checks: ['field reports'], errors }, null, 2));
      console.log('PASS: field-report screens (Night and Parchment).');
      console.log('Screenshots: ' + output);
      return;
    }
    if (process.argv.includes('--chat-call-only')) {  // A call in a chat: call bar, glow, Call ended card, transcript (chat-call-checks.cjs).
      await chatCall({ js, win, waitFor, delay, navigate, demoState, root });
      assert.deepEqual(errors, [], 'No chat call renderer errors');
      fs.writeFileSync(path.join(output, 'result.json'), JSON.stringify({ passed: true, checks: ['chat call'], errors }, null, 2));
      console.log('PASS: a call in a chat (call bar, states, glow, typing, Call ended card, transcript side card; Night and Parchment, 1440 and 600 px).');
      console.log('Screenshots: ' + output);
      return;
    }
    if (process.argv.includes('--call-screen-only')) {  // Captions, lines and the floating call as one sees and moves them (call-screen-checks.cjs).
      const faults = await callScreen({ js, win, waitFor, delay, navigate, demoState, liveBroadcast, root });
      if (!faults.length) assert.deepEqual(errors, [], 'No call screen renderer errors');
      fs.writeFileSync(path.join(output, 'result.json'), JSON.stringify({ passed: !faults.length, checks: ['call screen'], faults, errors }, null, 2));
      console.log(faults.length ? 'FAULTS: ' + faults.length : 'PASS: what one sees and moves in a call.');
      return;
    }
    if (process.argv.includes('--chat-workspace-only')) {  // The chat workspace pane: tree, tabs, read-only code viewer (chat-workspace-checks.cjs).
      await require('./chat-workspace-checks.cjs')({ js, win, waitFor, delay, navigate, demoState, root });
      assert.deepEqual(errors, [], 'No chat workspace renderer errors');
      fs.writeFileSync(path.join(output, 'result.json'), JSON.stringify({ passed: true, checks: ['chat workspace'], errors }, null, 2));
      console.log('PASS: chat workspace (only with a reason; one side panel shared with Session; Code, Changes, Document and Website views; top blur; file cards; Windows app; phone sheet; Night and Parchment, 1440 and 1100 px).');
      console.log('Screenshots: ' + output);
      return;
    }
    if (process.argv.includes('--chat-popups-only')) {  // Every popup, menu and side panel in a chat (chat-popups-checks.cjs).
      const problems = await require('./chat-popups-checks.cjs')({ js, win, waitFor, delay, navigate, demoState, root });
      if (process.env.POPUPS_SOFT === '1') console.log('Renderer errors: ' + JSON.stringify(errors));
      else assert.deepEqual(errors, [], 'No chat popup renderer errors');
      fs.writeFileSync(path.join(output, 'result.json'), JSON.stringify({ passed: !problems.length, checks: ['chat popups'], errors, problems }, null, 2));
      console.log(problems.length ? 'DONE with problems: ' + problems.length : 'PASS: every chat popup opens on screen, closes on Escape and returns focus.');
      console.log('Screenshots: ' + output);
      return;
    }
    if (process.argv.includes('--g2-only')) {  // Chat + menu, attachments, screen capture, dictation and Open Mic (g2-chat-checks.cjs).
      await require('./g2-chat-checks.cjs')({ js, win, waitFor, capture, delay, navigate, writes, demoState, base, reads });
      const voiceBugs = await require('./g2-voice-checks.cjs')({ js, win, waitFor, capture, delay, navigate, writes });  // known Open Mic defects, asserted below
      await require('./g2-panes-checks.cjs')({ js, win, waitFor, capture, delay, navigate });
      // The artifact pane/viewer/review modules only run inside the 16-minute default run; run them here too.
      await require('./artifact-pane-checks.cjs')({ js, win, waitFor, capture, base, delay, navigate });
      await require('./artifact-viewer-checks.cjs')({ js, win, waitFor, capture, delay, navigate });
      await require('./artifact-review-checks.cjs')({ js, win, waitFor, capture, delay, navigate, writes });
      await require('./artifact-continuity-checks.cjs')({ js, win, waitFor, capture, base, delay, navigate, writes, demoState, reads,
        liveControls: { emit(id, packet) {
          if (packet.chunk) liveChunk(id, packet.chunk);
          if (packet.permission) liveChange(id, { permission: packet.permission });
          if (packet.error) liveChange(id, { status: 'failed', error: packet.error, permission: null });
          if (packet.done) liveFinish(id);
        } } });
      await require('./media-viewer-checks.cjs')({ js, win, waitFor, capture, delay, navigate, demoState });
      assert.deepEqual(voiceBugs, [], 'Known Open Mic defects (see the g2 report)');
      assert.deepEqual(errors, [], 'No chat renderer errors');
      console.log('PASS: chat + actions, attachments, screen capture, artifact panes/viewer/review, dictation, Open Mic and spoken replies (g2).');
      console.log('Screenshots: ' + output);
      fs.writeFileSync(path.join(output, 'result.json'), JSON.stringify({ passed: true, checks: ['g2 chat'], errors }, null, 2));
      return;
    }
    // The full run, in four parts (2026-11-30, scripts/ui-smoke-parts.cjs). The blocks below are not indented, to keep
    // merges with other work on this file clean; each ends at its "End of part" line. scripts/test_smoke_parts.cjs checks
    // every check module is in exactly one part. Each part ends with partDone: no renderer errors, and its result.json.
    const checksDone = [];
    const partDone = (n, checks) => {
      // For the runner's one narrow retry (run-electron-test.cjs): the part's renderer errors and whether Chromium's GPU
      // process died during the run, so it can tell a GPU-process loss under load from a real failure.
      if (process.env.KAIROS_SMOKE_STATUS) fs.writeFileSync(process.env.KAIROS_SMOKE_STATUS, JSON.stringify({ part: n, errors, gpuGone }));
      assert.deepEqual(errors, [], `Part ${n} renderer errors`);
      checksDone.push(...checks);
      fs.writeFileSync(path.join(output, 'result.json'), JSON.stringify({ passed: true, part: part || 'all', checks: checksDone, docImagesUpdated: updateDocImages, errors, writes }, null, 2));
      if (part) console.log(`Part ${n} of the full run: no renderer errors.`);
    };
    if (inPart(1)) {  // ==== Part 1 of the full run: chat references, Home cards, appearance, artifacts, Settings, Forge, sidebar, every tab, conversation, layout
    await require('./chat-reference-checks.cjs')({ js, win, waitFor, capture, delay, navigate, writes });
    if (process.argv.includes('--chat-references-only')) {
      assert.deepEqual(errors, []);
      console.log('PASS: grouped chat references, keyboard navigation, Use a skill, mobile, side and embedded composers.');
      console.log('Screenshots: ' + output);
      fs.writeFileSync(path.join(output, 'result.json'), JSON.stringify({ passed: true, checks: ['chat references'], errors }, null, 2));
      return;
    }
    if (process.argv.includes('--desktop-layout-only')) {  // Desktop Notes, Vault home and Tasks layouts alone.
      await require('./desktop-layout-checks.cjs')({ js, win, waitFor, capture, delay, navigate, demoState });
      assert.deepEqual(errors, [], 'No desktop layout renderer errors');
      console.log('PASS: desktop Notes, Vault home and Tasks layouts; screenshots: ' + output);
      win.destroy(); server.close(); exitAfterFlush(0); return;
    }
    // Home's cards (home-redesign-checks.cjs). Dropped from here by 6eb9d52f (2026-11-17), which left --home-only running
    // nothing; back on 2026-12-02, because no other check covers its board, Customize, drag-in or send-away steps.
    await require('./home-redesign-checks.cjs')({ js, win, waitFor, capture, delay, navigate, demoState });
    if (process.argv.includes('--home-only')) {
      assert.deepEqual(errors, [], 'No Home renderer errors');
      console.log('PASS: Home; screenshots: ' + output);
      win.destroy(); server.close(); exitAfterFlush(0); return;
    }
    // Tab cards on the New chat screen: off until added, then drawn from the tab's data; a failed read leaves the built-ins.
    const tabCardWrites = writes.length;
    await js(`import('/static/js/layout.js').then(m => m.resetHomeLayout())`);
    await js(`import('/static/js/api.js').then(m => m.api('/api/system/tab-templates/crm', {method:'POST', body:JSON.stringify({enabled:true})}))`);
    await win.loadURL(base);
    await navigate('home');
    await waitFor("!!document.querySelector('.nc-cards') && document.querySelector('.nc-cards').dataset.count === '3'");
    await waitFor("import('/static/js/layout.js').then(m => m.knownHomeCards().length === 2)");
    assert.equal(await js("document.querySelectorAll('.nc-grid [data-card^=\"tab:\"]').length"), 0, 'Tab cards start off');
    await js("document.querySelector('.nc-customize').click()");
    await waitFor("!!document.querySelector('.nc-drawer-item[data-card=\"tab:crm:follow-ups\"] .nc-switch')");
    assert.ok(await js("[...document.querySelectorAll('.nc-drawer-group')].find(g => g.getAttribute('aria-label') === 'Kairos tabs').querySelector('[data-card=\"tab:crm:follow-ups\"]').textContent.includes('CRM')"), 'A shipped tab\'s card is listed under Kairos tabs with its tab name');
    await js("for (const id of ['tab:crm:follow-ups', 'tab:crm:open-count']) document.querySelector('.nc-drawer-item[data-card=\"' + id + '\"] .nc-switch').click()");
    await waitFor("document.querySelectorAll('.nc-grid [data-card^=\"tab:crm\"]').length === 2 && !!document.querySelector('[data-card=\"tab:crm:follow-ups\"] .nc-tone-danger')");
    assert.equal(await js("document.querySelector('[data-card=\"tab:crm:follow-ups\"] .nc-chip.nc-tone-danger').textContent"), 'Overdue');
    await js("document.querySelector('.nc-done').click()");
    await capture('desktop-newchat-tab-cards');
    await win.loadURL(base); await navigate('home');
    await waitFor("document.querySelectorAll('.nc-grid [data-card^=\"tab:crm\"]').length === 2");
    win.setContentSize(390, 844); await delay(200);
    await win.loadURL(base); await navigate('home');
    await waitFor("document.querySelectorAll('.nc-grid [data-card^=\"tab:crm\"]').length === 2");
    assert.deepEqual(await overflow(), [], 'Phone tab cards do not overflow');
    await capture('mobile-newchat-tab-cards');
    win.setContentSize(1440, 900); await delay(100);
    // A failed optional read leaves the built-in cards in place.
    demoState.homeCardsUnavailable = true;
    await win.loadURL(base); await navigate('home');
    await waitFor("!!document.querySelector('[data-card=usage] .nc-usage-row') && !!document.querySelector('[data-card=calendar]')");
    assert.equal(await js("document.querySelectorAll('.nc-grid [data-card^=\"tab:\"]').length"), 0, 'No tab cards while the read fails');
    delete demoState.homeCardsUnavailable;
    await js(`import('/static/js/layout.js').then(m => m.resetHomeLayout())`);
    await js(`import('/static/js/api.js').then(m => m.api('/api/system/tab-templates/crm', {method:'POST', body:JSON.stringify({enabled:false})}))`);
    writes.splice(tabCardWrites);
    await win.loadURL(base);
    await waitFor("!!document.querySelector('.nc-cards')");
    console.log('PASS: tab cards off until added, shown under Kairos tabs, persistence, endpoint failure and phone overflow.');
    await require('./mascot-checks.cjs')({ js, waitFor, delay, navigate, win, capture, demoState, writes, fixtures: calendarFixtures });
    if (process.argv.includes('--home-tab-cards-only')) {
      assert.deepEqual(errors, [], 'No renderer errors');
      fs.writeFileSync(path.join(output, 'result.json'), JSON.stringify({passed:true, checks:['Home tab cards'], errors}, null, 2));
      console.log('Screenshots: ' + output);
      win.destroy(); server.close(); exitAfterFlush(0); return;
    }
    await require('./patch-chat-forge-checks.cjs')({ js, win, waitFor, capture, delay, navigate });
    await require('./appearance-checks.cjs')({ js, win, waitFor, capture, base, delay, navigate });
    await require('./appearance-migration-checks.cjs')({ js, win, waitFor, capture, base, delay, navigate });
    await mascotOff();  // appearance checks reset Appearance to its defaults
    await require('./artifact-pane-checks.cjs')({ js, win, waitFor, capture, base, delay, navigate });
    await require('./artifact-pane-checks.cjs').makes({ js, win, waitFor, capture, base, delay, navigate, errors });
    await require('./artifact-viewer-checks.cjs')({ js, win, waitFor, capture, delay, navigate });
    await require('./artifact-review-checks.cjs')({ js, win, waitFor, capture, delay, navigate, writes });
    await require('./artifact-continuity-checks.cjs')({ js, win, waitFor, capture, base, delay, navigate, writes, demoState, reads, liveControls: artifactLiveControls });
    await require('./chat-open-race-checks.cjs')({ js, waitFor, delay, navigate, demoState, errors });
    await require('./media-viewer-checks.cjs')({ js, win, waitFor, capture, delay, navigate, demoState });
    await require('./media-reply-checks.cjs')({ js, win, waitFor, delay, navigate, demoState, root });  // and --media-reply-only
    await require('./reply-format-checks.cjs')({ js, win, waitFor, delay, navigate, demoState, root });  // and --reply-format-only
    await require('./side-by-side-checks.cjs')({ js, win, waitFor, delay, navigate, demoState, root });  // and --side-by-side-only
    await require('./studio-lookfix-checks.cjs')({ js, win, waitFor, delay, navigate, output });  // and --studio-lookfix-only
    await require('./chat-fit-checks.cjs')({ js, win, waitFor, delay, navigate, demoState, output, writes });  // and --chat-fit-only
    await require('./usage-panel-checks.cjs')({ js, win, waitFor, delay, navigate, output });  // and --usage-panel-only
    await require('./settings-patch-checks.cjs')({ js, win, waitFor, delay, capture });
    // The Settings window laid out like the phone app, in both looks at two widths (2026-11-29). It changes the demo's admin and Bots flags, so they are put back.
    { const before = { isAdmin: demoState.isAdmin, botsLive: demoState.botsLive };
      try { await require('./settings-desk-checks.cjs')({ js, win, waitFor, delay, navigate, capture, demoState, overflow, errors, quick: true }); }
      finally { demoState.isAdmin = before.isAdmin; if (before.botsLive === undefined) delete demoState.botsLive; else demoState.botsLive = before.botsLive; } }
    // Accounts on other computers' Kairos (2026-12-10): the switcher and sign-in with the bridge stubbed, and the first launch's page.
    { const checks = require('./remote-accounts-ui-checks.cjs');
      await checks({ js, waitFor, delay, capture, demoState, shots: false });
      await checks.shellPage({ BrowserWindow, nativeTheme, root, output, delay, shots: false }); }
    await js("(async () => { const overlay=document.getElementById('onboarding-overlay'); overlay.classList.remove('hidden'); await import('/static/js/onboarding.js').then(m => m.run(overlay, () => {})); })()");
    assert.equal(await js("document.querySelector('.onboarding-card h2').textContent"), 'Not more time. The right time.');
    await capture('desktop-onboarding');
    win.setContentSize(390, 844); await delay(100);
    await capture('mobile-onboarding');
    win.setContentSize(1440, 900); await delay(350);
    await js("document.getElementById('onboarding-overlay').classList.add('hidden')");
    await require('./setup-remote-checks.cjs')({ js, win, waitFor, delay, capture, writes });
    await require('./pair-notices-checks.cjs')({ js, win, waitFor, delay, capture });
    await require('./two-step-checks.cjs')({ js, win, waitFor, delay, capture });
    await require('./setting-change-checks.cjs')({ js, win, waitFor, delay, capture });
    await require('./model-setup-checks.cjs')({ js, win, waitFor, capture, delay, navigate, demoState, writes });
    await require('./model-accounts-checks.cjs')({ js, win, waitFor, capture, delay, navigate, demoState, writes, overflow });
    await require('./usage-accounts-checks.cjs')({ js, win, waitFor, capture, delay, navigate, demoState, overflow });
    await require('./slash-help-checks.cjs')({ js, win, waitFor, capture, delay, navigate, demoState, writes });
    console.log('PASS: model setup desktop/phone onboarding, install approval/progress, sign-ins, API test, local background handoff, skip and re-entry.');
    // Forge Preview uses the same fixture backend, navigation and popup checks.
    const forgeWrites = writes.length;
    for (const [label, width, height] of [['desktop', 1440, 900], ['mobile', 390, 844]]) {
      win.setContentSize(width, height); await delay(100);
      await navigate('home');
      // The window just crossed the phone breakpoint, which rebuilds the sidebar from the auth status read then (the fixtures
      // changed since): a layout event rebuilds it again, as the Home dashboard's card list used to do on load.
      await js("document.dispatchEvent(new CustomEvent('kairos:layout'))"); await delay(300);
      if (label === 'mobile') await waitFor("!document.querySelector('.ms-menu-btn').hidden");
      // A phone switches modes from the sliding sidebar's Forge row (mobileSidebar.js).
      await js(label === 'mobile' ? "document.querySelector('.ms-drawer-row[data-drawer=forge]').click()" : shell.pickApp('forge'));
      if (width <= 768) {
        await require('./mobile-forge-checks.cjs')({ js, win, waitFor, delay, navigate, capture, writes, reads, demoState, overflow });
        await navigate('home');
        await waitFor("!document.querySelector('.ms-menu-btn').hidden");
        assert.equal(await js("[...document.querySelectorAll('.ms-drawer-row:not([hidden]):not([data-drawer=kip]) .ms-drawer-label')].map(n => n.textContent).join(',')"), 'Home,Chats,Forge,Bots,More', 'phone keeps all three modes in the sidebar');
        await js("document.querySelector('.ms-drawer-row[data-drawer=home]').click()");
        demoState.isAdmin = false;
        await win.loadURL(base);
        await waitFor("!!document.querySelector('.nc-cards') && !document.querySelector('.nc-cards .skeleton')");
        await navigate('forgeHome');
        assert.equal(await js("document.documentElement.hasAttribute('data-home')"), true, 'phone non-admin cannot route to Forge (it lands on Home, the launch page)');
        demoState.isAdmin = true; delete demoState.sessionFields;
        await win.loadURL(base);
        await waitFor("!!document.querySelector('.nc-cards') && !document.querySelector('.nc-cards .skeleton') && !!document.querySelector('#app-switcher')");
        continue;
      }
      await waitFor("document.querySelectorAll('.forge-stats .forge-stat').length === 5 && document.querySelectorAll('.forge-widget-grid > section').length === 5");
      assert.deepEqual(await js("[...document.querySelectorAll('#nav [data-tab]')].map(n => n.dataset.tab)"), ['forgeHome'], label + ' Forge navigation');
      assert.deepEqual(await js("[...document.querySelectorAll('.forge-widget-grid > section > header h2')].map(n => n.textContent)"), ['Working now', 'Running services', 'Git activity', 'Recent projects', 'Repo lifespan']);
      await waitFor("!!document.querySelector('.forge-banner canvas') && document.querySelectorAll('.forge-ranked tbody tr').length === 4");
      assert.ok(await js("document.querySelector('.forge-donut svg').getAttribute('role') === 'img' && !!document.querySelector('.forge-heatmap svg[aria-label]')"), label + ' accessible charts');
      await js("document.querySelector('.forge-bar').focus()");
      assert.ok(await js("!document.querySelector('.forge-chart-tooltip').hidden"), label + ' keyboard bar tooltip');
      await js("document.activeElement.blur(); document.getElementById('view-content').scrollTop = 0");
      assert.deepEqual(await overflow(), [], label + ' Forge Home overflow');
      await capture(label + '-forge-home');
      await win.loadURL(base);
      await waitFor("document.querySelectorAll('.forge-stats .forge-stat').length === 5");
      assert.equal(await js("localStorage.getItem('kairos:app-mode')"), 'forge', label + ' mode survives reload');
      // Forge has Search and the collapse button where Kairos has them (David, 2026-10-28).
      if (await js("innerWidth > 768")) assert.ok(await js("(() => { const row = document.querySelector('#sidebar > #rd-search-row'); return !!row && row.nextElementSibling === document.querySelector('#sidebar-footer') && row.contains(document.querySelector('#sidebar-toggle')) && getComputedStyle(document.querySelector('#rd-jump')).display === 'none'; })()"), label + ' Forge Search row above the footer');
      const customizeOpener = "document.querySelector('.forge-toolbar button')";
      const customizeReady = "!!document.querySelector('[data-widget-toggle=working]')";
      await openPopup(customizeOpener, customizeReady, label + ' Customize');
      await js("document.querySelector('[data-widget-toggle=working]').click()");
      await closePopup('button', label + ' Customize');
      await win.loadURL(base);
      await waitFor("document.querySelectorAll('.forge-widget-grid > section').length === 4 && document.querySelectorAll('.forge-stats .forge-stat').length === 5");
      assert.ok(await js("![...document.querySelectorAll('.forge-widget-grid > section > header h2')].some(n => n.textContent === 'Working now')"), label + ' hidden widget survives reload');
      await openPopup(customizeOpener, customizeReady, label + ' Customize restore');
      await js("document.querySelector('[data-widget-toggle=working]').click()");
      await closePopup('escape', label + ' Customize restore');
      await js("document.querySelector('[aria-label=\"Repository for lifespan\"]').parentElement.value = 'fp2'; document.querySelector('[aria-label=\"Repository for lifespan\"]').parentElement.dispatchEvent(new Event('change'))");
      await waitFor("document.querySelector('.forge-lifespan .forge-widget-body').textContent === 'Not a git repository'");
      await waitFor("document.querySelectorAll('#nav [data-forge-project]').length === 2");
      assert.ok(await js("!document.querySelector('[data-tab=forgeProjects], [data-tab=forgeSessions]')"), label + ' old views are absent');
      if (width <= 768) await js("document.querySelector('.ms-drawer-row[data-drawer=more]').click(); document.querySelector('.ms-tab-sheet').click()");
      await js("document.querySelector('[aria-label=\"Add project\"]').click()");
      assert.deepEqual(await js("[...document.querySelectorAll('.forge-project-menu button')].map(b => b.textContent)"), ['Open folder', 'Clone repo', 'New repo'], label + ' project menu');
      await js("document.dispatchEvent(new KeyboardEvent('keydown', {key:'Escape', bubbles:true}))");
      for (const [kind, text] of [['existing', 'Open folder'], ['clone', 'Clone repo'], ['new', 'New repo']]) {
        await js(`window.__popupOpener = document.querySelector('[aria-label="Add project"]'); window.__popupOpener.click(); [...document.querySelectorAll('.forge-project-menu button')].find(b => b.textContent === ${JSON.stringify(text)}).click()`);
        await waitFor(`!!document.querySelector('[data-forge-form=${kind}] input')`);
        assert.deepEqual(await overflow(), [], label + ' project form fits');
        await closePopup('escape', label + ' ' + kind);
      }
      await js("document.querySelector('[data-forge-project=fp1]').dispatchEvent(new MouseEvent('contextmenu', {bubbles:true, cancelable:true}))");
      assert.deepEqual(await js("[...document.querySelectorAll('.custom-select-menu button')].map(b => b.textContent)"), ['Open on Home', 'Copy path', 'Remove from list'], label + ' project context menu');
      const removeStart = writes.length;
      await js("[...document.querySelectorAll('.custom-select-menu button')].find(b => b.textContent === 'Remove from list').click()");
      await waitFor("!!document.querySelector('.confirm-panel')");
      assert.ok(!writes.slice(removeStart).some(w => w.method === 'DELETE'), label + ' removal waits for confirmation');
      await js("[...document.querySelectorAll('.confirm-panel button')].find(b => b.textContent === 'Cancel').click()");
      await js("document.querySelector('[data-forge-project=fp1]').dispatchEvent(new MouseEvent('contextmenu', {bubbles:true, cancelable:true})); [...document.querySelectorAll('.custom-select-menu button')].find(b => b.textContent === 'Open on Home').click()");
      await waitFor("document.querySelectorAll('.forge-stats .forge-stat').length === 5");
      assert.equal(await js("document.querySelector('[aria-label=\"Project\"]').parentElement.value"), 'fp1', label + ' Open on Home selects project');
      assert.equal(await js("document.querySelector('[aria-label=\"Where it runs\"]').parentElement.value"), 'new_worktree', label + ' isolated worktree is the default');
      assert.ok(await js("document.querySelector('.forge-composer [aria-label=\"Start session\"]').disabled"), label + ' empty task disables start');
      assert.ok(await js("['Describe the task...', 'Plan, ask, build…'].includes(document.querySelector('#forge-message').placeholder) && !document.querySelector('.forge-composer [id^=chat-], .forge-composer select, .forge-picker-field, .forge-location-note')"), label + ' Forge owns its composer controls');
      assert.ok(await js("['Project', 'Where it runs', 'Mode', 'Agent'].every(label => document.querySelector('.forge-composer button[aria-label=\"' + label + '\"]').classList.contains('model-picker-btn'))"), label + ' shared picker pills');
      assert.ok(await js("document.querySelector('.forge-composer-hint').textContent === 'New worktree keeps your project folder untouched · Enter to start · Shift + Enter for a new line'"), label + ' location and keyboard hint');
      const branchStart = writes.length;
      await js("{ const message = document.querySelector('#forge-message'); message.value = 'Choose a branch'; message.dispatchEvent(new Event('input', { bubbles: true })); const event = new KeyboardEvent('keydown', { key: 'Enter', shiftKey: true, bubbles: true, cancelable: true }); window.__forgeShiftEnterAllowed = message.dispatchEvent(event); }");
      assert.ok(await js("window.__forgeShiftEnterAllowed"), label + ' Shift Enter allows a new line');
      assert.ok(!writes.slice(branchStart).some(w => w.path === '/api/forge/sessions'), label + ' Shift Enter does not start');
      await js("document.querySelector('.forge-composer [aria-label=\"Mode\"]').click()");
      assert.deepEqual(await js("[...document.querySelectorAll('.custom-select-menu button')].map(b => b.textContent)"), ['Build', 'Plan'], label + ' mode choices');
      await js("[...document.querySelectorAll('.custom-select-menu button')].find(b => b.textContent === 'Plan').click()");
      assert.equal(await js("document.querySelector('.forge-composer [aria-label=\"Mode\"]').parentElement.value"), 'plan', label + ' mode pill selects Plan');
      await js("document.querySelector('.forge-composer [aria-label=\"Mode\"]').click(); [...document.querySelectorAll('.custom-select-menu button')].find(b => b.textContent === 'Build').click()");
      await js("{ const agent = document.querySelector('.forge-composer [aria-label=\"Agent\"]').parentElement; agent.value = 'm3'; agent.dispatchEvent(new Event('change')); }");
      assert.ok(await js("document.querySelector('.forge-variant-pill').hidden && !document.querySelector('.forge-composer [aria-label=\"Model for new session\"]')"), label + ' agent without variants has one pill');
      await js("{ const agent = document.querySelector('.forge-composer [aria-label=\"Agent\"]').parentElement; agent.value = 'm1'; agent.dispatchEvent(new Event('change')); }");
      await js("document.querySelector('[aria-label=\"Agent\"]').click()");
      assert.ok(await js("document.querySelector('.custom-select-menu').textContent.includes('Claude') && document.querySelector('.custom-select-menu').textContent.includes('Codex')"), label + ' both coding agents are available');
      await js("document.dispatchEvent(new KeyboardEvent('keydown', {key:'Escape', bubbles:true}))");
      await js(`(() => { const picker = document.querySelector('[aria-label="Where it runs"]').parentElement; picker.value = 'existing_branch'; picker.dispatchEvent(new Event('change')); })()`);
      assert.ok(await js("document.querySelector('.forge-composer [aria-label=\"Start session\"]').disabled"), label + ' loading branches disables start');
      await waitFor("!!document.querySelector('[aria-label=\"Branch\"]')");
      assert.ok(await js("document.querySelector('[aria-label=\"Branch\"]').closest('.chat-input-left') && document.querySelector('.forge-composer-hint').textContent.includes('separate worktree')"), label + ' branch pill and location hint');
      await js("document.querySelector('[aria-label=\"Branch\"]').click()");
      assert.ok(await js("[...document.querySelectorAll('.custom-select-menu button')].some(b => b.textContent.includes('main') && b.disabled)"), label + ' checked-out branches are unavailable');
      await js("document.dispatchEvent(new KeyboardEvent('keydown', {key:'Escape', bubbles:true}))");
      assert.ok(reads.some(r => r.path === '/api/forge/projects/fp1/branches'), label + ' loads local branches');
      await js(`(() => { const picker = document.querySelector('[aria-label="Branch"]').parentElement; picker.value = 'feature/garden'; picker.dispatchEvent(new Event('change')); })()`);
      assert.ok(await js("!document.querySelector('.forge-composer [aria-label=\"Start session\"]').disabled"), label + ' branch selection enables start');
      await js(`(() => { const picker = document.querySelector('[aria-label="Where it runs"]').parentElement; picker.value = 'in_place'; picker.dispatchEvent(new Event('change')); })()`);
      assert.ok(await js("document.querySelector('.forge-composer-hint.forge-in-place-hint').textContent.includes('directly')"), label + ' in-place warning is visible');
      await js(`(() => { const picker = document.querySelector('[aria-label="Where it runs"]').parentElement; picker.value = 'new_worktree'; picker.dispatchEvent(new Event('change')); const agent = document.querySelector('[aria-label="Agent"]').parentElement; agent.value = 'm2'; agent.dispatchEvent(new Event('change')); const message = document.querySelector('#forge-message'); message.value = 'Build the Forge fixture'; message.dispatchEvent(new Event('input', { bubbles: true })); })()`);
      // The exact model for that agent, from the same catalog as Chat's picker.
      // customSelect keeps its options in memory, so check the value it accepted and its label.
      await waitFor("!!document.querySelector('[aria-label=\"Model for new session\"]')");
      await js("document.querySelector('[aria-label=\"Model for new session\"]').parentElement.value = 'workspace-fast'");
      assert.equal(await js("document.querySelector('[aria-label=\"Model for new session\"]').parentElement.value"), 'workspace-fast', label + ' exact model is selectable');
      assert.equal(await js("document.querySelector('[aria-label=\"Model for new session\"]').textContent.trim()"), 'Workspace Fast', label + ' exact model shows its name');
      assert.deepEqual(await overflow(), [], label + ' Forge composer overflow');
      await capture(label + '-forge-home-composer');
      // This index belongs to this viewport pass, even when both send the same task.
      const handoffStart = writes.length;
      await require('./forge-first-commit-checks.cjs')({ js, waitFor, capture, writes, demoState, label });
      await waitFor("document.getElementById('view-content').dataset.view === 'forgeShell' && !!document.querySelector('.forge-transcript-layout')");
      await waitFor("document.querySelector('.forge-work-label')?.textContent.includes('Working for')");
      assert.ok(await js("document.querySelector('[aria-label=\"Session mode\"]').disabled"), label + ' mode chip disabled while running');
      for (let i = 0; i < 80 && !writes.slice(handoffStart).some(w => w.path === '/api/chat/live' && JSON.parse(w.body).message === 'Build the Forge fixture'); i++) await delay(50);
      const handoffWrites = writes.slice(handoffStart);
      const createWrite = handoffWrites.find(w => w.path === '/api/forge/sessions' && w.method === 'POST');
      const streamWrite = handoffWrites.findLast(w => w.path === '/api/chat/live');
      assert.deepEqual(JSON.parse(createWrite.body), { project_id: 'fp1', task: 'Build the Forge fixture', model_endpoint_id: 'm2', model_override: 'workspace-fast', mode: 'build', isolation: 'new_worktree', branch: null }, label + ' creates the selected Forge session');
      assert.equal(JSON.parse(streamWrite.body).message, 'Build the Forge fixture', label + ' sends the first message');
      assert.ok(handoffWrites.indexOf(createWrite) < handoffWrites.indexOf(streamWrite), label + ' creates Forge before sending');
      assert.ok(!handoffWrites.some(w => w.path === '/api/sessions' || /\/(workspace|model)$/.test(w.path)), label + ' has no Phase 1 chat bridge');
      const forgeSessionId = JSON.parse(streamWrite.body).session_id;
      const forgeBase = '/api/forge/sessions/' + forgeSessionId;
      await waitFor(`document.querySelector('.side-chat-send')?.textContent === 'Send' && document.querySelector('[data-session-id="${forgeSessionId}"]')`);
      assert.equal(await js("document.documentElement.dataset.appMode"), 'forge', label + ' stays in Forge');
      assert.ok(await js("document.querySelector('.forge-session-header').textContent.includes('Kairos garden') && document.querySelector('.forge-session-header').textContent.includes('Codex') && document.querySelector('.forge-session-header').textContent.includes('workspace-fast')"), label + ' session header shows the agent and its exact model');
      assert.ok(await js("!document.querySelector('.forge-project-sidebar').hidden"), label + ' starting opens project sidebar');
      if (width <= 768) await js("document.querySelector('[aria-label=\"Close project sidebar\"]').click()");
      await capture(label + '-forge-shell');
      // App checks have their own write index for each viewport pass.
      const appWriteStart = writes.length;
      if (width > 768) {
        assert.equal(await js("Math.round(document.querySelector('.forge-project-sidebar').getBoundingClientRect().width)"), 228, 'sidebar default width');
        assert.equal(await js("document.querySelector('.forge-project-resizer').getAttribute('aria-valuemin')"), '208');
        assert.equal(await js("document.querySelector('.forge-project-resizer').getAttribute('aria-valuemax')"), '520');
        await js("document.querySelector('.forge-project-resizer').dispatchEvent(new KeyboardEvent('keydown', {key:'ArrowLeft', bubbles:true})); document.querySelector('.forge-project-resizer').dispatchEvent(new KeyboardEvent('keydown', {key:'ArrowLeft', bubbles:true}))");
        assert.equal(await js("Math.round(document.querySelector('.forge-project-sidebar').getBoundingClientRect().width)"), 208, 'sidebar minimum width');
        await js("document.querySelector('.forge-project-resizer').dispatchEvent(new KeyboardEvent('keydown', {key:'Home', bubbles:true}))");
      }
      await waitFor("document.querySelector('.forge-transcript-layout .chat-backdrop')?.dataset.scene === 'sky'");
      assert.equal(await js("getComputedStyle(document.querySelector('.forge-transcript-layout .chat-backdrop')).display !== 'none'"), true, label + ' Forge halftone on');
      await js("import('/static/js/appearance.js').then(m => m.updateAppearance({halftone:false}))");
      assert.equal(await js("getComputedStyle(document.querySelector('.forge-transcript-layout .chat-backdrop')).display"), 'none', 'Forge halftone off');
      await js("import('/static/js/appearance.js').then(m => m.updateAppearance({halftone:true}))");
      await js("document.querySelector('.forge-run-app').click()");
      await waitFor("!!document.querySelector('.forge-app-command-input')");
      // A different command per pass must ask again for this project.
      await js(`{ const input=document.querySelector('.forge-app-command-input'); input.value='npm run dev -- --host 127.0.0.1 --port {port} --pass=${label}'; input.dispatchEvent(new Event('input')); [...document.querySelectorAll('.modal-panel button')].find(b => b.textContent === 'Save and run').click(); }`);
      await waitFor("!!document.querySelector('.forge-app-approval')");
      assert.ok(!demoState.forgeApps[forgeSessionId]?.running, label + ' Run app waits for approval');
      assert.ok(await js("document.querySelector('.forge-app-approval pre').textContent.includes('5173') && document.querySelector('.forge-app-approval pre').textContent.includes('Folder:')"), label + ' exact command and folder');
      await js("[...document.querySelectorAll('.forge-app-approval button')].find(b => b.textContent === 'Approve command').click()");
      await waitFor("!!document.querySelector('.forge-app-preview-surface iframe')");
      if (width > 768) assert.ok(await js("document.querySelector('.forge-shell').dataset.split === 'true' && !!document.querySelector('[aria-label=\"Left pane\"] .forge-transcript-layout')"), 'preview opens beside session');
      assert.ok(writes.slice(appWriteStart).some(w => w.path === forgeBase + '/app/start'), label + ' own app start');
      assert.ok(await js("document.querySelector('.forge-preview-fallback').textContent.includes('iframe')"), label + ' labelled fallback');
      try { await waitFor("!!document.querySelector('.forge-running-strip button') && !document.querySelector('.forge-running-strip').hidden && !!document.querySelector('[data-forge-project=fp1] .forge-app-dot')"); }
      catch (error) { console.log('DIAG', JSON.stringify(await js("(async () => ({ strip: document.querySelector('.forge-running-strip')?.outerHTML, dots: document.querySelectorAll('.forge-app-dot').length, rail: !!document.querySelector('[data-forge-project=fp1]'), running: await fetch('/api/forge/apps/running').then(r => r.json()) }))()")), JSON.stringify(reads.slice(-40).map(r => r.path || r))); throw error; }
      for (const preset of ['tablet', 'phone', 'desktop']) {
        await js(`document.querySelector('[data-preview-width=${preset}]').click()`);
        assert.equal(await js(`document.querySelector('[data-preview-width=${preset}]').getAttribute('aria-pressed')`), 'true');
      }
      await js("document.querySelector('.forge-preview-logs').open=true");
      await waitFor("document.querySelector('.forge-app-logs').textContent.includes('Ready')");
      if (width <= 768) await js("document.querySelector('[data-preview-width=phone]').click()");
      await capture(label + '-forge-preview');
      const restartStart = writes.length;
      await js("[...document.querySelectorAll('.forge-preview-log-controls button')].find(b => b.textContent === 'Restart').click()");
      await waitFor("!document.querySelector('.forge-preview-log-controls button').disabled");
      assert.ok(writes.slice(restartStart).some(w => w.path === forgeBase + '/app/restart'), label + ' logs restart');
      assert.ok(!await js("!!document.querySelector('.forge-app-approval')"), 'same command already approved');
      await navigate('forgeHome');
      await waitFor(`!!document.querySelector('.forge-running-service[data-app-session="${forgeSessionId}"]')`);
      assert.ok(await js("document.querySelector('.forge-running-service').textContent.includes(':5173')"), label + ' Running services port');
      await js(`document.querySelector('.forge-running-service[data-app-session="${forgeSessionId}"]').click()`);
      await waitFor("!!document.querySelector('.forge-preview-log-controls')");
      await js("document.querySelector('.forge-preview-logs').open=true; [...document.querySelectorAll('.forge-preview-log-controls button')].find(b => b.textContent === 'Stop').click()");
      await waitFor("document.querySelector('.forge-preview-status').textContent.includes('stopped')");
      assert.ok(writes.slice(appWriteStart).some(w => w.path === forgeBase + '/app/stop'), label + ' logs stop');
      await js("document.querySelector('.forge-surface-tab-group[data-surface-type=app-preview] .forge-tab-close').click(); document.querySelector('.forge-surface-tab-group[data-surface-type=session] .forge-surface-tab').click()");
      await waitFor("!!document.querySelector('.forge-pane .forge-transcript-layout')");

      await waitFor("document.querySelector('.forge-work-label')?.textContent.includes('Worked for') && !!document.querySelector('.forge-turn-review:not([hidden])')");
      assert.ok(await js("!document.querySelector('.forge-work').open"), label + ' completed work folds closed');
      assert.ok(await js("!document.querySelector('.forge-transcript .msg, .forge-transcript .msg-body')"), label + ' transcript has no chat bubbles');
      assert.ok(await js("document.querySelector('.forge-composer-context').textContent.includes('~/Documents')"), label + ' abbreviated worktree and branch');
      await capture(label + '-forge-transcript');
      await js("document.querySelector('.forge-work').open = true");
      await waitFor("document.querySelector('.forge-command-output')?.textContent.includes('Syntax check passed') && !!document.querySelector('.forge-inline-diff')");
      assert.ok(await js("document.querySelectorAll('.forge-inline-diff .forge-diff-line').length <= 6"), label + ' inline diff has at most six numbered lines');
      if (width > 768) await capture(label + '-forge-transcript-expanded');
      await js("document.querySelector('.forge-inline-diff').click()");
      await waitFor("!!document.querySelector('.forge-pane .forge-diff-viewer')");
      await js("document.querySelector('.forge-surface-tab-group[data-surface-type=diff] .forge-tab-close').click()");
      await waitFor("!!document.querySelector('.forge-pane .forge-transcript-layout')");
      const undoStart = writes.length;
      await js("document.querySelector('.forge-turn-review button[data-undo]').click()");
      await waitFor("!!document.querySelector('.confirm-panel')");
      assert.ok(!writes.slice(undoStart).some(w => w.path.endsWith('/undo')), label + ' Undo waits for confirmation');
      await js("[...document.querySelectorAll('.confirm-panel button')].find(b => b.textContent === 'Cancel').click()");
      assert.ok(!writes.slice(undoStart).some(w => w.path.endsWith('/undo')), label + ' cancelled Undo keeps files');
      const checkpointId = await js("document.querySelector('.forge-turn-review button[data-undo]').dataset.undo");
      await js("document.querySelector('.forge-turn-review button[data-undo]').click()");
      await waitFor("!!document.querySelector('.confirm-panel')");
      await js("[...document.querySelectorAll('.confirm-panel button')].find(b => b.textContent === 'Undo turn').click()");
      await waitFor("!document.querySelector('.confirm-panel') && !document.querySelector('.forge-turn-review:not([hidden])')");
      assert.deepEqual(JSON.parse(writes.slice(undoStart).find(w => w.path === forgeBase + '/checkpoints/' + checkpointId + '/undo').body), { confirmed: true }, label + ' Undo calls this turn checkpoint');
      // Restore changes for this viewport pass's Unit C review checks.
      const resendStart = writes.length;
      await js("{const input=document.querySelector('.forge-transcript-input'); input.value='Restore composer changes'; input.dispatchEvent(new Event('input')); document.querySelector('.forge-send').click();}");
      await waitFor("document.querySelector('.forge-send')?.textContent === 'Stop'");
      await waitFor("document.querySelector('.forge-send')?.textContent === 'Send' && !!document.querySelector('.forge-turn-review:not([hidden])')");
      assert.ok(writes.slice(resendStart).some(w => w.path === '/api/chat/live' && JSON.parse(w.body).session_id === forgeSessionId), label + ' resend shares chatStream');
      for (const mode of ['plan', 'build']) {
        const modeStart = writes.length;
        await js(`(() => { const picker = document.querySelector('[aria-label="Session mode"]').parentElement; picker.value = ${JSON.stringify(mode)}; picker.dispatchEvent(new Event('change')); })()`);
        await waitFor(`document.querySelector('.forge-plan-note').textContent.includes(${JSON.stringify(mode === 'plan' ? 'agent read only' : 'make changes')})`);
        assert.equal(JSON.parse(writes.slice(modeStart).find(w => w.path === forgeBase + '/mode').body).mode, mode, label + ' mode route');
      }
      await js("document.querySelector('[data-forge-project=fp1]').click()");
      await waitFor("!document.querySelector('.forge-project-sidebar').hidden && document.querySelectorAll('.forge-session-card').length >= 2");
      assert.ok(await js("document.querySelector('.forge-project-heading strong').textContent === 'Kairos garden'"), label + ' project opens its sidebar');
      if (width <= 768) {
        assert.ok(await js("(() => { const r=document.querySelector('.forge-project-sidebar').getBoundingClientRect(); return r.left === 0 && r.top === 0 && r.width === innerWidth && r.height === innerHeight; })()"), label + ' sheet fills the phone');
        assert.ok(await js("document.querySelector('.forge-workspace').inert"), label + ' sheet traps interaction');
        await capture(label + '-forge-shell-sheet');
      }
      await js(`document.querySelector('.forge-session-card[data-session-id="${forgeSessionId}"]').click()`);
      await waitFor("!!document.querySelector('.forge-pane .forge-transcript-layout')");
      assert.ok(await js("!!document.querySelector('.forge-surface-tab-group[data-surface-type=session]')"), label + ' card opens a session tab');
      // End-session retains Phase 2's separate dirty-worktree confirmation.
      if (width <= 768) await waitFor("document.querySelector('.forge-project-sidebar').hidden");
      const endStart = writes.length;
      await js("[...document.querySelectorAll('.forge-session-header button')].find(b => b.textContent === 'End session').click()");
      await waitFor("!!document.querySelector('.modal-panel .forge-warning')");
      await js("[...document.querySelectorAll('.modal-panel button')].find(b => b.textContent === 'Discard').click()");
      await waitFor("!!document.querySelector('.confirm-panel')");
      assert.ok(!writes.slice(endStart).some(w => w.method === 'DELETE'), label + ' dirty removal asks');
      await js("[...document.querySelectorAll('.confirm-panel button')].find(b => b.textContent === 'Cancel').click(); document.querySelector('.modal-panel [aria-label=Close]').click()");
      await js("document.querySelector('[aria-label=\"Open project sidebar\"]').click(); document.querySelector('[data-sidebar-tab=explorer]').click()");
      await waitFor("!!document.querySelector('.forge-tree-directory')");
      await js("document.querySelector('.forge-tree-directory').open = true");
      await waitFor("!!document.querySelector('[data-file-path=\"src/garden.js\"]')");
      await js("document.querySelector('[data-file-path=\"src/garden.js\"]').click()");
      await waitFor("!!document.querySelector('.forge-pane .cm-editor')");
      assert.ok(await js("document.querySelector('.forge-surface-tab-group[data-surface-type=file]').classList.contains('preview')"), label + ' Explorer opens an italic preview');
      // CodeMirror's first gutter element is a hidden width spacer holding the widest number.
      assert.ok(await js("[...document.querySelectorAll('.cm-lineNumbers .cm-gutterElement')].find(e => e.style.visibility !== 'hidden')?.textContent === '1' && !!document.querySelector('.cm-content[contenteditable=true]')"), label + ' numbered editable file');
      await js("document.querySelector('[data-file-path=\"src/garden.js\"]').dispatchEvent(new MouseEvent('dblclick', {bubbles:true}))");
      assert.ok(await js("!document.querySelector('.forge-surface-tab-group[data-surface-type=file]').classList.contains('preview')"), label + ' double-click pins the preview');
      if (width > 768) await capture(label + '-forge-shell-explorer');
      if (width <= 768) await js("document.querySelector('[aria-label=\"Open project sidebar\"]').click()");
      await js("document.querySelector('[data-sidebar-tab=changes]').click()");
      await waitFor("!!document.querySelector('.forge-change-open')");
      await js("document.querySelector('.forge-change-open').click()");
      await waitFor("!!document.querySelector('.forge-pane .forge-diff-line.diff-add') && !!document.querySelector('.forge-pane .forge-diff-line.diff-remove')");
      assert.ok(await js("document.querySelector('.diff-add .forge-diff-number:nth-child(2)').textContent === '1'"), label + ' unified diff line numbers');
      if (width > 768) await capture(label + '-forge-shell-changes');
      await require('./forge-hunk-revert-checks.cjs')({ js, waitFor, capture, writes, reads, demoState, label, forgeSessionId });
      if (width <= 768) await js("document.querySelector('[aria-label=\"Open project sidebar\"]').click()");
      const revertStart = writes.length;
      await js("document.querySelector('.forge-revert').click()");
      await waitFor("!!document.querySelector('.confirm-panel')");
      assert.ok(!writes.slice(revertStart).some(w => w.path.endsWith('/revert-file')), label + ' Revert waits for confirmation');
      await js("[...document.querySelectorAll('.confirm-panel button')].find(b => b.textContent === 'Cancel').click()");
      await waitFor("!document.querySelector('.confirm-panel') && !document.querySelector('.forge-revert').disabled");
      assert.ok(!writes.slice(revertStart).some(w => w.path.endsWith('/revert-file')), label + ' Cancel keeps changes');
      await js("document.querySelector('.forge-revert').click()");
      await waitFor("!!document.querySelector('.confirm-panel')");
      await js("[...document.querySelectorAll('.confirm-panel button')].find(b => b.textContent === 'Revert file').click()");
      await waitFor("!document.querySelector('.forge-change-open')");
      assert.deepEqual(JSON.parse(writes.slice(revertStart).find(w => w.path === forgeBase + '/revert-file').body), { path: 'src/garden.js', confirmed: true }, label + ' confirmed file route');
      await js("document.querySelector('[data-sidebar-tab=sessions]').click(); document.querySelector('[data-sidebar-tab=explorer]').click()");
      assert.equal(await js("localStorage.getItem('kairos:forge-panel:fp1')"), '"explorer"', label + ' panel preference remembered');
      if (width > 768) {
        // Native pointer input exercises pointer capture, width clamping and persistence.
        const dragHandle = async (selector, dx) => {
          const point = await js(`(() => { const r=document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return {x:r.left+r.width/2, y:r.top+100}; })()`);
          await win.webContents.debugger.sendCommand('Input.dispatchMouseEvent', {type:'mousePressed', x:point.x, y:point.y, button:'left', clickCount:1});
          await win.webContents.debugger.sendCommand('Input.dispatchMouseEvent', {type:'mouseMoved', x:point.x+dx, y:point.y, button:'left', buttons:1});
          await delay(50);
          await win.webContents.debugger.sendCommand('Input.dispatchMouseEvent', {type:'mouseReleased', x:point.x+dx, y:point.y, button:'left', clickCount:1});
        };
        await dragHandle('.forge-project-resizer', 100);
        assert.equal(await js("Math.round(document.querySelector('.forge-project-sidebar').getBoundingClientRect().width)"), 328, 'sidebar resizes');
        assert.equal(await js("JSON.parse(localStorage.getItem('kairos:forge-sidebar-width'))"), 328, 'sidebar width saved');
        await js("document.querySelector('.forge-project-resizer').dispatchEvent(new MouseEvent('dblclick', {bubbles:true}))");
        assert.equal(await js("Math.round(document.querySelector('.forge-project-sidebar').getBoundingClientRect().width)"), 228, 'sidebar double-click resets');
        await js("document.querySelector('.forge-surface-tab-group[data-surface-type=file] .forge-surface-tab').click(); document.dispatchEvent(new KeyboardEvent('keydown', {key:'d', ctrlKey:true, bubbles:true, cancelable:true}))");
        await waitFor("document.querySelector('.forge-shell').dataset.split === 'true'");
        assert.ok(await js("!!document.querySelector('[aria-label=\"Left pane\"] .forge-transcript-layout') && !!document.querySelector('[aria-label=\"Right pane\"] .cm-editor')"), 'split shows file beside session');
        const beforeSplit = await js("document.querySelector('[aria-label=\"Left pane\"]').clientWidth");
        await dragHandle('.forge-pane-divider', 40);
        assert.ok(await js("document.querySelector('[aria-label=\"Left pane\"]').clientWidth") > beforeSplit, 'split divider resizes');
        await capture(label + '-forge-shell-split');
        await js("{const t=document.querySelector('.forge-surface-tab-group[data-surface-type=diff]'); const dt=new DataTransfer(); t.dispatchEvent(new DragEvent('dragstart', {bubbles:true, dataTransfer:dt})); document.dispatchEvent(new KeyboardEvent('keydown', {key:'Escape', bubbles:true})); document.querySelector('.forge-workspace').dispatchEvent(new DragEvent('drop', {bubbles:true, clientX:innerWidth-2, dataTransfer:dt}));}");
        assert.ok(await js("!!document.querySelector('[aria-label=\"Right pane\"] .cm-editor') && !document.querySelector('[aria-label=\"Right pane\"] .forge-diff-viewer')"), 'Escape cancels tab drag');
        await js("{const t=document.querySelector('.forge-surface-tab-group[data-surface-type=diff]'); const dt=new DataTransfer(), w=document.querySelector('.forge-workspace'); t.dispatchEvent(new DragEvent('dragstart', {bubbles:true, dataTransfer:dt})); w.dispatchEvent(new DragEvent('dragover', {bubbles:true, cancelable:true, clientX:innerWidth-2, dataTransfer:dt})); w.dispatchEvent(new DragEvent('drop', {bubbles:true, clientX:innerWidth-2, dataTransfer:dt}));}");
        assert.ok(await js("!!document.querySelector('[aria-label=\"Right pane\"] .forge-diff-viewer')"), 'right-edge tab drop');
      } else {
        await js("document.querySelector('[aria-label=\"Close project sidebar\"]').click(); document.dispatchEvent(new KeyboardEvent('keydown', {key:'d', ctrlKey:true, bubbles:true, cancelable:true}))");
        assert.equal(await js("document.querySelector('.forge-shell').dataset.split"), 'false', 'phone never splits');
      }
      await js("document.querySelector('.forge-surface-tab-group[data-surface-type=diff]').dispatchEvent(new MouseEvent('auxclick', {button:1, bubbles:true, cancelable:true}))");
      assert.ok(await js("!document.querySelector('.forge-surface-tab-group[data-surface-type=diff]')"), label + ' middle-click closes');
      assert.deepEqual(await overflow(), [], label + ' shell overflow');
      await require('./forge3-checks.cjs')({ js, waitFor, capture, writes, demoState, label, forgeSessionId, width });
      // A project with no session uses the registered folder's read-only Explorer.
      await js("document.querySelector('[data-forge-project=fp2]').click()");
      await waitFor("document.querySelector('.forge-project-heading strong').textContent === 'Field notes'");
      await js("document.querySelector('[data-sidebar-tab=explorer]').click()");
      await waitFor("!!document.querySelector('[data-file-path=\"README.md\"]')");
      await js("document.querySelector('[data-file-path=\"README.md\"]').click()");
      await waitFor("document.querySelector('.forge-pane .forge-file-viewer')?.textContent.includes('Read only')");
      assert.ok(reads.some(r => r.path === '/api/forge/projects/fp2/files'), label + ' project-folder fallback');
      // Chats opens the shell and selects the correct project.
      await navigate('chat');
      await waitFor(`!!document.querySelector('.session-item[data-session-id="${forgeSessionId}"] :is(.forge-chat-tag, .rd-conversation-tag)')`);
      await js(`document.querySelector('.session-item[data-session-id="${forgeSessionId}"]').click()`);
      await waitFor("document.getElementById('view-content').dataset.view === 'forgeShell' && !!document.querySelector('.forge-transcript-layout')");
      assert.equal(await js("document.querySelector('.forge-project-heading strong').textContent"), 'Kairos garden', label + ' Chats selects the project');
      await js("document.querySelector('[aria-label=\"New session\"]').click()");
      await waitFor("!!document.querySelector('[aria-label=\"Project\"]') && document.activeElement.id === 'forge-message'");
      assert.equal(await js("document.querySelector('[aria-label=\"Project\"]').parentElement.value"), 'fp1', label + ' sidebar plus preselects the composer');
      // Keep this pass's response live so Working now and busy shimmer can be exercised.
      const workingStart = writes.length;
      demoState.forgeHeldSession = forgeSessionId; demoState.forgeRelease = false;
      await js(`import('/static/js/chatStream.js').then(stream => stream.startTurn(${JSON.stringify(forgeSessionId)}, 'Shell entry check', 'Working now shell check ${label}', []))`);
      await waitFor(`!!document.querySelector('.forge-home .forge-session-row[data-session-id="${forgeSessionId}"]') && !!document.querySelector('[data-forge-project=fp1].busy')`);
      await js(`document.querySelector('.forge-home .forge-session-row[data-session-id="${forgeSessionId}"]').click()`);
      await waitFor("document.getElementById('view-content').dataset.view === 'forgeShell' && !!document.querySelector('.forge-transcript-layout') && !document.querySelector('.forge-project-sidebar').hidden");
      assert.ok(writes.slice(workingStart).some(w => w.path === '/api/chat/live' && JSON.parse(w.body).session_id === forgeSessionId), label + ' Working now uses this pass session');
      await js("document.querySelector('[data-sidebar-tab=changes]').click()");
      await waitFor("!!document.querySelector('.forge-change-open')");
      await js("document.querySelector('.forge-change-open').click()");
      await waitFor("document.querySelectorAll('.forge-pane .forge-revert-hunk').length === 2");
      assert.ok(await js("[...document.querySelectorAll('.forge-revert-hunk, .forge-revert')].every(b => b.disabled)"), label + ' running agent disables file and hunk revert');
      demoState.forgeRelease = true;
      await waitFor("document.querySelector('.side-chat-send')?.textContent === 'Send'");
      await waitFor("[...document.querySelectorAll('.forge-pane .forge-revert-hunk')].every(b => !b.disabled)");
      delete demoState.forgeHeldSession; delete demoState.forgeRelease;
      await navigate('home');
      if (label === 'desktop') {
        await js("document.querySelector('#sidebar-toggle').click()"); await delay(350);
        // The collapsed logo is its mark alone (2026-11-17); its menu still switches apps, and Bots is its pinned tile.
        // The row opens the Bots list over the page it is on; the list's Home row opens Bots home (David, 2026-12-18).
        await js(shell.enterBots);
        await waitFor("!!document.querySelector('#rd-bots-popout.is-on .bl-home')");
        assert.equal(await js("document.getElementById('view-content').dataset.view"), 'home', 'the Bots row opens its list and stays on the page');
        await js("document.querySelector('#rd-bots-popout .bl-home').click()");
        await waitFor("document.documentElement.dataset.appMode === 'bots' && document.getElementById('view-content').dataset.view === 'botsHome' && !!document.querySelector('.bb-page .bb-tile')");
        assert.equal(await js("document.querySelector('#app-switcher .rd-brand-name').textContent"), 'KAIROS', 'in Bots the collapsed logo still shows KAIROS');
        await js(shell.pickApp('forge'));
        await waitFor("!!document.querySelector('.forge-home') && document.querySelectorAll('#nav [data-tab]').length === 1");
        assert.equal(await js("document.querySelector('#app-switcher .rd-brand-name').textContent"), 'FORGE', 'in Forge the logo shows FORGE');
        assert.ok(await js("getComputedStyle(document.querySelector('#app-switcher .rd-brand-txt')).display === 'none' && document.querySelector('#app-switcher .rd-brand-mk').getBoundingClientRect().width >= 44"), 'The collapsed logo is the app mark alone');
        await capture('desktop-forge-switch-collapsed');
        await js(shell.pickApp('kairos')); await waitFor("!!document.querySelector('.nc-cards') && !document.querySelector('.nc-cards .skeleton')");
        await js("document.querySelector('#sidebar-toggle').click()"); await delay(350);
      } else {
        // Saved desktop collapse does not affect the phone sidebar's modes.
        await js("document.documentElement.classList.add('sidebar-collapsed'); document.querySelector('.ms-menu-btn').click()"); await delay(450);
        assert.equal(await js("[...document.querySelectorAll('.ms-drawer-row:not([hidden]):not([data-drawer=kip]) .ms-drawer-label')].map(n => n.textContent).join(',')"), 'Home,Chats,Forge,Bots,More');
        await capture('mobile-forge-switch-collapsed');
        await js("document.querySelector('.ms-drawer-row[data-drawer=forge]').click()"); await waitFor("!!document.querySelector('.forge-home') && !document.documentElement.classList.contains('ms-drawer-open')");
        await js("document.querySelector('.ms-drawer-row[data-drawer=home]').click()");
        await waitFor("!!document.querySelector('.nc-cards') && !document.querySelector('.nc-cards .skeleton')");
        await js("document.documentElement.classList.remove('sidebar-collapsed')");
      }
      demoState.isAdmin = false;
      await js("localStorage.setItem('kairos:app-mode', 'forge')"); await win.loadURL(base);
      await waitFor("!!document.querySelector('.nc-cards') && !document.querySelector('.nc-cards .skeleton')");
      assert.ok(await js("!document.documentElement.dataset.appModes.split(' ').includes('forge') && !document.querySelector('#rd-all-tabs [data-tab=app-forge], #nav [data-tab=forgeHome], #nav [data-tab=forgeProjects], #nav [data-tab=forgeSessions]')"), label + ' non-admin sees no Forge switch');
      await navigate('forgeHome');
      assert.equal(await js("document.getElementById('view-content').dataset.view"), 'home', label + ' non-admin cannot route to Forge');
      demoState.isAdmin = true; delete demoState.sessionFields;
      await win.loadURL(base); await waitFor("!!document.querySelector('.nc-cards') && !document.querySelector('.nc-cards .skeleton') && !!document.querySelector('#app-switcher')");
    }
    writes.splice(forgeWrites);
    win.setContentSize(1440, 900); await delay(350);
    // Sub-pixel layout (zoom, scrollbars) can land a hair off the nominal width, so compare within a pixel.
    const nearWidth = (actual, nominal, message) => assert.ok(Math.abs(actual - nominal) <= 1, `${message || 'Sidebar width'}: expected ${nominal}, got ${actual}`);
    const railWidth = () => js("Math.round(document.querySelector('#sidebar').getBoundingClientRect().width)");
    // Desktop redesign round 2 (the mock's Collapsed sidebar board): 232px expanded, a 64px icon rail collapsed, in a glass panel 12px in.
    nearWidth(await railWidth(), 232);
    const transitionProperties = await js(`(async () => {
      const rail = document.querySelector('#sidebar');
      document.querySelector('#sidebar-toggle').click();
      getComputedStyle(rail).width;
      const transitions = document.getAnimations().filter(a => a instanceof CSSTransition && (a.effect.target === rail || a.effect.target.contains?.(rail)));
      const properties = transitions.map(a => a.transitionProperty);
      await Promise.all(transitions.map(a => a.finished.catch(() => {})));
      return properties;
    })()`);
    assert.ok(transitionProperties.includes('width'), `Sidebar animates between widths: ${transitionProperties.join(',')}`);
    await waitFor("Math.abs(document.querySelector('#sidebar').getBoundingClientRect().width - 64) <= 1");
    nearWidth(await railWidth(), 64);
    assert.ok(await js("(() => { const side = document.querySelector('#sidebar').getBoundingClientRect(); return [...document.querySelectorAll('#sidebar .nav-item svg')].every(e=>{const r=e.getBoundingClientRect();return r.left>=side.left&&r.right<=side.right}); })()"), 'Icons fit the slim rail');
    const slimLabels = await js("[...document.querySelectorAll('#sidebar .nav-item > span:not(.nav-badge):not(.rd-kip-face), #sidebar .sidebar-user-name')].filter(e=>{const r=e.getBoundingClientRect(),s=getComputedStyle(e);return !((r.width===0||s.opacity==='0'||s.display==='none')&&r.right<=document.querySelector('#sidebar').getBoundingClientRect().right)}).map(e => e.parentElement.className + ' > ' + e.className + ' ' + e.textContent.trim().slice(0, 30) + ' w=' + e.getBoundingClientRect().width + ' op=' + getComputedStyle(e).opacity)");
    assert.deepEqual(slimLabels, [], 'Labels are hidden in the slim rail');
    // Kip's row leads with his face (an icon, not a label): it stays and fits the slim rail.
    assert.ok(await js("(() => { const side = document.querySelector('#sidebar').getBoundingClientRect(), face = document.querySelector('#sidebar .rd-kip-face'); if (!face) return true; const r = face.getBoundingClientRect(); return r.left >= side.left && r.right <= side.right; })()"), 'Kip face fits the slim rail');
    assert.equal(await js("document.querySelector('#sidebar-toggle').getAttribute('aria-expanded')"), "false");
    assert.equal(await js("localStorage.getItem('jarvis:sidebar-collapsed')"), "true");
    assert.ok(await js("[...document.querySelectorAll('#nav .nav-item')].every(b => b.getAttribute('aria-label') && b.querySelector('svg'))"), "Every icon-only tab has an accessible name and an icon");
    // All tabs keeps its labels while the sidebar is a rail (David, 2026-10-28).
    await js("document.querySelector('#rd-all-tabs-btn').click()");
    await waitFor("!document.querySelector('#rd-all-tabs').hidden");
    // Measure once the panel's grow and the tiles' arrival have settled (both start scaled down).
    await waitFor("document.querySelector('#rd-all-tabs').classList.contains('is-on') && document.getAnimations().every(a => a.playState !== 'running' || a.effect?.getComputedTiming().iterations === Infinity)");  // the live app marks loop forever; everything else has to finish
    assert.ok(await js("[...document.querySelectorAll('#rd-all-tabs .nav-item > span:not(.nav-badge)')].every(n => n.getBoundingClientRect().width > 20 && getComputedStyle(n).opacity === '1' && n.textContent.trim())"), 'All tabs shows every label in the collapsed sidebar');
    await capture("desktop-sidebar-collapsed-all-tabs");
    await js("document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))");
    await waitFor("document.querySelector('#rd-all-tabs').hidden");
    await capture("desktop-sidebar-collapsed");
    await win.loadURL(base);
    await waitFor("!!document.querySelector('.nc-cards') && !document.querySelector('.nc-cards .skeleton')");
    await delay(350);
    nearWidth(await railWidth(), 64, "Collapsed state survives reload");
    for (const tab of ["chat", "notes", "library", "calendar", "tasks", "email", "tool-store", "cookbook", "school"]) {
      await navigate(tab);
      assert.deepEqual(await overflow(), [], "collapsed " + tab);
      if (tab === 'chat') await capture('desktop-chat-minimal');
    }
    // Chats is reached from All tabs and the history popout on desktop; the rail's pins carry tooltips.
    await js("document.querySelector('#sidebar .nav-item[data-tab=notes]').focus()");
    assert.equal(await js("document.querySelector('.sidebar-tooltip').textContent"), "Notes");
    assert.ok(await js("document.querySelector('.sidebar-tooltip').classList.contains('show')"));
    win.setContentSize(390, 844);
    await delay(100);
    await waitFor("!document.querySelector('.ms-menu-btn').hidden && !document.querySelector('.ms-drawer-row[data-drawer=kip]')?.hidden");
    assert.deepEqual(await js("[...document.querySelectorAll('.ms-drawer-row:not([hidden])')].map(n => n.dataset.drawer)"), ['home', 'chats', 'kip', 'forge', 'bots', 'more'], "The phone's sliding sidebar replaces the desktop sidebar (Agents became the Bots mode)");
    await js("document.querySelector('.ms-drawer-row[data-drawer=more]').click()");
    await delay(300);
    assert.equal(await railWidth(), 0, "Phone keeps old sidebar hidden despite desktop preference");
    assert.ok(await js("!!document.querySelector('.ms-tab-sheet[open] .ms-tab-tile[data-tab=notes]') && !document.querySelector('.ms-tab-sheet[open] .ms-tab-tile[data-tab=home]')"), "More lists the tabs the sidebar does not");
    await capture("mobile-sidebar");
    await js("document.querySelector('.ms-tab-sheet').close(); document.querySelector('.ms-drawer-row[data-drawer=home]').click()");
    win.setContentSize(1440, 900);
    await delay(100);
    await js("document.querySelector('#sidebar-toggle').focus()");
    assert.equal(await js("document.activeElement.id"), "sidebar-toggle");
    await win.webContents.debugger.sendCommand("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, text: "\r" });
    await win.webContents.debugger.sendCommand("Input.dispatchKeyEvent", { type: "keyUp", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
    // Wait for the 260 ms width transition to settle rather than a fixed delay.
    await waitFor("Math.abs(document.querySelector('#sidebar').getBoundingClientRect().width - 232) <= 1");
    nearWidth(await railWidth(), 232, "Keyboard expands sidebar");
    await js("document.activeElement.blur()");
    // Page widths on a wide desktop.
    const previousSize = win.getContentSize();
    try {
      // Desktop Library fills the padded content area (David, 2026-10-25).
      for (const width of [1440, 1920]) {
        win.setContentSize(width, 1080);
        await delay(100);
        for (const section of ["documents", "vault", "google"]) {
          await navigate("library", { section });
          await waitFor("!!document.querySelector('#view-content .library-view, #view-content .library-vault-page')");
          await js("Promise.all(document.querySelector('#view-content .library-view, #view-content .library-vault-page').getAnimations().map(a => a.finished))");
          assert.ok(await js(`(() => {
            const host=document.getElementById('view-content'), h=host.getBoundingClientRect(), s=getComputedStyle(host);
            const page=host.querySelector('.library-view, .library-vault-page'), r=page.getBoundingClientRect();
            const left=h.left+host.clientLeft+parseFloat(s.paddingLeft);
            const right=h.left+host.clientLeft+host.clientWidth-parseFloat(s.paddingRight);
            return Math.abs(r.left-left)<=1 && Math.abs(r.right-right)<=1 &&
              page.scrollWidth<=page.clientWidth+1 && host.scrollWidth<=host.clientWidth+1 && document.documentElement.scrollWidth<=innerWidth+1;
          })()`), `Library ${section} fills the content area without overflow at ${width}px`);
        }
        for (const tab of ["tasks", "notes", "email", "cookbook", "tool-store"]) {
          await navigate(tab);
          await waitFor("!!document.querySelector('#view-content .view-constrained')");
          await js("Promise.all(document.querySelector('#view-content .view-constrained').getAnimations().map(a => a.finished))");
          assert.ok(await js(`(() => {
            const host=document.getElementById('view-content'), h=host.getBoundingClientRect(), s=getComputedStyle(host);
            const page=host.querySelector('.view-constrained'), r=page.getBoundingClientRect();
            const left=h.left+host.clientLeft+parseFloat(s.paddingLeft);
            const right=h.left+host.clientLeft+host.clientWidth-parseFloat(s.paddingRight);
            return Math.abs(r.left-left)<=1 && Math.abs(r.right-right)<=1 &&
              page.scrollWidth<=page.clientWidth+1 && host.scrollWidth<=host.clientWidth+1 && document.documentElement.scrollWidth<=innerWidth+1;
          })()`), `${tab} fills the content area without overflow at ${width}px`);
        }
      }
      await navigate("library", { section: "documents" });
      await waitFor("!!document.querySelector('.library-document-card')");
      await js("document.querySelector('.library-document-card').click()");
      await waitFor("!!document.querySelector('#view-content .library-editor')");
      await waitFor("document.querySelector('#view-content .library-editor').getAnimations().length === 0");
      assert.equal(await js("document.querySelector('#view-content .library-editor').getBoundingClientRect().width"), 1440, "Library document editor is 1440px wide");
      await navigate("library", { section: "documents" });
      // 2026-10-20: Agents is the messenger (David approved), which fills the
      // content area on a wide window instead of sitting in a 1200px column.
      // Agents became Bots: its home fills the content area beside the Bots sidebar instead of a 1200px column.
      {
      await navigate("agents");
      await waitFor("document.getElementById('view-content').dataset.view === 'botsHome' && !!document.querySelector('#view-content .bb-page .bb-head')");
      assert.ok(await js("(() => { const m=document.querySelector('#view-content .bb-page').getBoundingClientRect(), c=document.getElementById('view-content').getBoundingClientRect(); return m.width >= 1000 && m.width <= c.width; })()"), "Bots home fills the wide content area");
      assert.ok(await js("!document.querySelector('#view-content .view-constrained')"), "Bots home is not held in the 1200px column");
      await js("import('/static/js/botsPopout.js').then(m => { m.closeBotsPopout(); return true; })");   // the list stays over any tab while Keep open is on
      await navigate("home"); await waitFor("document.documentElement.dataset.appMode === 'kairos'");
      }
    } finally {
      win.setContentSize(...previousSize);
      await delay(100);
    }
    for (const [label, width, height] of [["desktop", 1440, 900], ["mobile", 390, 844]]) {
      demoState.stoppedOwners = [];
      demoState.takenOwners = [];
      win.setContentSize(width, height);
      await delay(100);
      for (const tab of ["home", "chat", "notes", "library", "calendar", "tasks", "email", "tool-store", "botsHome", "cookbook", "school"]) {
        await navigate(tab);
        if (tab === "chat") {
          // A new chat lands on the halftone figure (static/js/chatBackdrop.js). On a phone the plain
          // Chat route is the Chats page: its backdrop is a scene, drawn when its host is shown.
          await waitFor(width <= 768
            ? "['sky', 'figure'].includes(document.querySelector('.chat-layout > .chat-backdrop')?.dataset.scene)"
            : "document.querySelector('.chat-layout > .chat-backdrop')?.dataset.scene === 'figure' && document.querySelector('.chat-layout > .chat-backdrop').dataset.drawMs !== undefined");
          // The phone's Chats page draws its own backdrop and hides the conversation one.
          if (width > 768) assert.ok(await js("document.querySelector('.chat-layout > .chat-backdrop').clientWidth > 0"), label + " default Chat draws the halftone background");
          if (width > 768) {
            await waitFor("!!document.querySelector('.session-item[data-session-id=s1]')");
            await js("document.querySelector('.session-item[data-session-id=s1]').click()");
          } else {
            // On a phone the hidden sidebar list is not a control; open the conversation by its link, as the Chats page does.
            await navigate('chat', { sessionId: 's1' });
            await waitFor("!!document.querySelector('.ms-conversation .ms-composer')");
          }
          await waitFor("!!document.querySelector('#overflow-menu .chat-computer-toggle:not([hidden])')");
          const chatComputerStart = writes.length;
          // The thumbnail loads lazily: bring it on screen first (the strip can sit just below the fold).
          await waitFor("(() => { const t = document.querySelector('.chat-computer-history .computer-thumbnail'); t?.scrollIntoView({ block: 'center' }); return t?.naturalWidth > 0; })()").catch(async error => { throw new Error(label + ' ' + await js("(() => { const t = document.querySelector('.chat-computer-history .computer-thumbnail'); return JSON.stringify({ img: t && [t.src.slice(0, 80), t.complete, t.naturalWidth], mode: document.documentElement.dataset.appMode, view: document.getElementById('view-content').dataset.view, session: document.querySelector('#chat-messages')?.dataset.sessionId, rect: t && JSON.stringify(t.getBoundingClientRect()), vis: t && !!t.getClientRects().length, tabs: [...document.querySelectorAll('[role=tab]')].map(n => n.id + ':' + n.getAttribute('aria-selected')).join(), pager: [...document.querySelectorAll('.ms-pager > *, .ms-page')].map(n => n.className + ':' + n.hidden + ':' + Math.round(n.getBoundingClientRect().left)).join(), live: !!document.querySelector('.ms-live-chat'), conv: [...document.querySelectorAll('.ms-conversation')].map(n => n.className).join() }); })()") + ' ' + error.message); });
          await capture(label + '-chat-computer-history');
          await js("document.querySelector('.chat-computer-history .computer-shot summary').click()");
          assert.ok(await js("document.querySelector('.chat-computer-history .computer-shot').open"), label + ' screenshot expands');
          await capture(label + '-chat-computer-history-expanded');
          await js("document.querySelector('.chat-computer-history .computer-shot summary').click()");
          // Steps (cua upgrade 5.4): the run's kept actions, a panel on desktop and a sheet on phone.
          await js("document.querySelector('.chat-computer-history .run-steps-open').click()");
          await waitFor("document.querySelector('.computer-steps-dialog .computer-steps-image')?.naturalWidth > 0");
          assert.equal(await js("document.querySelector('.computer-steps-position').textContent"), 'Step 3 of 3', label + ' Steps opens on the last step');
          assert.equal(await js("[...document.querySelectorAll('.computer-steps-tabs .btn')].map(b => b.textContent).join(',')"), 'Before,After,Click');
          await js("[...document.querySelectorAll('.computer-steps-tabs .btn')].find(b => b.textContent === 'Click').click()");
          await waitFor("document.querySelector('.computer-steps-image')?.src.endsWith('/3/marker.jpg') && document.querySelector('.computer-steps-image').naturalWidth > 0");
          await waitFor("document.getAnimations().filter(a => a.playState === 'running' && a.effect?.target?.closest?.('.modal-backdrop')).length === 0");
          if (label === 'mobile') {
            assert.ok(await js("document.querySelector('.computer-steps-dialog').classList.contains('ms-sheet-surface')"), 'Steps is a sheet on phone');
            // The phone tab bar stays under the sheet: its footer is on top and fully on screen.
            assert.ok(await js("!!document.elementFromPoint(innerWidth / 2, innerHeight - 24)?.closest('.computer-steps-dialog, .modal-backdrop')"), 'Steps sheet covers the tab bar');
            assert.ok(await js("(() => { const r = document.querySelector('.computer-steps-footer').getBoundingClientRect(); return r.bottom <= innerHeight && document.elementFromPoint(r.left + r.width / 2, r.bottom - 6)?.closest('.computer-steps-footer'); })()"), 'Steps footer is reachable above the tab bar');
          }
          assert.deepEqual(await js("[...document.querySelectorAll('.computer-steps-dialog button, .computer-steps-dialog a.btn')].filter(n => n.getClientRects().length && !n.classList.contains('modal-close-btn') && !n.classList.contains('ms-sheet-grabber')).filter(n => n.getBoundingClientRect().height < 43.5).map(n => n.textContent + ':' + n.getBoundingClientRect().height)"), [], label + ' Steps controls are 44px');
          await capture(label + '-computer-steps');
          await js("[...document.querySelectorAll('.computer-steps-nav .btn')].find(b => b.textContent === 'Previous').click()");
          assert.equal(await js("document.querySelector('.computer-steps-notes').textContent"), "This step's screenshot was not kept: private field");
          assert.ok(await js("document.querySelector('.computer-steps-image').hidden"), label + ' a private step shows no image');
          await capture(label + '-computer-steps-private');
          assert.deepEqual(await overflow(), [], label + ' Steps fits');
          await js("[...document.querySelectorAll('.computer-steps-footer .btn')].find(b => b.textContent === 'Make a skill from this run').click()");
          await waitFor("!!document.querySelector('.recording-review') && !document.querySelector('.computer-steps-dialog')");
          await waitFor("document.querySelector('.recording-review textarea')?.value.includes('Learn more')");
          await js("[...document.querySelectorAll('.recording-review .btn')].find(b => b.textContent === 'Discard').click()");
          demoState.computerTurn = true; demoState.moreComputerActions = false;
          await js("import('/static/js/chatStream.js').then(stream => { stream.startTurn('s1', 'Computer demo', 'Open example.com', []); })");
          if (width <= 768) {
            await waitFor("document.querySelector('.computer-watch:not([hidden])')?.textContent === 'Computer is open - watch'");
            assert.ok(await js("!document.querySelector('.chat-computer-pane')"), 'Phone does not force the drawer open');
            await capture(label + '-chat-computer-watch');
            await js("document.querySelector('.computer-watch').click()");
          } else {
            await waitFor("!!document.querySelector('.chat-computer-pane')");
            await capture(label + '-chat-computer-auto');
            await js("document.querySelector('[aria-label=\"Close computer pane\"]').click()");
            demoState.moreComputerActions = true;
            await delay(300);
            assert.ok(await js("!document.querySelector('.chat-computer-pane')"), 'A dismissed pane does not reopen in the same turn');
          }
          await waitFor("!!document.querySelector('#overflow-menu .chat-computer-toggle:not([hidden])')");
          await js("document.body.click(); document.querySelector('#overflow-plus-btn').click()");
          await js("document.querySelector('#overflow-menu .chat-computer-toggle').click()");
          assert.ok(await js("document.querySelector('#overflow-menu').classList.contains('hidden')"), label + ' Computer closes the + menu');
          await waitFor("document.querySelector('.computer-frame')?.complete && document.querySelector('.computer-frame')?.naturalWidth > 0");
          await capture(label + '-chat-computer');
          await js("document.querySelector('.computer-actions button:nth-child(1)').click()");
          await waitFor("document.querySelector('.computer-state')?.textContent.includes('You have control')");
          await capture(label + '-chat-computer-takeover');
          await js("document.querySelector('.computer-record').click()");
          await waitFor("!!document.querySelector('.computer-panel.is-recording .computer-recording-indicator:not([hidden])')");
          assert.equal(await js("document.querySelector('.computer-recording-indicator').textContent"), 'Recording');
          await capture(label + '-computer-recording');
          await js("{ const f=document.querySelector('.computer-frame'), r=f.getBoundingClientRect(); f.dispatchEvent(new MouseEvent('click', { bubbles:true, clientX:r.left+r.width/2, clientY:r.top+r.height/2 })); }");
          await waitFor("document.querySelector('.computer-state')?.textContent.includes('model is waiting')");
          // The click's request is asynchronous; wait for it. Chromium truncates
          // mouse positions to whole CSS pixels, and one CSS pixel of this
          // ~516 px wide panel spans ~2.5 page pixels, so the centre is 640,400 ± 3.
          const centreClick = w => w.path === '/api/computer/chat%3As1/input' && JSON.parse(w.body).kind === 'click';
          for (let i = 0; i < 40 && !writes.some(centreClick); i++) await delay(50);
          const sent = JSON.parse((writes.find(centreClick) || { body: '{}' }).body);
          // Tolerance is one CSS pixel of the panel, measured rather than
          // assumed: Chromium truncates the synthetic click to a whole CSS
          // pixel, and each one covers 1/scale page pixels. Hard-coding ±3
          // silently encoded a ~516px panel; the merged mobile stylesheet
          // narrows it to ~319px, where one CSS pixel is ~4 page pixels.
          const slack = Math.ceil(1 / await js("(() => { const r = document.querySelector('.computer-frame').getBoundingClientRect(); return Math.min(r.width / 1280, r.height / 800); })()"));
          assert.ok(Math.abs(sent.x - 640) <= slack && Math.abs(sent.y - 400) <= slack,
            `${label} computer click maps to page coordinates (sent ${sent.x},${sent.y}, slack ${slack})`);
          await js("for (const key of 'kairos') document.querySelector('.computer-stage').dispatchEvent(new KeyboardEvent('keydown', {key, bubbles:true, cancelable:true}))");
          for (let i = 0; i < 40 && !writes.some(w => w.path.endsWith('/input') && JSON.parse(w.body).text === 's'); i++) await delay(50);
          await js("document.querySelector('.computer-record').click()");
          await waitFor("document.querySelector('.recording-review [aria-label=\"SKILL.md preview\"]')?.value.includes(\"kairos\")");
          await js("document.querySelector('.recording-review .recording-check input').click()");
          await waitFor("document.querySelector('.recording-review textarea')?.value.includes('(ask each time)')");
          await capture(label + '-recording-review');
          await js("{ const preview=document.querySelector('.recording-review textarea'); preview.value += '\\nOpen an ngrok link in the computer.\\n'; preview.dispatchEvent(new Event('input')); }");
          await js("[...document.querySelectorAll('.recording-review button')].find(b => b.textContent === 'Save').click()");
          await waitFor("[...document.querySelectorAll('.recording-review button')].some(b => b.textContent === 'Save anyway')");
          await capture(label + '-recording-caution');
          await js("[...document.querySelectorAll('.recording-review button')].find(b => b.textContent === 'Save anyway').click()");
          await waitFor("!document.querySelector('.recording-review')");
          const recordingSave = writes.find(w => w.path === '/api/skills/from-recording');
          assert.ok(recordingSave && JSON.parse(recordingSave.body).body.includes('(ask each time)'), label + ' recorded skill saves through import');
          assert.ok(writes.some(w => w.path === '/api/skills/from-recording' && JSON.parse(w.body).confirmed === true), label + ' caution requires explicit confirmation');
          await js("document.querySelector('.computer-actions button:nth-child(2)').click()");
          await waitFor("document.querySelector('.computer-state')?.textContent === 'Computer closed'");
          assert.ok(await js("document.querySelector('.computer-frame')?.naturalWidth > 0"), label + ' last frame remains after close');
          await capture(label + '-chat-computer-closed');
          await js("document.querySelector('[aria-label=\"Close computer pane\"]').click()");
          await waitFor("!document.querySelector('.chat-computer-pane')");
          assert.ok(writes.some(w => w.path === '/api/computer/chat%3As1/stop'), label + ' Stop calls the computer route');
          // Checked: drop these requests and reset the fixture, so the later
          // "nothing was written" checks and the next pass start clean.
          writes.splice(chatComputerStart);
          demoState.stoppedOwners = []; demoState.takenOwners = [];
          demoState.recordingOwners = []; demoState.recordedSteps = {}; demoState.recordedSkills = [];
          demoState.computerTurn = false; demoState.moreComputerActions = false;
        }
        if (tab === "home") {
          await waitFor("!!document.querySelector('.nc-cards') && !document.querySelector('.nc-cards .skeleton')");
          assert.ok(await js("document.querySelectorAll('.nc-grid > .nc-card').length >= 3"), label + " Home shows its cards");
          // Only the local model carries a token line, never a "% used" figure that reads like a quota.
          const labels = await js("[...document.querySelectorAll('.nc-line-note')].map(n => n.textContent)");
          assert.deepEqual(labels, ["None this week · 842K tokens in all"], label + " home model usage labels");
          assert.ok(await js("(() => { const local=[...document.querySelectorAll('.nc-usage-row')].find(r => r.textContent.includes('Local workspace')); return !!local && !/%/.test(local.querySelector('.nc-line-note').textContent); })()"), label + " local recorded tokens are separate from provider quotas");
          // Provider logos where known; the generic initial where not.
          const marks = await js("[...document.querySelectorAll('.nc-usage-row')].map(r => r.querySelector('.nc-usage-name').textContent + ':' + (r.querySelector('.nm-logo') ? 'logo' : 'none'))");
          assert.deepEqual(marks, ["Claude:logo", "Codex:logo", "Local workspace:logo"], label + " home model logos");
        }
        if (tab === "school" && !demoState.empty && label === "desktop") {
          // An assignment's course chat is the shared embedded chat
          // (sessionChat.js): model choice, composer, Open in Chats.
          // Opening an assignment syncs your work into the course chat on purpose.
          const schoolWrites = writes.length;
          await waitFor("[...document.querySelectorAll('.school-task-title strong')].some(t=>t.textContent==='Review the project brief')");
          await js("[...document.querySelectorAll('.school-task-title strong')].find(t=>t.textContent==='Review the project brief').closest('.school-task').click()");
          await waitFor("!!document.querySelector('.school-course-chat .session-chat .side-chat-input')");
          await waitFor("document.querySelectorAll('.school-course-chat .msg').length > 0");
          // The model choice is drawn when the model list arrives, a read of its own that can land after the messages.
          await waitFor("!!document.querySelector('.school-course-chat .session-chat-models .custom-select') && [...document.querySelectorAll('.school-course-chat button')].some(b=>b.textContent==='Open in Chats')")
            .catch(error => assert.fail(label + " School course chat has model choice and Open in Chats: " + error.message));
          assert.deepEqual(await overflow(), [], label + " School assignment overflow");
          await capture(label + "-school-assignment");
          // Keep the assignment editor and real embedded chat usable through
          // the breakpoint, including the entrance (not just its final frame).
          for (const schoolWidth of [1440, 1024, 769, 768, 430, 390, 320]) {
            win.setContentSize(schoolWidth, height); await delay(100);
            await js(`(() => {
              const workspace = document.querySelector('.school-assignment-workspace');
              window.__schoolEntrances = workspace.getAnimations();
              // Restart the app's own entrance even after it has finished.
              if (!window.__schoolEntrances.length) {
                const entranceClass = [...workspace.classList].find(c => c.startsWith('rd-'));
                workspace.classList.remove(entranceClass); void workspace.offsetWidth;
                workspace.classList.add(entranceClass);
                window.__schoolEntrances = workspace.getAnimations();
              }
              window.__schoolEntrances.forEach(a => a.pause());
            })()`);
            for (const frame of [0, 100, 200]) {
              await js(`window.__schoolEntrances.forEach(a => { a.currentTime = ${frame}; })`);
              assert.deepEqual(await overflow(), [], `School assignment ${schoolWidth}px entrance ${frame}ms`);
            }
            await js("window.__schoolEntrances.forEach(a => a.finish()); delete window.__schoolEntrances");
            assert.ok(await js(`(() => {
              const workspace = document.querySelector('.school-assignment-workspace');
              const bounds = workspace.getBoundingClientRect();
              return [...workspace.querySelectorAll(':scope > .card, textarea, .school-course-chat, .session-chat')].every(node => {
                const r = node.getBoundingClientRect();
                return r.width > 0 && r.left >= bounds.left - 1 && r.right <= bounds.right + 1;
              });
            })()`), `School assignment panes and inputs fit at ${schoolWidth}px`);
          }
          win.setContentSize(width, height); await delay(100);
          assert.ok(writes.slice(schoolWrites).every(w => w.path.startsWith('/api/tab-school/assignments/a1/')), label + ' School writes only its own sync');
          writes.splice(schoolWrites);
        }
        if (tab === "botsHome" && !demoState.empty) {
          // Agents became the Bots mode (2026-10-29). The roster, the inbox with its answers, the badge, a bot's page, its Memory
          // and its Computer page are checked here in Bots; the live computer view (takeover, recording, hand back), Triggers, Teams,
          // History and Work cards of the old Work tab have no Bots home yet (see the migration report).
          const priorBots = { live: demoState.botsLive, attention: demoState.botsAttention, memory: demoState.botsCore?.memoryText, journal: demoState.botsCore?.journal };
          demoState.botsLive = true;
          const at = Date.now() / 1000;
          demoState.botsAttention = { items: [
            { id: 'item:i1', kind: 'question', bot: 'a1', subject: 'Which area should I focus on?', body: 'Choose the next area to investigate.', at, status: 'open', actions: ['reply', 'close'] },
            { id: 'item:i2', kind: 'report', bot: 'a1', subject: 'New findings', body: 'Backend Engineer roles, two results ready.', at: at - 5, status: 'open', actions: ['reply', 'open'] }],
            feed: [], events: {}, runs: {}, prefs: {}, failNext: null, responses: [] };
          // Bots home as drawn (host feature bots_redesign, on since 2026-12-23): every bot's face, both ways to make one, and the question that waits.
          await navigate('agents');
          await waitFor("document.getElementById('view-content').dataset.view === 'botsHome' && document.querySelectorAll('.bb-tile[data-agent-id]').length >= 2 && !!document.querySelector('.bb-page [data-id=\"item:i1\"]')");
          assert.ok(await js("['a1', 'a2'].every(id => !!document.querySelector('.bb-tile[data-agent-id=' + id + '] .agent-dot-avatar'))"), label + ' Bots home faces use the face component');
          assert.ok(await js("!!document.querySelector('.bb-tile-new') && [...document.querySelectorAll('.bb-links button')].some(b => b.textContent === 'Ready-made')"), label + ' both ways to make a bot are on Bots home');
          assert.ok(await js("document.querySelector('.bb-page [data-id=\"item:i1\"]').textContent.includes('Which area should I focus on?')"), label + ' Bots home shows the question that waits');
          assert.deepEqual(await overflow(), [], label + ' overflow on Bots home');
          await capture(label + '-bots-home');
          // The steps below read the pages from before; the drawn ones have checks of their own (the bots-*24 checks).
          await js("import('/static/js/botsPopout.js').then(m => { m.closeBotsPopout(); return true; })");
          await navigate('home'); await waitFor("document.documentElement.dataset.appMode === 'kairos'");
          const askBotsPages = () => js("import('/static/js/botsRedesign.js').then(m => { m.forgetBotsRedesign(); return m.botsRedesignReady(); })");
          const priorFeatures = demoState.hostFeatures;
          demoState.hostFeatures = { ...(priorFeatures || {}), bots_redesign: false };
          assert.equal(await askBotsPages(), false, label + ' the pages from before are on for these steps');
          await navigate('agents');
          await waitFor("document.getElementById('view-content').dataset.view === 'botsHome' && document.querySelectorAll('.bots-bot-card[data-agent-id]').length >= 2");
          assert.ok(await js("['a1', 'a2'].every(id => !!document.querySelector('.bots-bot-card[data-agent-id=' + id + '] .agent-dot-avatar'))"), label + ' roster faces use the face component');
          // Bots round 2 (2026-11-17) dropped the header's New bot button: the Make a bot card and Ready-made bots create.
          assert.ok(await js("!!document.querySelector('.bots-new-card') && [...document.querySelectorAll('.bots-home-actions .bots-btn')].some(b => b.textContent.includes('Ready-made bots'))"), label + ' creation entry points are on the roster');
          await js("import('/static/js/botsAttentionHost.js').then(m => { (m.attentionHost() || m.mountAttentionHost({ pollMs: 600000 })); return m.openAttention('inbox', {}); })");
          await waitFor("!!document.querySelector('.bots-attn:not([hidden]) .bots-attn-row[data-id=\"item:i1\"]')");
          assert.ok(await js("document.querySelector('.bots-attn').textContent.includes('Which area should I focus on?')"), label + ' a question is waiting for an answer');
          assert.equal(await js("document.querySelectorAll('.bots-attn [data-action=approve]').length"), 0, label + ' bots run in Auto: nothing to approve');
          await js("(document.querySelector('.bots-attn [data-value=all]')).click()");
          await waitFor("document.querySelector('.bots-attn').textContent.includes('Backend Engineer')");
          assert.ok(true, label + ' report body shown');
          await waitFor("document.querySelector('#rd-primary .nav-item[data-tab=botsHome] .nav-badge')?.textContent === '2' || window.innerWidth <= 768");
          assert.deepEqual(await overflow(), [], label + " overflow with the Bots inbox open");
          await capture(label + "-bots-inbox");
          await js("import('/static/js/botsAttentionHost.js').then(m => m.closeAttention())");
          // A bot's page: its face and name, a composer and its conversations. 2026-12-16: a desktop has the Chats prompt bar (#chat-input), a phone the bot composer.
          await navigate("agents", { agentId: "a1" });
          await waitFor("!!document.querySelector('#chat-input, .bots-composer-input') && !!document.querySelector('.bots-hero .bots-kip')");
          assert.ok(await js("document.querySelector('.bots-hero-name').textContent.includes('Scout')"), label + ' the hero names the bot');
          // The thread column is open on a wide window and closed on a phone (2026-11-17).
          await js("innerWidth <= 768 && document.querySelector('.bots-head-convos').click()");
          await waitFor("!document.querySelector('#bots-convos').hidden && document.querySelectorAll('#bots-convos .bots-convo-item').length >= 1");
          await js("innerWidth <= 768 && document.querySelector('.bots-head-convos').click()");
          assert.deepEqual(await overflow(), [], label + " overflow on a bot's page");
          await capture(label + "-bot-page");
          // Its Computer page (read only: viewing starts nothing).
          await navigate("agents", { agentId: "a1", profile: true });
          await waitFor("!!document.querySelector('#bots-panel .bots-panel-body *')");
          await waitFor("!!document.querySelector('#bots-panel #bots-tab-computer') || !!document.querySelector('#bots-panel .bots-acc-item')");
          if (await js("!!document.querySelector('#bots-panel #bots-tab-computer')")) {
            await js("document.querySelector('#bots-panel #bots-tab-computer').click()");
            await waitFor("!!document.querySelector('#bots-panel [data-panel-card=computer]') && document.querySelector('#bots-panel [data-panel-card=computer]').textContent.includes('Contained computer')");
            assert.equal(writes.filter(w => w.path.startsWith('/api/computer/')).length, 0, label + ' viewing the computer page starts nothing');
          }
          // Memory and the tidy-up journal with its Undo, in Advanced.
          demoState.botsCore.memoryText = { ...(demoState.botsCore.memoryText || {}), a1: 'Looking for remote roles only.' };
          demoState.botsCore.journal = { ...(demoState.botsCore.journal || {}), a1: [{ id: 'upkeep-demo', summary: 'Tidied 1 change', status: 'committed', ts: at }] };
          await js("import('/static/js/botsUi.js').then(m => { m.setAdvanced(true); return true; })");
          await navigate("agents", { agentId: "a1" });
          await navigate("agents", { agentId: "a1", profile: true });
          await waitFor("!!document.querySelector('#bots-panel .bots-acc-head[data-section=memory]')");
          for (let k = 0; k < 40 && !(await js("(() => { const b = document.querySelector('#bots-panel .bots-acc-item[data-section=memory][data-open=true] .bots-acc-body'); return !!b && b.getClientRects().length > 0; })()")); k++) {
            if (!(await js("!!document.querySelector('#bots-panel .bots-acc-item[data-section=memory][data-open=true]')"))) await js("document.querySelector('#bots-panel .bots-acc-head[data-section=memory]').click()");
            await delay(150);
          }
          await waitFor("document.querySelector('#bots-panel [data-panel-card=memory] textarea')?.value.includes('remote roles only')");
          assert.ok(true, label + ' memory shown');
          await waitFor("[...document.querySelectorAll('#bots-panel [data-panel-card=memory] .bots-row button')].some(b => b.textContent === 'Undo')");
          const undoStart = writes.length;
          await js("[...document.querySelectorAll('#bots-panel [data-panel-card=memory] .bots-row button')].find(b => b.textContent === 'Undo').click()");
          await waitFor("[...document.querySelectorAll('#bots-panel [data-panel-card=memory] .bots-row button')].some(b => b.textContent === 'Undone')");
          assert.ok(writes.slice(undoStart).some(w => w.path === '/api/agents/a1/memory/upkeep/upkeep-demo/undo'), label + ' upkeep Undo uses the existing route');
          await capture(label + '-bot-memory');
          await js("import('/static/js/botsUi.js').then(m => { m.setAdvanced(false); return true; })");
          // The chat computer checks earlier in this pass leave recordings behind; the old Agents block cleared them for the next pass.
          demoState.stoppedOwners = []; demoState.takenOwners = []; demoState.recordingOwners = []; demoState.recordedSteps = {};
          demoState.botsCore.memoryText = priorBots.memory; demoState.botsCore.journal = priorBots.journal;
          if (demoState.botsCore.memoryText === undefined) delete demoState.botsCore.memoryText;
          if (demoState.botsCore.journal === undefined) delete demoState.botsCore.journal;
          await navigate('home'); await waitFor("document.documentElement.dataset.appMode === 'kairos'");
          if (priorFeatures === undefined) delete demoState.hostFeatures; else demoState.hostFeatures = priorFeatures;
          assert.equal(await askBotsPages(), true, label + ' the drawn Bots pages are back');
          for (const [key, value] of [['botsLive', priorBots.live], ['botsAttention', priorBots.attention]]) { if (value === undefined) delete demoState[key]; else demoState[key] = value; }
        }
        if (tab === "tool-store" && !demoState.empty) {
          const headerButton = text => `[...document.querySelectorAll('.tool-store-manage button')].find(b => b.textContent === ${JSON.stringify(text)})`;
          for (const [text, ready] of [
            ['Install a single-file skill from GitHub', `!!document.querySelector('.modal-panel input[aria-label="GitHub SKILL.md URL"]')`],
            ['Add MCP server', `!!document.querySelector('.modal-panel input[aria-label="MCP server URL"]')`],
            ['Manage skills', `!!document.querySelector('.modal-panel #skills-list .card')`],
          ]) await popupDismissals(headerButton(text), ready, label + ' ' + text);
          const viewSkill = `[...document.querySelectorAll('.tool-store-card')].find(c=>(c.querySelector('h4 .ts-desktop-name') || c.querySelector('h4'))?.textContent==='build-custom-tab').querySelector('.tool-store-card-foot button')`;
          await popupDismissals(viewSkill, "!!document.querySelector('.modal-panel .tool-store-skill-body')", label + ' View skill');
          await openPopup(viewSkill, "!!document.querySelector('.modal-panel .tool-store-skill-body')", label + ' View skill');
          assert.ok(await js("document.querySelector('.modal-panel .tool-store-skill-body').textContent.includes('Procedure')"), label + ' skill body is readable');
          await capture(label + '-tool-store-view-skill');
          // Switching from viewing to managing replaces the popup and focuses that skill.
          await js("document.querySelector(OPEN_PANEL + ' .btn').focus(); document.querySelector(OPEN_PANEL + ' .btn').click()");
          await waitFor("!!document.querySelector('.modal-panel .tool-store-manager #skills-list .card')");
          assert.equal(await js("document.querySelectorAll('.panel-dialog').length"), 1, label + ' Manage skill replaces View skill');
          assert.ok(await js("document.activeElement.closest('[data-skill]')?.dataset.skill === 'build-custom-tab'"), label + ' manager focuses the selected skill');
          await js("document.activeElement.click()");
          await waitFor("!!document.querySelector('.modal-panel #skills-list textarea')");
          assert.ok(await js("document.querySelector('.modal-panel #skills-list textarea').value.includes('Procedure')"), label + ' skill editor keeps its body');
          await closePopup('escape', label + ' Manage skill');
          const managerWrites = writes.length;
          await openPopup(headerButton('Manage skills'), "!!document.querySelector('.modal-panel #skills-list [data-skill=\"build-custom-tab\"]')", label + ' skill save');
          await js("document.querySelector('.modal-panel [data-skill=\"build-custom-tab\"] button[aria-label=\"Edit skill\"]').click()");
          await waitFor("!!document.querySelector('.modal-panel #skills-list textarea')");
          await js("document.querySelector('.modal-panel #skills-list textarea').value='Updated in the popup.'; [...document.querySelectorAll('.modal-panel #skills-list button')].find(b=>b.textContent==='Save').click()");
          await waitFor("!document.querySelector('.panel-dialog')");
          assert.ok(writes.slice(managerWrites).some(w=>w.path==='/api/skills/build-custom-tab' && w.method==='PUT' && JSON.parse(w.body).body.includes('Updated in the popup.')), label + ' saving a skill closes the popup and keeps the edited content');
          writes.splice(managerWrites);
          await openPopup(headerButton('Add MCP server'), `!!document.querySelector('.modal-panel input[aria-label="MCP server URL"]')`, label + ' server validation');
          await js("document.querySelector('.modal-panel input[aria-label=\"Server name\"]').value='Example'; document.querySelector('.modal-panel input[aria-label=\"MCP server URL\"]').value='invalid'; [...document.querySelectorAll('.modal-panel button')].find(b=>b.textContent==='Add server').click()");
          await waitFor("document.querySelector('.modal-panel [role=status]').textContent.includes('HTTP or HTTPS')");
          await closePopup('button', label + ' server validation');
          await waitFor("document.querySelectorAll('[data-community-slug]').length === 4");
          assert.ok(await js("document.querySelector('[data-community-heading]').textContent.includes('Community')"), label + " Community section renders");
          assert.equal(await js("document.querySelector('[data-community-slug=meeting_summary] .tool-store-badge').textContent"), 'Update available', label + ' Community update badge');
          const communityWrites = writes.length;
          await js("document.querySelector('[data-community-slug=weekly_review] .btn.primary').click()");
          await waitFor("document.querySelector('[data-community-slug=weekly_review] .tool-store-badge').textContent === 'Installed'");
          assert.ok(writes.slice(communityWrites).some(w => w.path === '/api/store/install' && JSON.parse(w.body).kind === 'automation'), label + ' Community install uses the store gate');
          await js("document.querySelector('[data-community-heading]').scrollIntoView({ block: 'start' })");
          await capture(label + '-tool-store-community');
          const publishWrites = writes.length;
          await js("[...document.querySelectorAll('.store-github-strip button')].find(b=>b.textContent==='Sign in with GitHub').click()");
          await waitFor("document.querySelector('.store-device-code')?.textContent === 'KAIROS42'");
          await capture(label + '-store-device-code');
          await waitFor("document.querySelector('.store-github-strip').textContent.includes('@alex-demo')");
          await waitFor("document.querySelector('.store-submissions').textContent.includes('Meeting notes')");
          await js("[...document.querySelectorAll('.tool-store-filters button')].find(b=>b.textContent==='Tabs').click(); document.querySelector('[data-tab-slug=project_tracker] .store-share').click()");
          await waitFor("!!document.querySelector('.store-publish-panel') && ![...document.querySelectorAll('.store-publish-panel button')].find(b=>b.textContent==='Preview').disabled");
          await js("[...document.querySelectorAll('.store-publish-panel button')].find(b=>b.textContent==='Preview').click()");
          await waitFor("document.querySelectorAll('.store-publish-preview pre').length === 4");
          assert.ok(await js("document.querySelector('.store-publish-preview').textContent.includes('manifest.json') && document.querySelector('.store-publish-preview').textContent.includes('from fastapi import APIRouter')"), label + ' full publish files and manifest');
          assert.ok(await js("[...document.querySelectorAll('.store-publish-panel button')].find(b=>b.textContent==='Open pull request').disabled"), label + ' public confirmation required');
          assert.deepEqual(await overflow(), [], label + ' publish preview mobile overflow');
          assert.ok(await js("[...document.querySelectorAll('.store-publish-panel, .store-publish-preview')].every(n=>n.scrollWidth<=n.clientWidth+2)"), label + ' dialog content fits the viewport');
          await capture(label + '-store-publish-preview');
          await js("document.querySelector('[data-public-confirm]').click(); [...document.querySelectorAll('.store-publish-panel button')].find(b=>b.textContent==='Open pull request').click()");
          await waitFor("document.querySelector('.store-pr-link')?.href === 'https://github.com/david-darr/kairos-store/pull/42'");
          assert.deepEqual(await js("[...document.querySelectorAll('.store-publish-panel .modal-footer button')].filter(b=>b.getClientRects().length).map(b=>b.textContent)"), ['Done'], label + ' an open pull request cannot be opened again');
          await capture(label + '-store-published');
          await js("[...document.querySelectorAll('.store-publish-panel button')].find(b=>b.textContent==='Done').click(); [...document.querySelectorAll('.tool-store-filters button')].find(b=>b.textContent==='All').click()");
          await waitFor("document.querySelector('.store-submissions').textContent.includes('#42')");
          await js("[...document.querySelectorAll('.store-github-strip button')].find(b=>b.textContent==='Sign out of GitHub').click()");
          await waitFor("document.querySelector('.store-github-strip').textContent.includes('Sign in with GitHub')");
          demoState.githubSignedIn = false; demoState.storePublished = false;
          writes.splice(publishWrites);
          // Reset the synthetic install so both viewport passes exercise Install.
          demoState.communityInstalls = {};
          writes.splice(communityWrites);
          // Roadmap phase 6: server health, a tool held for review, and an
          // unreadable skill that says why.
          await waitFor("document.querySelectorAll('.tool-store-health').length === 3");
          assert.ok(await js("[...document.querySelectorAll('.tool-store-health')].some(n => n.textContent.includes('Working · 12 tools'))"), label + " a working server says so");
          assert.ok(await js("[...document.querySelectorAll('.tool-store-health')].some(n => n.textContent.includes('Not responding · FileNotFoundError'))"), label + " a down server says why");
          assert.ok(await js("[...document.querySelectorAll('.tool-store-health')].some(n => n.textContent.includes('Not signed in'))"), label + " a signed-out server says so");
          assert.ok(await js("document.querySelector('.tool-store-held').textContent.includes('delete_page')"), label + " a held tool is listed for review");
          assert.ok(await js("[...document.querySelectorAll('.tool-store-held button')].some(b => b.textContent === 'Accept')"), label + " and can be accepted");
          assert.ok(await js("document.querySelector('.tool-store-broken').textContent.includes('not UTF-8')"), label + " an unreadable skill says why");
          assert.ok(await js("[...document.querySelectorAll('.tool-store-card')].some(c => c.textContent.includes('Local files') && c.querySelector('.tool-store-badge').textContent === 'Not responding')"), label + " a down server is not called connected");
          await js("document.querySelector('.tool-store-held').scrollIntoView()");
          await capture(label + "-tool-store-health");
          // The Tabs steps below save on purpose; their writes are checked here
          // and then dropped, so later "nothing was saved" checks stay exact.
          const tabStoreWrites = writes.length;
          await js("[...document.querySelectorAll('.tool-store-filters button')].find(b=>b.textContent==='Tabs').click()");
          await waitFor("document.querySelectorAll('[data-tab-kind=prebuilt]').length === 2");
          assert.deepEqual(await js("[...document.querySelectorAll('[data-tab-kind=prebuilt] h4')].map(n=>(n.querySelector('.ts-desktop-name') || n).textContent).sort()"), ["CRM", "School"], label + " prebuilt tabs in store");
          assert.ok(await js("document.querySelector('[data-tab-slug=project_tracker]').textContent.includes('Needs approval') && [...document.querySelectorAll('[data-tab-slug=project_tracker] button')].some(b=>b.textContent==='Approve')"), label + " admin sees pending source approval");
          assert.ok(await js("!document.querySelector('.sidebar-devmode-btn, .nav-item[data-tab=new-tab]') && !document.documentElement.classList.contains('dev-mode')"), label + " retired Developer Mode and New Tab entry are gone");
          await js("[...document.querySelectorAll('[data-tab-slug=crm] button')].find(b=>b.textContent==='Add').click()");
          await waitFor("!!document.querySelector('.nav-item[data-tab=crm]') && document.querySelector('[data-tab-slug=crm]').textContent.includes('Remove')");
          assert.ok(writes.some(w => w.path === "/api/system/tab-templates/crm" && JSON.parse(w.body).enabled), label + " Add enables a prebuilt immediately");
          await js("[...document.querySelectorAll('[data-tab-slug=crm] button')].find(b=>b.textContent==='Remove').click()");
          await waitFor("!document.querySelector('.nav-item[data-tab=crm]') && document.querySelector('[data-tab-slug=crm]').textContent.includes('Add')");
          assert.deepEqual(await overflow(), [], label + " tabs category overflow");
          assert.ok(await js("[...document.querySelectorAll('.tool-store-manage button')].some(b=>!b.hidden && b.textContent==='Build a tab') && [...document.querySelectorAll('.tool-store-manage button')].some(b=>!b.hidden && b.textContent==='Install a tab')"), label + " tab creation actions in header");
          assert.ok(await js("document.querySelector('[data-tab-slug=crm] .tool-store-card-foot button').classList.contains('primary') && document.querySelector('[data-tab-slug=project_tracker] .tool-store-card-foot button').classList.contains('primary')"), label + " Add and Approve are primary buttons");
          assert.ok(await js("[...document.querySelectorAll('[data-tab-slug=project_tracker] .tool-store-card-foot button')].some(b=>b.textContent==='Export' && b.classList.contains('quiet')) && !!document.querySelector('[data-tab-slug=project_tracker] .btn.quiet.danger')"), label + " Export and Remove are styled buttons");
          assert.ok(await js("document.querySelector('[data-tab-slug=crm] .set-pill-muted')?.textContent === 'Off' && document.querySelector('[data-tab-slug=project_tracker] .set-pill-warn')?.textContent === 'Needs approval'"), label + " shared status tones");
          assert.ok(await js("[...document.querySelectorAll('.tool-store-manage button')].find(b=>b.textContent==='Build a tab').classList.contains('primary')"), label + " Build a tab is the primary header action");
          assert.ok(await js("document.querySelector('.tool-store-build-card')?.textContent.includes('Build your own tab') && !!document.querySelector('.tool-store-build-card .btn.primary')"), label + " Yours ends with a Build your own tab card");
          await js("document.getElementById('view-content').scrollTop=0");
          await capture(label + "-tool-store-tabs");
          const reviewOpener = `[...document.querySelectorAll('[data-tab-slug=project_tracker] button')].find(b=>b.textContent==='Review files')`;
          const reviewReady = "!!document.querySelector('.modal-panel .tool-store-tab-review')";
          await popupDismissals(reviewOpener, reviewReady, label + ' Review files');
          await openPopup(reviewOpener, reviewReady, label + ' Review files');
          assert.ok(await js("document.querySelector('.modal-panel .tool-store-tab-files').textContent.includes('routes.py') && document.querySelector('.modal-panel .tool-store-tab-hash').textContent.includes('a'.repeat(64))"), label + ' file review includes source list and fingerprint');
          assert.ok(await js("!!document.querySelector('.modal-panel .store-share') && ['Approve','Remove','Export'].every(text=>[...document.querySelectorAll('.modal-panel button')].some(b=>b.textContent===text))"), label + ' review keeps every action');
          await capture(label + "-tool-store-tabs-review");
          await closePopup('button', label + ' Review files');
          await popupDismissals(headerButton('Install a tab'), "!!document.querySelector('.modal-panel input[aria-label=\"Tab archive\"]')", label + ' Install a tab');
          await popupDismissals(headerButton('Build a tab'), "!!document.querySelector('.modal-panel .tab-build-form:not([data-builder])')", label + ' Build a tab');
          await popupDismissals("document.querySelector('.tool-store-build-card button')", "!!document.querySelector('.modal-panel .tab-build-form:not([data-builder])')", label + ' Build your own tab');
          // The approval request must carry the fingerprint displayed in the review.
          await openPopup(reviewOpener, reviewReady, label + ' approval');
          const reviewedFingerprint = await js("document.querySelector('.modal-panel .tool-store-tab-hash').textContent.replace('SHA-256: ', '')");
          await js("[...document.querySelectorAll('.modal-panel button')].find(b=>b.textContent==='Approve').focus(); [...document.querySelectorAll('.modal-panel button')].find(b=>b.textContent==='Approve').click()");
          await waitFor("!!document.querySelector('.confirm-panel')");
          await js("[...document.querySelectorAll('.confirm-panel button')].find(b=>b.textContent==='Approve source').click()");
          await waitFor("!document.querySelector('.panel-dialog') && document.querySelector('[data-tab-slug=project_tracker] .set-pill-ok')?.textContent === 'On'");
          assert.ok(writes.slice(tabStoreWrites).some(w=>w.path==='/api/system/custom-tabs/project_tracker/approve' && JSON.parse(w.body).fingerprint===reviewedFingerprint), label + ' approval binds to the reviewed fingerprint');
          Object.assign(fixture(new URL('/api/system/tabs', base)).find(t=>t.slug==='project_tracker'), { status: 'needs_approval', approved: false });
          if (label === "desktop") {
            // The card at the end of Yours opens the same brief as the header button.
            await openPopup("document.querySelector('.tool-store-build-card button')", "!!document.querySelector('.modal-panel .tab-build-form:not([data-builder])')", label + ' tab build handoff');
            await js("document.querySelector('.modal-panel .tab-build-form:not([data-builder]) input').value='Research'; document.querySelector('.modal-panel .tab-build-form:not([data-builder]) textarea').value='Track my sources'; document.querySelector('.modal-panel .tab-build-form:not([data-builder]) .tab-build-build-btn').click()");
            await waitFor("document.querySelector('.nav-item[data-tab=chat]').classList.contains('active')");
            await waitFor("!!document.querySelector('.chat-layout')");
            await waitFor("sessionStorage.getItem('jarvis:pendingChatHandoff') === null");
            for (let i = 0; i < 80 && !writes.some(w => w.path === "/api/chat/live" && w.body.includes('Research')); i++) await delay(50);
            const handoff = writes.find(w => w.path === "/api/chat/live" && w.body.includes('Research'));
            assert.ok(handoff && JSON.parse(handoff.body).message.startsWith('First call read_skill with slug "build-custom-tab"'), "Build reads the tab skill first");
            await navigate("tool-store");
          }
          writes.splice(tabStoreWrites);
        }
        if (tab === "calendar" && !demoState.empty) {
          const calendarWrites = writes.length;
          const card = title => `[...document.querySelectorAll((window._calendarCardScope || '.cal-day-panel') + ' .card')].find(c=>c.querySelector('.title')?.textContent===${JSON.stringify(title)})`;
          const completed = fixture(new URL('/api/calendar/events/e-completed', base));
          const completedCard = card(completed.title);
          // A day in the next month is not in this month's grid on a phone ("Outside this month"), so step there first.
          const showDay = async start => {
            const cell = `document.querySelector('.cal-day[aria-label=${JSON.stringify(new Date(start).toDateString())}]:not([disabled])')`;
            const target = new Date(start), want = target.getFullYear() * 12 + target.getMonth();
            for (let step = 0; step < 3 && !await js(`!!${cell}`); step++) {
              const shown = await js("(() => { const d = new Date(document.querySelector('.cal-day:not(.other-month)').getAttribute('aria-label')); return d.getFullYear() * 12 + d.getMonth(); })()");
              await js(`document.querySelector(${JSON.stringify(want > shown ? '.cal-period-next' : '.cal-period-prev')}).click()`);
              await waitFor(`!!document.querySelector('.cal-day:not(.other-month)') && (() => { const d = new Date(document.querySelector('.cal-day:not(.other-month)').getAttribute('aria-label')); return d.getFullYear() * 12 + d.getMonth() !== ${shown}; })()`);
            }
            return js(`window._calendarCardScope = '.cal-selected-agenda'; if (!document.documentElement.classList.contains('kairos-redesign')) window._calendarCardScope = '.cal-day-panel'; ${cell}.click()`);
          };
          const showUpcoming = async () => {
            await js("window._previousCalendarTitle=document.querySelector('.cal-upcoming .cal-day-panel-title') || document.querySelector('.cal-day-panel-title'); window._calendarCardScope=document.documentElement.classList.contains('kairos-redesign') ? '.cal-upcoming' : '.cal-day-panel'; [...document.querySelectorAll('.cal-range-switch button')].find(b=>b.textContent==='Month').click()");
            await waitFor("document.querySelector('.cal-day-panel')?.getAttribute('aria-busy') === 'false' && document.querySelector((window._calendarCardScope || '.cal-day-panel') + ' .cal-day-panel-title')!==window._previousCalendarTitle && document.querySelector((window._calendarCardScope || '.cal-day-panel') + ' .cal-day-panel-title')?.textContent==='Next 7 Days'");
          };
          await showUpcoming();
          assert.equal(await js(`!!(${completedCard})`), false, label + ' completed fixture is absent from Next 7 Days');
          await showDay(completed.start);
          await waitFor(`!!(${completedCard})`);
          assert.ok(await js(`(${completedCard}).querySelector('input').checked && getComputedStyle((${completedCard}).querySelector('.title')).textDecorationLine.includes('line-through')`), label + ' completed fixture stays checked and struck through in its day');
          await capture(label + '-calendar-completed-day');
          await js(`(${completedCard}).querySelector('input').click()`);
          await waitFor(`!(${completedCard})?.classList.contains('cal-item-completed')`);
          await showUpcoming();
          await waitFor(`!!(${completedCard})`);
          await js(`{ const c=(${completedCard}), animate=c.animate; window._calendarFadeDuration=null; c.animate=function(frames, options) { window._calendarFadeDuration=options.duration; return animate.call(this, frames, options); }; true; }`);
          await js(`(${completedCard}).querySelector('input').click()`);
          await waitFor(`!(${completedCard})`);
          assert.equal(await js("window._calendarFadeDuration"), await js("matchMedia('(prefers-reduced-motion: reduce)').matches") ? null : 200, label + ' upcoming completion respects the motion preference');
          assert.ok(writes.slice(calendarWrites).some(w => w.path === '/api/calendar/events/e-completed' && JSON.parse(w.body).completed === true), label + ' ticking an active local event removes it from Next 7 Days');
          if (await js("document.documentElement.classList.contains('kairos-redesign')")) {
            await js("document.querySelector('.cal-calendars-trigger').click()");
            await waitFor("!!document.querySelector('.cal-calendars-dialog')");
          }
          await js("[...document.querySelectorAll('.cal-nav button, .cal-calendars-card button')].find(b=>b.textContent==='Archive').click()");
          await waitFor(`document.querySelector('.modal-backdrop:not(.hidden) .modal-panel')?.textContent.includes(${JSON.stringify(completed.title)})`);
          await js("document.querySelector('.modal-backdrop:not(.hidden) .modal-close-btn').click()");
          await waitFor(`!!(${card('Review the course project')})`);
          assert.ok(await js(`(${card('Review the course project')}).textContent.includes('School')`), label + " Calendar names the tab source");
          await js(`(${card('Review the course project')}).querySelector('input[type=checkbox]').click()`);
          await waitFor(`!(${card('Review the course project')})`);
          // The PATCH goes out just after the box ticks; poll for it.
          for (let i = 0; i < 80 && !writes.slice(calendarWrites).some(w => w.path === "/api/tab-school/assignments/a1" && w.method === "PATCH"); i++) await delay(50);
          assert.ok(writes.slice(calendarWrites).some(w => w.path === "/api/tab-school/assignments/a1" && w.method === "PATCH"), label + " Calendar PATCHes the tab toggle URL");
          const tabEvent = calendarFixtures.events.find(e => e.source === 'tab');
          await showDay(tabEvent.start);
          await waitFor(`(${card(tabEvent.title)})?.classList.contains('cal-item-completed')`);
          assert.ok(await js(`getComputedStyle((${card(tabEvent.title)}).querySelector('.title')).textDecorationLine.includes('line-through')`), label + ' completed tab item remains struck through in its day');
          await js(`(${card(tabEvent.title)}).querySelector('input').click()`);
          await waitFor(`!(${card(tabEvent.title)})?.classList.contains('cal-item-completed')`);
          await showUpcoming();
          await waitFor(`!!(${card(tabEvent.title)})`);

          const googleEvent = calendarFixtures.googleEvents[0];
          const previousCompleted = googleEvent.completed;
          googleEvent.completed = true;
          await showUpcoming();
          assert.equal(await js(`!!(${card(googleEvent.title)})`), false, label + ' completed Google item is absent from Next 7 Days');
          await showDay(googleEvent.start);
          await waitFor(`(${card(googleEvent.title)})?.classList.contains('cal-item-completed')`);
          assert.ok(await js(`getComputedStyle((${card(googleEvent.title)}).querySelector('.title')).textDecorationLine.includes('line-through')`), label + ' completed Google item remains struck through in its day');
          if (previousCompleted === undefined) delete googleEvent.completed;
          else googleEvent.completed = previousCompleted;

          const weekItems = [...calendarFixtures.events, ...calendarFixtures.googleEvents];
          const completionStates = weekItems.map(item => item.completed);
          weekItems.forEach(item => { item.completed = true; });
          await showUpcoming();
          assert.equal(await js("(document.querySelector((window._calendarCardScope || '.cal-day-panel') + ' .empty-state-title') || document.querySelector((window._calendarCardScope || '.cal-day-panel') + ' .empty-state'))?.textContent"), 'Nothing coming up.', label + ' a completed week shows the empty-state title');
          assert.ok(await js("document.querySelector((window._calendarCardScope || '.cal-day-panel') + ' .empty-state-hint')?.textContent === 'Make room for something new.' && [...document.querySelectorAll((window._calendarCardScope || '.cal-day-panel') + ' .empty-state button')].some(b => b.textContent === 'Add an event')"), label + ' the redesigned empty state offers an event action');
          assert.equal(await js("document.querySelectorAll((window._calendarCardScope || '.cal-day-panel') + ' .card, ' + (window._calendarCardScope || '.cal-day-panel') + ' .cal-upcoming-day-label').length"), 0);
          await capture(label + '-calendar-completed-week');
          weekItems.forEach((item, index) => {
            if (completionStates[index] === undefined) delete item.completed;
            else item.completed = completionStates[index];
          });
          await showUpcoming();
          await waitFor(`!!(${card(tabEvent.title)})`);
          await capture(label + '-calendar-upcoming-active');
          writes.splice(calendarWrites);
          await require('./google-workspace-checks.cjs')({ js, waitFor, capture, navigate, overflow, reads, writes, label });
          await require('./lifecycle-calendar-checks.cjs')({ js, waitFor, capture, navigate, overflow, reads, writes, label });
          // Microsoft 365 accounts beside Google (2026-12-03): it walks both widths and both looks itself, so once.
          if (label === 'desktop') await require('./microsoft-accounts-checks.cjs')({ js, waitFor, capture, navigate, overflow, writes, demoState, win, delay, label });
          console.log('PASS: ' + label + ' Calendar completion and lifecycle checks');
        }
        if (tab === "tasks" && !demoState.empty) {
          // The work board (Hermes track 2026-09-23): cards sit in their
          // columns with the actions that column allows, and stay out of the
          // scheduled list.
          await waitFor("document.querySelectorAll('.board-card').length === 4");
          assert.ok(await js("[...document.querySelectorAll('.board-card-running button')].some(b => b.textContent === 'Stop')"), label + " a running card offers Stop");
          assert.ok(await js("[...document.querySelectorAll('.board-card-review button')].some(b => b.textContent === 'Approve')"), label + " review card offers Approve");
          assert.ok(await js("document.querySelector('.board-card-blocked .board-card-text').textContent.includes('model stopped')"), label + " blocked card shows its error");
          assert.ok(await js("document.querySelector('.board-card-ready').textContent.includes('waits for Gather sources')"), label + " a waiting card names what it waits for");
          assert.ok(await js("!document.getElementById('tasks-list').textContent.includes('Gather sources')"), label + " cards stay out of the scheduled list");
          // Run history: the scheduled task's last run and its full history,
          // and a card's history loaded when opened.
          await waitFor("!!document.querySelector('#tasks-list .run-history-panel')");
          assert.ok(await js("document.getElementById('tasks-list').textContent.includes('Succeeded · 42s')"), label + " last run shows outcome and duration");
          assert.equal(await js("document.querySelector('#tasks-list .run-history-panel > summary').textContent"), "Run history (4)", label + " history count");
          assert.deepEqual(await js("[...document.querySelectorAll('#tasks-list .run-outcome')].map(n => n.textContent)"), ["Succeeded", "Stopped", "Didn't finish", "Failed"], label + " each outcome labelled");
          // Durable work (roadmap phase 4): a running task offers Stop, a late
          // run says so, and a given-up delivery can be sent again.
          assert.ok(await js("[...document.querySelectorAll('#tasks-list button')].some(b => b.textContent === 'Stop')"), label + " a running task offers Stop");
          assert.ok(await js("document.getElementById('tasks-list').textContent.includes('was given up — check Settings > Connectors > Messaging')"), label + " a given-up delivery is said on the last run");
          assert.ok(await js("[...document.querySelectorAll('#tasks-list .run-delivery button')].some(b => b.textContent === 'Send again')"), label + " and can be sent again");
          assert.ok(await js("[...document.querySelectorAll('#tasks-list .run-meta')].some(n => n.textContent.includes('late: due'))"), label + " a late run says so");
          await js("document.querySelector('#tasks-list .run-history-panel').open = true; document.getElementById('tasks-list').scrollIntoView()");
          await capture(label + "-task-list");
          assert.ok(await js("document.querySelector('#tasks-list .run-history').textContent.includes('duration unknown')"), label + " an old record's duration is unknown, not guessed");
          await js("document.querySelector('.board-card-review .board-card-output:last-of-type').open = true");
          await waitFor("!!document.querySelector('.board-card-review .run-row')");
          assert.ok(await js("document.querySelector('.board-card-review .run-row').textContent.includes('2m 05s · Local model · attempt 1')"), label + " card history row");
          // Webhook triggers: what waits for your OK, each trigger's state, its page and the add form.
          await waitFor("document.querySelectorAll('.trigger-row').length === 2");
          assert.ok(await js("document.querySelector('.trigger-pending').textContent.includes('GitHub pushes: Push: Fix the thing')"), label + " a waiting event is listed");
          assert.ok(await js("[...document.querySelectorAll('.trigger-pending button')].some(b => b.textContent === 'Approve')"), label + " and can be approved here");
          assert.ok(await js("document.querySelector('[data-trigger=tr1]').textContent.includes('Asks first') && document.querySelector('[data-trigger=tr2]').textContent.includes('Runs straight away')"), label + " each trigger says whether it asks first");
          await js("document.querySelector('.triggers-card').scrollIntoView()");
          await capture(label + "-triggers");
          await js("document.querySelector('[data-trigger=tr1] .set-row-title').click()");
          await waitFor("document.querySelectorAll('.trigger-event').length === 2");
          assert.ok(await js("document.querySelector('.triggers-card').textContent.includes('/api/triggers/tr1')"), label + " the trigger's address is shown");
          assert.ok(!(await js("document.querySelector('.triggers-card').textContent.includes('Secret')")), label + " no secret on a saved trigger");
          assert.deepEqual(await overflow(), [], label + " trigger page overflow");
          await js("document.querySelector('.triggers-card').scrollIntoView()");
          await capture(label + "-trigger-page");
          await js("document.querySelector('.triggers-card .set-back').click()");
          await waitFor("document.querySelectorAll('.trigger-row').length === 2");
          await js("[...document.querySelectorAll('.triggers-card .btn')].find(b => b.textContent === 'Add a trigger').click()");
          await waitFor("!!document.querySelector('.trigger-add')");
          assert.deepEqual(await overflow(), [], label + " add trigger overflow");
          await js("document.querySelector('.triggers-card').scrollIntoView()");
          assert.ok(await js("[...document.querySelectorAll('.trigger-add .set-row-title')].filter(t => t.offsetParent).every(t => t.getBoundingClientRect().width > 60)"), label + " field labels keep their width");
          assert.equal(await js("[...document.querySelectorAll('.trigger-add .set-row-title')].filter(t => t.offsetParent).map(t => t.textContent).includes('Task')"), false, label + " a card trigger hides the task picker");
          await capture(label + "-trigger-add");
          await js("document.querySelector('.triggers-card .set-back').click()");
          await waitFor("document.querySelectorAll('.trigger-row').length === 2");
        }
        assert.deepEqual(await overflow(), [], label + " overflow in " + tab);
        await capture(label + "-" + tab);
      }
      // Library > Vault (Library Vault Polish, 2026-10-22): Browse, the
      // reader and rail, Home, search, pins, History, the editor and its
      // 409, today's note, Ask Kairos and the Map, in scripts/vault-checks.cjs.
      await require('./vault-checks.cjs').run({ js, win, waitFor, delay, navigate, capture, overflow, writes, demoState, label });
      console.log('PASS: ' + label + ' Vault checks');
      await navigate("home");
      await js("document.querySelector('.sidebar-settings-btn').click()");
      if (label === "mobile") {
        // Phones (2026-10-05): Settings opens on a list of sections, not a
        // page with a sideways strip of tabs; a row opens its page.
        await waitFor("document.querySelector('#view-content.settings-mobile-page')?.dataset.mobileView === 'list' && document.querySelectorAll('.settings-nav-block .settings-nav-item').length > 10");
        assert.equal(await js("document.querySelector('.settings-mobile-title').textContent"), "Settings", "phone list is titled Settings");
        assert.equal(await js("getComputedStyle(document.querySelector('#settings-content')).display"), "none", "no page behind the list");
        assert.equal(await js("document.querySelector('.settings-nav-list').scrollWidth <= document.querySelector('.settings-nav-list').clientWidth + 1"), true, "the list does not scroll sideways");
        assert.ok(await js("document.querySelector('.settings-search').getBoundingClientRect().width > 250"), "Settings search has room to type");
        assert.deepEqual(await overflow(), [], label + " settings list overflow");
        await capture("mobile-settings-list");
        await js("document.querySelector('[data-section=\"add-models\"]').click()");
        await waitFor("document.querySelector('#view-content.settings-mobile-page')?.dataset.mobileView === 'page'");
        assert.equal(await js("document.querySelector('.settings-mobile-title').textContent"), "Add Models", "the bar names the open page");
      }
      // Every Settings page has the same frame (redesign 2026-10-05): a
      // header with its title, then groups of rows.
      await waitFor("!!document.querySelector('#settings-content .set-header .set-title') && !!document.querySelector('#settings-content .set-row, #settings-content .set-empty')");
      assert.equal(await js("document.querySelector('#settings-content .set-title').textContent"),
        await js("document.querySelector('.settings-nav-item.active .settings-nav-label').textContent"), label + " page header names the page");
      assert.equal(await js("document.querySelectorAll('.settings-nav-item svg').length === document.querySelectorAll('.settings-nav-item').length"), true, label + " every nav item has an icon");
      // A phone page pushes in over 280ms; measure it once it has settled.
      await waitFor("document.getAnimations().filter(a => a.effect?.target?.closest?.('.settings-mobile-page')).length === 0");
      assert.deepEqual(await overflow(), [], label + " settings overflow");
      if (label === "mobile") {
        assert.ok(await js("[...document.querySelectorAll('#settings-content input')].filter(e=>e.offsetWidth).every(e=>e.offsetWidth>=170)"), "Mobile model fields do not collapse");
      }

      // -- grouped nav + keyword search (David's ask 2026-09-15).
      assert.deepEqual(
        await js("[...document.querySelectorAll('.settings-nav-group')].filter(g=>!g.hidden).map(g=>g.textContent)"),
        await js("document.documentElement.classList.contains('kairos-redesign')") ? ["You", "General", "Models and voice", "Connections", "Bots", "Your data", "Access", "Administration"] : ["Models", "Connections", "Workspace", "Personal", "Administration"],
        label + " settings groups",
      );
      assert.ok(!(await js("document.querySelector('[data-section=custom-tabs]')")), "Tabs are managed in the Tool Store");
      assert.equal(await js("document.querySelector('[data-section=appearance] .settings-nav-value')?.textContent"),
        await js("import('/static/js/appearance.js').then(m => m.appearanceName())"), label + " Appearance row shows the saved theme separately from its label");
      // -- Speech panel (David's ask 2026-09-15). Without it there is no way
      // to obtain a model, so dictation could only ever refuse.
      await js("document.querySelector('[data-section=speech]').click()");
      // The panel root mounts before its status fetch resolves, so waiting on
      // the root alone races the content it is supposed to be showing.
      await waitFor("document.querySelectorAll('.speech-model').length===2");
      // A downloaded model shows its state; an absent one offers the download.
      assert.ok(await js("document.querySelector('.speech-panel').textContent.includes('Downloaded')"), 'Downloaded model is marked');
      // Scoped to the model rows: .speech-model-actions is the shared layout
      // for the device and voice rows too, and an unscoped count silently
      // turns this into an assertion about the whole panel.
      assert.equal(await js("document.querySelectorAll('.speech-model .speech-model-actions .btn').length"), 1, 'Only the missing model offers a download');
      assert.ok(await js("document.querySelector('#settings-content .set-description').textContent.includes('never uploaded')"), 'Page states audio stays local');
      // -- device selection. Input is selectable; output deliberately is not,
      // because speechSynthesis exposes no sink control at all (verified
      // against this Chromium). The panel says so rather than staying silent,
      // since this is exactly where someone looks for it.
      await waitFor("!!document.querySelector('#speech-input-device')");
      assert.ok(await js("[...document.querySelector('#speech-input-device').options].some(o=>o.value==='')"), 'System default is offered');
      // The voice picker (David's ask 2026-09-15). The output-device limitation
      // is stated here, next to the voice, because that is where someone looks
      // for it once they have picked how the replies sound.
      await waitFor("!!document.querySelector('.speech-voice')");
      assert.ok(await js("document.querySelector('.speech-voice').textContent.includes('system default output')"), 'Output limitation is stated, not hidden');
      assert.ok(await js("[...document.querySelector('#speech-voice').options].some(o=>o.value==='')"), 'Automatic voice is offered');
      await js("import('/static/js/voiceOutput.js').then(m=>m.setPreferredVoice('Fixture Voice'))");
      assert.equal(await js("import('/static/js/voiceOutput.js').then(m=>m.getPreferredVoice())"), 'Fixture Voice');
      await js("import('/static/js/voiceOutput.js').then(m=>m.setPreferredVoice(''))");
      assert.equal(await js("import('/static/js/voiceOutput.js').then(m=>m.getPreferredVoice())"), '');
      // A British voice is preferred when one exists, which is the whole point
      // of the preference order - asserted against fixtures because this
      // machine has no en-GB voice installed to test against.
      assert.equal(await js(`import('/static/js/voiceOutput.js').then(m=>m.resolveVoice([
        {name:'Microsoft Zira Desktop',lang:'en-US',localService:true},
        {name:'Microsoft Ryan',lang:'en-GB',localService:true},
        {name:'Microsoft Hazel',lang:'en-GB',localService:true}
      ]).name)`), 'Microsoft Ryan', 'A British male voice wins when installed');
      assert.equal(await js(`import('/static/js/voiceOutput.js').then(m=>m.resolveVoice([
        {name:'Cloud Voice',lang:'en-GB',localService:false},
        {name:'Microsoft David Desktop',lang:'en-US',localService:true}
      ]).name)`), 'Microsoft David Desktop', 'A local voice beats a better-matching network one');
      // The choice persists locally and survives a reload.
      await js("import('/static/js/voiceInput.js').then(m=>m.setInputDevice('fixture-device-id'))");
      assert.equal(await js("import('/static/js/voiceInput.js').then(m=>m.getInputDevice())"), 'fixture-device-id');
      await js("import('/static/js/voiceInput.js').then(m=>m.setInputDevice(''))");
      assert.equal(await js("import('/static/js/voiceInput.js').then(m=>m.getInputDevice())"), '');
      assert.deepEqual(await overflow(), [], label + " speech overflow");
      await capture(label + "-speech");
      // -- Logs (Hermes track, 2026-09-22): entries render by level, a
      // traceback stays with its line, and a chat is named, not shown as an id.
      await js("document.querySelector('[data-section=logs]').click()");
      await waitFor("document.querySelectorAll('.log-entry').length===3");
      assert.ok(await js("document.querySelector('.log-entry.log-error').textContent.includes('RuntimeError: the model stopped responding')"), "Traceback stays with its entry");
      assert.equal(await js("document.querySelector('.log-entry.log-error .log-tag').textContent"), "A clearer direction for the workspace", "A chat is shown by its title");
      assert.ok(await js("!!document.querySelector('.log-entry.log-warning') && !document.querySelector('.log-entry.log-warning .log-tag')"), "An untagged line has no chat label");
      assert.ok(await js("document.querySelector('.logs-file').textContent.includes('Backend (200 KB)')"), "Files show their size");
      assert.deepEqual(await overflow(), [], label + " logs overflow");
      await capture(label + "-logs");
      // -- MCP catalog (Hermes track 2026-09-23): one-step add only where no sign-in is needed.
      // Roadmap phase 8: the Runs list opens a failed run step by step.
      await js("document.querySelector('[data-section=runs]').click()");
      await waitFor("document.querySelectorAll('.run-item').length === 2");
      assert.ok(await js("document.querySelector('[data-run=r2]').textContent.includes('Card: Draft the newsletter')"), label + " a run says what it was");
      await js("document.querySelector('[data-run=r2] .run-item-head .btn').click()");
      await waitFor("document.querySelectorAll('[data-run=r2] .run-step').length === 5");
      assert.ok(await js("document.querySelector('[data-run=r2] .run-step.is-error').textContent.includes('create_note (failed)')"), label + " a failed tool is marked");
      assert.ok(await js("document.querySelector('[data-run=r2] .run-timeline').textContent.includes('Helpers: done')"), label + " what hangs off the run");
      assert.deepEqual(await overflow(), [], label + " runs overflow");
      await capture(label + "-runs-steps");
      await js("document.querySelector('[data-section=system]').click()");
      await waitFor("!!document.querySelector('.backup-full')");
      assert.ok(await js("document.querySelector('.backup-last').textContent.includes('before-restore-')"), label + " the last restore names its safety copy");
      await js("document.querySelector('.backup-full').scrollIntoView({ block: 'start', behavior: 'instant' })");
      await capture(label + "-settings-backup");
      await js("document.querySelector('[data-section=connections]').click()");
      await require('./settings-integrations-checks.cjs').run({ js, waitFor, capture, overflow, label });
      // -- Channels (redesign 2026-10-05): one list of every channel with its
      // live state; a row opens that channel's page; adding starts from a
      // picker of platform tiles, not an 18-item dropdown. Since 2026-12-02 it is the Messaging card on Connectors (the nav
      // row is clicked, not openSettingsWindow, which would leave the phone's full-screen Settings).
      await js("document.querySelector('[data-section=appearance]').click()");
      await waitFor("document.querySelector('.set-page')?.dataset.page === 'appearance'");
      await js("document.querySelector('[data-section=connections]').click()");
      await waitFor("document.querySelector('.set-page')?.dataset.page === 'connections' && document.querySelectorAll('.conn-messaging .channel-row').length === 2", 15000);
      await js("document.querySelector('.conn-messaging').scrollIntoView({ block: 'start', behavior: 'instant' })");
      assert.equal(await js("document.querySelector('.channel-row[data-state=error] .set-pill').textContent"), "Problem", label + " a failing connector says so");
      assert.ok(await js("document.querySelector('.channel-row[data-state=error]').textContent.includes('failed (401)')"), label + " and why");
      assert.ok(await js("document.querySelectorAll('.channel-row')[1].textContent.includes('send only')"), label + " send-only is labelled");
      assert.deepEqual(await overflow(), [], label + " channels overflow");
      await capture(label + "-channels");
      await js("document.querySelector('.channel-row[data-kind=telegram] .set-row-title').click()");
      await waitFor("!!document.querySelector('.connector-settings [data-field=bot_token]')");
      assert.equal(await js("document.querySelector('#settings-content .set-title').textContent"), "My phone", label + " a channel has its own page");
      assert.equal(await js("document.querySelector('[data-field=bot_token] input').placeholder"), "Saved; leave blank to keep", label + " a saved token is never shown");
      assert.deepEqual(await overflow(), [], label + " channel page overflow");
      await capture(label + "-channel-page");
      await js("document.querySelector('.set-back').click()");
      await waitFor("document.querySelectorAll('.channel-row').length === 2");
      await js("[...document.querySelectorAll('.conn-messaging-actions .btn')].find(b => b.textContent === 'Add a channel').click()");
      await waitFor("!!document.querySelector('.set-tile[data-kind=discord]') && !!document.querySelector('.set-tile[data-kind=ntfy]')");
      assert.deepEqual(await overflow(), [], label + " channel picker overflow");
      await capture(label + "-channel-picker");
      await js("document.querySelector('.set-tile[data-kind=telegram]').click()");
      await waitFor("[...document.querySelectorAll('.connector-field .set-row-title')].some(l => l.textContent === 'Bot token')");
      assert.deepEqual(await overflow(), [], label + " add channel overflow");
      await capture(label + "-connectors");
      // -- Sandbox changes (Hermes phase 7): review before anything reaches the code.
      await js("document.querySelector('[data-section=\"sandbox-changes\"]').click()");
      await waitFor("document.querySelectorAll('.sandbox-change').length === 2");
      await js("document.querySelector('[data-change=c0ffee000001] .sandbox-change-actions button').click()");
      await waitFor("!!document.querySelector('[data-change=c0ffee000001] .sandbox-diff-line.add')");
      assert.ok(await js("document.querySelector('[data-change=c0ffee000001] .sandbox-diff-line.del').textContent.includes('<b>old</b>')"),
        label + " a diff is shown as text, never as HTML");
      assert.equal(await js("document.querySelector('[data-change=c0ffee000001] .sandbox-diff b')"), null, label + " no markup from a diff");
      const applyDisabled = (id) => js(`[...document.querySelectorAll('[data-change=${id}] button')].find(b => b.textContent === 'Apply').disabled`);
      assert.equal(await applyDisabled("c0ffee000001"), false, label + " an applicable change set can be applied");
      assert.equal(await applyDisabled("c0ffee000002"), true, label + " an oversized one is read only");
      assert.deepEqual(await overflow(), [], label + " sandbox changes overflow");
      await capture(label + "-sandbox-changes");
      // -- Hooks (2026-10-05): each hook with its last outcome; its page shows
      // the exact command and its runs; a new command is shown in full and
      // confirmed before anything is saved.
      await js("document.querySelector('[data-section=hooks]').click()");
      await waitFor("document.querySelectorAll('.hook-row').length === 2");
      assert.equal(await js("document.querySelector('[data-hook=h1] .set-pill').textContent"), "Blocked", label + " a hook shows its last outcome");
      assert.equal(await js("document.querySelector('[data-hook=h2] .set-switch').getAttribute('aria-checked')"), "false", label + " a hook that is off says so");
      assert.ok(await js("document.querySelector('.set-page[data-page=hooks] .set-note').textContent.includes('Codex')"), label + " what hooks cannot see is stated");
      assert.deepEqual(await overflow(), [], label + " hooks overflow");
      await capture(label + "-hooks");
      await js("document.querySelector('[data-hook=h1] .set-row-title').click()");
      await waitFor("document.querySelectorAll('.hook-run').length === 2");
      assert.ok(await js("document.querySelector('#settings-content').textContent.includes('guard.py')"), label + " the exact command is shown");
      assert.ok(await js("document.querySelector('#settings-content').textContent.includes('Only Scout · Agents only')"), label + " and whose work it watches");
      assert.deepEqual(await overflow(), [], label + " hook page overflow");
      await capture(label + "-hook-page");
      await js("document.querySelector('#settings-content .set-back').click()");
      await waitFor("document.querySelectorAll('.hook-row').length === 2");
      await js("document.querySelector('[data-hook=h2] .set-row-title').click()");
      await waitFor("document.querySelector('#settings-content').textContent.includes('hooks.example.test')");
      assert.ok(await js("document.querySelector('#settings-content').textContent.includes('X-JARVIS-Signature')"), label + " a signed post says so, and never shows the secret");
      await js("document.querySelector('#settings-content .set-back').click()");
      await waitFor("document.querySelectorAll('.hook-row').length === 2");
      await js("[...document.querySelectorAll('#settings-content .set-header .btn')].find(b => b.textContent === 'Add a hook').click()");
      await waitFor("!!document.querySelector('.hook-form')");
      const hookFields = () => js("[...document.querySelectorAll('.hook-form .set-row-title')].filter(t => t.offsetParent).map(t => t.textContent)");
      assert.deepEqual(await hookFields(), ["Start from", "Name", "When", "Only for", "From", "Does", "Channel", "Text"], label + " a new hook starts as a channel message");
      await js("(() => { const s = document.querySelector('.hook-form .custom-select'); s.value = '3'; s.dispatchEvent(new Event('change')); })()");
      assert.deepEqual(await hookFields(), ["Start from", "Name", "When", "Tools", "Only for", "From", "Does", "Command", "Stops after", "Block if it fails"],
        label + " a blocking command shows only its own fields");
      assert.deepEqual(await overflow(), [], label + " add hook overflow");
      await capture(label + "-hook-add");
      // Earlier steps (Tool Store, Calendar) save things; count only this one.
      const writesBeforeCancel = writes.length;
      await js("[...document.querySelectorAll('.hook-form .btn')].find(b => b.textContent === 'Add hook').click()");
      await waitFor("!!document.querySelector('.confirm-panel')");
      assert.ok(await js("document.querySelector('.confirm-panel').textContent.includes(\"$d -match 'Remove-Item\")"), label + " the exact command is shown before it is saved");
      await capture(label + "-hook-confirm");
      await js("[...document.querySelectorAll('.confirm-panel .btn')].find(b => b.textContent === 'Cancel').click()");
      await waitFor("!document.querySelector('.confirm-panel')");
      assert.equal(writes.length, writesBeforeCancel, label + " cancelling saves nothing");
      await js("document.querySelector('#settings-content .set-back').click()");
      await waitFor("document.querySelectorAll('.hook-row').length === 2");
      await js("document.querySelector('[data-section=vault]').click()");
      await waitFor("document.querySelector('#settings-content .set-title')?.textContent === 'Vault' && !!document.querySelector('#settings-content .set-row, #settings-content .set-empty')");
      // Search matches what someone would actually type, not just the
      // visible label — "2fa" appears nowhere in the word "Account".
      await js("{ const s=document.querySelector('.settings-search'); s.value='2fa'; s.dispatchEvent(new Event('input')); }");
      await waitFor("[...document.querySelectorAll('.settings-nav-item')].filter(i=>!i.hidden).length===1");
      assert.equal(await js("document.querySelector('.settings-nav-item:not([hidden])').dataset.section"), "account");
      // An emptied group takes its heading with it rather than leaving a
      // stray label over nothing.
      assert.deepEqual(await js("[...document.querySelectorAll('.settings-nav-group')].filter(g=>!g.hidden).map(g=>g.textContent)"), await js("document.documentElement.classList.contains('kairos-redesign')") ? ["You"] : ["Personal"]);
      await js("{ const s=document.querySelector('.settings-search'); s.value='tailscale'; s.dispatchEvent(new Event('input')); }");
      await waitFor("document.querySelector('.settings-nav-item:not([hidden])').dataset.section==='remote'");
      await js("{ const s=document.querySelector('.settings-search'); s.value=''; s.dispatchEvent(new Event('input')); }");
      await waitFor("[...document.querySelectorAll('.settings-nav-item')].filter(i=>!i.hidden).length>5");
      await capture(label + "-settings");
      await js("document.querySelector('[data-section=computer-use]').click()");
      await waitFor("document.querySelector('.set-page[data-page=computer-use] .set-switch')");
      await capture(label + '-settings-computer-use');
      const computerWriteStart = writes.length;
      // Each click waits for its own save: a click that lands while the last
      // save is in flight, or a wait satisfied by an older request, would let
      // a late write leak into the next pass.
      const toggleSaves = async (selector, key, value, what) => {
        await waitFor(`!${selector}?.disabled`);
        const start = writes.length;
        await js(`${selector}.click()`);
        const saved = () => writes.slice(start).some(w => w.path === '/api/settings/computer-use' && JSON.parse(w.body)[key] === value);
        for (let i = 0; i < 60 && !saved(); i++) await delay(50);
        assert.ok(saved(), `${label} ${what}`);
        await waitFor(`${selector}?.getAttribute('aria-checked') === '${value}'`);
      };
      const mainSwitch = "document.querySelector('.set-page[data-page=computer-use] .set-switch')";
      await toggleSaves(mainSwitch, 'enabled', false, 'computer switch saves');
      await toggleSaves(mainSwitch, 'enabled', true, 'computer switch saves on');
      const reactionSwitch = "document.querySelector('.set-page[data-page=computer-use] [aria-label=\"Let the computer like, follow and react for you\"]')";
      assert.equal(await js(`${reactionSwitch}?.getAttribute('aria-checked')`), 'false', label + ' reactions stay with the person by default');
      await toggleSaves(reactionSwitch, 'allow_reactions', true, 'reactions switch saves');
      await toggleSaves(reactionSwitch, 'allow_reactions', false, 'reactions switch saves off');
      const desktopSwitch = "document.querySelector('.set-page[data-page=computer-use] [aria-label=\"Agent desktop\"]')";
      assert.equal(await js(`${desktopSwitch}?.getAttribute('aria-checked')`), 'false', label + ' agent desktop is opt-in');
      assert.ok(await js("document.querySelector('.set-page[data-page=computer-use]').textContent.includes('The desktop image will be prepared on first use.')"), label + ' desktop image status renders');
      await toggleSaves(desktopSwitch, 'desktop', true, 'agent desktop switch saves');
      await js("document.querySelector('[data-section=vault]').click()");
      await waitFor("document.querySelector('.set-page')?.dataset.page === 'vault'");
      await js("document.querySelector('[data-section=computer-use]').click()");
      await waitFor(`${desktopSwitch}?.getAttribute('aria-checked') === 'true'`);
      await toggleSaves(desktopSwitch, 'desktop', false, 'agent desktop switch saves off');
      demoState.computerUse = null;
      writes.splice(computerWriteStart);
      // Every page opens in the same frame (redesign 2026-10-05): its own
      // title in the header, real content under it, nothing wider than the
      // pane. A page that throws leaves the header without content.
      // V2 rows also show saved values (Appearance + Parchment, for example);
      // only the row's label names the page, not its combined textContent.
      // The Bots pages (bot-*) read /api/bots/*, which the Bots fixture lanes answer only while botsLive is on.
      const botsLiveBefore = demoState.botsLive;
      for (const id of await js("[...document.querySelectorAll('.settings-nav-item')].map(i => i.dataset.section)")) {
        demoState.botsLive = (id === 'bots' || id.startsWith('bot-')) ? true : botsLiveBefore;
        await js(`document.querySelector('[data-section="${id}"]').click()`);
        // Five rows open the drawn Bots settings, on their own tab, instead of a page of their own (settings.js botsPageOr).
        const botsTab = { bots: 'bots', 'bot-voice': 'voice', 'bot-usage': 'usage', 'bot-housekeeping': 'usage', 'bot-computers': 'computers' }[id];
        if (botsTab) {
          await waitFor(`document.documentElement.dataset.view === 'botsSettings' && document.querySelector('.bv-rest-top [role=tab][aria-selected="true"]')?.dataset.view === '${botsTab}' && !!document.querySelector('.bv-set .bv-set-tile')`);
          await waitFor("!document.querySelector('.modal-backdrop:not(.hidden) .settings-window')");
          await delay(300);   // the window fades out
          assert.ok(await js("(() => { const r = document.querySelector('.bv-set .bv-set-tile').getBoundingClientRect(); return !!document.elementFromPoint(r.left + r.width / 2, r.top + 8)?.closest('.bv-set'); })()"), `${label} ${id}: nothing covers Bots settings`);
          assert.deepEqual(await overflow(), [], `${label} ${id} overflow`);
          await capture(`${label}-settings-${id}`);
          await delay(300);
          await navigate('home');
          await js("document.querySelector('.sidebar-settings-btn').click()");
          await waitFor("document.querySelectorAll('.modal-backdrop:not(.hidden) .settings-window .settings-nav-item, .settings-mobile-page .settings-nav-item').length > 10");   // open again, not only built; a page on a phone
          continue;
        }
        await waitFor(`document.querySelector('.set-page')?.dataset.page === '${id}' && document.querySelector('#settings-content .set-title')?.textContent === document.querySelector('[data-section="${id}"] .settings-nav-label').textContent
          && !!document.querySelector('#settings-content .set-body').querySelector('.set-row, .set-empty, .set-note, .appearance-panel, .layout-list, .log-entry, .logs-status, .sandbox-change, .run-item, .bots-settings-host > [data-section]:not(:empty)')`);
        assert.deepEqual(await overflow(), [], `${label} ${id} overflow`);
        await capture(`${label}-settings-${id}`);
        if (id.startsWith('bot-')) await delay(300);  // let the page's /api/bots reads finish while their lanes answer
      }
      demoState.botsLive = botsLiveBefore;
      // Long local/API chats compact themselves unless switched off (roadmap phase 3).
      await js("document.querySelector('[data-section=\"added-models\"]').click()");
      await waitFor("!!document.querySelector('.long-chats .set-switch')");
      assert.equal(await js("document.querySelector('.long-chats .set-switch').getAttribute('aria-checked')"), "true",
        label + " auto-compaction is on by default");
      // A long dropdown scrolls instead of closing (found 2026-10-05: the
      // platform list closed the moment it was scrolled). Add Models' provider
      // list is long enough to scroll.
      await js("document.querySelector('[data-section=\"add-models\"]').click()");
      await waitFor("document.querySelectorAll('.set-page[data-page=\"add-models\"] .custom-select').length > 0");
      // A phone page pushes in over 280ms; open the list on the settled page.
      await waitFor("document.getAnimations().filter(a => a.effect?.target?.closest?.('.settings-mobile-page')).length === 0");
      await js("document.querySelector('.set-page .custom-select .custom-select-btn').scrollIntoView({ block: 'end' })");
      await delay(200);
      await js("document.querySelector('.set-page .custom-select .custom-select-btn').click()");
      await waitFor("[...document.querySelectorAll('.custom-select-menu')].some(m => !m.classList.contains('hidden') && m.scrollHeight > m.clientHeight)");
      await js("{ const m = [...document.querySelectorAll('.custom-select-menu')].find(m => !m.classList.contains('hidden')); m.scrollTop = 120; m.dispatchEvent(new Event('scroll')); }");
      await delay(150);
      assert.ok(await js("[...document.querySelectorAll('.custom-select-menu')].some(m => !m.classList.contains('hidden') && m.scrollTop > 0)"), label + " a scrolled dropdown stays open");
      assert.ok(await js("(() => { const m = [...document.querySelectorAll('.custom-select-menu')].find(m => !m.classList.contains('hidden')).getBoundingClientRect(); return m.top >= 0 && m.bottom <= innerHeight; })()"), label + " the dropdown fits on screen");
      await js("document.body.click()");

      if (label === "desktop") {
        // -- titlebar drag, constrained to the viewport. Losing the titlebar
        // off screen would be unrecoverable, since dragging is the only way
        // to bring the window back.
        const drag = (dx, dy) => js(`(() => {
          const bar = document.querySelector('.settings-titlebar');
          const r = bar.getBoundingClientRect();
          const from = { clientX: r.left + r.width / 2, clientY: r.top + r.height / 2, button: 0, bubbles: true };
          bar.dispatchEvent(new MouseEvent('mousedown', from));
          document.dispatchEvent(new MouseEvent('mousemove', { ...from, clientX: from.clientX + ${dx}, clientY: from.clientY + ${dy}, bubbles: true }));
          document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
          const w = document.querySelector('.settings-window').getBoundingClientRect();
          return { left: Math.round(w.left), top: Math.round(w.top), right: Math.round(w.right), bottom: Math.round(w.bottom) };
        })()`);
        const moved = await drag(60, 40);
        const pinned = await js("(() => { const w=document.querySelector('.settings-window').getBoundingClientRect(); return {left:Math.round(w.left), top:Math.round(w.top)}; })()");
        assert.equal(moved.left, pinned.left, "window actually moves with the titlebar");
        // Shoved hard past every edge in turn; it must stay wholly inside.
        for (const [dx, dy] of [[-4000, -4000], [4000, 4000]]) {
          const box = await drag(dx, dy);
          assert.ok(box.left >= 0 && box.top >= 0, `stays inside top-left (${JSON.stringify(box)})`);
          assert.ok(box.right <= 1441 && box.bottom <= 901, `stays inside bottom-right (${JSON.stringify(box)})`);
        }
        // Shrinking the app must not strand a window that was fine before.
        win.setContentSize(900, 640);
        await delay(150);
        const after = await js("(() => { const w=document.querySelector('.settings-window').getBoundingClientRect(); return {left:Math.round(w.left), top:Math.round(w.top), right:Math.round(w.right), bottom:Math.round(w.bottom)}; })()");
        assert.ok(after.left >= 0 && after.top >= 0 && after.right <= 901 && after.bottom <= 641, `re-clamped on resize (${JSON.stringify(after)})`);
        win.setContentSize(1440, 900);
        await delay(150);
      }

      // Leaving Settings keeps you on the tab you were on (David,
      // 2026-10-05), never Home. Opened here over Tasks to prove it.
      if (label === "mobile") {
        // A sub-page goes back to its page, the page to the list.
        await js("document.querySelector('[data-section=connections]').click()");
        await waitFor("document.querySelectorAll('.channel-row').length === 2");
        await js("document.querySelector('.channel-row[data-kind=telegram] .set-row-title').click()");
        await waitFor("document.querySelector('.settings-mobile-title').textContent === 'My phone'");
        await capture("mobile-channel-subpage");
        await js("document.querySelector('.settings-mobile-back').click()");
        await waitFor("document.querySelector('.settings-mobile-title').textContent === 'Connectors' && document.querySelectorAll('.channel-row').length === 2");
        await js("document.querySelector('.settings-mobile-back').click()");
        await waitFor("document.querySelector('#view-content.settings-mobile-page')?.dataset.mobileView === 'list'");
      }
      if (label === "desktop") {
        await js("document.querySelector(\".settings-titlebar-btn[title='Close']\")?.click()");
        await waitFor("!document.querySelector('.modal-backdrop:not(.hidden) .settings-window')");
      }
      await navigate("tasks");
      await js("document.querySelector('.sidebar-settings-btn').click()");
      if (label === "mobile") {
        await waitFor("document.querySelector('#view-content.settings-mobile-page')?.dataset.mobileView === 'list'");
        await js("document.querySelector('.settings-mobile-back').click()");
      } else {
        await waitFor("!!document.querySelector('.modal-backdrop:not(.hidden) .settings-window')");
        // Dialogs rise in and fade out: the scrim's display waits for its fade.
        assert.ok(await js("(() => { const b = getComputedStyle(document.querySelector('.settings-window').parentElement); return b.transitionProperty.includes('display') && b.transitionBehavior.includes('allow-discrete') && getComputedStyle(document.querySelector('.settings-window')).transitionProperty.includes('transform'); })()"), label + " dialogs animate in and out");
        assert.equal(await js("getComputedStyle(document.querySelector('.set-page')).animationName"), "set-page-in", label + " Settings pages fade in");
        // Settings ignores Escape while a confirmation, dialog or menu is open (settings.js); wait for none first.
        await waitFor("!document.querySelector('.confirm-panel, dialog[open]') && ![...document.querySelectorAll('.custom-select-menu, .overflow-menu')].some(m => !m.classList.contains('hidden'))");
        await js("document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))");
        await waitFor("!!document.querySelector('.modal-backdrop.hidden .settings-window')");
        await js("document.querySelector('.sidebar-settings-btn').click()");
        await waitFor("!!document.querySelector('.modal-backdrop:not(.hidden) .settings-window')");
        await waitFor("document.querySelector('.settings-window').getAnimations().length === 0");
        await js(`document.querySelector(".settings-titlebar-btn[title='Close']").click()`);
      }
      await waitFor("document.querySelector('#view-content')?.dataset.view === 'tasks' && !document.querySelector('.modal-backdrop:not(.hidden) .settings-window') && !document.querySelector('.settings-mobile-page')")
        .catch(async error => { throw new Error(label + ' ' + error.message + ' State: ' + JSON.stringify(await js("({ view: document.querySelector('#view-content')?.dataset.view, cls: document.querySelector('#view-content')?.className, mobileView: document.querySelector('#view-content')?.dataset.mobileView, modalOpen: !!document.querySelector('.modal-backdrop:not(.hidden) .settings-window'), blocker: !!document.querySelector('.confirm-panel, dialog[open]'), root: document.documentElement.dataset.view })"))); });
      assert.equal(await js("document.querySelector('#view-content').dataset.view"), "tasks", label + " leaving Settings stays on the tab you were on");
      assert.ok(await js("document.querySelector('.nav-item[data-tab=tasks]').classList.contains('active')"), label + " and that tab is still highlighted");
      if (label === "desktop") {
        await js("document.querySelector('.sidebar-settings-btn').click()");
        await waitFor("!!document.querySelector('.modal-backdrop:not(.hidden) .settings-window')");
        // The open just above asked for /api/auth/status, and api.js shares one GET's answer for a second (SHARE_MS): wait it out so
        // this open makes its own request for the wrapper below to see (on a fast run it came within the second, 2026-12-13).
        await delay(1200);
        authStatusDelay = 600;
        try {
          await js(`(() => {
            window.__authAnswered = false;
            window.__authRequested = false;
            window.__settingsOriginalFetch = window.fetch;
            window.fetch = async function (...args) {
              const authStatus = new URL(args[0] instanceof Request ? args[0].url : args[0], location.href).pathname === '/api/auth/status';
              if (authStatus) window.__authRequested = true;
              const response = await window.__settingsOriginalFetch.apply(this, args);
              if (authStatus) {
                // Wait for the body too so the pending open can resume before the assertion.
                // api.js reads a clone of a shared GET, so mark the clones' bodies too.
                const mark = res => { const json = res.json.bind(res); res.json = async () => { const body = await json(); window.__authAnswered = true; return body; }; return res; };
                const clone = response.clone.bind(response);
                response.clone = () => mark(clone());
                mark(response);
              }
              return response;
            };
            document.querySelector('.sidebar-settings-btn').click();
          })()`);
          await waitFor("window.__authRequested === true");
          await js(`document.querySelector(".settings-titlebar-btn[title='Close']").click()`);
          await waitFor("window.__authAnswered === true");
          assert.ok(await js("!document.querySelector('.modal-backdrop:not(.hidden) .settings-window')"),
            "desktop a Settings open cancelled before it loads stays closed");
        } finally {
          authStatusDelay = 0;
          await js(`(() => {
            if (window.__settingsOriginalFetch) window.fetch = window.__settingsOriginalFetch;
            delete window.__settingsOriginalFetch;
            delete window.__authRequested;
            delete window.__authAnswered;
          })()`);
        }
      }
    }
    win.setContentSize(1440, 900);
    const navigationWriteBaseline = writes.length;
    await navigate("home");
    // The Bots pages of Settings (above) are read with the Bots fixtures on, which know no Kip. A read of him in that time answers 404, and the
    // page goes by it until its next read, 30 s later: he is read again now, so the sidebar's rows below do not depend on where that timer stands.
    await js("import('/static/js/kipCompanion.js').then(async m => { await m.refreshCompanion(); await m.refreshCompanion(); return true; })");
    await waitFor("document.querySelectorAll('.nc-cards .nc-card').length > 0");
    // Home lists only the three newest chats, and Forge sessions from earlier
    // checks are newer than this plain chat, so open it from the Chats list;
    // Home's own rows are covered by the Home checks above.
    await navigate("chat");
    await waitFor("!!document.querySelector('.session-item[data-session-id=s1]')");
    await js("document.querySelector('.session-item[data-session-id=s1]').click()");
    await waitFor("document.querySelectorAll('#chat-messages .msg').length === 2");
    await delay(400);
    await capture("desktop-conversation");
    // -- Composer history and the terminal chat style (2026-09-25).
    const lastUserText = await js("[...document.querySelectorAll('#chat-messages .msg.user .msg-body')].at(-1)._rawText");
    const key = (name) => js(`(() => { const i = document.querySelector('#chat-input'); i.focus(); i.dispatchEvent(new KeyboardEvent('keydown', { key: '${name}', bubbles: true, cancelable: true })); return i.value; })()`);
    await js("(() => { const i = document.querySelector('#chat-input'); i.value = ''; })()");
    assert.equal(await key('ArrowUp'), lastUserText, "Up on an empty composer recalls the last message");
    assert.equal(await key('ArrowUp'), lastUserText, "Up stops at the oldest message");
    assert.equal(await key('ArrowDown'), '', "Down returns to what was being typed");
    await js("(() => { const i = document.querySelector('#chat-input'); i.value = 'half typed'; })()");
    assert.equal(await key('ArrowUp'), 'half typed', "Up never replaces text being typed");
    await js("(() => { const i = document.querySelector('#chat-input'); i.value = ''; })()");
    await js("import('/static/js/appearance.js').then((m) => m.updateAppearance({ chatStyle: 'terminal' }))");
    assert.equal(await js("document.documentElement.dataset.chatStyle"), 'terminal');
    assert.ok(await js("/Cascadia|Consolas/.test(getComputedStyle(document.querySelector('#chat-messages')).fontFamily)"), "Terminal style is monospace");
    assert.equal(await js("getComputedStyle(document.querySelector('#chat-messages .msg.user .msg-body')).backgroundColor"), 'rgba(0, 0, 0, 0)', "No bubble in terminal style");
    assert.ok(await js("getComputedStyle(document.querySelector('#chat-messages .msg.assistant'), '::before').content.includes('kairos')"), "Assistant turns carry a prompt label");
    assert.deepEqual(await overflow(), [], "terminal style overflow");
    await capture("desktop-conversation-terminal");
    await js("import('/static/js/appearance.js').then((m) => m.updateAppearance({ chatStyle: 'standard' }))");
    // The user's bubble is the gold gradient since 2026-11-17, so it is a background image, not a colour.
    assert.ok(await js("(() => { const s = getComputedStyle(document.querySelector('#chat-messages .msg.user .msg-body')); return s.backgroundImage !== 'none' || s.backgroundColor !== 'rgba(0, 0, 0, 0)'; })()"), "Standard style keeps the bubble");
    // -- Side-by-side chats (2026-09-25): open, drag and drop, swap, close.
    const mainId = await js("document.querySelector('.session-item.active')?.dataset.sessionId");
    const sideId = () => js("document.querySelector('.side-chat')?.dataset.sessionId || null");
    await js("import('/static/js/sideChat.js').then((m) => m.openSideChat('s2'))");
    await waitFor("document.querySelectorAll('.side-chat .side-messages .msg').length === 2");
    assert.ok(await js("document.querySelector('.chat-layout').classList.contains('has-side-chat')"));
    assert.equal(await js("document.querySelectorAll('#chat-messages .msg').length"), 2, "the main chat is untouched");
    assert.ok(await js("!!document.querySelector('.side-chat .side-messages-wrap .top-blur-layer')"), "the side chat has the shared top blur too");
    assert.ok(await js("(() => { const a = document.querySelector('#chat-main').getBoundingClientRect(), b = document.querySelector('.side-chat').getBoundingClientRect(); return a.width >= 380 && b.width >= 380 && a.right <= b.left + 1; })()"), "two readable columns side by side");
    assert.deepEqual(await overflow(), [], "side by side overflow");
    await capture("desktop-side-by-side");
    await js(`(() => { const main = document.querySelector('#chat-main'), box = main.getBoundingClientRect(), dt = new DataTransfer();
      dt.setData('application/x-jarvis-session', 's3');
      const at = { dataTransfer: dt, clientX: box.right - 40, clientY: box.top + 200, bubbles: true, cancelable: true };
      main.dispatchEvent(new DragEvent('dragover', at)); window.__hintShown = document.querySelector('.side-chat-drop-hint').classList.contains('active');
      main.dispatchEvent(new DragEvent('drop', at)); })()`);
    assert.equal(await js("window.__hintShown"), true, "dragging a chat over the right half shows where it will land");
    await waitFor("document.querySelector('.side-chat')?.dataset.sessionId === 's3'");
    await js(`import('/static/js/sideChat.js').then((m) => m.openSideChat('${mainId}', { quiet: true }))`);
    await delay(150);
    assert.equal(await sideId(), 's3', "the chat already open in the main pane is not opened twice");
    await js("document.querySelector('.side-chat-promote').click()");
    await waitFor(`document.querySelector('.side-chat')?.dataset.sessionId === '${mainId}' && document.querySelector('.session-item.active')?.dataset.sessionId === 's3'`);
    assert.equal(await js("document.querySelector('.session-item.active')?.dataset.sessionId"), 's3', "Make main swaps the two chats");
    await js("document.querySelector('.side-chat-close').click()");
    assert.equal(await sideId(), null);
    assert.equal(await js("document.querySelector('.chat-layout').classList.contains('has-side-chat')"), false);
    assert.equal(await js("localStorage.getItem('jarvis:side-chat')"), null, "a closed side chat does not come back");
    // The side browser shares this right-hand region; capture its own toolbar.
    await js("import('/static/js/browserPane.js').then((m) => m.openBrowser('about:blank'))");
    await waitFor("!!document.querySelector('.browser-panel .browser-toolbar')");
    assert.deepEqual(await overflow(), [], "side browser chrome overflow");
    await capture("desktop-side-browser");
    await js("import('/static/js/browserPane.js').then((m) => m.closeBrowser())");
    // -- Find in chat (Ctrl+F, 2026-09-25).
    await js("document.dispatchEvent(new KeyboardEvent('keydown', { key: 'f', ctrlKey: true, bubbles: true, cancelable: true }))");
    assert.equal(await js("document.querySelector('.chat-find').hidden"), false, "Ctrl+F opens the find bar");
    assert.equal(await js("document.activeElement.classList.contains('chat-find-input')"), true);
    const expected = await js("[...document.querySelectorAll('#chat-messages .msg-body')].map((b) => b.textContent.toLowerCase().split('workspace').length - 1).reduce((a, b) => a + b, 0)");
    assert.ok(expected >= 2, "the fixture chat mentions the word more than once");
    const findKey = (extra = '') => js(`document.querySelector('.chat-find-input').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true ${extra} }))`);
    await js("document.querySelector('.chat-find-input').value = 'Workspace'");
    await findKey();
    assert.equal(await js("document.querySelector('.chat-find-count').textContent"), `${expected} of ${expected}`, "every match is found, case-insensitively, starting from the latest");
    assert.equal(await js("CSS.highlights.get('chat-find').size"), expected);
    await findKey();
    assert.equal(await js("document.querySelector('.chat-find-count').textContent"), `1 of ${expected}`, "Enter wraps around");
    await findKey(", shiftKey: true");
    assert.equal(await js("document.querySelector('.chat-find-count').textContent"), `${expected} of ${expected}`, "Shift+Enter goes back");
    assert.equal(await js("document.querySelectorAll('#chat-messages mark, #chat-messages .chat-find-hit').length"), 0, "the transcript's HTML is not rewritten");
    await capture("desktop-chat-find");
    await js("document.querySelector('.chat-find-input').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))");
    assert.equal(await js("document.querySelector('.chat-find').hidden"), true, "Esc closes it");
    assert.equal(await js("CSS.highlights.has('chat-find')"), false, "and clears the highlights");
    // Desktop redesign (2026-10-28): the header's history button opens the history popout; the
    // in-chat panel stays shut on desktop. Filters, Chats/Projects and Escape are checked here.
    await js("document.querySelector('#chat-history-toggle').click()");
    await waitFor("!!document.querySelector('#rd-history .rd-history-open')");
    assert.equal(await js("document.querySelector('#chat-sessions').inert"), true, 'Desktop history is the popout, not the in-chat panel');
    assert.equal(await js("document.querySelector('#chat-history-toggle').getAttribute('aria-expanded')"), 'true', 'The history button reports the open popout');
    assert.ok(await js("(() => { const p = document.querySelector('#rd-history'), r = p.getBoundingClientRect(); return Math.round(r.top) === 12 && Math.round(innerHeight - r.bottom) === 12; })()"), 'The history panel keeps the sidebar\'s 12px gap at the top and bottom (no title bar above it any more, 2026-11-24)');
    assert.equal(await js("getComputedStyle(document.querySelector('.chat-history-close')).display"), 'none', 'Drawer close control stays mobile-only');
    assert.ok(await js("[...document.querySelectorAll('#rd-history .rd-history-filters button')].map(b => b.dataset.filter).join() === 'all,working,needs,pinned'"), 'History filters: All, Working, Needs you, Pinned');
    assert.ok(await js("Number(document.querySelector('#rd-history [data-filter=all] small').textContent) === document.querySelectorAll('#rd-history .rd-history-open').length"), 'All counts every listed chat');
    await js("document.querySelector('#rd-history [data-filter=pinned]').click()");
    assert.ok(await js("[...document.querySelectorAll('#rd-history .rd-history-name-line')].every(n => !!n.querySelector('.rd-history-star')) && Number(document.querySelector('#rd-history [data-filter=pinned] small').textContent) === document.querySelectorAll('#rd-history .rd-history-open').length"), 'Pinned shows only starred chats');
    await js("{ document.querySelector('#rd-history [data-filter=all]').click(); const s = document.querySelector('#rd-history .rd-history-search'); s.value = 'zzzz-no-such-chat'; s.dispatchEvent(new Event('input')) }");
    assert.ok(await js("document.querySelectorAll('#rd-history .rd-history-open').length === 0 && !!document.querySelector('#rd-history .rd-history-empty')"), 'Search narrows the list and says when nothing matches');
    await js("{ const s = document.querySelector('#rd-history .rd-history-search'); s.value = ''; s.dispatchEvent(new Event('input')) }");
    // The Chats list (Chats spec item 8; David, 2026-12-16): a 330 px card in the sidebar's glass (tint, blur, shadow), one row
    // at the top with the Chats / Projects switch at the left and Keep open, New chat and Close at the right, no "Chats" title;
    // the search box, the filters and the list under that row; sentence-case groups, 46 px rows with "model · state" and a
    // menu button on each, and no text star in a title.
    const listLook = await js(`(() => { const p = document.querySelector('#rd-history'), row = p.querySelector('.rd-history-open'), more = p.querySelector('.rd-history-more');
      return { width: Math.round(p.getBoundingClientRect().width), row: Math.round(row.getBoundingClientRect().height), more: getComputedStyle(more).opacity,
        group: getComputedStyle(p.querySelector('.rd-history-group')).textTransform,
        stars: [...p.querySelectorAll('.rd-history-name')].some(n => n.textContent.includes('★')), search: !!p.querySelector('.rd-history-searchbox svg'),
        glass: /blur/.test(getComputedStyle(p).backdropFilter), shadow: getComputedStyle(p).boxShadow !== 'none', pad: getComputedStyle(p).padding, mark: Math.round(p.querySelector('.model-mark')?.getBoundingClientRect().width || 18),
        dots: more.querySelectorAll('svg circle').length, corner: getComputedStyle(p).borderTopLeftRadius, rowRadius: getComputedStyle(p.querySelector('.rd-history-row')).borderTopLeftRadius,
        groupLook: (g => [g.fontSize, g.paddingTop, g.paddingLeft])(getComputedStyle(p.querySelector('.rd-history-group'))),
        searchBox: (b => [Math.round(b.getBoundingClientRect().height), getComputedStyle(b).borderTopLeftRadius])(p.querySelector('.rd-history-searchbox')),
        tab: Math.round(p.querySelector('.rd-history-tab').getBoundingClientRect().height), filter: Math.round(p.querySelector('.rd-history-filters button').getBoundingClientRect().height) }; })()`);
    assert.deepEqual(listLook, { width: 330, row: 46, more: '1', group: 'none', stars: false, search: true,
      glass: true, shadow: true, pad: '12px 10px 10px', mark: 18, dots: 3, corner: '12px', rowRadius: '12px', groupLook: ['11.5px', '12px', '10px'], searchBox: [34, '12px'], tab: 26, filter: 26 },
      `The Chats list (${JSON.stringify(listLook)})`);
    const listHead = await js(`(() => { const p = document.querySelector('#rd-history'), head = p.querySelector('.rd-history-head'), mid = n => { const r = n.getBoundingClientRect(); return Math.round(r.top + r.height / 2); },
      shown = [...head.children].filter(n => n.getClientRects().length), box = n => n.getBoundingClientRect(), below = n => Math.round(box(n).top) >= Math.round(box(head).bottom) - 1;
      return { order: shown.map(n => n.classList.contains('rd-history-switch') ? 'switch' : n.classList.contains('rd-history-keep') ? 'keep' : n.classList.contains('rd-history-new') ? 'new' : n.getAttribute('aria-label') === 'Close chat history' ? 'close' : n.className),
        oneRow: new Set(shown.map(mid)).size === 1, leftToRight: shown.every((n, i) => !i || box(n).left >= box(shown[i - 1]).right),
        switchLeft: Math.round(box(shown[0]).left - box(head).left) <= 4, closeRight: Math.round(box(head).right - box(shown.at(-1)).right) <= 4, fits: head.scrollWidth <= head.clientWidth,
        title: [...p.querySelectorAll('h1, h2, h3, .rd-history-title')].filter(n => n.getClientRects().length).map(n => n.textContent),
        chatsOutsideSwitch: [...p.querySelectorAll('.rd-history-head *')].filter(n => !n.closest('.rd-history-switch') && n.getClientRects().length && n.textContent.trim() === 'Chats').length,
        label: p.getAttribute('aria-label'), under: [p.querySelector('.rd-history-searchbox'), p.querySelector('.rd-history-filters'), p.querySelector('.rd-history-body')].map(below) }; })()`);
    assert.deepEqual(listHead, { order: ['switch', 'keep', 'new', 'close'], oneRow: true, leftToRight: true, switchLeft: true, closeRight: true, fits: true, title: [], chatsOutsideSwitch: 0, label: 'Chats', under: [true, true, true] },
      `The Chats list's top row: the switch at the left, Keep open, New chat and Close at the right, no title; the search, filters and list under it (${JSON.stringify(listHead)})`);
    await capture('desktop-chat-history');
    await js("document.querySelector('#rd-history .rd-history-tab[data-mode=projects]').click()");
    await waitFor("!!document.querySelector('#rd-history .rd-history-project, #rd-history .rd-history-empty')");
    if (await js("!!document.querySelector('#rd-history .rd-history-project')")) {
      await js("document.querySelector('#rd-history .rd-history-project').click()");
      await waitFor("!!document.querySelector('#rd-history .rd-history-files') && !!document.querySelector('#rd-history .rd-history-back')");
      await js("document.querySelector('#rd-history .rd-history-back').click()");
    }
    await js("document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))");
    await waitFor("!document.querySelector('#rd-history') && document.activeElement === document.querySelector('#chat-history-toggle')");
    assert.equal(writes.length, navigationWriteBaseline, "Navigation must not write data");
    await js("document.querySelector('#model-picker-btn').click()");
    await capture("desktop-model-menu");
    if (await js("document.documentElement.classList.contains('kairos-redesign')")) {
      assert.ok(await js("!!document.querySelector('#model-picker-menu .rd-model-search-row input') && !!document.querySelector('#model-picker-menu .rd-model-group')"), 'Desktop model picker has search and endpoint groups');
      assert.equal(await js("document.querySelector('#model-picker-menu .model-manage-item').textContent"), 'Manage models');
      // The card (David, 2026-10-28): connections beside one connection's models, at most 540 by 440.
      assert.ok(await js("(() => { const m = document.querySelector('#model-picker-menu'), r = m.getBoundingClientRect(), rail = m.querySelector('.rd-mp-rail').getBoundingClientRect(), pane = m.querySelector('.rd-mp-pane').getBoundingClientRect(); return r.width <= 541 && r.height <= 441 && rail.right <= pane.left + 1 && Math.abs(rail.top - pane.top) < 2 && !!m.querySelector('.rd-mp-rail .model-connection-item.active'); })()"), 'Desktop model picker is a two-column card');
      // 2.4.0 prompt bar: published effort levels are the model button's popup under the bar (modelEffortPopup.js), not a row in
      // this menu, which now opens from the card's All models row.
      assert.ok(await js("!document.querySelector('#model-picker-menu .model-effort-row')"), 'No effort row in the desktop model menu');
      assert.ok(await js("!!document.querySelector('.chat-under .chat-header-model.rd-in-composer #chat-model-btn')"), 'The model button sits in the row under the prompt bar');
      assert.ok(await js("!document.querySelector('#model-picker-btn').getClientRects().length"), 'The old picker button is hidden on a desktop');
    }
    const menuFits = await js("(() => {const r=document.querySelector('#model-picker-menu').getBoundingClientRect(); return r.left>=0 && r.right<=innerWidth && r.top>=0 && r.bottom<=innerHeight})()");
    assert.ok(menuFits, "Model menu fits viewport");
    // Every popup shares one flat surface (no sheen), and the composer's
    // menus open fully above it rather than over its text box.
    // The point is that every popup shares ONE surface, not that the radius
    // is any particular number: the mobile redesign moved popups from 14px
    // to 20px on purpose. Take the radius from the model menu and hold the
    // others to it, so a future restyle moves them together or fails here.
    const popupRadius = await js("getComputedStyle(document.querySelector('#model-picker-menu')).borderRadius");
    // Chat popups round (2026-11-24): the popup family is the card role (the sharp board of 2026-10-28 is gone). The card's
    // number comes from the corner scale (2026-12-10: 16px on desktop, kairos-theme.css --k-r-card), so read the role.
    const cardRadius = await js("getComputedStyle(document.querySelector('#model-picker-menu')).getPropertyValue('--rd-r-card').trim()");
    assert.equal(popupRadius, cardRadius, `Popups take the card radius (got ${popupRadius}, card ${cardRadius})`);
    const popupLook = `(m => { const s = getComputedStyle(m); const r = m.getBoundingClientRect(); const c = document.querySelector('.chat-input-bar').getBoundingClientRect(); const t = document.querySelector('.chat-input-bar textarea').getBoundingClientRect(); /* The redesign anchors the menu to the pill inside the bar, so it may touch the bar's border; it must never cover the text box. */ const clear = r.bottom <= t.top || r.top >= t.bottom || r.right <= t.left || r.left >= t.right; return s.backgroundImage === 'none' && s.borderRadius === ${JSON.stringify(popupRadius)} && r.bottom <= c.top + 4 && clear; })`;
    assert.ok(await js(popupLook + "(document.querySelector('#model-picker-menu'))"), "Model menu: shared popup look, above the composer");
    await js("document.body.click(); document.querySelector('#overflow-plus-btn').click()");
    // 2026-10-23: the DeskModelPicker board gives the model picker its own 24px radius; the other popups keep sharing one radius.
    const sharedRadius = await js("getComputedStyle(document.querySelector('#overflow-menu')).borderRadius");
    assert.equal(sharedRadius, popupRadius, `The + menu shares the popups' radius (got ${sharedRadius})`);
    assert.ok(await js(popupLook.split(popupRadius).join(sharedRadius) + "(document.querySelector('#overflow-menu'))"), "+ menu: shared popup look, above the composer");
    assert.ok(await js("[...document.querySelectorAll('.chat-input-bar button')].filter(b => !b.closest('#overflow-menu')).every(b => !b.classList.contains('chat-computer-toggle') && b.id !== 'chat-compact' && !['Capture screen', 'Computer', 'Compact'].includes(b.title) && !['Capture screen', 'Computer', 'Compact'].includes(b.textContent.trim()) && b.getAttribute('aria-label') !== 'Capture from this device')"), "Capture screen, Computer and Compact are absent from the composer bar outside the + menu");
    // The + card (Chats spec 2026-12-16): each row is its name, a few faint words and, at the right, a key, "On" or a value.
    const plusName = "(b => b.querySelector(':scope > span').textContent.trim())";
    assert.ok(await js(`[...document.querySelectorAll('#overflow-menu .overflow-menu-item')].some(b => ${plusName}(b) === 'Screenshot' && !b.hidden)`), "+ card always contains Screenshot");
    assert.deepEqual(await js(`[...document.querySelectorAll('#overflow-menu .overflow-menu-item:not(.rd-chat-dictation-action):not(.chat-plus-connector)')].map(${plusName})`), ['Files and folders', 'Screenshot', 'Agent', 'Skill', 'Vault note', 'Documents', 'Web', 'Computer', 'Bot', 'Workspace', 'Design mode', 'Permissions', 'Compact', 'Manage connectors'], "+ card rows in the spec's order (Bot first under This chat, Chats and bots additions, board Bot-plus; Dictate left it 2026-11-30: it is a round button beside Send; the phone-only Dictate action is excluded)");
    assert.deepEqual(await js("[...document.querySelectorAll('#overflow-menu .overflow-menu-heading')].map(n => n.textContent)"), ['Add', 'From your tabs', 'Let Kairos use', 'This chat', 'Connectors'], "+ card sections: Add, From your tabs, Let Kairos use, This chat, Connectors");
    assert.deepEqual(await js("[...document.querySelectorAll('#overflow-menu .overflow-menu-item')].filter(b => ['Agent', 'Skill', 'Screenshot'].includes(b.querySelector(':scope > span').textContent.trim())).map(b => [b.querySelector('.chat-plus-words').textContent, b.querySelector('.chat-plus-end').textContent])"), [['Capture the screen', ''], ['Mention an agent', '@'], ['Use a skill', '/']], "+ card rows carry their few words and the keys the app binds");
    const plusBox = await js("(() => { const m = document.querySelector('#overflow-menu').getBoundingClientRect(), b = document.querySelector('.chat-input-bar').getBoundingClientRect(), r = document.querySelector('#overflow-menu .chat-plus-row:not([hidden])').getBoundingClientRect(); return { width: Math.round(m.width - b.width), left: Math.round(m.left - b.left), gap: Math.round(b.top - m.bottom), height: m.height, row: Math.round(r.height) }; })()");
    assert.ok(Math.abs(plusBox.width) <= 1 && Math.abs(plusBox.left) <= 1 && Math.abs(plusBox.gap - 6) <= 1 && plusBox.height <= 372 && plusBox.row === 36, `+ card: as wide as the prompt bar, lined up with it, 6 px above, at most 372 px tall, 36 px rows (${JSON.stringify(plusBox)})`);
    assert.equal(await js("document.querySelector('#overflow-menu .chat-plus-row.is-first') === document.querySelector('#overflow-menu .chat-plus-row:not([hidden])')"), true, "+ card: the first row is highlighted on open");
    await js("document.querySelector('#overflow-menu .chat-plus-row').focus()");
    for (const ch of 'web') await js(`document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: '${ch}', bubbles: true, cancelable: true }))`);
    assert.deepEqual(await js(`({ rows: [...document.querySelectorAll('#overflow-menu .chat-plus-row')].filter(b => b.getClientRects().length).map(${plusName}), sections: [...document.querySelectorAll('#overflow-menu .overflow-menu-heading')].filter(n => !n.hidden).map(n => n.textContent), typed: document.querySelector('#chat-input').value.endsWith('web') })`), { rows: ['Web'], sections: ['Let Kairos use'], typed: true }, "+ card: typing narrows the rows and hides sections with no match; the letters go into the prompt");
    for (let i = 0; i < 3; i++) await js("document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Backspace', bubbles: true, cancelable: true }))");
    assert.equal(await js("[...document.querySelectorAll('#overflow-menu .chat-plus-filtered')].length"), 0, "+ card: Backspace brings the rows back");
    assert.ok(await js("!document.querySelector('#overflow-menu').contains(document.querySelector('#chat-openmic')) && document.querySelector('.chat-input-right').contains(document.querySelector('#chat-openmic'))"), "Open Mic is a round button beside Send on the desktop, no longer a row in the + menu (2026-11-30)");
    assert.ok(await js("[...document.querySelectorAll('#overflow-menu .overflow-menu-item[hidden]')].every(b => getComputedStyle(b).display === 'none')"), "Hidden + menu items leave no gaps");
    await capture("desktop-plus-menu");
    await js("document.body.click()");
    // The permission pill (desktop redesign) opens its own menu above the composer, one row per
    // mode with the saved one checked; Escape closes it.
    await js("document.getElementById('chat-permission-pill').click()");
    assert.ok(await js("(() => { const m = document.getElementById('chat-permission-menu'); const c = document.querySelector('.chat-input-bar').getBoundingClientRect(); return !m.classList.contains('hidden') && m.querySelectorAll('.chat-permission-choice').length === document.getElementById('chat-permission-mode').options.length && m.querySelector('[aria-checked=true]') && m.getBoundingClientRect().bottom <= c.top; })()"), "Permissions open the app's menu above the composer");
    await capture("desktop-mode-menu");
    await js("document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))");
    assert.ok(await js("document.getElementById('chat-permission-menu').classList.contains('hidden')"), "Escape closes the permissions menu");
    // The halftone background: the sky behind a chat with messages, the figure
    // behind a new one; Home to Chat runs a view transition (app.js).
    assert.equal(await js("document.querySelector('.chat-layout > .chat-backdrop').dataset.scene"), "sky", "A chat with messages shows the halftone sky");
    await navigate("home");
    await delay(600);
    await js("window.__viewTransitions = 0; window.__startViewTransition = document.startViewTransition; document.startViewTransition = function (cb) { window.__viewTransitions++; return window.__startViewTransition.call(document, cb); }; true");
    await navigate("chat");
    await waitFor("document.querySelector('.chat-layout > .chat-backdrop')?.dataset.scene === 'figure' && Number(document.querySelector('.chat-layout > .chat-backdrop').dataset.drawMs) >= 0 && !document.documentElement.classList.contains('tab-transition')");
    assert.equal(await js("window.__viewTransitions"), 0, "Home to Chat is one surface: no view transition");
    const backdropMs = Number(await js("document.querySelector('.chat-layout > .chat-backdrop').dataset.drawMs"));
    console.log(`chat halftone draw: ${backdropMs} ms`);
    assert.ok(backdropMs < 400, "The chat halftone draws in under 400 ms (" + backdropMs + ")");
    await capture("desktop-chat-new-halftone");
    const forming = await js(`import('/static/js/chatContent.js').then(async (m) => {
      const text = 'Here:\\n\\n\\\`\\\`\\\`js\\nlet a = 1\\n\\\`\\\`\\\`\\n\\n| a | b |\\n|---|---|\\n| 1 | 2 |';
      const live = document.createElement('div');
      m.renderMessageBody(live, text, 's1', true, { live: true });
      const first = [...live.querySelectorAll('.chat-code-block, .chat-table-wrap')].map(n => n.classList.contains('is-forming'));
      const code = live.querySelector('.chat-code-block');
      await new Promise(r => setTimeout(r, 300));
      m.renderMessageBody(live, text + ' more', 's1', true, { live: true });
      // A finished block is kept as drawn while the reply streams (99cde433, 2026-12-12), so its animation simply runs on;
      // the last block is drawn again and resumes from where it was.
      const kept = live.querySelector('.chat-code-block') === code && code.classList.contains('is-forming');
      const resumed = parseInt(live.querySelector('.chat-table-wrap').style.animationDelay, 10);
      await new Promise(r => setTimeout(r, 700));
      m.renderMessageBody(live, text + ' done', 's1', true, { live: false });
      const settled = !live.querySelector('.is-forming');
      const history = document.createElement('div');
      m.renderMessageBody(history, text, 's1', true);
      m.renderMessageBody(history, text, 's1', true, { live: true });
      return JSON.stringify({ first, kept, resumed, settled, history: !history.querySelector('.is-forming') });
    })`);
    const formed = JSON.parse(forming);
    assert.deepEqual(formed.first, [true, true], "Code and tables form in mid-reply");
    assert.ok(formed.kept, "A finished block keeps forming, untouched, while the reply streams");
    assert.ok(formed.resumed <= -250, "A redrawn block resumes the forming animation (" + formed.resumed + ")");
    assert.ok(formed.settled, "Formed blocks settle");
    assert.ok(formed.history, "History never animates");
    await navigate("home");
    assert.equal(await js("window.__viewTransitions"), 0, "Chat to Home is one surface: no view transition");
    // Desktop Home has no hero any more: its halftone banner is parked out of sight (it paints on a phone, in the week card).
    // The halftone switch (appearance.js): two-tone in Color, transitions kept;
    // off means no chat halftone, no transition and a plain Home card; Image
    // and Shader don't offer it.
    const appearance = (patch) => js("import('/static/js/appearance.js').then(m => { m.updateAppearance(" + JSON.stringify(patch) + "); return document.documentElement.dataset.halftone; })");
    assert.equal(await appearance({ mode: "color", color: "#233447", halftone: true }), "on", "Color offers the halftone");
    await navigate("chat");
    assert.equal(await js("window.__viewTransitions"), 0, "Color: still no Home to Chat transition");
    await waitFor("Number(document.querySelector('.chat-layout > .chat-backdrop')?.dataset.drawMs) >= 0");
    assert.ok(await js("(() => { const c = document.querySelector('.chat-layout > .chat-backdrop canvas:last-child'); const [r, g, b] = c.getContext('2d').getImageData(4, 4, 1, 1).data; return b > r + 12; })()"), "Color's halftone is drawn in the theme's colors (cool Ocean, not the painting's warm tones)");
    await capture("desktop-chat-halftone-color");
    assert.equal(await appearance({ halftone: false }), "off", "The halftone switch turns off");
    assert.equal(await js("getComputedStyle(document.querySelector('.chat-layout > .chat-backdrop')).display"), "none", "No chat halftone when off");
    await navigate("home");
    assert.equal(await js("window.__viewTransitions"), 0, "No transition when off");
    assert.equal(await appearance({ mode: "shader", halftone: true }), "none", "Shader doesn't offer the halftone");
    assert.equal(await appearance({ mode: "default", halftone: true }), "on", "Back to Kairos");
    assert.equal(await appearance({ mode: "night", halftone: true }), "on", "Night offers the halftone (two-tone on its ground)");
    assert.equal(await appearance({ mode: "default", halftone: true }), "on", "Back to Kairos again");
    // Desktop Home has no hero any more: its halftone banner is parked out of sight (it paints on a phone, in the week card).
    await navigate("chat");
    assert.equal(await js("getComputedStyle(document.querySelector('.border-beam'),'::before').animationName"), "border-orbit");
    await js("document.querySelector('.border-beam').dataset.active='false'");
    assert.equal(await js("getComputedStyle(document.querySelector('.border-beam'),'::before').animationPlayState"), "paused");
    await js("document.querySelector('.border-beam').dataset.active='true'");
    await win.webContents.debugger.sendCommand("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
    assert.equal(await js("getComputedStyle(document.querySelector('.border-beam'),'::before').animationName"), "none");
    assert.ok(await js("parseFloat(getComputedStyle(document.querySelector('#sidebar')).transitionDuration) < .01"), "Reduced motion disables the rail transition");
    const transitionsBefore = await js("window.__viewTransitions");
    await navigate("home");
    await navigate("chat");
    assert.equal(await js("window.__viewTransitions"), transitionsBefore, "Reduced motion skips the Home and Chat transitions");
    await js("document.startViewTransition = window.__startViewTransition; true");
    const reducedCalendarWrites = writes.length;
    await navigate('calendar');
    await js("[...document.querySelectorAll('.cal-range-switch button')].find(b=>b.textContent==='Month').click()");
    await waitFor("[...document.querySelectorAll('.cal-day-panel-title')].some(n=>n.textContent==='Next 7 Days') && [...document.querySelectorAll('.cal-upcoming .card')].some(c=>c.textContent.includes('Review the course project'))");
    // The fixture item sits four hours ahead, which is tomorrow after 8 pm. Select the day that really holds it,
    // so the selected-day agenda is expected to show it at any time of day (the default selection is today).
    await js("import('/static/js/api.js').then(async m => { const t = new Date(); t.setHours(0, 0, 0, 0); const e = new Date(t); e.setDate(e.getDate() + 7); const items = await m.api('/api/calendar/events?start=' + encodeURIComponent(t.toISOString()) + '&end=' + encodeURIComponent(e.toISOString())); const day = new Date(items.find(i => i.id === 'tab-a1').start).toDateString(); document.querySelector('.cal-day[aria-label=\"' + day + '\"]').click(); })");
    await waitFor("!!document.querySelector('.cal-selected-agenda') && [...document.querySelectorAll('.cal-upcoming .card')].some(c=>c.textContent.includes('Review the course project')) && [...document.querySelectorAll('.cal-selected-agenda .card')].some(c=>c.textContent.includes('Review the course project'))");
    await js("{ const c=[...document.querySelectorAll('.cal-upcoming .card')].find(c=>c.textContent.includes('Review the course project')); window._reducedCalendarFade=false; c.animate=()=>{ window._reducedCalendarFade=true; return {finished:Promise.resolve()}; }; c.querySelector('input').click(); }");
    await waitFor("![...document.querySelectorAll('.cal-upcoming .card')].some(c=>c.textContent.includes('Review the course project'))");
    assert.equal(await js("window._reducedCalendarFade"), false, 'Reduced motion removes completed upcoming items without animation');
    assert.ok(await js("[...document.querySelectorAll('.cal-selected-agenda .cal-item-completed')].some(c=>c.textContent.includes('Review the course project') && c.querySelector('input').checked)"), 'Reduced motion keeps the completed selected-day item checked');
    mutate('/api/tab-school/assignments/a1', 'PATCH', { completed: false });
    writes.splice(reducedCalendarWrites);
    // Home's "Your models" shows each subscription's limits as the overlay does
    // (quotaReadings.js), once per account, with signed-out and stale states.
    await navigate("home");
    await waitFor("document.querySelectorAll('[data-card=usage] .nc-usage-row').length === 3");
    assert.ok(await js("(() => { const local = [...document.querySelectorAll('.nc-usage-row')].find(r => r.textContent.includes('Local workspace')); return local.textContent.includes('842K tokens in all') && !local.querySelector('[role=meter]'); })()"), 'The connected local model shows tokens, not a provider quota');
    assert.ok(await js("(() => { const c = [...document.querySelectorAll('.nc-usage-row')].find(r => r.textContent.includes('Claude')); return c.querySelectorAll('.nc-line').length === 2 && /weekly 61 percent, 5-hour 34 percent/.test(c.querySelector('svg').getAttribute('aria-label')); })()"), 'Each subscription shows its two windows once');
    assert.ok(await js("[...document.querySelectorAll('.nc-usage-row')].find(r => r.textContent.includes('Codex')).querySelector('svg').getAttribute('aria-label').includes('weekly 83 percent')"), 'Codex shows its weekly reading');
    await capture("desktop-home-limits");
    // Signed-out and partial readings on the usage card (the old Agents, Tool Store and waiting cards left Home).
    demoState.quotas = { providers: [
      { provider: "claude", status: "needs_sign_in", updated_at: 0, note: "", windows: [] },
      { provider: "codex", status: "ok", updated_at: Math.floor(Date.now() / 1000) - 3600, note: "", windows: [{ name: "5-hour", used_percent: 40, resets_at: Math.floor(Date.now() / 1000) + 600 }] },
    ], recorded: [] };
    await navigate("home");
    await waitFor("[...document.querySelectorAll('.nc-usage-row')].some(r => r.textContent.includes('Sign in to Claude Code'))");
    assert.ok(await js("[...document.querySelectorAll('.nc-usage-row')].find(r => r.textContent.includes('Codex')).textContent.includes('5-hour 40%')"), "The next reading shows");
    delete demoState.quotas;

    // Layout (layout.js): Agents sits third by default; a moved and a hidden
    // tab, and Home's order, apply live and survive a reload; resets restore.
    // Desktop redesign: the groups and order show in All tabs (#rd-all-tabs); #nav is the pinned strip.
    const navOrder = () => js("[...document.querySelectorAll('#rd-all-tabs .nav-item[data-tab]')].map(n => n.dataset.tab)");
    assert.deepEqual(await js("[...document.querySelectorAll('#nav .rd-pin')].map(n => n.dataset.tab)"), ['notes', 'library', 'calendar', 'email', 'tasks'], 'The default pinned strip (Bots has its own row, 2026-11-17)');
    // Home, Chats, then Bots for this admin (its label carries the waiting count); New chat left the group on 2026-11-17.
    // Kip has his own row between Chats and Bots (K2, 2026-12-04), named with his current name.
    assert.equal(await js("[...document.querySelectorAll('#rd-primary .nav-item')].map(n => n.dataset.tab)[2]"), 'kip', 'The Kip row is the third start row, between Chats and Bots');
    assert.deepEqual(await js("[...document.querySelectorAll('#rd-primary .nav-item:not([data-tab=kip])')].map(n => n.getAttribute('aria-label').replace(/,.*$/, ''))"), ['Home', 'Chats', 'Bots'], 'Start rows: Home, Chats, Bots');
    assert.ok(await js("(() => { const row = document.querySelector('#sidebar > #rd-search-row'); const s = row?.querySelector('#rd-search'); const f = document.querySelector('#sidebar-footer'); return !!s && row.nextElementSibling === f && s.getAttribute('aria-label') === 'Search' && row.contains(document.querySelector('#sidebar-toggle')) && row.getBoundingClientRect().bottom <= f.getBoundingClientRect().top + 1; })()"), 'Search, with the collapse button beside it, sits just above the line over All tabs');
    assert.ok(await js("[...document.querySelectorAll('#sidebar kbd')].every(k => !k.getClientRects().length) && getComputedStyle(document.querySelector('#rd-jump')).display === 'none' && !/Ctrl|⌘/.test(document.querySelector('#sidebar').innerText)"), 'No shortcut text shows in the desktop sidebar');
    assert.deepEqual((await navOrder()).slice(0, 3), ["home", "chat", "notes"], "Chats follows Home (Agents is the Bots mode now)");
    await js(`import('/static/js/layout.js').then(m => { const l = m.getLayout(); l.groups.main = ['home', 'notes', 'chat']; l.groups.workspace = l.groups.workspace.filter(t => t !== 'notes'); l.hiddenTabs = ['cookbook']; l.home = ['calendar', 'usage', 'vault', 'notes', 'library', 'mail', 'tasks']; l.hiddenHome = ['library', 'mail', 'tasks']; m.saveLayout(l); })`);
    await waitFor("document.querySelectorAll('#rd-all-tabs .nav-item[data-tab]')[1]?.dataset.tab === 'notes'");
    assert.ok(await js("!document.querySelector('#rd-all-tabs .nav-item[data-tab=cookbook]') && document.querySelector('.nc-grid > [data-card]').dataset.card === 'calendar'"), "Layout changes apply live (the Calendar card first); the cards that are off stay off");
    await win.loadURL(base);
    await waitFor("document.querySelectorAll('#rd-all-tabs .nav-item[data-tab]').length >= 9");
    assert.deepEqual((await navOrder()).slice(0, 4), ["home", "notes", "chat", "library"], "The sidebar layout survives a reload");
    await waitFor("document.querySelectorAll('.nc-grid > [data-card]').length === 4");
    assert.ok(await js("!document.querySelector('#rd-all-tabs .nav-item[data-tab=cookbook]') && document.querySelector('.nc-grid > [data-card]').dataset.card === 'calendar' && document.querySelector('[data-card=usage] h2').textContent === 'Model usage'"), "Home's layout survives a reload");
    // The Layout page lists every tab, with Home's switch locked on.
    await js("document.querySelector('.sidebar-settings-btn').click()");
    await waitFor("!!document.querySelector('.settings-nav-item[data-section=layout]')");
    await js("document.querySelector('.settings-nav-item[data-section=layout]').click()");
    await waitFor("document.querySelectorAll('.layout-item').length >= 17");
    assert.ok(await js("document.querySelector('.layout-item[data-id=home] .set-switch').disabled && document.querySelector('.layout-item[data-id=cookbook]').classList.contains('is-hidden')"), "The Layout page shows the layout, Home locked on");
    await capture("desktop-settings-layout");
    await js("document.querySelector('.layout-lists:not(.layout-pins) .layout-item[data-id=notes] .layout-move:nth-of-type(2)').click()");
    await waitFor("document.querySelectorAll('#rd-all-tabs .nav-item[data-tab]')[2]?.dataset.tab === 'notes'");
    // Pinned: unpin, add and move a pin from the Layout page; the strip follows live.
    await js("document.querySelector('#layout-pins [data-id=notes] .layout-unpin').click()");
    await waitFor("![...document.querySelectorAll('#nav .rd-pin')].some(n => n.dataset.tab === 'notes')");
    await js("{ const a = document.querySelector('#layout-pins .layout-pin-add'); a.value = 'tool-store'; a.dispatchEvent(new Event('change')) }");
    assert.ok(await js("![...document.querySelectorAll('#layout-pins .layout-pin-add option')].some(o => o.value === 'cookbook')"), 'A hidden tab is not offered as a pin');
    await waitFor("[...document.querySelectorAll('#nav .rd-pin')].at(-1)?.dataset.tab === 'tool-store'");
    await js("document.querySelector('#layout-pins [data-id=tool-store] .layout-move').click()");
    await waitFor("[...document.querySelectorAll('#nav .rd-pin')].at(-2)?.dataset.tab === 'tool-store'");
    // Top of the sidebar: add a tab under Home, Chats and Bots from the Layout page (2026-11-17); Home, Chats and Bots are never offered.
    assert.ok(await js("(() => { const o = [...document.querySelectorAll('#layout-top .layout-pin-add option')].map(o => o.value); return o.includes('email') && !o.includes('home') && !o.includes('chat') && !o.includes('botsHome'); })()"), 'The top offers any other tab');
    await js("{ const a = document.querySelector('#layout-top .layout-pin-add'); a.value = 'email'; a.dispatchEvent(new Event('change')) }");
    await waitFor("!!document.querySelector('#rd-primary .rd-top-cell[data-top=email]') && !!document.querySelector('#layout-top [data-id=email] .layout-unpin')");
    await capture("desktop-settings-layout-top");
    await js("document.querySelector('#layout-top [data-id=email] .layout-unpin').click()");
    await waitFor("!document.querySelector('#rd-primary .rd-top-cell')");
    await js("[...document.querySelectorAll('.set-section .btn')].filter(b => /^Reset (sidebar|Home)$/.test(b.textContent)).forEach(b => b.click())");
    await waitFor("[...document.querySelectorAll('#rd-all-tabs .nav-item[data-tab]')].slice(0, 3).map(n => n.dataset.tab).join() === 'home,chat,notes' && !!document.querySelector('#rd-all-tabs .nav-item[data-tab=cookbook]')");
    assert.ok(await js("!!document.querySelector('#rd-all-tabs .nav-item[data-tab=cookbook]')"), "Reset shows hidden tabs again");
    assert.deepEqual(await js("[...document.querySelectorAll('#nav .rd-pin')].map(n => n.dataset.tab)"), ['notes', 'library', 'calendar', 'email', 'tasks'], 'Reset sidebar restores the default pins');
    await js("document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))");
    // The strip's Edit is edit mode (tiles wiggle, a minus unpins); its Add or arrange link opens Settings > Layout.
    // All tabs opens beside the sidebar and closes on Escape.
    await js("document.querySelector('.rd-pins-edit').click()");
    await waitFor("document.querySelector('.rd-pins').classList.contains('is-editing') && document.querySelectorAll('.rd-pin-x').length === 5");
    await js("document.querySelector('.rd-pins-more').click()");
    await waitFor("!!document.querySelector('#layout-pins')");
    await js("document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))");
    await js("document.querySelector('.rd-pins-edit').click()");
    await waitFor("!document.querySelector('.rd-pins').classList.contains('is-editing') && !document.querySelector('.rd-pin-x')");
    await js("document.querySelector('#rd-all-tabs-btn').click()");
    try { await waitFor("!document.querySelector('#rd-all-tabs').hidden && document.querySelector('#rd-all-tabs-btn').getAttribute('aria-expanded') === 'true'"); }
    catch (error) {  // Diagnostics (2026-10-29): this step failed now and then when Escape left Settings open; say what was in the way
      console.log('ALLTABS', JSON.stringify(await js(`(() => { const b = document.querySelector('#rd-all-tabs-btn'); const r = b.getBoundingClientRect();
        const top = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
        return { rect: [r.x, r.y, r.width, r.height], size: [innerWidth, innerHeight], hidden: document.querySelector('#rd-all-tabs').hidden, expanded: b.getAttribute('aria-expanded'),
          top: top && (top.id || String(top.className) || top.tagName), mode: document.documentElement.dataset.appMode, view: document.getElementById('view-content')?.dataset.view,
          settings: !!document.querySelector('.settings-nav-item'), active: document.activeElement?.id || String(document.activeElement?.className),
          dialogs: [...document.querySelectorAll('dialog[open], [aria-modal=true]')].map(d => String(d.className) || d.id), body: String(document.body.className),
          confirm: [...document.querySelectorAll('.confirm-panel')].map(n => (n.parentElement?.className || '') + ' > ' + n.textContent.slice(0, 80)),
          menus: [...document.querySelectorAll('.custom-select-menu, .overflow-menu')].filter(m => !m.classList.contains('hidden')).map(m => String(m.className) + ' > ' + (m.parentElement?.className || '') + ' > ' + m.textContent.slice(0, 60)) }; })()`)));
      throw error;
    }
    await capture('desktop-all-tabs');
    await js("document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))");
    await waitFor("document.querySelector('#rd-all-tabs').hidden && document.activeElement === document.querySelector('#rd-all-tabs-btn')");
    await navigate("home");
    assert.deepEqual(await js("[...document.querySelectorAll('.nc-grid > [data-card]')].map(n => n.dataset.card)"), ['usage', 'calendar', 'vault'], "Reset Home restores the default cards");
    await navigate("home");
    // Desktop Home has no hero any more: its halftone banner is parked out of sight (it paints on a phone, in the week card).
    await capture("desktop-reduced-motion");
    await win.webContents.debugger.sendCommand("Emulation.setEmulatedMedia", { features: [] });
    const landingWriteBaseline = writes.length;
    await navigate("chat");
    assert.ok(await js("document.querySelector('#chat-main').classList.contains('is-empty') && !document.querySelector('.chat-welcome')"));
    // With the cards under it the composer sits in the upper half, above them (it is centered only when there are no cards).
    assert.ok(await js("(() => { const c = document.querySelector('.chat-input-bar').getBoundingClientRect(), b = document.querySelector('.nc-cards'); return !b || b.hidden || c.bottom <= b.getBoundingClientRect().top; })()"), 'New-chat composer sits above its cards');
  await js("window.originalComposer=document.querySelector('#chat-input'); originalComposer.value='A draft worth keeping'; document.querySelector('#chat-history-toggle').click()");
    await waitFor("!!document.querySelector('#rd-history')");
    assert.equal(await js("document.querySelector('#chat-history-toggle').getAttribute('aria-expanded')"), 'true');
    assert.equal(await js("document.querySelector('#chat-input')===window.originalComposer && originalComposer.value==='A draft worth keeping'"), true);
    assert.equal(await js("!!document.querySelector('.chat-history-goo-wrap')"), false, 'The popout opens without the old pill morph');
    // Keep open: on, a chat opened from the popout leaves it open; off, opening one closes it. Saved on this device.
    await js("document.querySelector('#rd-history .rd-history-keep:not(.ca-pick-all)').click()");
    assert.equal(await js("localStorage.getItem('kairos:history-keep-open')"), 'true', 'Keep open is remembered');
    await js("document.querySelector('#rd-history .rd-history-tab[data-mode=chats]').click()");
    await js("document.querySelector('#rd-history .rd-history-row:not(.is-forge) .rd-history-open').click()");
    await waitFor("document.querySelector('#chat-main')?.classList.contains('is-empty') === false");
    assert.ok(await js("!!document.querySelector('#rd-history')"), 'Keep open leaves the popout open after opening a chat');
    await js("document.querySelector('#rd-history .rd-history-keep:not(.ca-pick-all)').click()");
    await js("document.querySelector('#rd-history .rd-history-new').click()");
    await waitFor("!document.querySelector('#rd-history') && document.querySelector('#chat-main')?.classList.contains('is-empty')");
    await js("document.querySelector('#chat-history-toggle').click()");
    await waitFor("!!document.querySelector('#rd-history')");
    await navigate('notes');
    await navigate('chat');
    await js("document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))");
    await waitFor("!document.querySelector('#rd-history')");
    assert.equal(await js("document.querySelector('#chat-history-toggle').getAttribute('aria-expanded')"), 'false', 'Closed popout leaves the history button collapsed');
    // One single-line model control, the same height as the tools button beside it.
    assert.equal(await js("!!document.querySelector('#model-version-btn')"), false, 'Model and version are one control');
    // 2.4.0 prompt bar (Fable's design, David 2026-12-16): + alone on the bar's left; under the bar, the permission pill on the
    // left and the model button on the right, level with each other.
    assert.deepEqual(await js("[...document.querySelector('.chat-input-left').children].filter(n => n.getClientRects().length).map(n => n.matches('.overflow-wrapper:has(#overflow-plus-btn)') ? 'plus' : n.className)"), ['plus'], 'The bar reads + on the left');
    assert.ok(await js("!!document.querySelector('.chat-under-start .chat-permission-wrap #chat-permission-pill') && !!document.querySelector('.chat-under-end .chat-header-model #chat-model-btn')"), 'Permissions under the bar on the left, the model button on the right');
    assert.ok(await js("Math.abs(document.querySelector('#chat-model-btn').getBoundingClientRect().height - document.querySelector('#chat-permission-pill').getBoundingClientRect().height) <= 2"), 'Model and permission pills are level');
    assert.ok(await js("(() => { const r = document.querySelector('#chat-send').getBoundingClientRect(); const radius = parseFloat(getComputedStyle(document.querySelector('#chat-send')).borderTopLeftRadius); return Math.abs(r.width - r.height) <= 1 && radius >= r.width / 2 - 0.5; })()"), 'Send is a round button (since 2026-11-17; it was a rounded square)');
    // The start screen's prompt text rotates each time it opens (homeWords.js, David 2026-12-18); a chat's is the usual one.
    assert.ok(await js("import('/static/js/homeWords.js').then(m => (document.querySelector('#chat-main').classList.contains('is-empty') ? m.HOME_PLACEHOLDERS : ['Ask, build, or describe a change…']).includes(document.querySelector('#chat-input').placeholder))"), 'The prompt text');
    assert.notEqual(await js("getComputedStyle(document.querySelector('#chat-mic')).display"), 'none', 'Dictate is a round button beside Send on the desktop prompt (2026-11-30; it was in the + menu)');
    assert.ok(await js("document.querySelector('.chat-input-right').contains(document.querySelector('#chat-mic'))"), 'and it sits in the right-hand group of the prompt');
    assert.equal(await js("getComputedStyle(document.querySelector('#model-picker-label')).whiteSpace"), 'nowrap', 'Model label is one line');
    // The + sits on one centre line with Dictate and Send, on the row under the text (David 2026-12-16: it sat 2 px low).
    assert.deepEqual(await js("['#overflow-plus-btn', '#chat-mic', '#chat-send'].map(s => { const r = document.querySelector(s).getBoundingClientRect(); return Math.round(r.top + r.height / 2); }).filter((v, i, a) => Math.abs(v - a[0]) > 1)"), [],
      'The +, Dictate and Send share one centre line (the text is the row above them): ' + await js("JSON.stringify({ centres: ['#overflow-plus-btn', '#chat-mic', '#chat-send'].map(s => { const r = document.querySelector(s).getBoundingClientRect(); return [s, Math.round(r.top + r.height / 2), Math.round(r.height)]; }), view: document.body.dataset.view || location.pathname, composer: document.querySelector('#chat-input')?.closest('form, .chat-input-wrap, .chat-composer')?.className || '', width: innerWidth, value: document.querySelector('#chat-input').value.length })"));
    // The project under the bar opens a menu: No project and each project, the current one checked (David 2026-12-16).
    assert.equal(await js("document.querySelector('.chat-under-start .chat-project-wrap > button.chat-prompt-project')?.getAttribute('aria-haspopup')"), 'menu', 'The project under the bar is a menu button');
    await js("document.querySelector('.chat-prompt-project').click()");
    await waitFor("!document.querySelector('#chat-project-menu').classList.contains('hidden') && document.querySelectorAll('#chat-project-menu .chat-project-choice').length >= 2");
    assert.deepEqual(await js("(() => { const rows = [...document.querySelectorAll('#chat-project-menu .chat-project-choice')]; return [rows[0].textContent.trim(), rows.filter(r => r.getAttribute('aria-checked') === 'true').length]; })()"), ['No project', 1], 'No project first, one checked');
    await capture('desktop-project-menu');
    await js("document.querySelector('.chat-prompt-project').click()");
    await waitFor("document.querySelector('#chat-project-menu').classList.contains('hidden')");
    // Keyboard: ArrowDown on the model button opens its popup with focus inside; Escape closes it and returns focus.
    await js("document.querySelector('#chat-model-btn').focus(); document.querySelector('#chat-model-btn').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }))");
    await waitFor("!document.querySelector('.chat-under .mep-pop').hidden && document.querySelector('.chat-under .mep-pop').contains(document.activeElement)");
    await js("document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))");
    await waitFor("document.querySelector('.chat-under .mep-pop').hidden && document.activeElement === document.querySelector('#chat-model-btn')");
    await js("document.querySelector('#chat-history-toggle').click(); document.querySelector('.chat-phone-tools > button').click(); [...document.querySelectorAll('.chat-phone-tools .overflow-menu-item')].find(b => b.textContent.trim() === 'New chat').click();");
    assert.equal(writes.length, landingWriteBaseline, 'New-chat landing and history navigation do not create sessions');
    win.setContentSize(390, 844);
    await delay(300);
    await js("document.querySelector('#chat-history-toggle').click()");
    assert.equal(await js("document.querySelector('#chat-sessions').inert"), false);
    await capture('mobile-chat-history');
    await js("document.querySelector('.chat-history-close').click()");
    // The phone conversation hides its title button; focus returns to the tools capsule that opened history.
    assert.ok(await js("document.activeElement === document.querySelector('.chat-phone-tools > button')"));
    assert.equal(await js("document.querySelector('#chat-sessions').inert"), true);
    win.setContentSize(1440, 900);
    await navigate("notes");
    await js("document.querySelector('#notes-list input[type=checkbox]').click()");
    await delay(100);
    assert.equal(writes.at(-1).method, "PATCH");
    assert.equal(JSON.parse(writes.at(-1).body).completed, true);
    sessionDelay = 300;
    await js("void import('/static/js/app.js').then(m => m.switchTab('chat'))");
    await waitFor("!!document.querySelector('.border-beam')");
    await navigate("notes");
    await delay(500);
    assert.equal(await js("document.querySelector('#view-content').dataset.view"), "notes");
    assert.equal(await js("document.querySelector('.view-header h2').textContent"), "Notes");
    const desktopNotesTitle = await js(`(() => {
      const title = document.querySelector('.view-header h2'), view = document.querySelector('#view-content');
      const box = title.getBoundingClientRect(), edge = view.getBoundingClientRect(), style = getComputedStyle(title);
      return { left: box.left - edge.left, top: box.top - edge.top, fontSize: style.fontSize, lineHeight: style.lineHeight };
    })()`);
    sessionDelay = 0;
    // 2026-10-25 (David): on desktop the page header (title, description, top buttons) sits on the page, with no
    // container behind it, in every tab and every appearance mode: nothing between it and #view-content paints.
    for (const mode of ["night", "default", "color", "image", "shader"]) {
      await js("import('/static/js/appearance.js').then(m => m.updateAppearance(" + JSON.stringify({ mode }) + "))");
      for (const tab of ["notes", "library", "calendar", "tasks", "email", "tool-store", "cookbook", "school"]) {
        await navigate(tab); await delay(300);
        const boxes = await js(`(() => { const out = []; for (let n = document.querySelector('#view-content .view-header'); n && n.id !== 'view-content'; n = n.parentElement) { const s = getComputedStyle(n); if (s.backgroundColor !== 'rgba(0, 0, 0, 0)' || s.backgroundImage !== 'none' || parseFloat(s.borderTopWidth) || parseFloat(s.borderBottomWidth) || s.boxShadow !== 'none' || (s.backdropFilter && s.backdropFilter !== 'none')) out.push(String(n.className)); } return out; })()`);
        assert.deepEqual(boxes, [], "desktop " + tab + " page header has no container in " + mode);
        if (tab === "calendar") {
          assert.deepEqual(await js(`(() => {
            const title = document.querySelector('.view-header h2'), view = document.querySelector('#view-content');
            const box = title.getBoundingClientRect(), edge = view.getBoundingClientRect(), style = getComputedStyle(title);
            return { left: box.left - edge.left, top: box.top - edge.top, fontSize: style.fontSize, lineHeight: style.lineHeight };
          })()`), desktopNotesTitle, "desktop Calendar title matches Notes placement, size and baseline in " + mode);
          assert.ok(await js(`(() => {
            const header = document.querySelector('.cal-workspace > .view-header'), style = getComputedStyle(header);
            return style.position === 'static' && style.paddingBottom === '6px' && style.marginBottom === '4px' &&
              !header.querySelector('.cal-nav') && !!document.querySelector('.cal-grid-toolbar .cal-nav');
          })()`), "desktop Calendar header follows Notes spacing and keeps navigation in the toolbar");
        }
      }
    }
    await js("import('/static/js/appearance.js').then(m => m.updateAppearance({ mode: 'default' }))");
    await navigate("notes");
    await navigate("chat");
    assert.ok(await js("document.querySelector('#chat-main').classList.contains('is-empty')"));
    assert.equal(await js("document.querySelector('#brand .instance-badge')"), null, "the real app shows no instance badge");
    // Explicit opt-in only: these are actual renderer captures with synthetic
    // data. Neither the live backend nor personal screenshots are a source. Every one of them is taken in part 1.
    if (updateChatImage && !updateDocImages) fs.copyFileSync(path.join(output, 'desktop-conversation.png'), path.join(root, 'docs', 'img', 'chat.png'));
    if (updateDocImages) {
      const mapping = { home: "desktop-home", chat: "desktop-conversation", "chat-new": "desktop-chat-minimal", tasks: "desktop-tasks", vault: "desktop-vault", calendar: "desktop-calendar", notes: "desktop-notes", settings: "desktop-settings", library: "desktop-library", "sidebar-collapsed": "desktop-sidebar-collapsed" };
      for (const [name, source] of Object.entries(mapping)) fs.copyFileSync(path.join(output, source + ".png"), path.join(root, "docs", "img", name + ".png"));
    }
    // Part 2 checks the outside requests from its own start (at the website); this covers part 1's.
    assert.deepEqual([...new Set(outside.filter(u => !u.startsWith("https://api.github.com/repos/david-darr/kairos/releases/latest")))], [], "No outside requests but GitHub's release data (part 1)");
    partDone(1, ["artifact split/resize/persistence, maximize/Escape, retained tabs/renderers and overlays", "10 tabs desktop/mobile", "52px icon rail layout and animation", "sidebar persistence, keyboard, tooltips, mobile override", "vault search/read", "Settings and usable mobile forms", "Home chat link and model menu", "beam/core reduced motion", "centered new-chat composer", "independent history persistence, draft retention and mobile focus", "new-chat landing does not write data", "mocked note completion", "delayed navigation", "Agents roster, status, inbox, tabs and upkeep Undo"]);
    }  // ==== End of part 1

    if (inPart(2)) {  // ==== Part 2 of the full run: empty and dev states, builders, agent mentions, website and demo, Agents, Design and Makes, phone, app shell, Browse, shell speed
    demoState.empty = true;
    // The empty pass plays a development copy: its name on every page.
    await win.loadURL(base);
    await waitFor("document.querySelector('#brand .instance-badge')?.textContent === 'DEV'");
    assert.equal(await js("document.title"), "Kairos (dev)");
    for (const tab of ["home", "chat", "notes", "library", "calendar", "tasks", "email", "tool-store", "botsHome", "cookbook", "school"]) {
      await navigate(tab);
      if (tab === "home") await waitFor("!!document.querySelector('.nc-cards') && !document.querySelector('.nc-cards .skeleton')");
      assert.deepEqual(await overflow(), [], "empty " + tab);
    }
    // The desktop window's top edge (style.css .window-drag, 2026-11-24: the title bar is gone), checked by switching on the
    // desktop shell's class: the page starts at the top of the window, an empty clear strip along the edge drags the window,
    // nothing names the page or repeats the wordmark there, and Settings' dimming covers the edge (the window's own buttons
    // are drawn over the page by the window itself).
    win.setContentSize(1440, 900);
    await js("document.documentElement.classList.add('electron-shell')");
    await navigate("chat");
    const edge = await js("(() => { const s = document.getElementById('window-drag'), r = s.getBoundingClientRect(); return { top: r.top, height: r.height, right: r.right, w: innerWidth, region: getComputedStyle(s).webkitAppRegion, bg: getComputedStyle(s).backgroundColor, appTop: document.getElementById('app').getBoundingClientRect().top }; })()");
    assert.ok(edge.top === 0 && edge.height === 40 && edge.right === edge.w && edge.region === 'drag' && edge.bg === 'rgba(0, 0, 0, 0)', "A clear drag strip runs along the top edge " + JSON.stringify(edge));
    assert.equal(edge.appTop, 0, "The page starts at the top of the window");
    assert.equal(await js("!document.getElementById('titlebar') && !document.getElementById('titlebar-tab') && !document.getElementById('titlebar-brand')"), true, "There is no title bar, page name or second wordmark");
    assert.ok(await js("Math.abs(document.querySelector('.project-picker-wrap').getBoundingClientRect().bottom - document.querySelector('.chat-mobile-header').getBoundingClientRect().bottom) < 1.5 || getComputedStyle(document.getElementById('chat-sessions')).width === '0px'"), "Chat history and conversation headers line up");
    await capture("desktop-window-chat");
    await js("document.querySelector('.sidebar-settings-btn').click()");
    await waitFor("!!document.querySelector('.modal-backdrop:not(.hidden)')");
    assert.ok(await js("document.elementFromPoint(innerWidth - 60, 12).closest('.modal-backdrop') !== null"), "Settings' dimming covers the top edge too");
    await capture("desktop-window-settings");
    await js("document.querySelector('.settings-titlebar-btn[title=Close]').click()");
    await js("document.documentElement.classList.remove('electron-shell')");
    // Agent mentions use one renderer in the main, side and embedded chats.
    // Each action waits for its own request and each status for its own DOM.
    // They need the sample agents, so they run outside the empty pass, which
    // is restored for the checks after them.
    // Each brief validates required answers and uses the same one-shot chat
    // handoff at both viewport sizes. Synthetic writes are kept only here.
    const emptyBeforeBuilders = demoState.empty;
    demoState.empty = false;
    for (const [label, width, height] of [['desktop', 1440, 900], ['mobile', 390, 844]]) {
      win.setContentSize(width, height);
      for (const [kind, category, skill] of [['skill', 'Skills', 'build-skill'], ['mcp', 'Tools', 'build-mcp-server'], ['automation', 'Automations', 'build-automation'], ['automation', null, 'build-automation']]) {
        await navigate(category ? 'tool-store' : 'tasks');
        if (category) await js(`[...document.querySelectorAll('.tool-store-filters button')].find(b => b.textContent === ${JSON.stringify(category)}).click()`);
        const scope = `.modal-panel [data-builder="${kind}"]`;
        const buttonKind = kind === 'skill' ? 'skills' : kind === 'mcp' ? 'tools' : category ? 'automations' : 'automation';
        const opener = `document.querySelector('[data-build-kind="${buttonKind}"]')`;
        const ready = `!!document.querySelector('${scope} .tab-build-build-btn')`;
        await popupDismissals(opener, ready, label + ' ' + kind + ' brief');
        await openPopup(opener, ready, label + ' ' + kind + ' brief');
        const start = writes.length;
        await js(`document.querySelector('${scope} .tab-build-build-btn').click()`);
        await waitFor(`!document.querySelector('${scope} .tab-build-error[role="status"]').classList.contains('hidden')`);
        assert.equal(writes.length, start, label + ' ' + kind + ' empty brief creates no session');
        await js(`document.querySelectorAll('${scope} textarea, ${scope} input').forEach((input, index) => { input.value = 'Builder ${kind} ${label} answer ' + index; })`);
        assert.deepEqual(await overflow(), [], label + ' ' + kind + ' brief fits');
        await capture(label + '-builder-' + kind + (category === 'Automations' ? '-store' : ''));
        await js(`document.querySelector('${scope} .tab-build-build-btn').click()`);
        await waitFor("document.querySelector('.nav-item[data-tab=chat]').classList.contains('active') && sessionStorage.getItem('jarvis:pendingChatHandoff') === null");
        assert.equal(await js("document.querySelector('.panel-dialog')"), null, label + ' build handoff closes its popup');
        const marker = `Builder ${kind} ${label} answer`;
        for (let i = 0; i < 80 && !writes.slice(start).some(w => w.path === '/api/chat/live' && w.body.includes(marker)); i++) await delay(50);
        const handoff = writes.slice(start).find(w => w.path === '/api/chat/live' && w.body.includes(marker));
        assert.ok(handoff && JSON.parse(handoff.body).message.startsWith(`First call read_skill with slug "${skill}"`), label + ' ' + kind + ' reads its skill first');
        assert.ok(writes.slice(start).some(w => /\/api\/sessions\/[^/]+\/model$/.test(w.path)), label + ' builder sets the selected model');
        writes.splice(start);
      }
    }
    demoState.empty = emptyBeforeBuilders;
    const emptyBeforeMentions = demoState.empty;
    demoState.empty = false;
    const waitForWrite = async (start, path, matches) => {
      for (let i = 0; i < 80; i++) {
        const request = writes.slice(start).find(w => w.path === path && matches(JSON.parse(w.body || '{}')));
        if (request) return request;
        await delay(50);
      }
      throw new Error('Timed out waiting for ' + path);
    };
    const mentionAgent = async (scope, inputSelector, sendSelector, id, work) => {
      demoState.handoffStatus = 'queued'; demoState.handoffAnswered = false;
      await js(`(() => { const input = document.querySelector(${JSON.stringify(inputSelector)}); input.focus(); input.value = '@Scout'; input.dispatchEvent(new Event('input')); })()`);
      await waitFor(`!!document.querySelector(${JSON.stringify(scope + ' .chat-reference-option')})`);
      assert.ok(await js(`document.querySelector(${JSON.stringify(scope + ' .chat-reference-option')}).textContent.includes('Agent')`), 'Agent appears in @ search');
      await js(`document.querySelector(${JSON.stringify(scope + ' .chat-reference-option')}).click()`);
      assert.ok(await js(`!!document.querySelector(${JSON.stringify(scope + ' .chat-reference-chip .handoff-avatar')})`), 'Agent chip carries its avatar');
      const start = writes.length;
      await js(`(() => { const input = document.querySelector(${JSON.stringify(inputSelector)}); input.value = ${JSON.stringify(work)}; input.dispatchEvent(new Event('input')); document.querySelector(${JSON.stringify(sendSelector)}).click(); })()`);
      await waitForWrite(start, '/api/chat/live', body => body.session_id === id && body.message.includes(work) && body.references?.some(ref => ref.kind === 'agent' && ref.id === 'a1'));
      await waitFor(`!!document.querySelector(${JSON.stringify(scope + ' .agent-handoff[data-status="queued"]')})`);
      demoState.handoffStatus = 'working';
      await waitFor(`!!document.querySelector(${JSON.stringify(scope + ' .agent-handoff[data-status="working"]')})`);
    };
    const expectAgentReply = async scope => {
      demoState.handoffStatus = 'done';
      await waitFor(`!!document.querySelector(${JSON.stringify(scope + ' .agent-handoff[data-status="done"]')})`);
      await waitFor(`[...document.querySelectorAll(${JSON.stringify(scope + ' .agent-message .msg-body')})].some(body => body.textContent.includes('Two remote roles found'))`);
      assert.ok(await js(`!!document.querySelector(${JSON.stringify(scope + ' .agent-message-heading .handoff-avatar')})`), 'Returned reply has agent identity');
      assert.ok(await js(`!document.querySelector(${JSON.stringify(scope)}).textContent.includes('No text response was returned')`), 'Handoff has no chat-model placeholder');
      assert.deepEqual(await overflow(), [], 'Handoff fits the chat');
    };
    for (const [label, width, height] of [['desktop', 1440, 900], ['mobile', 390, 844]]) {
      win.setContentSize(width, height);
      const id = 'handoff-' + label;
      await navigate('chat', { sessionId: id });
      await mentionAgent('#chat-main', '#chat-input', '#chat-send', id, 'Find remote roles ' + label);
      await capture(label + '-agent-handoff-working');
      demoState.handoffStatus = 'needs_you';
      await waitFor("!!document.querySelector('#chat-main .agent-handoff-answer')");
      await capture(label + '-agent-handoff-question');
      const questionId = await js("document.querySelector('#chat-main .agent-handoff-answer').closest('.agent-message').dataset.handoffKey");
      const answerStart = writes.length;
      await js("(() => { const form = document.querySelector('#chat-main .agent-handoff-answer'); form.querySelector('textarea').value = 'Europe'; form.querySelector('button').click(); })()");
      await waitForWrite(answerStart, '/api/agents/inbox/' + questionId + '/answer', body => body.text === 'Europe' && body.choice === 'reply');
      await waitFor("document.querySelector('#chat-main .agent-message')?.textContent.includes('Handed to Scout') && !document.querySelector('#chat-main .agent-handoff-answer')");
      await expectAgentReply('#chat-main');
      await capture(label + '-agent-handoff-reply');
      if (label === 'desktop') {
        await js("import('/static/js/sideChat.js').then(m => m.openSideChat('handoff-side'))");
        await waitFor("document.querySelector('.side-chat')?.dataset.sessionId === 'handoff-side'");
        await mentionAgent('.side-chat', '.side-chat .side-chat-input', '.side-chat .side-chat-send', 'handoff-side', 'Find roles from side chat');
        await expectAgentReply('.side-chat');
        await capture('desktop-side-agent-handoff-reply');
        await js("document.querySelector('.side-chat-close').click()");
      }
      delete demoState.handoffSessions.as1;
      // 2026-12-16: a desktop has the Chats prompt bar (#chat-input), a phone the bot composer. A bot's own conversation (Bots mode) offers the other bots on @ and keeps its draft; the one-shot handoff itself is the
      // main Chats feature checked above (Bots conversations send through /api/bot-chat, see bots-chat-checks.cjs).
      const priorBotsLive = demoState.botsLive;
      demoState.botsLive = true;
      await navigate('agents', { agentId: 'a1' });
      await waitFor("!!document.querySelector('#chat-input, .bots-composer-input')");
      await js("(() => { const input = document.querySelector('#chat-input, .bots-composer-input'); input.focus(); input.value = '@Arch'; input.setSelectionRange(5, 5); input.dispatchEvent(new Event('input', { bubbles: true })); })()");
      await waitFor("[...document.querySelectorAll('.bots-composer-option')].some(n => n.textContent.includes('Archivist'))");
      await js("[...document.querySelectorAll('.bots-composer-option')].find(n => n.textContent.includes('Archivist')).click()");
      assert.ok(await js("document.querySelector('#chat-input, .bots-composer-input').value.startsWith('@Archivist')"), label + ' a bot is mentioned from a bot conversation');
      await js("(() => { const input = document.querySelector('#chat-input, .bots-composer-input'); input.value = ''; input.dispatchEvent(new Event('input', { bubbles: true })); })()");
      assert.deepEqual(await overflow(), [], label + ' bot conversation fits');
      await capture(label + '-bot-chat-mention');
      await navigate('home'); await waitFor("document.documentElement.dataset.appMode === 'kairos'");
      if (priorBotsLive === undefined) delete demoState.botsLive; else demoState.botsLive = priorBotsLive;
    }
    demoState.handoffSessions = {}; delete demoState.handoffStatus; delete demoState.handoffAnswered;
    demoState.empty = emptyBeforeMentions;
    win.setContentSize(1440, 900);
    unavailable = true;
    await navigate("home");
    await waitFor("document.querySelector('[data-card=usage] .nc-note')?.textContent === 'Could not load model usage.'");
    await capture("desktop-status-unavailable");
    assert.deepEqual(errors, [], "Renderer errors");
    for (const [label, width, height] of [["desktop",1440,900],["mobile",390,844]]) {
      win.setContentSize(width, height);
      // The Orbit site (1c83d82e, 2026-12-12): the page loads, fits the window and its own links resolve.
      await win.loadURL(base + "/docs/");
      await waitFor("!!document.querySelector('h1') && document.readyState === 'complete'");
      assert.ok(await js("document.querySelector('h1').textContent.includes('The right time')"), label + " website headline");
      assert.ok(await js("document.documentElement.scrollWidth <= innerWidth"), label + " website fits");
      assert.ok(await js("[...document.querySelectorAll('a[href^=\"#\"]')].filter(a => a.getAttribute('href').length > 1).every(a => document.querySelector(a.getAttribute('href')))"), "Website anchors resolve");
      await capture(label + "-website");
      // The live demo (docs/demo): the real interface on sample data, answered in the page by demo/shim.js. The Orbit
      // site links to it ("Try the live demo") rather than framing it, so it is opened as its own page.
      await win.loadURL(base + "/docs/demo/");
      const inDemo = (code) => js("(() => { const d = document; return " + code + "; })()");
      const waitDemo = async (code, what) => {
        for (let i = 0; i < 200; i++) { try { if (await inDemo(code)) return; } catch (_) { /* between pages */ } await delay(100); }
        throw new Error("Demo timed out: " + what + " " + await js("location.href"));
      };
      await waitDemo("d && d.querySelectorAll('.nav-item[data-tab]').length >= 10 && !!d.querySelector('.nc-cards')", "Home loads in the demo");
      assert.ok(await inDemo("!!d.querySelector('.demo-badge')"), label + " the demo says it is a demo");
      // Bots is its own app mode, not a Kairos nav item, so the demo walk has no Agents entry (rebuilt demo, 2026-10-29).
      for (const tab of ["chat", "notes", "library", "calendar", "email", "tasks", "tool-store", "cookbook", "school", "home"]) {
        await inDemo("d.querySelector('.nav-item[data-tab=" + tab + "]').click()");
        // On a phone the Chat tab is the mobile launch page, owned by Chats, and so is Home (it is New chat; app.js).
        const shown = label === "mobile" && (tab === "chat" || tab === "home") ? "mobileLaunch" : tab;
        await waitDemo("d.getElementById('view-content')?.dataset.view === '" + shown + "' && !d.querySelector('#view-content .empty-state[role=status]')", tab + " opens in the demo");
        assert.ok(await inDemo("!d.getElementById('view-content').textContent.includes(\"couldn't load\")"), label + " demo " + tab + " renders");
      }
      await inDemo("d.querySelector('.nav-item[data-tab=chat]').click()");
      // The phone's launch page opens the full conversation from its + button.
      if (label === "mobile") {
        await waitDemo("!!d.querySelector('.ms-launch-composer button[aria-label^=\"Open full composer\"]')", "the phone launch composer");
        await inDemo("d.querySelector('.ms-launch-composer button[aria-label^=\"Open full composer\"]').click()");
      }
      await waitDemo("!!d.getElementById('chat-input')", "the demo composer");
      await inDemo("(() => { const i = d.getElementById('chat-input'); i.value = 'What can you do?'; i.dispatchEvent(new Event('input', { bubbles: true })); d.getElementById('chat-send').click(); return true; })()");
      await waitDemo("[...d.querySelectorAll('.msg.assistant')].some(m => m.textContent.includes('Demo reply') && m.textContent.includes('download Kairos'))", "the demo's scripted reply");
      await waitDemo("d.querySelector('.chat-backdrop').dataset.scene === 'sky' && !d.querySelector('.chat-backdrop').classList.contains('is-dissolving')", "the background turns to the sky after the first message");
      await capture(label + "-website-demo");
      await inDemo("(d.querySelector('#app-switcher').click(), d.querySelector('.rd-modepop .rd-mrow[data-mode=forge]').click())");
      await waitDemo("!!d.querySelector('.forge-home .forge-composer')", 'Forge Home opens in the demo');
      await waitDemo("!!d.querySelector('[data-forge-project=fp1]')", 'Forge projects load in the demo sidebar');
      await inDemo("d.querySelector('[data-forge-project=fp1]').click()");
      // A phone lists a project's sessions on its Sessions page (mobileForgeSessions.js) instead of cards.
      const sessionEntry = label === "mobile" ? "#mf-sessions .ms-history-row[data-session-id=fs1] .ms-history-main" : ".forge-session-card[data-session-id=fs1]";
      await waitDemo("!!d.querySelector('" + sessionEntry + "')", 'Forge sessions load in the demo');
      await inDemo("d.querySelector('" + sessionEntry + "').click()");
      await waitDemo("!!d.querySelector('.forge-shell .forge-transcript-layout')", 'Forge session renders in the bundle');
      assert.ok(await inDemo("d.querySelector('.forge-session-header').textContent.includes('Kairos garden')"), label + ' demo Forge header');
      await inDemo("(d.querySelector('#app-switcher').click(), d.querySelector('.rd-modepop .rd-mrow[data-mode=kairos]').click())");
      await waitDemo("!!d.querySelector('.nc-cards')", 'demo returns to Kairos');
    }
    await win.loadURL(base + "/kairos/404.html");
    await waitFor("!!document.querySelector('main h1')?.textContent.trim().startsWith('Not the right time.')");
    await js("document.fonts.ready.then(() => true)");
    assert.ok(await js("[...document.images].every(i => i.complete && i.naturalWidth > 0) && getComputedStyle(document.body).fontFamily.split(',')[0].trim().replace(/[\x22\x27]/g, '') === 'J' && [...document.fonts].some(f => f.family.replace(/[\x22\x27]/g, '') === 'J' && f.status === 'loaded')"), "404 page styled");
    await capture("website-404");
    assert.deepEqual([...new Set(outside.filter(u => !u.startsWith("https://api.github.com/repos/david-darr/kairos/releases/latest")))], [], "No outside requests but GitHub's release data");
    assert.deepEqual(errors, [], "Website renderer errors");
    await win.webContents.debugger.sendCommand("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
    assert.equal(await js("getComputedStyle(document.documentElement).scrollBehavior"), "auto");
    // The demo also runs straight from disk (someone opening docs/ locally),
    // where browsers allow no service worker or module scripts. From disk the
    // browser refuses the fonts and logo masks; that noise isn't kept.
    const errorsBefore = errors.length;
    await win.loadURL(docsOnDisk + "demo/index.html");
    await waitFor("document.querySelectorAll('.nav-item[data-tab]').length >= 10 && !!document.querySelector('.nc-cards')");
    assert.deepEqual(await js("[...document.querySelectorAll('.nav-item[data-tab]')].filter(n=>['school','crm'].includes(n.dataset.tab)).map(n=>n.dataset.tab)"), ["school"], "Demo starts with School only");
    await js("document.querySelector('.nav-item[data-tab=school]').click()");
    await waitFor("document.getElementById('view-content')?.dataset.view === 'school' && document.getElementById('school-body')?.textContent.includes('Software Design')");
    assert.ok(await js("!document.getElementById('view-content').textContent.includes(\"couldn't load\")"), "School loads from the bundle on file://");
    await js("document.querySelector('.nav-item[data-tab=chat]').click()");
    await waitFor("!!document.getElementById('chat-input')");
    await js("(() => { const i = document.getElementById('chat-input'); i.value = 'Hello'; i.dispatchEvent(new Event('input', { bubbles: true })); document.getElementById('chat-send').click(); return true; })()");
    for (let i = 0; i < 100 && !(await js("[...document.querySelectorAll('.msg.assistant')].some(m => m.textContent.includes('Demo reply'))")); i++) await delay(100);
    assert.ok(await js("[...document.querySelectorAll('.msg.assistant')].some(m => m.textContent.includes('Demo reply'))"), "The demo runs from disk");
    errors.length = errorsBefore;
    // The website's reduced-motion checks end here: give motion back (2026-12-02). Left on, every later part 2 check
    // (Agents profile and birth, Design, Makes) ran with animations cut to 0.01ms and never measured the real motion.
    await win.webContents.debugger.sendCommand("Emulation.setEmulatedMedia", { features: [] });
    assert.equal(await js("matchMedia('(prefers-reduced-motion: reduce)').matches"), false, "Motion is back on after the website checks");
    // 2026-10-13: run the profile checks in the full suite as well as the
    // focused mode. Reload because the preceding case serves the disk demo.
    await win.loadURL(base);
    await waitFor("!!document.querySelector('.nc-cards')");
    demoState.empty = false;
    calendarFixtures.agentsFixture[1].status = 'working';
    await require('./agents-profile-checks.cjs')({ js, waitFor, delay, navigate, writes, demoState, agents: calendarFixtures.agentsFixture, win, capture, base });
    await navigate('home'); await waitFor("document.documentElement.dataset.appMode === 'kairos'");  // the Bots profile check leaves Bots mode on
    // 2026-10-14: David removed the sidebar's Bots, Teams and Pinned sections. The
    // precedence they showed is tested in scripts/test_bot_status.cjs.
    assert.equal(await js("document.querySelectorAll('#nav [data-section], #nav .sidebar-bot, #nav .sidebar-bot-create').length"), 0,
      'The sidebar has no bot, team or pinned sections');
    assert.ok(await js("!document.querySelector('#nav .nav-item[data-tab=\"agents\"]')"), 'The Agents nav item is gone (Bots is its own mode)');
    await require('./agents-birth-checks.cjs')({ js, waitFor, delay, navigate, writes, demoState, agents: calendarFixtures.agentsFixture, base,
      win, liveChunk, liveEvent, liveFinish, liveRuns, liveBroadcast, capture });
    // 2026-10-14 (unit 6-ii): routines, not goals, wherever a person looks; migrated to Bots (2026-10-29): the roster, the
    // sidebar and the panel say routines, and a routine can be made and paused from the panel without an error.
    {
      const restoreBots = await require('./bots-check-support.cjs').isolateBotsCheck({ js, demoState });
      try {
        demoState.botsLive = true;
        await js("import('/static/js/botsUi.js').then(m => { m.setAdvanced(true); return true; })");
        for (const view of [{ agentId: 'a1', panel: 'routines' }, { agentId: 'a1', panel: 'overview' }, {}]) {
          await navigate('agents', view);
          await delay(400);
          // The whole page and the Bots list, whatever their classes: on the new pages (on since 2026-12-23) the old names found
          // only the panel, and nothing at all on the last view.
          const words = await js("[...document.querySelectorAll('#view-content, #bots-panel, .bots-rail, #bots-list')].map(n => n.innerText).join(' ')");
          assert.ok(words.trim().length > 40, 'There is a page to read: ' + JSON.stringify([view, words]));
          assert.equal(/\bgoals?\b/i.test(words), false, 'No visible goal wording: ' + JSON.stringify(view) + ' ' + words.slice(0, 300));
        }
        await navigate('agents', { agentId: 'a1', panel: 'routines' });
        for (let k = 0; k < 40 && !(await js("(() => { const b = document.querySelector('#bots-panel .bots-acc-item[data-section=routines][data-open=true] .bots-acc-body'); return !!b && b.getClientRects().length > 0; })()")); k++) {
          if (!(await js("!!document.querySelector('#bots-panel .bots-acc-item[data-section=routines][data-open=true]')"))) await js("document.querySelector('#bots-panel .bots-acc-head[data-section=routines]')?.click()");
          await delay(150);
        }
        await waitFor("!!document.querySelector('#bots-panel [data-panel-card=routines] .bots-actions .bots-btn')");
        await js("document.querySelector('#bots-panel [data-panel-card=routines] .bots-actions .bots-btn').click()");
        await waitFor("!!document.querySelector('.panel-dialog [aria-label=\"Routine name\"]')");
        await js("(() => { for (const [label, value] of [['Routine name', 'New postings'], ['What to do', 'Look for new postings.']]) { const n = document.querySelector('.panel-dialog [aria-label=\"' + label + '\"]'); n.value = value; n.dispatchEvent(new Event('input', { bubbles: true })); } })()");
        await js("document.querySelector('.panel-dialog .bots-dialog-footer .bots-btn.primary').click()");
        await waitFor("!!document.querySelector('#bots-panel [data-panel-card=routines] .bots-routine')");
        await js("[...document.querySelectorAll('#bots-panel [data-panel-card=routines] .bots-routine .bots-btn')].find(b => /Pause/.test(b.textContent)).click()");
        await waitFor("/paused/.test(document.querySelector('#bots-panel [data-panel-card=routines] .bots-routine')?.textContent || '')");
        assert.deepEqual(await js("[...document.querySelectorAll('#toast-host .toast.error')].map(t => t.textContent)"), [], 'routine Pause raises no error');
        await js("[...document.querySelectorAll('#bots-panel [data-panel-card=routines] .bots-routine .bots-btn')].find(b => /Remove/.test(b.textContent)).click()");
        await waitFor("!!document.querySelector('.confirm-panel')");
        await js("document.querySelector('.confirm-panel .modal-footer .btn:last-child').click()");
        await waitFor("!document.querySelector('#bots-panel [data-panel-card=routines] .bots-routine')");
        await navigate('home'); await waitFor("document.documentElement.dataset.appMode === 'kairos'");
      } finally { delete demoState.botsIdentity; await restoreBots(); }
    }
    // navigate() opened the Bots list and kept it open for the steps above. The list of the pages before closed when Bots was left; the
    // 2.4.0 list stays open over any tab, 300 px of the page, so it is closed here as a person would. design-canvas-checks.cjs opens it
    // again for the one part of a design that must stand beside it.
    await js("import('/static/js/botsPopout.js').then(m => { m.closeBotsPopout(); return true; })"); await waitFor("!document.querySelector('#rd-bots-popout')");
    await designChecks.run({ js, waitFor, delay, navigate, win, capture, liveBroadcast, overflow, liveRuns, liveFinish, writes, demoState });
    console.log('PASS: design canvas.');
    await designChecks.makes({ js, waitFor, delay, navigate, win, capture, base, errors, overflow });
    console.log('PASS: makes pane.');
    await makesApps.run({ js, win, waitFor, capture, delay, navigate, errors, writes, liveBroadcast, appConsole, base, liveFinish, demoState });
    console.log('PASS: makes apps.');
    await require('./makes-stream-checks.cjs').run({ js, win, waitFor, capture, delay, navigate, errors, liveBroadcast, liveRuns, liveFinish });
    console.log('PASS: makes stream.');
    await require('./makes-gallery-checks.cjs').run({ js, win, waitFor, capture, delay, navigate, errors, base });
    console.log('PASS: makes gallery.');
    const agentLayout = await require('./agents-layout-checks.cjs')({ js, waitFor, delay, navigate, win, capture, writes, demoState, base, inbox:calendarFixtures.agentInbox });
    await require('./mobile-shell-checks.cjs')({ js, win, waitFor, capture, delay, navigate, writes, overflow, demoState });
    console.log('PASS: phone shell.');
    await require('./mobile-tabs-checks.cjs').run({ js, win, waitFor, capture, delay, navigate, reads, writes, overflow, demoState, liveRuns, liveChunk, liveEvent, liveFinish, liveChange, calendarFixtures });
    console.log('PASS: phone tabs.');
    await require('./agents-phone-checks.cjs')({ js, waitFor, delay, navigate, win, demoState, base });
    await require('./agents-appearance-checks.cjs')({ js, waitFor, navigate, capture, win, demoState, base, delay });
    console.log('PASS: Agents appearance checks');
    await require('./app-shell-checks.cjs')({ js, win, waitFor, delay, navigate, capture, base, demoState, fixtures: calendarFixtures });
    win.setContentSize(1440, 900);
    await require('./routes-checks.cjs')({ js, win, waitFor, delay, navigate, base });
    // Browse mode (Kairos Browser Phase 1): absent here, checked in its own window with a stand-in bridge.
    win.setContentSize(1440, 900);
    await win.loadURL(base);
    await waitFor("!!document.querySelector('.nc-cards')");
    console.log(`PASS: Browse mode screen (${await require('./browse-ui-checks.cjs')({ js, base, output, fs })} steps).`);
    // Tab switches under budget and the Browse logo moving (2026-11-29, shell-speed-checks.cjs).
    win.setContentSize(1440, 900);
    await win.loadURL(base);
    await waitFor("!!document.querySelector('.nc-cards')");
    await require('./shell-speed-checks.cjs')({ js, win, waitFor, delay, navigate, capture, demoState, output, base, fs });
    // The main checks' summary (parts 1 and 2), printed once where the one-process run printed it, before its Bots checks moved to part 3.
    console.log("PASS: app desktop/mobile and icon rail, Forge sessions/composer/review, persistence/keyboard/tooltips, reduced motion, vault/chat/Settings, empty/error states, website layouts/links/images/previews.");
    partDone(2, ["10 empty views and unavailable status", "website desktop/mobile layouts, anchors, images, five preview states, live halftone and fallback, release-driven downloads, phone menu, FAQ, 404 and reduced motion", "site demo from disk", "Agents profile and draft retention", "Agent birth and turns: 12 cases", "Agent appearance and reduced motion", `UI-3 conversation layout: ${agentLayout.checks} assertions`]);
    }  // ==== End of part 2

    if (inPart(3)) {  // ==== Part 3 of the full run: every Bots check, then the header's controls in plain words
    // Every Bots check (scripts/bots-*-checks.cjs), each from a fresh page and the plain demo, leaving it as it found it.
    for (const file of botsChecks) {
      win.setContentSize(1440, 900);
      await win.loadURL(base);
      await waitFor("!!document.querySelector('.nc-cards')");
      stage = file;
      // A check's streamed replies end with it (2026-12-19): bots-chat and bots-chat24 left a run in liveRuns marked processing,
      // and a later page (bots-onboarding) drew it as a live reply, so its notice waited for a first chat that never ended.
      const runsBefore = new Set(Object.keys(liveRuns));
      try { await runBotsCheck(file); }
      finally { delete demoState.botsLive; delete demoState.botsCore; for (const id of Object.keys(liveRuns)) if (!runsBefore.has(id)) delete liveRuns[id]; stage = 'after ' + file; }
      console.log('PASS: ' + file);
    }
    // Typed commands and typed approval answers (text-controls-checks.cjs, the same run as --text-controls-only), from
    // a fresh page. It sets and clears its own stand-in state and puts the look back, so it can run last.
    win.setContentSize(1440, 900);
    await win.loadURL(base);
    await waitFor("!!document.querySelector('.nc-cards')");
    await textControls.run({ js, win, waitFor, delay, navigate, capture, demoState, writes, liveRuns });
    console.log('PASS: text controls (Night and Parchment, desktop and phone)');
    partDone(3, [...botsChecks, 'text controls']);
    }  // ==== End of part 3

    if (inPart(4)) {  // ==== Part 4 of the full run: every chat popup, then the chat screens added for 2.4.0
    // Out of part 1 on 2026-12-22: they had grown to 17 of its 27 minutes, and the part ran out of time still passing.
    win.setContentSize(1440, 900);
    await win.loadURL(base);
    await waitFor("!!document.querySelector('.nc-cards')");
    // The full run also opens every chat popup (chat-popups-checks.cjs); each --x-only run keeps to its own area.
    if (!process.argv.some(arg => /^--.+-only$/.test(arg))) {
      await require('./chat-popups-checks.cjs')({ js, win, waitFor, delay, navigate, demoState, root });
      // Two chats side by side (the same run as --side-chat-only); it puts the window and look back.
      await require('./side-chat-checks.cjs')({ js, win, waitFor, delay, navigate, writes, root });
      // Nested chats and the Session Rail (the same run as --chat-family-only); it puts the window and look back.
      await chatFamily({ js, win, waitFor, delay, navigate, writes, family: chatFamilyBackend, root });
      await sidebarRecent({ js, win, waitFor, delay, navigate, recent: sidebarRecentBackend, root });   // the same run as --sidebar-recent-only
      await chatTrash({ js, win, waitFor, delay, navigate, trash: chatTrashBackend, root });   // the same run as --chat-trash-only
      await chatApps({ js, win, waitFor, delay, navigate, apps: chatAppsBackend, demoState, writes, root });   // the same run as --chat-apps-only
      await connectorsBoard({ js, win, waitFor, delay, navigate, demoState, writes, root });   // the same run as --connectors-board-only
      await chatArchive({ js, win, waitFor, delay, navigate, archive: chatArchiveBackend, demoState, root });   // the same run as --chat-archive-only
      await chatBot({ js, win, waitFor, delay, navigate, bot: chatBotBackend, demoState, root });   // the same run as --chat-bot-only
      await chatRail({ js, win, waitFor, delay, navigate, reads, rail: chatRailBackend, root });   // the same run as --chat-rail-only
      await chatWork({ js, win, waitFor, delay, navigate, work: chatWorkBackend, root });   // and --chat-work-only
      await chatCall({ js, win, waitFor, delay, navigate, demoState, root });   // and --chat-call-only
      await fieldReports({ js, win, waitFor, delay, navigate, demoState, root });   // and --field-reports-only
      await sendSafety({ js, win, waitFor, delay, demoState, root });   // and --send-safety-only
      await chatCallSetup({ js, win, waitFor, delay, navigate, demoState, root });   // and --chat-call-setup-only
      await callTop({ js, win, waitFor, delay, navigate, root });   // and --call-top-only
      await jumpLatest({ js, win, waitFor, delay, navigate, demoState, root });   // and --jump-latest-only
      await require('./gold-text-checks.cjs')({ js, win, waitFor, delay, navigate, root });   // and --gold-text-only
      await homeScenes({ js, win, waitFor, delay, navigate, root });   // and --home-scenes-only
      await workingFiles({ js, win, waitFor, delay, navigate, demoState, root, writes });   // and --working-files-only
      await gate05({ js, win, waitFor, delay, navigate, demoState, root });   // and --gate-05-only
      await desktopStates({ js, win, waitFor, delay, navigate, demoState, root, writes });   // and --desktop-states-only
      await deliverables({ js, win, writes, waitFor, delay, navigate, demoState, root, liveFinish });   // and --deliverables-only
      await appResults({ js, win, writes, waitFor, delay, navigate, demoState, root, live: appResultsBackend, liveChange, liveChunk, liveFinish });   // and --app-results-only
      await appScreen({ js, win, writes, waitFor, delay, navigate, demoState, root, live: appScreenBackend });   // and --app-screen-only
      await appLoad({ js, win, app, waitFor, delay, navigate, demoState, root, live: appLoadBackend });   // and --app-load-only
      await closedChats({ js, win, waitFor, delay, navigate, demoState });   // and --closed-chat-only
      await require('./know-how-checks.cjs')({ js, win, waitFor, delay, navigate, demoState, liveBroadcast, base, root });   // and --know-how-only
      await require('./chat-workspace-checks.cjs')({ js, win, waitFor, delay, navigate, demoState, root });  // the chat workspace pane
      await require('./window-controls-checks.cjs')({ js, win, waitFor, delay, navigate, root });  // the same run as --window-controls-only
      await require('./top-bar-checks.cjs')({ js, win, waitFor, delay, navigate, root });  // the same run as --top-bar-only
    }
    partDone(4, ['chat popups', 'nested chats, Recent, trash, rail, work strip, calls, field reports, send safety, jump to latest, home scenes, working files, desktop states, deliverables, know-how, workspace, window controls and top bar']);
    }  // ==== End of part 4
    console.log("Screenshots: " + output);
  } catch (error) {
    await capture("failure").catch(() => {});
    fs.writeFileSync(path.join(output, "result.json"), JSON.stringify({ passed: false, failure: error.stack, actual: error.actual, expected: error.expected, errors }, null, 2));
    console.error(error.stack); process.exitCode = 1;
  }
  finally { win.destroy(); server.close(); exitAfterFlush(process.exitCode); }
});
