// The same prompts answered by each kind of model, drawn side by side (tracker B9; host features reply_shapes, chat_maths,
// chat_note_boxes). The replies are real ones, saved by evals/side_by_side/run.py in fixtures/side-by-side-replies.json; the
// drawing is the chat's own (static/js/chatContent.js). Run with `ui-smoke.cjs --side-by-side-only`:
//   drawn     no model's reply shows raw markup: a formula's source, a note's mark, table bars, ** or a fence
//   alike     where the content calls for a shape, every model's reply has it (a table, code, a numbered list, a formula, a
//             warning box, a diagram that draws)
//   pictures  one per prompt in Night and Parchment, to SIDE_BY_SIDE_SHOTS (default data/ui-review/side-by-side)
// SIDE_BY_SIDE_REPLIES draws another saved file (a run with --before) for its pictures and prints its differences, without the checks.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

// What each prompt's reply is drawn with, whoever wrote it.
const SHAPES = { table: 'table', code: '.chat-code-block', steps: 'ol > li', maths: '.chat-math.is-block .katex-html', note: '.chat-note[data-kind=warning]', diagram: '.chat-mermaid.is-diagram img', report: 'table' };
// A small local model may lay a report's figures out as a list: nobody asked it for a table. Everything else is the same for it.
const LOCAL_SHAPES = { ...SHAPES, report: 'table, ul > li' };

module.exports = async function checkSideBySide({ js, win, waitFor, delay, navigate, demoState, root }) {
  const other = process.env.SIDE_BY_SIDE_REPLIES;
  const saved = JSON.parse(fs.readFileSync(other || path.join(__dirname, 'fixtures', 'side-by-side-replies.json'), 'utf8'));
  const prompts = JSON.parse(fs.readFileSync(path.join(root, 'evals', 'side_by_side', 'prompts.json'), 'utf8'));
  const folder = process.env.SIDE_BY_SIDE_SHOTS || path.join(root, 'data', 'ui-review', 'side-by-side');
  fs.mkdirSync(folder, { recursive: true });
  const models = Object.keys(saved), q = JSON.stringify;
  if (!other) {
    assert.ok(models.includes('claude') && models.includes('codex'), 'Claude and Codex have answered');
    for (const m of models) assert.deepEqual(prompts.map(p => p.id).filter(id => !saved[m].replies[id]?.reply), [], `${m} answered every prompt`);
  }
  const kept = { maths: demoState.replyMaths, notes: demoState.replyNotes, shapes: demoState.replyShapes };
  const appearance = await js("import('/static/js/appearance.js').then(m => { const a = m.getAppearance(); return { mode: a.mode, color: a.color }; })");
  const look = async value => { await js(`import('/static/js/appearance.js').then(m => { m.updateAppearance(${q(value)}); return true; })`); await delay(300); };
  const wrong = [];
  try {
    demoState.replyMaths = demoState.replyNotes = true; demoState.replyShapes = !other;
    win.setContentSize(1700, 1000);   // the left 256 px are the sidebar's
    await navigate('home'); await navigate('chat', { sessionId: 's1' });
    await waitFor("!!document.querySelector('#chat-messages .msg.assistant .msg-body')");
    await js("import('/static/js/chatMediaFeatures.js').then(async m => { m.resetMediaFeatures(); await m.loadMediaFeatures(); return true; })");
    for (const [name, mode] of [['night', { mode: 'night' }], ['parchment', { mode: 'default' }]]) {
      await look(mode);
      for (const prompt of prompts) {
        await js(`import('/static/js/chatContent.js').then(m => {
          document.getElementById('side-by-side')?.remove();
          const host = document.createElement('div'); host.id = 'side-by-side';
          host.style.cssText = 'position:fixed;inset:0 0 0 256px;z-index:99999;overflow:auto;background:var(--bg);display:grid;gap:24px;padding:24px;align-items:start;grid-template-columns:repeat(${models.length},minmax(0,1fr))';
          for (const [model, reply] of ${q(models.map(m => [m, saved[m].replies[prompt.id]?.reply || '(no reply)']))}) {
            const column = document.createElement('div'), title = document.createElement('h2'), message = document.createElement('div'), body = document.createElement('div');
            title.textContent = model + ' · ' + ${q(prompt.name)}; title.style.cssText = 'font-size:14px;margin:0 0 12px;opacity:.7';
            message.className = 'msg assistant'; message.style.maxWidth = 'none'; body.className = 'msg-body'; body.dataset.model = model;
            message.append(body); column.append(title, message); host.append(column);
          }
          document.querySelector('#chat-messages').append(host);
          for (const [model, reply] of ${q(models.map(m => [m, saved[m].replies[prompt.id]?.reply || '(no reply)']))}) m.renderMessageBody(host.querySelector('[data-model="' + model + '"]'), reply, 's1');
          return true;
        })`);
        await waitFor("!document.querySelector('#side-by-side .is-pending')");
        await delay(150);
        // As read: without code, and without what a screen reader gets beside a drawn formula.
        const seen = await js(`[...document.querySelectorAll('#side-by-side .msg-body')].map(body => {
          const copy = body.cloneNode(true); copy.querySelectorAll('.chat-math, .chat-code-block, pre, code').forEach(n => n.remove());
          return { model: body.dataset.model, text: copy.textContent, shape: ${SHAPES[prompt.id] ? `body.querySelectorAll(body.dataset.model === "local" ? ${q(LOCAL_SHAPES[prompt.id])} : ${q(SHAPES[prompt.id])}).length` : 1}, wide: body.scrollWidth - body.clientWidth, failed: !!body.querySelector('.chat-mermaid-note') };
        })`);
        for (const one of seen) {
          const raw = /\*\*|```|^\s*\|.*\|\s*$|\[!\w+\]|\\\(|\\\[|\\frac|\$[^$\d\s][^$]*\$|^#{1,6} /m.exec(one.text);
          if (raw) wrong.push(`${prompt.id} ${one.model}: raw markup ${q(raw[0].slice(0, 40))}`);
          if (!one.shape) wrong.push(`${prompt.id} ${one.model}: not drawn as ${SHAPES[prompt.id]}`);
          if (one.wide > 1) wrong.push(`${prompt.id} ${one.model}: ${one.wide} px too wide`);
          if (one.failed) wrong.push(`${prompt.id} ${one.model}: a diagram that does not draw`);
        }
        // A diagram is in the theme's colours: its tiles are the accent over the page, never the library's lilac.
        if (prompt.id === 'diagram' && !other) for (const model of models) {
          const [r, g, b] = await js(`(async () => { const image = document.querySelector('#side-by-side [data-model="${model}"] .chat-mermaid-image'); await image.decode();
            const canvas = document.createElement('canvas'), count = {}; canvas.width = image.naturalWidth; canvas.height = image.naturalHeight;
            const ink = canvas.getContext('2d'); ink.drawImage(image, 0, 0); const data = ink.getImageData(0, 0, canvas.width, canvas.height).data;
            for (let i = 0; i < data.length; i += 4) if (data[i + 3] === 255) { const key = [data[i], data[i + 1], data[i + 2]].join(); count[key] = (count[key] || 0) + 1; }
            return Object.entries(count).sort((x, y) => y[1] - x[1])[0][0].split(',').map(Number); })()`);
          if (!(r > g && g > b)) wrong.push(`diagram ${model}: tiles are rgb(${[r, g, b]}), not the theme's`);
        }
        fs.writeFileSync(path.join(folder, `${prompt.id}-${name}.png`), (await win.webContents.capturePage()).toPNG());
      }
    }
    const list = [...new Set(wrong)];
    if (other) console.log('Differences:\n' + list.join('\n')); else assert.deepEqual(list, [], 'Every model\'s reply is drawn, in the same shapes');
  } finally {
    await js("document.getElementById('side-by-side')?.remove(); true").catch(() => {});
    demoState.replyMaths = kept.maths; demoState.replyNotes = kept.notes; demoState.replyShapes = kept.shapes;
    await js("import('/static/js/chatMediaFeatures.js').then(async m => { m.resetMediaFeatures(); await m.loadMediaFeatures(); return true; })").catch(() => {});
    await look(appearance).catch(() => {});
  }
};
