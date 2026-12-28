// Archived chats (host features chat_archive and chat_archive_from_chat; static/js/chatArchive.js, chatArchiveCard.js,
// chatHistoryPopout.js). Run with `ui-smoke.cjs --chat-archive-only`; the full run includes it. Pictures go to
// CHAT_ARCHIVE_SHOTS (default data/ui-review/chat-archive). A stand-in backend answers the routes of
// routes/chat_archive_routes.py (tested for real in test_chat_archive.py) while demoState.chatArchive is set.
// CHAT_ARCHIVE_LOOK=night or parchment runs one look, so the two can run side by side.
// Checked, Night and Parchment, at 1440, 900 and 780:
//   off      nothing of it shows while the feature is off
//   one      Archive over Delete in the row menu; no question; the notice, its schedule words, Undo; a failure with Try again
//   waiting  a working chat says when it goes, with Undo
//   several  Select, a parent brings its child, Select all takes what the filter shows, Shift+click, Archive, Move, Delete, Esc
//   list     months, details, search, no match, empty, loading, error, restore with Undo, the row menu, a project's own list
//   search   archived matches are the last group of a search of the chats
//   open     the bar over an archived chat's prompt, its placeholder, Restore, a live packet that takes it away
//   card     every state of the card in a conversation
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const DAY = 86400;

function backend({ state, fixture, liveBroadcast, now }) {
  const log = [];
  const projects = [{ id: 'po', name: 'Orbit launch' }, { id: 'pb', name: 'Bike shop' }];
  const chat = (id, title, age, extra = {}) => ({ id, title, created_at: now - age - 600, updated_at: now - age, starred: false, message_count: 4, model_endpoint_id: 'm1', project_id: null, parent_id: null, root_id: null, archived_at: null, archive_waiting: false, ...extra });
  const seed = () => ({
    chats: [chat('h1', 'Orbit launch page', 7200, { project_id: 'po', starred: true }), chat('h2', 'Header colour ideas', 10800, { project_id: 'po' }), chat('h3', 'Font test', 10900, { project_id: 'po', parent_id: 'h2', root_id: 'h2' }),
      chat('h4', 'Weekend opening hours', DAY + 9000, { project_id: 'pb' }), chat('h5', 'Stock check', DAY + 9500, { project_id: 'pb' }), chat('h6', 'Invoice wording', 4 * DAY), chat('h7', 'Compare tyre prices', 2 * DAY, { project_id: 'pb' }), chat('h8', 'Compare tune-up prices', 30, { project_id: 'pb' })],
    archived: [chat('r1', 'Old homepage copy', 9 * DAY, { project_id: 'po', archived_at: now - 3 * DAY, group: 'g1' }), chat('r2', 'Winter tyre sizes', 50 * DAY, { project_id: 'pb', starred: true, archived_at: now - 33 * DAY, group: 'g2' }),
      chat('r3', 'Printer will not connect', 80 * DAY, { archived_at: now - 65 * DAY, group: 'g3' })],
    batches: {}, group: 0,
  });
  const data = () => (state.chatArchiveData ||= seed());
  const schedule = id => id === 'h5' ? 'weekdays at 8:00' : null;
  const names = id => projects.find(p => p.id === id)?.name || null;
  const row = c => ({ id: c.id, title: c.title, archived_at: c.archived_at, updated_at: c.updated_at, starred: c.starred, message_count: 4, model_endpoint_id: 'm1', group: c.group, project_id: c.project_id, project: names(c.project_id), schedule: schedule(c.id),
    with: data().archived.filter(x => x.parent_id === c.id && x.group === c.group).length });
  const heads = () => data().archived.filter(c => !data().archived.some(p => p.id === c.parent_id && p.group === c.group)).sort((a, b) => b.archived_at - a.archived_at);
  const archive = ids => {
    const group = `n${++data().group}`, out = { group, archived: [], waiting: [], skipped: [] };
    for (const id of ids) {
      const c = data().chats.find(x => x.id === id);
      if (!c) continue;
      if (id === 'h8') { c.archive_waiting = group; out.waiting.push({ id, title: c.title, why: state.chatArchiveNeeds ? 'needs_you' : 'working' }); continue; }
      const go = data().chats.filter(x => x.id === id || x.parent_id === id);
      data().chats = data().chats.filter(x => !go.includes(x));
      for (const x of go) data().archived.push(Object.assign(x, { archived_at: Date.now() / 1000, group }));
      out.archived.push({ id, title: c.title, with: go.length - 1, schedule: schedule(id) });
    }
    return out;
  };
  const back = picks => { data().archived = data().archived.filter(x => !picks.includes(x)); for (const x of picks) { x.archived_at = null; data().chats.push(x); } };
  return {
    log, data,
    start() { state.chatArchive = true; state.chatArchiveData = seed(); state.fieldReports = [...(state.fieldReports || []), 'chat_archive', 'chat_archive_from_chat']; log.length = 0; },
    stop() { for (const key of Object.keys(state)) if (key.startsWith('chatArchive')) delete state[key]; state.fieldReports = (state.fieldReports || []).filter(n => !n.startsWith('chat_archive')); },
    packet: id => liveBroadcast({ type: 'chat_archive', sessionId: id }),
    serve(url, req, res) {
      if (!state.chatArchive) return false;
      const json = (value, code = 200) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(value)); return true; };
      const body = then => { let text = ''; req.on('data', c => { text += c; }); req.on('end', () => then(JSON.parse(text || '{}'))); return true; };
      const p = url.pathname, d = data();
      if (p === '/api/projects' && req.method === 'GET') return json(projects);
      if (p === '/api/sessions' && req.method === 'GET' && !url.searchParams.get('agent_id')) return json(d.chats.map(c => ({ ...c, archive_waiting: !!c.archive_waiting })));
      const own = /^\/api\/sessions\/([hr]\d)$/.exec(p);
      if (own) {
        const c = [...d.chats, ...d.archived].find(x => x.id === own[1]);
        if (req.method === 'DELETE') { log.push({ path: p, query: url.search }); const gone = d.chats.filter(x => x.id === own[1] || x.parent_id === own[1]); d.chats = d.chats.filter(x => !gone.includes(x)); d.archived = d.archived.filter(x => x.id !== own[1]); return json({ ok: true, trashed: [own[1]], removed: [] }); }
        if (!c) return json({ detail: 'gone' }, 404);
        return json({ ...c, permission_mode: 'base', messages: [{ role: 'user', content: 'Shorten the first line of the homepage.', ts: now - 500 }, { role: 'assistant', content: '“Launch day, on one page.” Five words, and it still says what Orbit does.', ts: now - 480 },
          ...(state.chatArchiveCards && own[1] === 'h1' ? state.chatArchiveCards.map(id => ({ role: 'assistant', type: 'chat_archive', id: `m-${id}`, content: '', ts: now - 400, chat_archive: { batch_id: id, count: 24 } })) : [])] });
      }
      const move = /^\/api\/sessions\/([hr]\d)\/project$/.exec(p);
      if (move) return body(b => { log.push({ path: p, body: b }); const c = d.chats.find(x => x.id === move[1]); if (c) c.project_id = b.project_id; json({ ok: true }); });
      if (p === '/api/chat-trash') return json({ items: [{ id: 'd1', title: 'Old notes', deleted_at: now - 900, days_left: 29, group_head: true, restores_with: [] }, { id: 'd2', title: 'Trip plan', deleted_at: now - 950, days_left: 29, group_head: true, restores_with: [] }], retention_days: 30 });
      if (!p.startsWith('/api/chat-archive')) return false;
      const rest = p.slice('/api/chat-archive'.length);
      if (req.method === 'GET' && rest === '/counts') { const per = {}; for (const c of heads()) if (c.project_id) per[c.project_id] = (per[c.project_id] || 0) + 1; return json({ total: heads().length, projects: per, waiting: Object.fromEntries(d.chats.filter(c => c.archive_waiting).map(c => [c.id, state.chatArchiveNeeds ? 'needs_you' : 'working'])) }); }
      if (req.method === 'GET' && rest === '') {
        const answer = () => { if (state.chatArchiveFail) return json({ detail: 'no' }, 503); const q = (url.searchParams.get('q') || '').toLowerCase(), only = url.searchParams.get('project');
          return json({ total: heads().length, projects: projects.map(x => ({ ...x, count: heads().filter(c => c.project_id === x.id).length })).filter(x => x.count), items: heads().filter(c => (!q || c.title.toLowerCase().includes(q)) && (!only || c.project_id === only)).map(row) }); };
        if (state.chatArchiveDelay) { setTimeout(answer, state.chatArchiveDelay); return true; }
        return answer();
      }
      const batch = /^\/batches\/([^/]+)(?:\/(\w+))?$/.exec(rest);
      if (batch) {
        const view = d.batches[batch[1]];
        if (!view) return json({ detail: 'gone' }, 404);
        if (req.method === 'GET') return json(view);
        return body(b => { log.push({ path: p, body: b });
          const answer = () => { if (state.chatArchiveFail) { json({ detail: 'no' }, 500); return; }
            if (batch[2] === 'cancel') view.state = 'cancelled';
            if (batch[2] === 'undo') Object.assign(view, { state: 'undone', back: view.done, missing: [] });
            if (batch[2] === 'apply') Object.assign(view, { state: 'applied', asked: view.items.length - b.leave.length, done: view.items.length - b.leave.length, waiting: 1, problems: [] });
            json(view); };
          if (state.chatArchiveDelay) setTimeout(answer, state.chatArchiveDelay); else answer(); });
      }
      return body(b => { log.push({ path: p, body: b });
        if (state.chatArchiveFail) { json({ detail: 'no' }, 500); return; }
        if (rest === '') json(archive(b.ids));
        else if (rest === '/undo') { const picks = d.archived.filter(x => x.group === b.id); back(picks); for (const c of d.chats) if (c.archive_waiting === b.id) c.archive_waiting = false; json({ restored: picks.map(x => x.id), kept: [] }); }
        else if (rest === '/keep') { d.chats.find(x => x.id === b.id).archive_waiting = false; json({ kept: true }); }
        else if (rest === '/restore') { const heads = d.archived.filter(x => b.ids.includes(x.id)), out = heads.map(row), picks = d.archived.filter(x => heads.some(h => h.id === x.id || (x.parent_id === h.id && x.group === h.group))); back(picks); json({ restored: out, ids: picks.map(x => x.id) }); }
        else json({ detail: 'no route' }, 404); });
    },
  };
}

module.exports = async ({ js, win, waitFor, delay, navigate, archive, demoState, root }) => {
  const folder = process.env.CHAT_ARCHIVE_SHOTS || path.join(root, 'data', 'ui-review', 'chat-archive');
  fs.mkdirSync(folder, { recursive: true });
  const q = s => JSON.stringify(s);
  const shot = async name => { await delay(450); fs.writeFileSync(path.join(folder, `${name}.png`), (await win.webContents.capturePage()).toPNG()); };
  const click = (selector, init = {}) => js(`(() => { const n = document.querySelector(${q(selector)}); if (!n) throw Error('Nothing at ' + ${q(selector)}); n.focus(); n.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, ...${q(init)} })); return true; })()`);
  const text = selector => js(`(document.querySelector(${q(selector)})?.innerText || '').replace(/\\s+/g, ' ').trim()`);
  const has = (selector, words) => waitFor(`(document.querySelector(${q(selector)})?.innerText || '').replace(/\\s+/g, ' ').includes(${q(words)})`);
  const shown = selector => js(`!!document.querySelector(${q(selector)})?.getClientRects().length`);
  const menuItem = async (id, label) => {
    await click(`#rd-history .rd-history-row:has([data-session-id="${id}"]) .rd-history-more:last-child`);
    await waitFor("!!document.querySelector('.rd-conversation-menu')");
    await js(`[...document.querySelectorAll('.rd-conversation-menu button')].find(b => b.innerText.trim().endsWith(${q(label)})).click()`);
  };
  const pressIn = (scope, label) => js(`(() => { const b = [...document.querySelectorAll(${q(scope + ' button')})].find(n => n.innerText.trim() === ${q(label)}); if (!b) throw Error('No button ' + ${q(label)}); b.click(); return true; })()`);
  const setTheme = async mode => { await js(`import('/static/js/appearance.js').then(m => m.updateAppearance({ mode: ${q(mode)} }))`); await delay(250); };
  const refreshFeatures = () => js("Promise.all([import('/static/js/fieldFeatures.js'), import('/static/js/chatArchive.js')]).then(async ([f, a]) => { await f.fieldFeatures({ fresh: true }); return a.archiveOn(); })");
  const openCard = async () => { if (!(await js("!!document.querySelector('#rd-history')"))) await click('#chat-history-toggle'); await waitFor("!!document.querySelector('#rd-history .rd-history-row')"); };
  const closeCard = async () => { if (await js("!!document.querySelector('#rd-history')")) await click('#rd-history [aria-label="Close chat history"]'); await delay(150); };
  const noSideways = async where => assert.ok(!(await js("document.documentElement.scrollWidth > innerWidth + 1 || [...document.querySelectorAll('#rd-history, .ca-card')].some(n => n.scrollWidth > n.clientWidth + 1)")), `${where}: nothing runs off sideways`);
  const openChat = async id => { await navigate('chat', { sessionId: id }); await waitFor(`document.querySelector('#chat-messages')?.dataset.sessionId === ${q(id)}`); };
  const startTheme = await js("import('/static/js/appearance.js').then(m => m.getAppearance().mode)");

  const hostBefore = demoState.hostFeatures;
  try {
    win.setContentSize(1440, 900); await delay(300);
    await js("localStorage.setItem('kairos:chat-rail', 'closed'); localStorage.setItem('kairos:history-keep-open', 'true')");
    // Off (it is on by default): no trace of it.
    demoState.hostFeatures = { ...hostBefore, chat_archive: false, chat_archive_from_chat: false }; await refreshFeatures();
    await openChat('s1'); await openCard();
    assert.equal(await shown('#rd-history .ca-foot-button'), false, 'off: no Archived at the foot');
    await closeCard();
    demoState.hostFeatures = hostBefore;

    for (const [mode, look] of [['night', 'night'], ['default', 'parchment']].filter(([, look]) => !process.env.CHAT_ARCHIVE_LOOK || process.env.CHAT_ARCHIVE_LOOK === look)) {
      archive.stop(); archive.start(); await setTheme(mode); await refreshFeatures();
      await openChat('h1'); await openCard();
      // The foot, one chat, its schedule, Undo.
      // Keep open, switched on, can be read on its gold (its words were once the dim ink of the button switched off).
      assert.ok(await js(`(() => { const n = document.querySelector('#rd-history .rd-history-keep[aria-pressed="true"]'), probe = document.createElement('i'); probe.style.color = 'var(--rd-on-gold)'; n.append(probe);
        const same = getComputedStyle(probe).color === getComputedStyle(n).color; probe.remove(); return same; })()`), `${look}: Keep open has the ink for gold`);
      await has('#rd-history .rd-history-foot', 'Archived 3'); assert.match(await text('#rd-history .rd-history-foot'), /^Archived 3 Deleted 2$/);
      await click('#rd-history .rd-history-row:has([data-session-id="h2"]) .rd-history-more'); await waitFor("!!document.querySelector('.rd-conversation-menu')");
      const labels = await js("[...document.querySelectorAll('.rd-conversation-menu button span:last-child')].map(n => n.textContent)");
      assert.deepEqual(labels.slice(-3), ['Select', 'Archive', 'Delete'], `${look}: Archive sits over Delete: ${labels}`);
      await shot(`menu-${look}`); await js("document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))");
      await menuItem('h5', 'Archive');
      await has('#rd-history .ca-notice', 'Archived “Stock check”. It still runs weekdays at 8:00.');
      await has('#rd-history .rd-history-foot', 'Archived 4'); await waitFor(`!document.querySelector('#rd-history [data-session-id="h5"]')?.getClientRects().length`);   // it leaves the list: the count and the list are two reads
      await shot(`schedule-${look}`);
      await pressIn('#rd-history .ca-notice', 'Undo'); await waitFor("!!document.querySelector('#rd-history [data-session-id=\"h5\"]')");
      await menuItem('h2', 'Archive'); await has('#rd-history .ca-notice', 'Archived “Header colour ideas” and 1 chat');
      // Could not archive, then Try again.
      demoState.chatArchiveFail = true; await menuItem('h6', 'Archive'); await has('#rd-history .ca-notice.is-failed', 'Could not archive “Invoice wording”.'); await shot(`failed-${look}`);
      delete demoState.chatArchiveFail; await pressIn('#rd-history .ca-notice', 'Try again'); await has('#rd-history .ca-notice', 'Archived “Invoice wording”');
      // A working chat goes when its reply ends.
      await menuItem('h8', 'Archive'); await has('#rd-history .ca-notice', 'archives when its reply ends');
      await has('#rd-history .rd-history-row:has([data-session-id="h8"])', 'Archives when its reply ends Undo'); await shot(`waiting-${look}`);
      demoState.chatArchiveNeeds = true; await archive.packet('h8'); await has('#rd-history .rd-history-row:has([data-session-id="h8"])', 'Needs you first, then it archives'); delete demoState.chatArchiveNeeds;
      await pressIn('#rd-history .rd-history-row:has([data-session-id="h8"])', 'Undo'); await waitFor("!document.querySelector('#rd-history .rd-history-row:has([data-session-id=\"h8\"])').innerText.includes('Undo')");

      // Several.
      archive.stop(); archive.start(); archive.packet('h1'); await waitFor("!!document.querySelector('#rd-history [data-session-id=\"h2\"]')");
      await menuItem('h2', 'Select'); await has('#rd-history .ca-pick-count', '2 selected');
      await click('#rd-history [data-pick-id="h4"]', { ctrlKey: true }); await has('#rd-history .ca-pick-count', '3 selected');
      await shot(`select-${look}`); await noSideways(`${look} select`);
      await click('#rd-history [data-pick-id="h3"]'); await has('#rd-history .ca-pick-count', '1 selected');   // leaving the child out leaves its parent out
      await click('#rd-history [data-pick-id="h7"]', { shiftKey: true });
      assert.ok(await js("document.querySelectorAll('#rd-history [aria-checked=\"true\"]').length") > 1, 'Shift and click takes the range');
      await js("document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))"); await waitFor("!document.querySelector('#rd-history .ca-tick')");
      assert.ok(await shown('#rd-history'), 'Escape leaves choosing, not the card');
      await menuItem('h1', 'Select'); await pressIn('#rd-history', 'Select all'); await has('#rd-history .ca-pick-count', '8 selected');
      await pressIn('#rd-history', 'Select none'); await click('#rd-history [data-filter="pinned"]'); await pressIn('#rd-history', 'Select all'); await has('#rd-history .ca-pick-count', '1 selected');
      await click('#rd-history [data-filter="all"]'); await click('#rd-history [data-pick-id="h2"]'); await click('#rd-history [data-pick-id="h1"]');
      await pressIn('#rd-history .ca-pick-bar', 'Move'); await waitFor("!!document.querySelector('.rd-conversation-menu')"); await js("[...document.querySelectorAll('.rd-conversation-menu button')].find(b => b.innerText.includes('Bike shop')).click()");
      await waitFor("!document.querySelector('#rd-history .ca-tick')");
      assert.deepEqual(archive.log.filter(l => l.path.endsWith('/project')).map(l => [l.path.split('/')[3], l.body.project_id]), [['h2', 'pb'], ['h3', 'pb']], 'Move moves the chosen chats');
      await menuItem('h2', 'Select'); await click('#rd-history [data-pick-id="h4"]'); await pressIn('#rd-history .ca-pick-bar', 'Archive');
      await has('#rd-history .ca-notice', 'Archived 3 chats'); await shot(`done-${look}`);
      await menuItem('h6', 'Select'); await click('#rd-history [data-pick-id="h7"]'); await pressIn('#rd-history .ca-pick-bar', 'Delete');
      await waitFor("[...document.querySelectorAll('dialog, [role=dialog]')].some(n => n.innerText.includes('Delete 2 chats?'))"); await js("[...document.querySelectorAll('dialog button, [role=dialog] button')].find(b => b.innerText.trim() === 'Delete chats').click()");
      await waitFor("!document.querySelector('#rd-history [data-session-id=\"h6\"]')"); for (let i = 0; i < 40 && archive.log.filter(l => /\/sessions\/h[67]$/.test(l.path)).length < 2; i++) await delay(50); assert.equal(archive.log.filter(l => /\/sessions\/h[67]$/.test(l.path)).length, 2);

      // The Archived list.
      archive.stop(); archive.start(); archive.data().archived.push(Object.assign(archive.data().chats.find(c => c.id === 'h5'), { archived_at: Date.now() / 1000 - 90, group: 'g9' })); archive.data().chats = archive.data().chats.filter(c => c.id !== 'h5');
      archive.packet('h1'); await has('#rd-history .rd-history-foot', 'Archived 4');
      demoState.chatArchiveDelay = 900; await click('#rd-history .ca-foot-button'); await waitFor("!!document.querySelector('#rd-history .ca-skeleton')"); await shot(`list-loading-${look}`); delete demoState.chatArchiveDelay;
      await waitFor("document.querySelectorAll('#rd-history .ca-row').length === 4");
      assert.match(await text('#rd-history .rd-history-title'), /Archived 4/); await has('#rd-history .ca-body', 'Bike shop · still runs weekdays 8:00');
      assert.ok(await js("document.querySelectorAll('#rd-history .ca-body .rd-history-group').length") >= 2, 'grouped by month'); await shot(`list-${look}`); await noSideways(`${look} list`);
      await click('#rd-history .ca-chip'); await waitFor("!!document.querySelector('.rd-conversation-menu')"); await js("[...document.querySelectorAll('.rd-conversation-menu button')].find(b => b.innerText.includes('Orbit launch')).click()");
      await waitFor("document.querySelectorAll('#rd-history .ca-row').length === 1"); await click('#rd-history .ca-chip'); await js("document.querySelector('.rd-conversation-menu button').click()"); await waitFor("document.querySelectorAll('#rd-history .ca-row').length === 4");
      const type = (selector, words) => js(`(() => { const n = document.querySelector(${q(selector)}); n.value = ${q(words)}; n.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
      await type('#rd-history .ca-list input', 'passport'); await has('#rd-history .ca-state', 'Nothing found'); await shot(`list-nomatch-${look}`);
      await pressIn('#rd-history .ca-state', 'Search all chats'); await waitFor("document.querySelector('#rd-history > .rd-history-searchbox input').value === 'passport'");
      await type('#rd-history > .rd-history-searchbox input', 'tyre'); await has('#rd-history .ca-found', 'Archived Winter tyre sizes Bike shop · archived');
      // The browser's own cross is a bright blue; Kairos's takes the field's colour. Read from the picture: a pseudo-element of the browser cannot be asked.
      const end = await js("(() => { const r = document.querySelector('#rd-history > .rd-history-searchbox input').getBoundingClientRect(); return { x: Math.round(r.right - 44), y: Math.round(r.top + 4), width: 40, height: Math.round(r.height - 8) }; })()");
      const bits = (await win.webContents.capturePage(end)).toBitmap(); let blue = 0;
      for (let at = 0; at < bits.length; at += 4) if (bits[at] > bits[at + 2] + 60) blue += 1;
      assert.equal(blue, 0, `${look}: the cross that clears is Kairos's own, not the browser's blue one`);
      await shot(`search-${look}`);
      await type('#rd-history > .rd-history-searchbox input', ''); await waitFor("!document.querySelector('#rd-history .ca-found')");
      demoState.chatArchiveFail = true; await click('#rd-history .ca-foot-button'); await has('#rd-history .ca-state', 'Could not read the archive'); await shot(`list-error-${look}`); delete demoState.chatArchiveFail;
      await pressIn('#rd-history .ca-state', 'Try again'); await waitFor("document.querySelectorAll('#rd-history .ca-row').length === 4");
      await click('#rd-history [data-archived-id="r1"] .ca-restore'); await has('#rd-history .ca-notice', '“Old homepage copy” is back in Orbit launch.'); await shot(`list-restored-${look}`);
      await pressIn('#rd-history .ca-notice', 'Undo'); await waitFor("!!document.querySelector('#rd-history [data-archived-id=\"r1\"]')");
      await click('#rd-history [data-archived-id="r3"] .rd-history-more:last-child'); await waitFor("!!document.querySelector('.rd-conversation-menu')");
      assert.deepEqual(await js("[...document.querySelectorAll('.rd-conversation-menu button span:last-child')].map(n => n.textContent)"), ['Open', 'Restore', 'Delete']); await js("document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))");
      const kept = archive.data().archived; archive.data().archived = []; archive.packet('r1'); await has('#rd-history .ca-state', 'Nothing is archived'); await shot(`list-empty-${look}`); archive.data().archived = kept; archive.packet('r1');
      await click('#rd-history .rd-history-trash-back'); await waitFor("!!document.querySelector('#rd-history .rd-history-tab')?.getClientRects().length");
      await click('#rd-history [data-mode="projects"]'); await click('#rd-history [data-project-id="pb"]'); await has('#rd-history .rd-history-foot', 'Archived 2'); assert.equal(await shown('#rd-history .chat-trash-toggle'), false); await shot(`project-${look}`);
      await click('#rd-history .ca-foot-button'); await waitFor("document.querySelectorAll('#rd-history .ca-row').length === 2"); await closeCard();

      // An archived chat that is open.
      await openChat('r2'); await has('.ca-open-bar', 'Archived'); assert.equal(await js("document.querySelector('#chat-input').placeholder"), 'Write here to bring it back'); await shot(`open-${look}`);
      await pressIn('.ca-open-bar', 'Restore'); await waitFor("document.querySelector('.ca-open-bar').hidden"); await has('.ca-notice.ca-float', 'is back in Bike shop.');
      assert.equal(await js("document.querySelector('#chat-input').placeholder"), 'Ask, build, or describe a change…');
      await openChat('r3'); await has('.ca-open-bar', 'Archived'); { const found = archive.data(); const c = found.archived.find(x => x.id === 'r3'); found.archived = found.archived.filter(x => x !== c); c.archived_at = null; found.chats.push(c); } archive.packet('r3'); await waitFor("document.querySelector('.ca-open-bar').hidden");

      // The card in a conversation.
      const items = [...Array(9)].map((_, i) => ({ id: `o${i}`, title: ['Header colour ideas', 'Old homepage copy', 'Button wording'][i] || `Orbit note ${i}`, updated_at: now0 - (60 + i * 5) * DAY, project_id: 'po', project: 'Orbit launch', with: i ? 0 : 1, working: i === 4, schedule: null }))
        .concat([...Array(6)].map((_, i) => ({ id: `b${i}`, title: ['Winter tyre sizes', 'Stock check', 'Helmet returns'][i] || `Shop note ${i}`, updated_at: now0 - (70 + i * 5) * DAY, project_id: 'pb', project: 'Bike shop', with: 0, working: false, schedule: i === 1 ? 'weekdays at 8:00' : null })))
        .concat([...Array(9)].map((_, i) => ({ id: `n${i}`, title: `Loose note ${i}`, updated_at: now0 - 90 * DAY, project_id: null, project: null, with: 0, working: false, schedule: null })));
      const base = { state: 'preview', reason: 'Not opened since October', left: 0, by: 'Kairos', items, problems: [], missing: [], waiting: 0, at_full: false };
      archive.data().batches = { c1: { ...base }, c2: { ...base }, c3: { ...base, state: 'applied', asked: 24, done: 22, problems: [{ id: 'b2', title: 'Helmet returns', why: 'you wrote in it a minute ago.' }, { id: 'o2', title: 'Button wording', why: 'it was deleted.' }] },
        c4: { ...base, state: 'undone', back: 23, missing: [{ id: 'o1', title: 'Old homepage copy' }] }, c5: { ...base, state: 'gone' }, c6: { ...base, state: 'applied', by: 'Kip', at_full: true, asked: 24, done: 24 } };
      demoState.chatArchiveCards = ['c1']; await openChat('h1'); const c1 = '[data-batch-id="c1"]';
      await has(c1, 'Archive 24 chats?'); await has(c1, 'No project'); await has(c1, '1 is still working. It goes when its reply ends.'); await shot(`card-${look}`);
      await pressIn(c1, 'Show all 24'); await click(`${c1} [data-chat="b0"] .ca-tick`); await click(`${c1} [data-chat="b1"] .ca-tick`); await has(c1, 'Archive 22 chats? 2 of 24 left out'); await has(c1, 'Bike shop · 4 of 6');
      assert.equal(await js(`document.querySelector('${c1} [data-group="pb"] .ca-tick').getAttribute('aria-checked')`), 'mixed'); await shot(`card-all-${look}`); await noSideways(`${look} card`);
      demoState.chatArchiveFail = true; await pressIn(c1, 'Apply'); await has(c1, 'Could not archive'); await shot(`card-fail-${look}`); delete demoState.chatArchiveFail;
      demoState.chatArchiveDelay = 900; await pressIn(c1, 'Try again'); await has(c1, 'Archiving 22 chats'); await shot(`card-going-${look}`); delete demoState.chatArchiveDelay;
      await has(c1, 'Archived 22 chats 1 goes when its reply ends'); assert.deepEqual(archive.log.filter(l => l.path.endsWith('/c1/apply')).at(-1).body.leave.sort(), ['b0', 'b1']); await shot(`card-done-${look}`);
      await pressIn(c1, 'Open Archived'); await waitFor("!!document.querySelector('#rd-history.is-archive')"); await closeCard();
      await pressIn(c1, 'Undo'); await has(c1, 'All 22 are back Where they were before');
      demoState.chatArchiveCards = ['c2', 'c3', 'c4', 'c5', 'c6']; await openChat('h7'); await openChat('h1'); await has('[data-batch-id="c2"]', 'Archive 24'); await pressIn('[data-batch-id="c2"]', 'Cancel'); await has('[data-batch-id="c2"]', 'Not archived Nothing changed');
      await has('[data-batch-id="c3"]', 'Archived 22 of 24 2 were left alone'); await has('[data-batch-id="c3"]', 'Helmet returns: you wrote in it a minute ago.'); await has('[data-batch-id="c4"]', '23 of 24 are back Old homepage copy was deleted since');
      await has('[data-batch-id="c5"]', 'This list is no longer open'); await has('[data-batch-id="c6"]', 'Kip archived 24 chats Not opened since October'); await shot(`card-states-${look}`);
      delete demoState.chatArchiveCards;

      // Narrower windows: the list slides over the chat; the card keeps to its column.
      for (const width of [900, 780]) {
        win.setContentSize(width, 800); await delay(350); await openChat('r1'); await openCard(); await click('#rd-history .ca-foot-button'); await waitFor("!!document.querySelector('#rd-history .ca-row')"); await noSideways(`${look} ${width}`);
        // Its backdrop dims the chat, never the list itself.
        const [under, list] = await js("[getComputedStyle(document.body, '::after').zIndex, getComputedStyle(document.querySelector('#rd-history')).zIndex].map(Number)");
        assert.ok(under > 0 && under < list, `the backdrop (${under}) lies under the list (${list}) at ${width}`);
        await shot(`narrow-${width}-list-${look}`); await closeCard();
        demoState.chatArchiveCards = ['c6']; archive.data().batches.c7 = { ...base }; demoState.chatArchiveCards = ['c7']; await openChat('h1'); await has('[data-batch-id="c7"]', 'Archive 24'); await noSideways(`${look} card ${width}`); await shot(`narrow-${width}-card-${look}`); delete demoState.chatArchiveCards;
      }
      win.setContentSize(1440, 900); await delay(300);
    }
  } finally {
    demoState.hostFeatures = hostBefore; archive.stop(); await setTheme(startTheme); await refreshFeatures(); await js("localStorage.removeItem('kairos:history-keep-open'); document.querySelector('.ca-notice.ca-float')?.remove()"); await closeCard(); await openChat('s1');
  }
};
const now0 = Date.now() / 1000;
module.exports.backend = backend;
