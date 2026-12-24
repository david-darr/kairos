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

module.exports = async ({ js, win, waitFor, delay, navigate, demoState, root }) => {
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
    assert.deepEqual(got.map(c => c.line), ['DOCUMENT · R3', 'CODE · R4', 'DESIGN · R5', 'VIDEO · R3']);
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
    await shotBoth('open-doc');
    assert.equal(await shown('#chat-messages .dv-card'), true, 'the card stays in the reply');
  } finally {
    demoState.deliverables = false; demoState.dvOn = false; delete demoState.dvDocLatest; delete demoState.dvDocNamed;
    await js("import('/static/js/chatContent.js').then(m => m.closeArtifact?.())").catch(() => {});
    await reset().catch(() => {});
    if (startTheme) await setTheme(startTheme).catch(() => {});
  }
};
module.exports.backend = backend;
