// One card for each thing Kairos makes (2.4.0 Chats item 5A, approved by David 2026-12-18; Designs/Chats spec
// "5. One card for each thing Kairos makes" and the "Deliverables and desktop states" boards). Files:
// static/js/chatDeliverableCard.js, chatDeliverableModel.js, static/css/chat-deliverable.css and the hook in
// chatContent.js. Run with `ui-smoke.cjs --deliverables-only`; the rules alone are scripts/test_chat_deliverable_card.cjs.
//
// A chat ("dv1", the boards' "Orbit launch page") whose reply links a document, an app, a design and a video stands in
// for the server while demoState.deliverables is set (before the real makes backend, which knows none of them):
//   off       host feature off: the plain cards as before ("Open beside the chat"), no preview card.
//   cards     on: four 12 px cards, at most 560 px, each with its first view 190 px tall (the first page, the app in a
//             window frame, the picture, the frame with play and length), "KIND · R<n>" in small gold capitals with the
//             status, the name, the kind's button (Export, Run, Compare, Studio) and gold Open.
//   newest    a new revision (make_changed) repaints the card: "DOCUMENT · R4", never a second card.
//   final     a named newest revision reads "DOCUMENT · FINAL · R4".
//   open      Open shows the document in the Makes side card.
//   pictures  Night and Parchment at 1440 × 900: cards, cards-design-video, open-doc. To DELIVERABLES_SHOTS (default data/ui-review/deliverables).
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const T = 1_790_000_000;
const SID = 'dv1';
const DOC = 'a1a1a1a1a1a1', APP = 'b2b2b2b2b2b2', DESIGN = 'c3c3c3c3c3c3', VIDEO = 'd4d4d4d4d4d4';
const PLAN = ['# Launch plan', '', 'For the launch team · 4 pages', '',
  'Orbit goes live on Thursday at 9:00. This plan covers the week before, the day itself and the first week after, with one owner for each step.', '',
  '## 1. The week before', '', 'Freeze the page on Monday. From then on, only fixes that block the launch go in.', '',
  'Send the press note on Tuesday under embargo. Book the venue walk-through for Wednesday afternoon.', ''].join('\n');
// The app's page starts with the real script the server puts there, so the card hears that it runs.
const SHIM = fs.readFileSync(path.join(__dirname, '../static/js/makesBridge.js'), 'utf8').match(/\/\*SHIM-START\*\/([\s\S]*?)\/\*SHIM-END\*\//)[1];
// An app's page has its own policy (core/chat_makes.py csp), not the test server's, which stops inline scripts.
const FRAME_POLICY = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'none'; frame-ancestors 'self'; sandbox allow-scripts allow-forms";
const PAGE = '<!doctype html><html><body style="margin:0;background:#140e0c;color:#fff"><h1>More time. More you.</h1></body></html>';
// The boards' cover: a warm light, a lilac ring and the two lines. Served as SVG wherever a picture is asked for.
const COVER = `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="440" viewBox="0 0 1200 440"><defs><radialGradient id="g" cx="82%" cy="50%" r="60%">
<stop offset="0" stop-color="#fff3cf"/><stop offset=".15" stop-color="#f2b866"/><stop offset=".28" stop-color="#b0563a"/><stop offset=".45" stop-color="#3a1f2a"/><stop offset=".7" stop-color="#160f10"/></radialGradient></defs>
<rect width="1200" height="440" fill="#140e0c"/><rect width="1200" height="440" fill="url(#g)"/><circle cx="1010" cy="220" r="190" fill="none" stroke="rgba(160,120,200,.6)" stroke-width="22"/>
<text x="84" y="120" fill="#E0A84A" font-size="20" letter-spacing="8" font-family="Georgia">KAIROS</text>
<text x="84" y="220" fill="#fff" font-size="76" font-style="italic" font-family="Georgia">More time.</text><text x="84" y="310" fill="#fff" font-size="76" font-style="italic" font-family="Georgia">More <tspan fill="#F2C46A">you.</tspan></text></svg>`;

function backend({ state }) {
  const make = id => {
    const latest = id === DOC ? (state.dvDocLatest || 3) : 4;
    const versions = Array.from({ length: latest }, (_, i) => ({ n: i + 1, at: T + i, by: 'Kairos', bytes: 900, name: id === DOC && i + 1 === latest && state.dvDocNamed ? 'Final' : null, pinned: false }));
    return id === DOC ? { id, session_id: SID, type: 'document', title: 'Launch plan', language: null, created: T, updated: T + 9, latest, url: `/makes/${id}`, versions, can_edit: true }
      : { id, session_id: SID, type: 'app', title: 'Orbit launch page', language: null, created: T, updated: T + 9, latest, url: `/makes/${id}`, versions, can_edit: true };
  };
  return {
    serve(url, req, res) {
      if (!state.deliverables) return false;
      const json = (value, code = 200) => { res.statusCode = code; res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(value)); return true; };
      const svg = () => { res.setHeader('Content-Type', 'image/svg+xml'); res.end(COVER); return true; };
      const p = url.pathname;
      if (p === '/api/makes/features') return json({ deliverable_cards: !!state.dvOn });
      if (p === `/api/sessions/${SID}` && req.method === 'GET') return json({ id: SID, title: 'Orbit launch page', model_endpoint_id: 'm1', created_at: T, updated_at: T + 60, permission_mode: 'base', messages: [
        { role: 'user', content: 'Make a one-page launch plan, a cover and a 30-second teaser.', ts: T },
        { role: 'assistant', ts: T + 50, content: 'Here they are. The plan is checked for links and tables; the cover and the teaser passed the phone checks.\n\n'
          + `[Make: Launch plan](/makes/${DOC})\n\n[Make: Orbit launch page](/makes/${APP})\n\n[Design: Launch cover](/designs/${DESIGN})\n\n[Video: Launch teaser](/videos/${VIDEO})` }] });
      if (p === `/api/sessions/${SID}/family`) return json({ parent: null, self: null, workspace: { show: false, why: [], made: 0 } });
      const m = p.match(/^\/api\/makes\/([a-f0-9]{12})(\/.*)?$/);
      if (m && (m[1] === DOC || m[1] === APP)) {
        const rest = m[2] || '';
        if (!rest) return json(make(m[1]));
        const v = rest.match(/^\/versions\/(\d+)$/);
        if (v) return json({ n: Number(v[1]), latest: make(m[1]).latest, type: make(m[1]).type, language: null, content: m[1] === DOC ? PLAN : PAGE });
        if (rest === '/thumb') return svg();
        if (rest === '/frame') { res.setHeader('Content-Type', 'text/html'); res.setHeader('Content-Security-Policy', FRAME_POLICY); res.end(PAGE.replace('<body', () => `<script>${SHIM.replace('__CHANNEL__', () => JSON.stringify(url.searchParams.get('channel')))}</script><body`)); return true; }
        if (rest === '/comments') return json([]);
        return json({ detail: 'Not in this check' }, 404);
      }
      if (p === `/api/designs/${DESIGN}`) return json({ id: DESIGN, title: 'Launch cover', version: 5, first_board: 'cover', boards: { cover: { title: 'Cover', w: 1200, h: 440 } }, comments: [], render_available: false });
      if (p === `/api/designs/${DESIGN}/boards/cover/thumb`) return svg();
      if (p === `/api/videos/${VIDEO}`) return json({ id: VIDEO, title: 'Launch teaser', bpm: 120, beats: [{ bars: 8 }, { bars: 7 }], aspects: ['16:9'], cut: 3 });
      if (p === `/api/videos/${VIDEO}/player`) { res.setHeader('Content-Type', 'text/html'); res.end(`<!doctype html><body style="margin:0">${COVER}</body>`); return true; }
      if (p === '/api/system/custom-tabs') return json([{ id: 'studio', name: 'Studio' }]);
      if (p === `/api/tab-studio/videos/${VIDEO}/resources`) return json({ thumbnail: 'frame.svg', renders: [] });
      if (p === `/api/videos/${VIDEO}/renders/frame.svg`) return svg();
      return false;
    },
  };
}

module.exports = async ({ js, win, writes, waitFor, delay, navigate, demoState, root, liveFinish }) => {
  const folder = process.env.DELIVERABLES_SHOTS || path.join(root, 'data', 'ui-review', 'deliverables');
  fs.mkdirSync(folder, { recursive: true });
  const q = s => JSON.stringify(s);
  const capture = async name => { await delay(450); fs.writeFileSync(path.join(folder, name + '.png'), (await win.webContents.capturePage()).toPNG()); };
  const setTheme = async mode => { await js(`import('/static/js/appearance.js').then(m => m.updateAppearance({ mode: ${q(mode)} }))`); await delay(300); };
  const startTheme = await js("import('/static/js/appearance.js').then(m => m.getAppearance().mode)");
  const shotBoth = async name => { await capture(`Night-${name}`); await setTheme('default'); await capture(`Parchment-${name}`); await setTheme('night'); };
  const click = sel => js(`(() => { const n = document.querySelector(${q(sel)}); if (!n) throw Error('Nothing at ' + ${q(sel)}); n.click(); return true; })()`);
  const shown = sel => js(`(() => { const n = document.querySelector(${q(sel)}); return !!n && !n.closest('[hidden]') && n.getClientRects().length > 0; })()`);
  const colour = expr => js(`(() => { const n = document.createElement('i'); n.style.color = ${q(expr)}; document.body.append(n); const c = getComputedStyle(n).color; n.remove(); return c; })()`);
  const cards = () => js(`[...document.querySelectorAll('#chat-messages .dv-card')].map(c => { const r = c.getBoundingClientRect(), s = getComputedStyle(c), v = c.querySelector('.dv-view').getBoundingClientRect();
    return { kind: c.dataset.kind, line: c.querySelector('.dv-kind').textContent, status: c.querySelector('.dv-status').textContent, name: c.querySelector('.dv-name').textContent,
      buttons: [...c.querySelectorAll('.dv-actions .dv-btn')].map(b => b.textContent), gold: getComputedStyle(c.querySelector('.dv-btn.is-gold') || c).backgroundColor,
      kindColour: getComputedStyle(c.querySelector('.dv-kind')).color, kindSize: getComputedStyle(c.querySelector('.dv-kind')).fontSize,
      w: r.width, radius: s.borderTopLeftRadius, border: s.borderTopWidth, view: Math.round(v.height), picture: !!c.querySelector('.dv-view img, .dv-view .dv-page, .dv-view .dv-window'),
      play: !!c.querySelector('.dv-play'), length: c.querySelector('.dv-length')?.textContent || null, page: c.querySelector('.dv-page-title')?.textContent || null }; })`);
  const openChat = async () => {
    await navigate('chat', { sessionId: 's1' }); await delay(200);
    await navigate('chat', { sessionId: SID });
    await waitFor(`document.querySelector('#chat-messages')?.dataset.sessionId === ${q(SID)} && document.querySelectorAll('#chat-messages .msg').length >= 2`);
    await delay(500);
  };
  const reset = () => js("import('/static/js/chatDeliverableCard.js').then(m => { m._forgetDeliverables(); return true; })");

  // The page asked for the makes' features before this check answers them, so that request waits for the real routes' helper
  // (makes-app-checks.cjs) to start, and the browser holds the next one for the same address behind it. Wait for the helper first.
  assert.equal(await js("fetch('/api/makes?chat=s1').then(r => r.status)"), 200, 'the makes helper answers');
  demoState.deliverables = true;
  try {
    win.setContentSize(1440, 900); await delay(400);
    await js("localStorage.setItem('kairos:chat-rail', 'closed')");
    await setTheme('night');

    // -- off -------------------------------------------------------------------------------------------------------------
    demoState.dvOn = false; await reset();
    await openChat();
    await waitFor("document.querySelectorAll('#chat-messages .make-card-link').length === 2");
    await delay(400);
    assert.equal(await js("document.querySelectorAll('#chat-messages .dv-card').length"), 0, 'off: no preview card');
    assert.equal(await js("document.querySelectorAll('#chat-messages .design-card-link, #chat-messages .video-card-link').length"), 2, 'off: the design and video cards as before');

    // -- on: four cards ----------------------------------------------------------------------------------------------------
    demoState.dvOn = true; await reset();
    await openChat();
    await waitFor("document.querySelectorAll('#chat-messages .dv-card').length === 4 && [...document.querySelectorAll('#chat-messages .dv-kind')].every(n => !/STARTING/.test(n.textContent))", 8000);
    await waitFor("[...document.querySelectorAll('#chat-messages .dv-actions')].every(n => n.children.length === 2)", 6000);
    await delay(500);
    assert.equal(await js("document.querySelectorAll('#chat-messages .make-card-link, #chat-messages .design-card-link, #chat-messages .video-card-link').length"), 0, 'the plain cards gave their place');
    const got = await cards();
    assert.deepEqual(got.map(c => c.kind), ['document', 'code', 'design', 'video']);
    assert.deepEqual(got.map(c => c.line), ['DOCUMENT · R3', 'CODE · V4', 'DESIGN · DRAFT 5', 'VIDEO · CUT 3']);
    assert.deepEqual(got.map(c => c.name), ['Launch plan', 'Orbit launch page', 'Launch cover', 'Launch teaser']);
    assert.deepEqual(got.map(c => c.buttons), [['Export', 'Open'], ['Run', 'Open'], ['Compare', 'Open'], ['Studio', 'Open']], 'one action for the kind, then Open');
    const gold = await colour('var(--rd-gold)'), pen = await colour('var(--wf-pen)');
    for (const c of got) {
      assert.equal(c.gold, gold, `${c.kind}: Open is gold`);
      assert.equal(c.kindColour, pen, `${c.kind}: the kind line is gold`);
      assert.equal(c.kindSize, '11.5px');
      assert.equal(c.radius, '12px'); assert.equal(c.border, '1px');
      assert.ok(c.w <= 560, `${c.kind}: at most 560 px (${c.w})`);
      assert.equal(c.view, 190, `${c.kind}: the first view is 190 px`);
      assert.ok(c.picture, `${c.kind}: its first view is drawn`);
    }
    assert.equal(got[0].page, 'Launch plan', 'the document shows its first page');
    assert.ok(got[3].play && got[3].length === '0:30', 'the video: play and its length');
    assert.match(got[0].status, /Saved/);
    await js("document.querySelectorAll('#chat-messages .dv-card')[0].scrollIntoView({ block: 'start' })");
    await js("document.querySelector('#chat-messages').scrollTop -= 160");
    await shotBoth('cards');
    await js("document.querySelectorAll('#chat-messages .dv-card')[2].scrollIntoView({ block: 'start' })");
    await js("document.querySelector('#chat-messages').scrollTop -= 90");
    await shotBoth('cards-design-video');

    // -- a new revision repaints the card, never a second one -----------------------------------------------------------------
    demoState.dvDocLatest = 4;
    await js(`document.dispatchEvent(new CustomEvent('kairos:make-changed', { detail: { type: 'make_changed', makeId: ${q(DOC)}, sessionId: 'elsewhere', title: 'Launch plan' } }))`);
    await waitFor("document.querySelector('#chat-messages .dv-card .dv-kind')?.textContent === 'DOCUMENT · R4'", 4000);
    assert.equal(await js("document.querySelectorAll('#chat-messages .dv-card').length"), 4, 'still one card per thing');
    demoState.dvDocNamed = true;
    await js(`document.dispatchEvent(new CustomEvent('kairos:make-changed', { detail: { type: 'make_changed', makeId: ${q(DOC)}, sessionId: 'elsewhere', title: 'Launch plan' } }))`);
    await waitFor("document.querySelector('#chat-messages .dv-card .dv-kind')?.textContent === 'DOCUMENT · FINAL · R4'", 4000);

    // -- Open: the Makes side card ------------------------------------------------------------------------------------------
    await click('#chat-messages .dv-card[data-kind="document"] .dv-btn.is-gold');
    await waitFor("[...document.querySelectorAll('.makes-tab-name, .makes-picker-text, .makes-title')].some(n => /Launch plan/.test(n.textContent)) || !!document.querySelector('.makes-doc, .makes-document, [data-make-type=\"document\"]')", 6000);
    await delay(600);
    // The page on a card is paper: no smudge from the shadow a reply's words carry (seen in a picture, 2026-12-23).
    assert.equal(await js("getComputedStyle(document.querySelector('#chat-messages .dv-page-line')).textShadow"), 'none', 'the page on the card has no text shadow');
    // As the board draws it: the kind over the name, once; the steps, the message, Fill the window and Close at the right; at the
    // foot one line with Export, what a change may touch, and the box.
    const side = await js(`(() => { const box = s => { const r = document.querySelector(s).getBoundingClientRect(); return { x: r.x, w: r.width, h: r.height, top: r.top, bottom: r.bottom, right: r.right }; };
      const seen = n => !!n && n.getClientRects().length > 0 && getComputedStyle(n).visibility !== 'hidden';
      const head = document.querySelector('.makes-pane .artifact-tab-panel:not([hidden]) .makes-head');
      return { pane: box('.makes-pane'), head: box('.makes-pane .artifact-tab-panel:not([hidden]) .makes-head'), kind: box('.makes-pane .msc-kind'), name: box('.makes-pane .artifact-tab-panel:not([hidden]) h2'),
        box: box('.makes-pane .msc-box'), page: box('.makes-pane .artifact-tab-panel:not([hidden])'), steps: box('.makes-pane .makes-stepper'),
        words: [...head.querySelectorAll('.msc-kind, h2, .makes-step-label, .makes-badge, .artifact-detail, .makes-picker-text, .makes-tab-name')].filter(seen).map(n => n.textContent),
        actions: [...head.querySelectorAll('.makes-actions > :is(button, a)')].filter(seen).map(n => n.getAttribute('aria-label')),
        known: document.querySelector('.msc-known').textContent, link: document.querySelector('.msc-export').textContent, href: document.querySelector('.msc-export').getAttribute('href'),
        send: box('.msc-send'), note: document.querySelector('.msc-note').textContent }; })()`);
    assert.deepEqual(side.words, ['DOCUMENT', 'Launch plan', 'r4 of 4'], `the header says each thing once: ${JSON.stringify(side)}`);
    assert.deepEqual(side.actions, ['Go to the message that made it', 'Fill the window', 'Close Makes'], 'the header has the board\'s buttons and no others');
    assert.ok(side.kind.bottom <= side.name.top + 2 && side.steps.x > side.name.x && Math.abs(side.kind.x - side.name.x) < 1, `the kind stands over the name: ${JSON.stringify(side)}`);
    assert.ok(side.head.h < 72, `one row: ${side.head.h}`);
    assert.ok(side.box.w > side.pane.w - 8 && side.pane.bottom - side.box.bottom <= 4 && side.page.bottom <= side.box.top + 1, `the change box is the pane's foot: ${JSON.stringify(side)}`);
    assert.match(side.known, /^\d+ words? · Saved$/); assert.equal(side.link, 'Export'); assert.match(side.href, /\/api\/makes\/.+\/download\?v=4/);
    assert.ok(Math.abs(side.send.w - side.send.h) < 1 && side.send.w >= 32, 'Send is the round gold arrow');
    assert.equal(side.note, 'The whole thing can change');
    await shotBoth('open-doc');
    // The change box: what you were typing in the chat stays and nothing is sent for you; with an empty message it is sent.
    const users = () => js("[...document.querySelectorAll('#chat-messages .msg.user')].map(n => n.textContent)");
    const say = (selector, words) => js(`(() => { const n = document.querySelector(${q(selector)}); n.value = ${q(words)}; n.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
    const before = (await users()).length;
    await say('#chat-input', 'And tell Ann about it');
    await say('.msc-input', 'Make the first part shorter');
    await click('.msc-send');
    await waitFor("document.querySelector('.msc-input').value === ''");
    await delay(400);
    assert.equal(await js("document.querySelector('#chat-input').value"), 'And tell Ann about it\n\nMake the first part shorter', 'your unfinished message is kept, with the change after it');
    assert.equal((await users()).length, before, 'a message you were still writing is never sent for you');
    await say('#chat-input', '');
    await say('.msc-input', 'Use a calmer title');
    await click('.msc-send');
    await waitFor(`document.querySelectorAll('#chat-messages .msg.user').length > ${before}`, 6000);
    assert.match((await users()).at(-1), /Use a calmer title/, 'with nothing else written, one press sends it');
    const posted = JSON.parse(writes.filter(w => w.path === '/api/chat/live').at(-1).body);
    assert.deepEqual(posted.references.map(r => [r.kind, r.make_id, r.version]), [['make_change', DOC, 4]], 'and it says which make, and which version of it');
    assert.equal(await shown('#chat-messages .dv-card'), true, 'the card stays in the reply');

    // -- one paragraph (Designs/Chats "Asking for a change in it"): a gold outline, the tag, "Only this paragraph changes" ------------
    const PART = '.makes-pane .artifact-document > [data-pick="md:lines=9-9"]';
    const foot = () => js(`(() => { const n = document.querySelector('.msc-note-words'), t = document.querySelector('.makes-pane .msc-selected'), i = document.querySelector('.msc-input');
      return { note: n.textContent, pin: !!document.querySelector('.msc-pin:not([hidden])'), hint: i.placeholder, picked: [...document.querySelectorAll('.makes-pane .msc-picked')].map(b => b.dataset.pick), tag: t?.textContent || null }; })()`);
    const free = { note: 'The whole thing can change', pin: false, hint: 'Ask for a change…', picked: [], tag: null };
    const one = { note: 'Only this paragraph changes', pin: true, hint: 'Make this shorter…', picked: ['md:lines=9-9'], tag: 'Selected' };
    assert.deepEqual(await foot(), free);
    await click(PART + ' p');
    assert.deepEqual(await foot(), one, 'a click picks the paragraph');
    const look = await js(`(() => { const b = document.querySelector(${q(PART)}), t = document.querySelector('.makes-pane .msc-selected'), r = b.getBoundingClientRect(), s = t.getBoundingClientRect();
      const c = getComputedStyle(b, '::before'), over = b.previousElementSibling.getBoundingClientRect();
      return { line: c.borderTopColor, width: parseFloat(c.borderTopWidth), clear: r.top + parseFloat(c.top) >= over.bottom, under: s.top >= r.bottom && s.top - r.bottom < 24, right: Math.abs(s.right - r.right) <= 2, h: s.height }; })()`);
    assert.ok(look.line === gold && look.width > 0 && look.width <= 1.5 && look.clear && look.under && look.right && look.h === 26, `a thin gold outline clear of the part before it, the tag under it at the right: ${JSON.stringify(look)}`);
    await js("document.querySelectorAll('#toast-host .toast').forEach(t => t.remove()), true");
    await shotBoth('open-doc-paragraph');
    await click(PART + ' p');
    assert.deepEqual(await foot(), free, 'the same again lets it go');
    // The keyboard: one stop for the page, the arrows move, Enter picks, Escape lets go and the document stays open.
    const key = async code => { win.webContents.sendInputEvent({ type: 'keyDown', keyCode: code }); win.webContents.sendInputEvent({ type: 'keyUp', keyCode: code }); await delay(80); };
    assert.equal(await js("document.querySelectorAll('.makes-pane .artifact-document > [tabindex=\"0\"]').length"), 1);
    win.webContents.focus();
    await js("document.querySelector('.makes-pane .artifact-document > [tabindex=\"0\"]').focus(), true");
    await key('Up');
    assert.equal(await js('document.activeElement.dataset.pick'), 'md:lines=7-7', 'Up moves to the part before it');
    await key('Return');
    assert.equal((await foot()).note, 'Only this heading changes');
    await key('Down'); await key('Return');
    assert.deepEqual(await foot(), one);
    await key('Escape');
    assert.deepEqual(await foot(), free); assert.equal(await shown('.makes-pane'), true, 'Escape only let the paragraph go');
    // An older version and the source view offer nothing to pick: a change always starts from the newest one.
    await click('.makes-step-prev');
    await waitFor("/^r3 of 4$/.test(document.querySelector('.makes-step-label').textContent)", 4000);
    await click(PART + ' p');
    assert.deepEqual(await foot(), free, 'an older version: nothing to pick');
    await click('.makes-step-next');
    await waitFor("/^r4 of 4$/.test(document.querySelector('.makes-step-label').textContent)", 4000);
    // Sent: the request names those lines, and the paragraph is let go.
    const sentBefore = writes.filter(w => w.path === '/api/chat/live').length;
    await waitFor("!document.querySelector('#chat-send')?.disabled && !document.querySelector('.chat-stop:not([hidden])')", 8000).catch(() => {});
    await click(PART + ' p');
    await say('.msc-input', 'Make this shorter');
    await click('.msc-send');
    for (let i = 0; i < 80 && writes.filter(w => w.path === '/api/chat/live').length === sentBefore; i++) await delay(100);
    const asked = JSON.parse(writes.filter(w => w.path === '/api/chat/live').at(-1).body);
    assert.deepEqual(asked.references.map(r => [r.kind, r.make_id, r.version, r.scope]), [['make_change', DOC, 4, { kind: 'paragraph', start: 9, end: 9 }]], 'the request names the paragraph');
    assert.deepEqual(await foot(), free, 'and it is let go');
    // A new version is drawn anew: a pick never carries over to other lines.
    await click(PART + ' p');
    demoState.dvDocLatest = 5;
    await js(`document.dispatchEvent(new CustomEvent('kairos:make-changed', { detail: { type: 'make_changed', makeId: ${q(DOC)}, sessionId: ${q(SID)}, version: 5, title: 'Launch plan' } }))`);
    await waitFor("/^r5 of 5$/.test(document.querySelector('.makes-step-label').textContent)", 6000);
    assert.deepEqual(await foot(), free, 'a new version starts with nothing picked');

    // A reply is running (the chat's Send is Stop then): the change waits its turn as with Enter, and the reply goes on.
    const status = () => js(`import('/static/js/chatStream.js').then(m => m.getInFlight(${q(SID)})?.status || 'over')`);
    for (let i = 0; i < 160 && await status() === 'processing'; i++) await delay(50);
    const posts = () => writes.filter(w => w.path === '/api/chat/live'), stops = () => writes.filter(w => w.path === '/api/chat/live/stop').length;
    const stopped = stops();
    demoState.liveHoldIds = [SID];
    await say('#chat-input', 'Check the dates in the plan');
    await js("document.getElementById('chat-send').click()");
    await waitFor("document.getElementById('chat-send')?.dataset.mode === 'stop'", 6000);
    // The button turns before the message itself arrives here: counted only once it has.
    const has = text => posts().filter(w => (w.body || '').includes(text)).length, asked0 = has('Make the title shorter');
    for (let i = 0; i < 200 && !(posts().at(-1)?.body || '').includes('Check the dates in the plan'); i++) await delay(25);
    const running = posts().length;
    await say('.msc-input', 'Make the title shorter');
    await click('.msc-send');
    await waitFor("document.querySelectorAll('.chat-queue-item').length === 1", 4000);
    await delay(300);
    assert.equal(await status(), 'processing', 'the reply that was running still runs');
    assert.equal(stops(), stopped, 'nothing stopped it'); assert.equal(posts().length, running, 'and nothing was sent into it'); assert.equal(has('Make the title shorter'), asked0, 'the change itself least of all');
    assert.equal(await js("document.querySelector('#chat-input').value"), '', 'the change is not left in the box');
    await shotBoth('change-queued');
    demoState.liveHoldIds = []; liveFinish(SID);
    for (let i = 0; i < 120 && posts().length === running; i++) await delay(50);
    const queued = JSON.parse(posts().at(-1).body);
    assert.match(queued.message, /Make the title shorter/, 'it goes when the reply has finished');
    assert.deepEqual(queued.references.map(r => [r.kind, r.make_id]), [['make_change', DOC]], 'with the make it is about');
    for (let i = 0; i < 160 && await status() === 'processing'; i++) await delay(50);

    // A file with no words is a message being written too: it is never sent along with the change.
    demoState.replyMedia = true;
    const had = posts().length;
    await js(`(() => { const data = new DataTransfer(); data.items.add(new File([new Uint8Array([137, 80, 78, 71])], 'picture.png', { type: 'image/png' }));
      document.querySelector('#chat-input').dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true })); return true; })()`);
    await waitFor("document.querySelector('#attach-strip').childElementCount === 1", 6000);
    await say('.msc-input', 'Add a map');
    await click('.msc-send');
    await waitFor("document.querySelector('#chat-input').value === 'Add a map'", 4000);
    await delay(300);
    assert.equal(posts().length, had, 'the attached file is not sent for you');

    // Code, as its board draws it: Preview and Source, its sandbox, Desktop and Phone, and gold Run with the version it runs.
    await click('#chat-messages .dv-card[data-kind="code"] .dv-btn.is-gold');
    await waitFor("document.querySelector('.makes-pane .makes-step-label')?.textContent === 'v4 of 4'", 6000); await delay(400);
    const code = await js(`(() => { const t = s => document.querySelector('.makes-pane ' + s)?.textContent; const one = n => n && n.getClientRects().length > 0;
      return { kind: [...document.querySelectorAll('.makes-pane .msc-kind')].find(one)?.textContent, views: [...document.querySelectorAll('.makes-view-btn')].map(n => n.textContent), box: t('.msc-sandbox'), run: t('.msc-run'), note: t('.msc-note'), link: t('.msc-export'), tabs: one(document.querySelector('.makes-tabs')) }; })()`);
    assert.deepEqual(code, { kind: 'CODE', views: ['Preview', 'Source'], box: 'Runs in its own sandbox', run: 'Run v4', note: 'Asks for v5; v4 stays', link: 'Download v4', tabs: true });
    await click('.makes-pane .msc-run'); await delay(500);
    const phone = await js("(async () => { [...document.querySelectorAll('.msc-width')].at(-1).click(); await new Promise(r => setTimeout(r, 200)); const s = document.querySelector('.makes-pane .makes-app-stage').getBoundingClientRect(); return { w: s.width, on: document.querySelector('.msc-width[aria-pressed=\"true\"]').textContent }; })()");
    assert.deepEqual([phone.on, Math.round(phone.w) <= 392], ['Phone', true], 'Phone shows it at a phone\'s width');
    await js("document.querySelector('.msc-width').click()");
    // One row at the card's usual width and at its narrowest: Run stands beside Desktop and Phone, whole, and nothing runs off; the sandbox line takes two lines at most.
    const row = await js(`(() => { const r = s => document.querySelector('.makes-pane ' + s).getBoundingClientRect(), mid = b => b.top + b.height / 2;
      const run = r('.msc-run'), widths = r('.msc-widths'), views = r('.makes-switch'), bar = r('.makes-bar');
      return { width: Math.round(r('').width || bar.width), level: Math.max(Math.abs(mid(run) - mid(widths)), Math.abs(mid(run) - mid(views))), beside: run.left >= widths.right, inside: run.right <= bar.right + 1, height: run.height, note: r('.msc-sandbox').height }; })()`);
    assert.ok(row.level <= 2 && row.beside && row.inside && row.height <= 34 && row.note <= 32, `Preview, Desktop, Phone and Run stand in one row: ${JSON.stringify(row)}`);
    await waitFor("[...document.querySelectorAll('.makes-pane .makes-view')].some(v => v.getClientRects().length && v.dataset.ready === 'true')", 15000);
    await waitFor("![...document.querySelectorAll('.toast, .rd-toast')].some(n => n.getClientRects().length)", 12000).catch(() => {});
    await shotBoth('open-code');
  } finally {
    demoState.liveHoldIds = []; demoState.replyMedia = false; liveFinish(SID);
    demoState.deliverables = false; demoState.dvOn = false; delete demoState.dvDocLatest; delete demoState.dvDocNamed;
    await js("import('/static/js/chatContent.js').then(m => m.closeArtifact?.())").catch(() => {});
    await reset().catch(() => {});
    if (startTheme) await setTheme(startTheme).catch(() => {});
  }
};
module.exports.backend = backend;
