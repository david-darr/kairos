// Replies laid out like a document (Designs/Chats "Replies with pictures, video and files", design A, approved by
// David 2026-12-18; host features chat_reply_media, chat_media_tools, chat_media_cutout). Files: static/js/mediaReply.js,
// mediaReplyModel.js, chatMediaFeatures.js, mediaViewerDock.js, the .is-doc look of mediaViewer.js, chatContent.js's
// switch, views/chat.js's kairos:viewer-send, static/css/media-reply.css. Run with `ui-smoke.cjs --media-reply-only`.
//
// demoState.replyMedia turns the three parts on in the demo and adds three Kairos replies to s1 shaped like the boards
// (a report with two pictures, pictures with thumbnails and a document, a before-and-after video).
//   replies     in place at the width of the text, up to 640 px; two wide pictures stacked in one frame with the
//               caption under them; headings 21/16 px; gold file links; three pictures: one large, thumbnails beside
//               it (a press swaps the large one); a PDF's first page with name, facts, Save and Open; the video's
//               frame, BEFORE/AFTER, play, the 44 px control line. The person's own attachments keep today's stack.
//   viewer      over the chat area only (sidebar and tab bar clear); the name over "1 of N · W × H · PNG"; Fit,
//               Copy, Save, Open beside the chat, Close; thumbnails down the left, 52 px, gold ring; the tool bar
//               (Mark up, Comment, Remove background, Erase, Resize) over the message box with the picture's chip.
//   tools       each asks through the permission card inside the viewer: Resize and Erase make a copy that comes
//               next in the viewer and after its source in the reply; Cancel makes nothing; Mark up and Comment
//               put the marks on the chip and send them with the message; Escape leaves a tool before the viewer.
//   off         with the parts off, a reply keeps today's 340 px cards (the media-viewer checks hold the rest).
//   pictures    Night and Parchment at 1440 x 900 (the boards' size), 900 and 500 px wide, to MEDIA_REPLY_SHOTS
//               (default data/ui-review/media-reply), with compare/ side-by-sides against the boards when present.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

module.exports = async function checkMediaReply({ js, win, waitFor, delay, navigate, demoState, root }) {
  const folder = process.env.MEDIA_REPLY_SHOTS || path.join(root, 'data', 'ui-review', 'media-reply');
  fs.mkdirSync(folder, { recursive: true });
  const shots = [];
  const shot = async name => { await delay(450); fs.writeFileSync(path.join(folder, name + '.png'), (await win.webContents.capturePage()).toPNG()); shots.push(name); };
  const q = s => JSON.stringify(s);
  const features = "import('/static/js/chatMediaFeatures.js')";
  const setTheme = async mode => { await js(`import('/static/js/appearance.js').then(m => m.updateAppearance({ mode: ${q(mode)} }))`); await delay(250); };
  const startTheme = await js("import('/static/js/appearance.js').then(m => m.getAppearance().mode)");
  const mouse = params => win.webContents.debugger.sendCommand('Input.dispatchMouseEvent', params);
  const drag = async (from, to, steps = 6) => {
    await mouse({ type: 'mouseMoved', x: from.x, y: from.y, button: 'none' });
    await mouse({ type: 'mousePressed', x: from.x, y: from.y, button: 'left', buttons: 1, clickCount: 1 });
    for (let i = 1; i <= steps; i++) await mouse({ type: 'mouseMoved', x: from.x + (to.x - from.x) * i / steps, y: from.y + (to.y - from.y) * i / steps, button: 'left', buttons: 1 });
    await mouse({ type: 'mouseReleased', x: to.x, y: to.y, button: 'left', buttons: 0, clickCount: 1 });
    await delay(60);
  };
  const reply = text => `[...document.querySelectorAll('#chat-messages .msg.assistant')].find(m => m.textContent.includes(${q(text)}))`;
  const PICS = reply('The first playable map is set up'), THUMBS = reply('This one is worth a try'), VIDEO = reply('All three changes are in');
  const V = '.media-viewer';
  const rect = sel => js(`(() => { const r = document.querySelector(${q(sel)})?.getBoundingClientRect(); return r && { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height }; })()`);
  const allow = async (choice = 'once') => {
    await waitFor(`!!document.querySelector('${V} .permission-dialog[open] [data-choice="${choice}"]')`);
    await js(`document.querySelector('${V} .permission-dialog[open] [data-choice="${choice}"]').click(); true`);
  };
  const openChat = async () => {
    await navigate('home');
    await navigate('chat', { sessionId: 's1' });
    try { await waitFor(`!!(${PICS})?.querySelector('.mr-group.is-pair .mr-picture') && !!(${THUMBS})?.querySelector('.mr-doc') && !!(${VIDEO})?.querySelector('.mr-video')`); }
    catch (error) {
      console.log('media reply: transcript', await js(`JSON.stringify({ features: await ${features}.then(m => m.mediaFeatures()), session: document.querySelector('#chat-messages')?.dataset.sessionId,
        replies: document.querySelectorAll('#chat-messages .mr-reply').length, groups: document.querySelectorAll('#chat-messages .mr-group').length,
        texts: [...document.querySelectorAll('#chat-messages .msg.assistant')].map(m => m.className + ' | ' + m.querySelector('.msg-body')?.className + ': ' + m.textContent.slice(0, 60)) })`.replace('JSON.stringify', '(async () => JSON.stringify') + ')()'));
      throw error;
    }
  };
  // Pictures load lazily: a reply is brought into view before its pictures are measured.
  const loaded = async (node, sel = '.mr-picture') => {
    await scrollTo(node, 40);
    await waitFor(`[...(${node}).querySelectorAll(${q(sel)})].every(n => n.classList.contains('is-loaded') || n.classList.contains('is-broken'))`);
  };
  const scrollTo = async (node, offset = 90) => {
    await js(`(() => { const n = document.querySelector('#chat-messages'), at = (${node}); n.scrollTop += at.getBoundingClientRect().top - n.getBoundingClientRect().top - ${offset}; return true; })()`);
    await delay(300);
  };
  const turn = async on => {
    demoState.replyMedia = on;
    await js(`${features}.then(async m => { m.resetMediaFeatures(); await m.loadMediaFeatures(); return true; })`);
  };

  const keepMediaViewer = demoState.mediaViewer;
  try {
    // ---- Off: today's cards ---------------------------------------------------------------------------------------
    demoState.mediaViewer = true;
    await turn(false);
    win.setContentSize(1440, 900); await delay(200);
    await navigate('home'); await navigate('chat', { sessionId: 's1' });
    await waitFor("!!document.querySelector('#chat-messages .media-stack')");
    assert.equal(await js("document.querySelectorAll('#chat-messages .mr-reply, #chat-messages .mr-picture').length"), 0, 'off: no reply is laid out as a document');

    // ---- On: the three replies ------------------------------------------------------------------------------------
    await turn(true);
    await openChat();
    await loaded(PICS);
    assert.equal(await js(`(${PICS}).querySelector('.msg-body').classList.contains('mr-reply')`), true, 'a Kairos reply is laid out as a document');
    assert.equal(await js(`(${PICS}).querySelectorAll('.media-card, .media-stack, .media-sources').length`), 0, 'no 340 px card, fanned stack or source cards in it');
    const text = await js(`(() => { const b = (${PICS}).querySelector('.msg-body'), p = b.querySelector('p'), g = b.querySelector('.mr-group'), h2 = b.querySelector('h2'), h3 = b.querySelector('h3');
      return { body: p.getBoundingClientRect().width, group: g.getBoundingClientRect().width, h2: getComputedStyle(h2).fontSize, h3: getComputedStyle(h3).fontSize,
        shape: g.querySelector('.mr-pair').dataset.shape, pics: g.querySelectorAll('.mr-pair > .mr-picture').length, caption: g.querySelector('figcaption.mr-caption')?.textContent,
        gap: getComputedStyle(g.querySelector('.mr-pair')).rowGap, radius: getComputedStyle(g.querySelector('.mr-frame')).borderTopLeftRadius,
        links: [...b.querySelectorAll('p.mr-links a.mr-link')].map(a => a.textContent.trim()), list: b.querySelectorAll('ul > li').length }; })()`);
    assert.equal(text.pics, 2, 'two pictures in one group');
    assert.equal(text.shape, 'stack', 'two wide pictures are stacked');
    assert.equal(text.gap, '3px', 'with a 3 px gap');
    assert.equal(text.radius, '12px', 'in one 12 px frame');
    assert.ok(Math.abs(text.group - Math.min(640, text.body)) <= 1, `the group takes the text's width up to 640 px (${text.group} vs ${text.body})`);
    assert.equal(text.caption, 'Concept art · the pump hall and the yard · 2 pictures', 'the caption sits under the pictures');
    assert.equal(text.h2, '21px'); assert.equal(text.h3, '16px');
    assert.deepEqual(text.links, ['Open the map', 'Concept art, full size'], 'files are gold links in the text');
    assert.equal(text.list, 4, 'the list stays a list');
    const linkInk = await js(`(() => { const a = (${PICS}).querySelector('a.mr-link'), p = (${PICS}).querySelector('.msg-body p'); return [getComputedStyle(a).color, getComputedStyle(p).color, getComputedStyle(a).fontSize]; })()`);
    assert.notEqual(linkInk[0], linkInk[1], 'file links are gold, not body text');
    assert.equal(linkInk[2], '14.5px');

    // Three pictures: one large, thumbnails beside it; a press swaps the large one. Then the document.
    await loaded(THUMBS, '.mr-thumbs .mr-picture');
    const thumbs = await js(`(() => { const g = (${THUMBS}).querySelector('.mr-group.is-thumbs'); const large = g.querySelector('.mr-large'), t = [...g.querySelectorAll('.mr-thumbs .mr-picture')];
      const lr = large.getBoundingClientRect(), tr = t[0].getBoundingClientRect();
      return { thumbs: t.length, pressed: t.map(n => n.getAttribute('aria-pressed')), beside: tr.left > lr.right, w: tr.width, h: tr.height, large: lr.width }; })()`);
    assert.equal(thumbs.thumbs, 3, 'three thumbnails');
    assert.deepEqual(thumbs.pressed, ['true', 'false', 'false']);
    assert.equal(thumbs.beside, true, 'the thumbnails sit beside the large picture');
    assert.deepEqual([thumbs.w, thumbs.h], [64, 84], 'thumbnails are 64 x 84');
    assert.ok(thumbs.large <= 381, 'the large picture is at most 380 px');
    await js(`(${THUMBS}).querySelectorAll('.mr-thumbs .mr-picture')[1].click(); true`);
    assert.deepEqual(await js(`[...(${THUMBS}).querySelectorAll('.mr-thumbs .mr-picture')].map(n => n.getAttribute('aria-pressed'))`), ['false', 'true', 'false'], 'a thumbnail press chooses it');
    assert.equal(await js(`(${THUMBS}).querySelector('.mr-large img').alt`), 'kairos-poster-2.png', 'the large picture follows');
    assert.equal(await js(`!!document.querySelector('${V}')`), false, 'choosing a thumbnail does not open the viewer');
    await js(`(${THUMBS}).querySelectorAll('.mr-thumbs .mr-picture')[0].click(); true`);
    await waitFor(`/^PDF · 4 pages/.test((${THUMBS}).querySelector('.mr-doc-facts')?.textContent || '')`);
    await waitFor(`!!(${THUMBS}).querySelector('.mr-doc .mr-page.is-drawn')`);   // the count is known before the page is drawn
    const docCard = await js(`(() => { const d = (${THUMBS}).querySelector('.mr-doc'); return { name: d.querySelector('.mr-doc-name').textContent, save: d.querySelector('a.mr-doc-save').hasAttribute('download'),
      open: d.querySelector('.mr-doc-open').textContent, page: !!d.querySelector('.mr-page canvas, .mr-page.is-drawn') }; })()`);
    assert.deepEqual(docCard, { name: 'Character plan', save: true, open: 'Open', page: true }, 'the document shows its first page, its name, Save and Open');

    // The video: frame, BEFORE/AFTER, play, the control line.
    await scrollTo(VIDEO, 40);
    const vid = await js(`(() => { const v = (${VIDEO}).querySelector('.mr-video'); return { halves: [...v.querySelectorAll('.mr-video-half')].map(n => n.textContent), line: v.querySelector('.mr-video-controls').getBoundingClientRect().height,
      time: v.querySelector('.mr-time').textContent }; })()`);
    assert.deepEqual(vid.halves, ['BEFORE', 'AFTER'], 'a before-and-after video names its halves');
    assert.equal(vid.line, 44, 'a 44 px control line');
    assert.match(vid.time, /^0:00 \/ \d+:\d\d$/);
    await js(`(${VIDEO}).querySelector('.mr-video-play').click(); true`);
    await waitFor(`(${VIDEO}).querySelector('.mr-video').classList.contains('is-playing') || (${VIDEO}).querySelector('video').ended`);
    await js(`(${VIDEO}).querySelector('video').pause(); (${VIDEO}).querySelector('video').currentTime = 0; true`);

    // The person's own attachments keep today's stack.
    await js(`document.querySelector('#chat-messages .msg.user .msg-attachments')?.scrollIntoView(); true`);
    assert.equal(await js("[...document.querySelectorAll('#chat-messages .msg.user .msg-attachments .media-card-image')].length"), 2, 'your attachments keep their cards');

    // ---- The viewer -----------------------------------------------------------------------------------------------
    await scrollTo(PICS, 40);
    await js(`(${PICS}).querySelector('.mr-pair > .mr-picture').click(); true`);
    await waitFor(`!!document.querySelector('${V}.is-doc .artifact-image-viewport img') && /1200 × 640/.test(document.querySelector('${V} .media-viewer-facts').textContent)`);
    await js(`Promise.all(document.querySelector('${V}').getAnimations({ subtree: true }).map(a => a.finished.catch(() => {}))).then(() => true)`);
    const placed = await js(`(() => { const v = document.querySelector('${V}').getBoundingClientRect(),
      area = document.querySelector('.chat-layout, #chat-messages').getBoundingClientRect(); return { left: v.left, top: v.top, aLeft: area.left, aTop: area.top }; })()`);
    assert.equal(placed.left, placed.aLeft, 'the viewer starts where the chat area does');
    assert.equal(placed.top, placed.aTop, 'and leaves the tab bar clear');
    assert.ok(placed.left > 200, `the sidebar is not covered (${placed.left})`);
    const bar = await js(`(() => { const v = document.querySelector('${V}'); return { name: v.querySelector('.media-viewer-name').textContent, facts: v.querySelector('.media-viewer-facts').textContent,
      buttons: [...v.querySelectorAll('.media-viewer-bar > button:not([hidden]), .media-viewer-bar > a')].map(b => b.textContent.trim() || b.getAttribute('aria-label')),
      thumb: (() => { const t = v.querySelector('.media-viewer-thumb[aria-current="true"]'); const r = t.getBoundingClientRect(); return { w: r.width, h: r.height, ring: getComputedStyle(t).boxShadow }; })(),
      column: new Set([...v.querySelectorAll('.media-viewer-thumb')].map(t => Math.round(t.getBoundingClientRect().left))).size,
      tools: [...v.querySelectorAll('.mv-tool:not([hidden])')].map(b => b.textContent), chip: v.querySelector('.mv-chip-label')?.textContent, compose: !v.querySelector('.mv-compose').hidden }; })()`);
    assert.equal(bar.name, 'Hall dawn');
    assert.match(bar.facts, /^\d+ of \d+ · 1200 × 640 · PNG$/, `facts read like the board: ${bar.facts}`);
    assert.deepEqual(bar.buttons, ['Fit', 'Copy image', 'Save', 'Open beside chat', 'Close viewer'], 'Fit, Copy, Save, Open beside the chat, Close');
    assert.deepEqual([bar.thumb.w, bar.thumb.h], [52, 52], 'thumbnails are 52 px');
    assert.match(bar.thumb.ring, /0px 0px 0px 2px/, 'the current one has the gold ring');
    assert.equal(bar.column, 1, 'thumbnails run down the left');
    assert.deepEqual(bar.tools, ['Mark up', 'Comment', 'Remove background', 'Erase', 'Resize']);
    assert.equal(bar.chip, 'Hall dawn', 'the picture is on the message box as a chip');
    assert.equal(bar.compose, true);
    // Fit and 100%.
    await js(`document.querySelector('${V} .media-viewer-fit').click(); true`);
    assert.equal(await js(`document.querySelector('${V} .media-viewer-fit').textContent`), '100%');
    await js(`document.querySelector('${V} .media-viewer-fit').click(); true`);
    assert.equal(await js(`document.querySelector('${V} .media-viewer-fit').getAttribute('aria-pressed')`), 'true');

    // Comment: a marked area on the chip, the board's picture, then it goes with the message through the gate.
    const img = () => rect(`${V} .artifact-image-viewport img`);
    await js(`document.querySelector('${V} .mv-tool-comment').click(); true`);
    assert.equal(await js(`document.querySelector('${V} .media-viewer-content').dataset.selecting`), 'true', 'marking stops the picture panning');
    let box = await img();
    await drag({ x: box.left + box.width * .44, y: box.top + box.height * .3 }, { x: box.left + box.width * .66, y: box.top + box.height * .56 });
    assert.equal(await js(`!!document.querySelector('${V} .mv-mark-box')`), true, 'the area is marked');
    assert.equal(await js(`document.querySelector('${V} .mv-chip-label').textContent`), 'Hall dawn · the area you marked');
    await js(`(() => { const t = document.querySelector('${V} .mv-input'); t.value = 'Make the walkway rails rustier'; t.dispatchEvent(new Event('input')); return true; })()`);
    await shot('viewer-comment-night-1440');
    // Escape leaves the tool before the viewer.
    await js(`document.querySelector('${V} .mv-input').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })); true`);
    assert.equal(await js(`!!document.querySelector('${V}') && document.querySelector('${V} .mv-tool-comment').getAttribute('aria-pressed')`), 'false', 'Escape leaves the tool, the viewer stays');
    assert.equal(await js(`!!document.querySelector('${V} .mv-mark-box')`), true, 'the marks stay');
    const sentBefore = await js("document.querySelectorAll('#chat-messages .msg.user').length");
    await js(`document.querySelector('${V} .mv-send').click(); true`);
    await waitFor(`!!document.querySelector('${V} .permission-dialog[open]')`);
    assert.equal(await js(`document.querySelector('${V} .permission-dialog[open]').textContent.includes('Attach the marked area?')`), true, 'the gate asks first, inside the viewer');
    await allow();
    await waitFor(`!document.querySelector('${V}')`);
    await waitFor(`document.querySelectorAll('#chat-messages .msg.user').length > ${sentBefore}`);
    const marks = demoState.replyMediaMarks?.at(-1);
    assert.deepEqual(marks && { tool: marks.tool, png: marks.png, label: marks.label, note: marks.note }, { tool: 'comment', png: true, label: 'Hall dawn · the area you marked', note: 'Make the walkway rails rustier' }, 'the marked picture went through the gate');
    assert.equal(await js("[...document.querySelectorAll('#chat-messages .msg.user')].at(-1).textContent.includes('Make the walkway rails rustier')"), true, 'the words were sent in this chat');

    // The same with nothing typed: fixed words go with the picture, never the file's name.
    await openChat(); await scrollTo(PICS, 40);
    await js(`(${PICS}).querySelector('.mr-pair > .mr-picture').click(); true`);
    await waitFor(`!!document.querySelector('${V}.is-doc .artifact-image-viewport img')`);
    await js(`Promise.all(document.querySelector('${V}').getAnimations({ subtree: true }).map(a => a.finished.catch(() => {}))).then(() => true)`);
    await js(`document.querySelector('${V} .mv-tool-comment').click(); true`);
    box = await img();
    await drag({ x: box.left + box.width * .44, y: box.top + box.height * .3 }, { x: box.left + box.width * .66, y: box.top + box.height * .56 });
    const sentWithout = await js("document.querySelectorAll('#chat-messages .msg.user').length");
    await js(`document.querySelector('${V} .mv-send').click(); true`);
    await waitFor(`!!document.querySelector('${V} .permission-dialog[open]')`);
    await allow();
    await waitFor(`!document.querySelector('${V}')`);
    await waitFor(`document.querySelectorAll('#chat-messages .msg.user').length > ${sentWithout}`);
    const said = await js("[...document.querySelectorAll('#chat-messages .msg.user')].at(-1).querySelector('.msg-body').textContent.trim()");
    assert.match(said, /^Look at the area I marked on the attached picture\./, 'fixed words');
    assert.doesNotMatch(said, /hall dawn · the area/i, 'not the name of the file');

    // Resize: a copy, next in the viewer and after its source in the reply.
    await openChat(); await scrollTo(PICS, 40);
    await js(`(${PICS}).querySelector('.mr-pair > .mr-picture').click(); true`);
    await waitFor(`!!document.querySelector('${V}.is-doc .artifact-image-viewport img')`);
    const before = await js(`document.querySelectorAll('${V} .media-viewer-thumb').length`);
    await js(`document.querySelector('${V} .mv-tool-resize').click(); true`);
    await waitFor(`!document.querySelector('${V} .mv-pop').hidden`);
    assert.deepEqual(await js(`[...document.querySelectorAll('${V} .mv-pop-num')].map(n => n.value)`), ['1200', '640'], 'Resize starts at the picture\'s size');
    await js(`(() => { const w = document.querySelector('${V} .mv-pop-num'); w.value = '600'; w.dispatchEvent(new Event('input')); return true; })()`);
    assert.equal(await js(`document.querySelectorAll('${V} .mv-pop-num')[1].value`), '320', 'the height follows the shape');
    await shot('viewer-resize-night-1440');
    await js(`[...document.querySelectorAll('${V} .mv-pop-btn')].find(b => b.textContent === 'Make a copy').click(); true`);
    await allow();
    await waitFor(`document.querySelector('${V} .media-viewer-name')?.title === 'hall-dawn-resized.png'`);
    assert.equal(await js(`document.querySelectorAll('${V} .media-viewer-thumb').length`), before + 1, 'the copy joins the thumbnails');
    assert.deepEqual(demoState.replyMediaEdits.at(-1), { tool: 'resize', url: '/generated-images/0a1b2c3d4e5f_hall-dawn.png', width: 600, height: 320, box: undefined });
    await waitFor(`(() => { const p = [...(${PICS}).querySelectorAll('.mr-picture')].map(n => n.dataset.viewerName); return p.indexOf('hall-dawn-resized.png') === p.indexOf('hall-dawn.png') + 1; })()`);

    // Remove background, cancelled: nothing is made.
    const edits = demoState.replyMediaEdits.length;
    await js(`document.querySelector('${V} .mv-tool-remove_background').click(); true`);
    await allow('reject');
    await waitFor(`!document.querySelector('${V} .mv-dock[aria-busy="true"]')`);
    assert.equal(demoState.replyMediaEdits.length, edits, 'a cancelled tool makes nothing');
    assert.equal(await js(`!!document.querySelector('${V}')`), true, 'and the viewer stays');

    // Erase: mark, confirm, allow: a copy.
    await js(`document.querySelector('${V} .mv-tool-erase').click(); true`);
    box = await img();
    await drag({ x: box.left + box.width * .2, y: box.top + box.height * .2 }, { x: box.left + box.width * .4, y: box.top + box.height * .45 });
    await waitFor(`!document.querySelector('${V} .mv-pop').hidden`);
    await shot('viewer-erase-night-1440');
    await js(`[...document.querySelectorAll('${V} .mv-pop-btn')].find(b => b.textContent === 'Erase').click(); true`);
    await allow();
    await waitFor(`document.querySelector('${V} .media-viewer-name')?.title === 'hall-dawn-resized-erased.png' || document.querySelector('${V} .media-viewer-name')?.title === 'hall-dawn-erased.png'`);
    const erased = demoState.replyMediaEdits.at(-1);
    assert.equal(erased.tool, 'erase'); assert.equal(erased.box.length, 4);
    assert.ok(erased.box[0] < erased.box[2] && erased.box[1] < erased.box[3], 'the box is in the picture\'s pixels, left to right');

    // Mark up: a pen line on the chip.
    await js(`document.querySelector('${V} .mv-tool-markup').click(); true`);
    box = await img();
    await drag({ x: box.left + box.width * .3, y: box.top + box.height * .6 }, { x: box.left + box.width * .55, y: box.top + box.height * .7 });
    assert.equal(await js(`document.querySelectorAll('${V} .mv-mark-pen').length`), 1);
    assert.match(await js(`document.querySelector('${V} .mv-chip-label').textContent`), / · your marks$/);
    // The chip comes off with its ×.
    await js(`document.querySelector('${V} .mv-chip-remove').click(); true`);
    assert.equal(await js(`document.querySelector('${V} .mv-chip').hidden`), true);
    // Escape twice: the tool, then the viewer.
    await js(`document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })); true`);
    assert.equal(await js(`!!document.querySelector('${V}')`), true);
    await js(`document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })); true`);
    assert.equal(await js(`!!document.querySelector('${V}')`), false, 'Escape closes the viewer once no tool is on');

    // ---- Pictures: Night and Parchment, at the boards' size and narrower -------------------------------------------
    demoState.replyMediaCopies = []; demoState.replyMediaEdits = []; demoState.replyMediaMarks = [];
    // The tool checks' toasts would sit over the pictures: clear them, as their own click does.
    await js(`document.querySelectorAll('#toast-host .toast').forEach(t => t.remove()); true`);
    for (const [look, mode] of [['night', 'night'], ['parchment', 'default']]) {
      await setTheme(mode);
      await turn(true);
      for (const [w, h] of [[1440, 900], [900, 900], [500, 900]]) {
        win.setContentSize(w, h); await delay(400);
        await openChat();
        for (const [name, node] of [['pictures', PICS], ['thumbs', THUMBS], ['video', VIDEO]]) {
          await scrollTo(node, 24);
          await waitFor(`[...(${node}).querySelectorAll('.mr-picture, .mr-large img')].every(n => n.classList.contains('is-loaded') || n.classList.contains('is-broken') || n.complete)`);
          if (w <= 519 && name !== 'video') {
            const stacked = name === 'thumbs'
              ? await js(`(() => { const g = (${THUMBS}).querySelector('.mr-thumbs-row'); return getComputedStyle(g).flexDirection; })()`) : 'column';
            assert.equal(stacked, 'column', `${look} ${w}: thumbnails go under the large picture`);
          }
          const over = await js(`(() => { const m = (${node}).querySelector('.msg-body'), r = m.getBoundingClientRect(); return [...m.querySelectorAll('.mr-group, .mr-video, .mr-doc')].some(n => n.getBoundingClientRect().right > r.right + 1); })()`);
          assert.equal(over, false, `${look} ${w}: nothing runs past the text column (${name})`);
          if (name === 'pictures' && w === 1440) {
            const pair = await js(`(${PICS}).querySelector('.mr-group.is-pair').getBoundingClientRect().width`);
            assert.equal(Math.round(pair), 640, `${look}: two wide pictures fill the text width, 640 px, even under a short line (${pair})`);
            const film = await js(`(${VIDEO}).querySelector('.mr-video').getBoundingClientRect().width`);
            assert.equal(Math.round(film), 640, `${look}: the video is as wide as the text, 640 px (${film})`);
          }
          await shot(`${look}-reply-${name}-${w}`);
        }
      }
      win.setContentSize(1440, 900); await delay(400);
      await openChat(); await scrollTo(PICS, 40);
      // A real click, as a mouse user opens it: a scripted one would show the keyboard focus ring on Close.
      const at = await js(`(() => { const r = (${PICS}).querySelector('.mr-pair > .mr-picture').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
      await mouse({ type: 'mouseMoved', x: at.x, y: at.y });
      await mouse({ type: 'mousePressed', x: at.x, y: at.y, button: 'left', clickCount: 1 });
      await mouse({ type: 'mouseReleased', x: at.x, y: at.y, button: 'left', clickCount: 1 });
      await waitFor(`!!document.querySelector('${V}.is-doc .artifact-image-viewport img')`);
      assert.equal(await js(`document.querySelector('${V} .media-viewer-close').matches(':focus-visible')`), false, `${look}: no focus ring on Close after a mouse click`);
      await js(`document.querySelector('${V} .mv-tool-comment').click(); true`);
      box = await img();
      await drag({ x: box.left + box.width * .44, y: box.top + box.height * .3 }, { x: box.left + box.width * .66, y: box.top + box.height * .56 });
      await js(`(() => { const t = document.querySelector('${V} .mv-input'); t.value = 'Make the walkway rails rustier…'; t.dispatchEvent(new Event('input')); return true; })()`);
      const compose = await js(`getComputedStyle(document.querySelector('${V} .mv-compose')).backgroundColor`);
      assert.equal(compose, look === 'night' ? 'rgb(42, 34, 28)' : 'rgb(251, 246, 238)', `${look}: the message box follows the theme`);
      await shot(`${look}-viewer-1440`);
      await js(`document.querySelector('${V} .media-viewer-close').click(); true`);
      await waitFor(`!document.querySelector('${V}')`);
    }
    compareWithBoards(folder);
    console.log(`media reply: ${shots.length} pictures in ${folder}`);
  } finally {
    demoState.mediaViewer = keepMediaViewer;
    await turn(false).catch(() => {});
    await setTheme(startTheme).catch(() => {});
    win.setContentSize(1440, 900);
  }
};

// Side by side with the boards, when the design folder is on this machine (David's): compare/<board>.png holds the
// board on the left and this run's picture on the right. Pictures only; the checks above are the verdict.
function compareWithBoards(folder) {
  const boards = process.env.MEDIA_REPLY_BOARDS
    || path.join(process.env.USERPROFILE || '', 'Documents', 'Kairos Media', 'Desktop and mobile', 'Designs', 'Chats', 'Replies with media', 'Pictures');
  if (!fs.existsSync(boards)) return;
  let nativeImage;
  try { ({ nativeImage } = require('electron')); } catch { return; }
  const out = path.join(folder, 'compare');
  fs.mkdirSync(out, { recursive: true });
  const pairs = [['Night-reply-pictures', 'night-reply-pictures-1440'], ['Night-reply-thumbs', 'night-reply-thumbs-1440'], ['Night-reply-video', 'night-reply-video-1440'],
    ['Night-viewer', 'night-viewer-1440'], ['Parchment-reply-pictures', 'parchment-reply-pictures-1440'], ['Parchment-reply-thumbs', 'parchment-reply-thumbs-1440'],
    ['Parchment-reply-video', 'parchment-reply-video-1440'], ['Parchment-viewer', 'parchment-viewer-1440']];
  for (const [board, ours] of pairs) {
    const a = path.join(boards, board + '.png'), b = path.join(folder, ours + '.png');
    if (!fs.existsSync(a) || !fs.existsSync(b)) continue;
    const left = nativeImage.createFromPath(a).resize({ width: 1440, height: 900 }), right = nativeImage.createFromPath(b).resize({ width: 1440, height: 900 });
    const width = 1440 * 2 + 16, height = 900, l = left.toBitmap(), r = right.toBitmap();
    const buffer = Buffer.alloc(width * height * 4, 0x30);
    for (let y = 0; y < height; y++) {
      l.copy(buffer, y * width * 4, y * 1440 * 4, (y + 1) * 1440 * 4);
      r.copy(buffer, (y * width + 1440 + 16) * 4, y * 1440 * 4, (y + 1) * 1440 * 4);
    }
    fs.writeFileSync(path.join(out, board + '.png'), nativeImage.createFromBitmap(buffer, { width, height }).toPNG());
  }
}
