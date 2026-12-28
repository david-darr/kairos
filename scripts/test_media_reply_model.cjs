// Replies laid out like a document (Designs/Chats "Replies with media", approved 2026-12-18): plain-Node checks of
// static/js/mediaReplyModel.js, the pure part. Run: node scripts/test_media_reply_model.cjs
//   - which files show as a document's first page, and how its page is read
//   - two pictures: stacked unless both are tall; one, a pair, or one large with thumbnails
//   - the document's facts line, the video's time, BEFORE/AFTER from the name
//   - the copies the viewer's tools made of one picture, oldest first, only pictures the server made
//   - the chip's words, a marked box kept inside the picture, Resize's linked sides, the viewer's facts line
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const passed = [];
const check = (name, fn) => { fn(); passed.push(name); };

(async () => {
  const m = await import(pathToFileURL(path.join(__dirname, '..', 'static', 'js', 'mediaReplyModel.js')).href);

  check('documents', () => {
    for (const name of ['plan.pdf', 'Brief.DOCX', 'deck.pptx', 'sheet.xlsx', 'notes.md', 'a.markdown', 'read.txt']) assert.equal(m.isDocument(name), true, name);
    for (const name of ['map.html', 'art.zip', 'clip.webm', 'pic.png', 'code.py', 'noext']) assert.equal(m.isDocument(name), false, name);
    assert.equal(m.pageKind('plan.pdf'), 'pdf');
    assert.equal(m.pageKind('notes.md'), 'text');
    assert.equal(m.pageKind('read.txt'), 'text');
    assert.equal(m.pageKind('deck.pptx'), 'office');
    assert.equal(m.pageKind('art.zip'), 'none');
  });

  check('pairs and groups', () => {
    assert.equal(m.pairShape(1.875, 1.875), 'stack', 'two wide stack');
    assert.equal(m.pairShape(0.7, 0.8), 'side', 'two tall stand side by side');
    assert.equal(m.pairShape(0.7, 1.5), 'stack', 'one tall and one wide stack');
    assert.equal(m.pairShape(0.95, 0.7), 'stack', 'square-ish counts as wide');
    assert.equal(m.pairShape(undefined, 0.7), 'stack', 'not loaded yet counts as wide');
    assert.equal(m.pairShape(NaN, NaN), 'stack');
    assert.deepEqual([0, 1, 2, 3, 9].map(m.groupKind), ['single', 'single', 'pair', 'thumbs', 'thumbs']);
  });

  check('facts and time', () => {
    assert.equal(m.documentFacts({ name: 'character-plan.pdf' }), 'PDF');
    assert.equal(m.documentFacts({ name: 'character-plan.pdf', pages: 4, size: 1.2 * 1024 * 1024 }), 'PDF · 4 pages · 1.2 MB');
    assert.equal(m.documentFacts({ name: 'one.pdf', pages: 1 }), 'PDF · 1 page');
    assert.equal(m.documentFacts({ name: 'deck.pptx', pages: 3, pageUnit: 'slides' }), 'PPTX · 3 slides');
    assert.equal(m.playerTime(0, 25), '0:00 / 0:25');
    assert.equal(m.playerTime(61, 125), '1:01 / 2:05');
    assert.equal(m.playerTime(undefined, NaN), '0:00 / 0:00');
    for (const name of ['before-and-after.webm', 'Before and after', 'walk_before_vs_after.mp4', 'side-by-side.mp4', 'Comparison']) assert.equal(m.isBeforeAfter(name), true, name);
    for (const name of ['clip.webm', 'after-party.mp4', 'beforehand.mp4']) assert.equal(m.isBeforeAfter(name), false, name);
  });

  check('copies', () => {
    const src = '/generated-images/0a1b2c3d4e5f_hall.png';
    const copies = [
      { source: src, url: '/generated-images/fedcba987654_hall-resized.png', at: 30, tool: 'resize' },
      { source: src, url: '/generated-images/fedcba987655_hall-cut-out.png', at: 10, tool: 'remove_background' },
      { source: '/generated-images/other.png', url: '/generated-images/x_other-erased.png', at: 5 },
      { source: src, url: 'https://elsewhere.example/hall.png', at: 1 },
      { source: src, url: '/generated-images/../../etc/passwd/x', at: 2 },
      null,
    ];
    assert.deepEqual(m.copiesOf(copies, src).map(c => c.tool), ['remove_background', 'resize'], 'only this picture\'s server-made copies, oldest first');
    assert.deepEqual(m.copiesOf(null, src), []);
    assert.deepEqual(m.copiesOf(copies, ''), []);
  });

  check('chip words', () => {
    assert.equal(m.chipLabel('pump-hall.png'), 'Pump hall');
    assert.equal(m.chipLabel('pump_hall.png', 'markup'), 'Pump hall · your marks');
    assert.equal(m.chipLabel('pump-hall.png', 'comment'), 'Pump hall · the area you marked');
    assert.equal(m.chipLabel(''), 'Picture');
    assert.equal(m.chipLabel('.png'), 'Picture');
    // Marks sent with nothing typed: fixed words, which the server knows (scripts/test_own_words_doors.py).
    assert.equal(m.markWords('markup'), 'Look at the marks I drew on the attached picture.');
    assert.equal(m.markWords('comment'), 'Look at the area I marked on the attached picture.');
  });

  check('boxes and sizes', () => {
    assert.deepEqual(m.normalBox({ x: 300, y: 200 }, { x: 100, y: 50 }, 1200, 640), { left: 100, top: 50, right: 300, bottom: 200, empty: false }, 'dragged up-left');
    assert.deepEqual(m.normalBox({ x: -40, y: 600 }, { x: 1500, y: 700 }, 1200, 640), { left: 0, top: 600, right: 1200, bottom: 640, empty: false }, 'kept inside the picture');
    assert.equal(m.normalBox({ x: 10, y: 10 }, { x: 12, y: 300 }, 1200, 640).empty, true, 'a line is not an area');
    assert.deepEqual(m.linkedSize('width', 600, { width: 1200, height: 640 }), { width: 600, height: 320 });
    assert.deepEqual(m.linkedSize('height', 320, { width: 1200, height: 640 }), { width: 600, height: 320 });
    assert.deepEqual(m.linkedSize('width', 99999, { width: 1200, height: 640 }), { width: 8000, height: 4267 }, 'at most 8000');
    assert.deepEqual(m.linkedSize('width', 'x', { width: 1200, height: 640 }), { width: 1, height: 1 }, 'never zero');
  });

  check('viewer facts', () => {
    assert.deepEqual(m.viewerFacts(0, 5, { name: 'hall.png', width: 2400, height: 1200 }), ['1 of 5', '2400 × 1200', 'PNG']);
    assert.deepEqual(m.viewerFacts(2, 5, { name: 'hall.png' }), ['3 of 5', 'PNG'], 'before it loads');
    assert.deepEqual(m.viewerFacts(1, 3, { name: 'plan.pdf', pages: 4 }), ['2 of 3', 'PDF', '4 pages']);
    assert.deepEqual(m.viewerFacts(0, 1, { name: 'clip.webm', width: 640, height: 360, duration: 25 }), ['1 of 1', '640 × 360', 'WEBM', '0:25']);
    assert.equal(m.markWidth(2400, 1200), 10);
    assert.equal(m.markWidth(100, 80), 3, 'never thinner than 3');
  });

  console.log(`PASS: media reply model (${passed.join(', ')}).`);
})().catch(error => { console.error(error); process.exit(1); });
