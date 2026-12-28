// A film's frames reach the backend in order, one part at a time, while the next frames are drawn (electron/designRender.js
// captureVideo, 2026-12-22), and a refused part stops the render. Run: node scripts/test_design_render_parts.cjs
const assert = require('node:assert/strict');
const http = require('node:http');
const { captureVideo } = require('../electron/designRender');

const job = { id: 'a1b2c3d4e5f60718', kind: 'video', w: 1920, h: 1080, fps: 30, frames: 50, layoutTimes: [0] };
async function render({ refuse = -1 } = {}) {
  let drawn = 0, open = 0, most = 0;
  const parts = [], drawnWhileSending = [];
  const server = http.createServer((req, res) => {
    const part = Number(new URL(req.url, 'http://x').searchParams.get('part'));
    most = Math.max(most, ++open);
    let body = '';
    req.on('data', piece => { body += piece; }).on('end', () => setTimeout(() => {
      open--; drawnWhileSending.push(drawn - (part + 1) * 15); parts.push([part, JSON.parse(body)]);
      res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify({ ok: part !== refuse }));
    }, 80));
  });
  await new Promise(done => server.listen(0, '127.0.0.1', done));
  const win = { isDestroyed: () => false, once() {}, webContents: { async executeJavaScript(code) {
    if (code.includes('kdInfo')) return { width: 1920, height: 1080, fps: 30, duration: 50 / 30 };
    if (code.includes('kdLayout')) return [];
    return 'data:image/jpeg;base64,' + Buffer.from('frame ' + drawn++).toString('base64');
  } } };
  try { return { result: await captureVideo(win, job, `http://127.0.0.1:${server.address().port}`, 't'), parts, most, drawnWhileSending }; }
  catch (error) { return { error, parts, drawn }; } finally { server.closeAllConnections(); server.close(); }
}

(async () => {
  const good = await render();
  assert.deepEqual(good.parts.map(([n, p]) => [n, p.frames.length, p.layouts.length]), [[0, 15, 1], [1, 15, 0], [2, 15, 0], [3, 5, 0]]);
  assert.deepEqual(good.parts.flatMap(([, p]) => p.frames).map(f => Buffer.from(f, 'base64').toString()), Array.from({ length: 50 }, (_, i) => 'frame ' + i));
  assert.equal(good.most, 1, 'the backend gets one part at a time');
  assert.ok(good.drawnWhileSending[0] > 0, 'the next frames are drawn while a part is on its way');
  assert.equal(JSON.parse(good.result.body).frames, 50, 'done is said only after every part arrived');
  const bad = await render({ refuse: 1 });
  assert.match(bad.error.message, /refused/);
  assert.ok(bad.parts.length <= 2 && bad.drawn < 50, 'nothing more is sent after a refused part');
  const last = await render({ refuse: 3 });
  assert.match(last.error.message, /refused/, 'the last part is waited for too');
  console.log('PASS: film parts arrive in order, one at a time, while the next frames are drawn; a refused part stops the render.');
})().catch(error => { console.error(error); process.exit(1); });
