// Formulas and note boxes in Kairos's replies (tracker B7 and B8; host features chat_maths and chat_note_boxes). Files:
// static/js/chatMath.js, chatMathModel.js, chatNotes.js, chatMediaFeatures.js, static/css/chat.css. Run with
// `ui-smoke.cjs --reply-format-only`. Which text is a formula is scripts/test_chat_math.cjs; this is the real page:
//   off      the source shows as text, a note as a quote, and the maths library is never asked for
//   on       a chat already open is drawn again; inline, block, matrix and ```math; a formula too wide scrolls in itself
//   live     every length of a reply being written: no source seen, no drawn formula lost or redrawn blank, no jump up
//   copy     a selection gives sources back, whole, with its lines; the Copy button on a block
//   safety   markup, links and pictures in a formula do nothing; a broken one shows its source
//   notes    five kinds, titles, "**Note:**", a list and code inside; an ordinary quote stays a quote
//   pictures four themes at 1440, and 900 and 500 px wide, to REPLY_FORMAT_SHOTS (default data/ui-review/reply-format)
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const F = '```';
const MATHS = `The roots of $ax^2 + bx + c = 0$ are:\n\n$$\nx = \\frac{-b \\pm \\sqrt{b^2 - 4ac}}{2a}\n$$\n\nWith \\(a = 1\\), a rotation by \\(\\theta\\) is\n\n\\[\nR = \\begin{pmatrix} \\cos\\theta & -\\sin\\theta \\\\ \\sin\\theta & \\cos\\theta \\end{pmatrix}\n\\]\n\n`
  + `- The sum $\\sum_{i=1}^{n} i = \\frac{n(n+1)}{2}$ sits in a list.\n- Tickets cost $5 and $10, or $20 for both.\n\n${F}math\n\\int_0^\\infty e^{-x^2}\\,dx = \\frac{\\sqrt{\\pi}}{2}\n${F}\n`;
const NOTES = '> [!NOTE]\n> Seats are held for **15 minutes**.\n\n> [!TIP] Book early\n> Fridays sell out first.\n\n> [!IMPORTANT]\n> Bring:\n>\n> - your ticket\n> - an ID\n\n> [!WARNING]\n> Doors close at 7:30.\n\n> [!CAUTION]\n> Run `reset` only once.\n\n> **Note:** Parking is free.\n\n> An ordinary quote stays a quote.\n';

module.exports = async function checkReplyFormat({ js, win, waitFor, delay, navigate, demoState, root }) {
  const folder = process.env.REPLY_FORMAT_SHOTS || path.join(root, 'data', 'ui-review', 'reply-format');
  fs.mkdirSync(folder, { recursive: true });
  const q = JSON.stringify;
  const shot = async name => { await delay(400); fs.writeFileSync(path.join(folder, name + '.png'), (await win.webContents.capturePage()).toPNG()); };
  const reply = text => `[...document.querySelectorAll('#chat-messages .msg.assistant .msg-body')].find(m => m.textContent.includes(${q(text)}))`;
  const M = reply('The roots of'), N = reply('Seats are held');
  const turn = async (maths, notes) => {
    demoState.replyMaths = maths; demoState.replyNotes = notes;
    await js("import('/static/js/chatMediaFeatures.js').then(async m => { m.resetMediaFeatures(); await m.loadMediaFeatures(); return true; })");
  };
  const appearance = await js("import('/static/js/appearance.js').then(m => { const a = m.getAppearance(); return { mode: a.mode, color: a.color }; })");
  const look = async value => { await js(`import('/static/js/appearance.js').then(m => { m.updateAppearance(${q(value)}); return true; })`); await delay(250); };
  const kept = { format: demoState.replyFormat, maths: demoState.replyMaths, notes: demoState.replyNotes };
  const asked = () => js("performance.getEntriesByType('resource').filter(r => /katex/i.test(r.name)).length");
  const top = node => js(`(() => { const n = document.querySelector('#chat-messages'); n.scrollTop += (${node}).getBoundingClientRect().top - n.getBoundingClientRect().top - 70; return true; })()`);
  try {
    demoState.replyFormat = [{ role: 'user', content: 'Show me the maths.', ts: 1 }, { role: 'assistant', content: MATHS, ts: 2 },
      { role: 'user', content: 'And what should I know before I go? It is $5, $x$ too.', ts: 3 }, { role: 'assistant', content: NOTES, ts: 4 }];
    win.setContentSize(1440, 900);

    // ---- Off ------------------------------------------------------------------------------------------------------
    await turn(false, false);
    await navigate('home'); await navigate('chat', { sessionId: 's1' });
    await waitFor(`!!(${M}) && !!(${N})`);
    assert.ok(await js(`(${M}).textContent.includes('$ax^2 + bx + c = 0$') && !(${M}).querySelector('.chat-math') && (${N}).querySelectorAll('blockquote').length === 7 && !(${N}).querySelector('.chat-note')`), 'Off: today\'s text and quotes');
    assert.equal(await asked(), 0, 'Off: the maths library is never asked for');

    // ---- On, in a chat that is already open -------------------------------------------------------------------------
    await turn(true, true);
    await waitFor(`(${M})?.querySelectorAll('.chat-math').length === 7 && !(${M}).querySelector('.chat-math.is-pending')`);
    assert.deepEqual(await js(`[...(${M}).querySelectorAll('.chat-math')].map(m => m.classList.contains('is-block') + ' ' + !!m.querySelector('.katex-html') + ' ' + !!m.querySelector('math'))`),
      ['false true true', 'true true true', 'false true true', 'false true true', 'true true true', 'false true true', 'true true true'], 'Each formula is drawn, and readable by a screen reader');
    assert.ok(await js(`(${M}).textContent.includes('Tickets cost $5 and $10, or $20 for both.')`), 'Money stays money');
    assert.ok(await js("document.fonts.check('1em KaTeX_Main') && document.fonts.check('italic 1em KaTeX_Math')"), 'The maths fonts are in');
    assert.ok(await js(`[...document.querySelectorAll('#chat-messages .msg.user')].every(m => !m.querySelector('.chat-math'))`), 'The person\'s own message is their text');
    assert.equal(await js(`getComputedStyle((${M}).querySelector('.katex-html .mord')).color === getComputedStyle(${M}).color`), true, 'A formula is the colour of its reply');

    // ---- Notes ----------------------------------------------------------------------------------------------------
    assert.deepEqual(await js(`[...(${N}).querySelectorAll('.chat-note')].map(n => n.dataset.kind + '|' + n.innerText.replace(/\\s+/g, ' ').trim())`), [
      'note|Note Seats are held for 15 minutes.', 'tip|Tip Book early Fridays sell out first.', 'important|Important Bring: your ticket an ID', 'warning|Warning Doors close at 7:30.',
      'caution|Caution Run reset only once.', 'note|Note Parking is free.'], 'Each kind, its title and what is inside');
    assert.equal(await js(`(${N}).querySelectorAll('blockquote').length`), 1, 'An ordinary quote stays a quote');
    assert.deepEqual(await js(`(() => { const n = (${N}).querySelector('.chat-note'), s = getComputedStyle(n), bar = getComputedStyle(n, '::before'); return [s.borderRadius, bar.width, bar.backgroundColor !== 'rgba(0, 0, 0, 0)', /\\/ 0\\.1\\)$|, 0\\.1\\)$/.test(s.backgroundColor), n.offsetWidth === (${N}).clientWidth || n.offsetWidth > 600]; })()`),
      ['12px', '3px', true, true, true], 'The iPhone\'s note: a 3 px gold bar on a 10% gold tile, 12 px corner');

    // ---- Written live: every length, as the page repaints it ---------------------------------------------------------
    const live = await js(`import('/static/js/chatContent.js').then(m => {
      const host = document.createElement('div'); host.id = 'format-live'; host.className = 'msg-body'; host.style.width = '640px'; document.querySelector('#chat-messages').append(host);
      const text = ${q(MATHS + '\n' + NOTES)}, bad = [];
      let drawn = 0, height = 0;
      for (let i = 1; i <= text.length; i++) {
        m.renderMessageBody(host, text.slice(0, i), 's1', true, { live: true });
        const copy = host.cloneNode(true); copy.querySelectorAll('.chat-math').forEach(n => n.remove());
        const seen = copy.textContent;
        if (/\\\\|[_^{}]|\\$(?!\\d|$)|\\[!|\\]$/.test(seen)) bad.push(i + ' source: ' + seen.slice(-30));
        const now = [...host.querySelectorAll('.chat-math')].filter(n => n.querySelector('.katex-html')).length;
        if (now < drawn) bad.push(i + ' lost a formula: ' + text.slice(i - 20, i));
        if (host.querySelector('.is-pending')) bad.push(i + ' pending');
        const tall = host.offsetHeight; if (tall < height - 60) bad.push(i + ' jumped up ' + (height - tall) + ': ' + JSON.stringify(text.slice(i - 20, i)));
        drawn = now; height = tall;
      }
      m.renderMessageBody(host, text, 's1');
      const same = host.querySelectorAll('.chat-math .katex-html').length + ' ' + host.querySelectorAll('.chat-note').length;
      host.remove();
      return { bad: bad.slice(0, 12), same };
    })`);
    assert.deepEqual(live, { bad: [], same: '7 6' }, 'A reply being written never shows a formula\'s source or a note\'s mark, never loses a drawn formula and never jumps');

    // A small local model leaves the "> " out (saved reply `note` in fixtures/side-by-side-replies.json).
    const bare = await js(`import('/static/js/chatContent.js').then(m => {
      const host = document.createElement('div'); host.className = 'msg-body'; document.querySelector('#chat-messages').append(host);
      const text = ${q('Rinse twice.\n\n[!WARNING]\nNever mix it with bleach.\n\n[!TIP]\n\nOpen a window.\n\nSee [!NOTE] in the guide.')}, seen = [];
      for (let i = 1; i <= text.length - 28; i++) { m.renderMessageBody(host, text.slice(0, i), 's1', true, { live: true }); if (/\\[!/.test(host.textContent)) seen.push(i); }
      m.renderMessageBody(host, text, 's1');
      const notes = [...host.querySelectorAll('.chat-note')].map(n => n.dataset.kind + '|' + n.innerText.replace(/\\s+/g, ' ').trim()), rest = host.lastElementChild.textContent;
      host.remove(); return { seen, notes, rest }; })`);
    assert.deepEqual(bare, { seen: [], notes: ['warning|Warning Never mix it with bleach.', 'tip|Tip Open a window.'], rest: 'See [!NOTE] in the guide.' }, 'A mark without its quote is a note too; one inside a sentence is words');

    // ---- Copy -----------------------------------------------------------------------------------------------------
    const copied = await js(`(() => { const body = ${M}, range = document.createRange(), data = new DataTransfer();
      range.setStart(body.querySelector('p'), 0); range.setEnd(body.querySelectorAll('.chat-math')[2].querySelector('.katex-html .mord').firstChild, 1);   // ends inside a formula
      const s = getSelection(); s.removeAllRanges(); s.addRange(range);
      const event = new ClipboardEvent('copy', { clipboardData: data, bubbles: true, cancelable: true }); body.dispatchEvent(event); s.removeAllRanges();
      return [event.defaultPrevented, data.getData('text/plain')]; })()`);
    assert.equal(copied[0], true);
    assert.equal(copied[1].replace(/\n+/g, '\n').trim(), 'The roots of $ax^2 + bx + c = 0$ are:\n$$\nx = \\frac{-b \\pm \\sqrt{b^2 - 4ac}}{2a}\n$$\nWith $a = 1$', 'A copied selection holds each formula\'s source, whole');
    assert.equal(await js(`(async () => { let got = ''; const real = navigator.clipboard.writeText; navigator.clipboard.writeText = async t => { got = t; };
      (${M}).querySelector('.chat-math-copy').click(); await new Promise(r => setTimeout(r, 50)); navigator.clipboard.writeText = real; return got; })()`), '$$\nx = \\frac{-b \\pm \\sqrt{b^2 - 4ac}}{2a}\n$$', 'Copy on a formula');

    // ---- Safety ---------------------------------------------------------------------------------------------------
    const safe = await js(`import('/static/js/chatContent.js').then(m => { const host = document.createElement('div'); document.querySelector('#chat-messages').append(host);
      const at = performance.getEntriesByType('resource').length;
      m.renderMessageBody(host, ${q('$<img src=x onerror="window.__xss=1">=1$ and $\\href{javascript:alert(1)}{x}=1$ and $\\includegraphics{https://example.test/a.png}=1$ and $\\htmlClass{artifact-panel}{x}=1$\n\n$$\\frac{1}{$$\n\n$$a\\kern-900em b$$\n\n> [!NOTE]\n> <script>window.__xss=1</script><b onclick="window.__xss=1">hi</b>')}, 's1');
      return new Promise(done => setTimeout(() => { const r = { active: host.querySelectorAll('img, a, script, iframe, .artifact-panel, [onclick], [onerror]').length, xss: window.__xss ?? null,
        asked: performance.getEntriesByType('resource').slice(at).filter(e => /example/.test(e.name)).length, sources: [...host.querySelectorAll('.chat-math-source')].map(n => n.textContent) }; host.remove(); done(r); }, 200)); })`);
    assert.deepEqual({ ...safe, sources: safe.sources.slice(-2) }, { active: 0, xss: null, asked: 0, sources: ['\\frac{1}{', 'a\\kern-900em b'] }, 'Nothing in a formula or a note runs, loads or leaves its place');

    // ---- Wide formulas, and pictures ---------------------------------------------------------------------------------
    let ground = '';
    for (const [name, value] of [['night', { mode: 'night' }], ['parchment', { mode: 'default' }], ['light', { mode: 'color', color: '#ffffff' }], ['brown', { mode: 'color', color: '#3a2a1e' }]]) {
      await look(value);
      const contrast = await js(`(() => { const lum = c => { const [r, g, b] = c.match(/[\\d.]+/g).slice(0, 3).map(v => { v /= 255; return v <= .03928 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4; }); return .2126 * r + .7152 * g + .0722 * b; };
        const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, r) => r - p); return (x + .05) / (y + .05); }, ground = getComputedStyle(document.body).backgroundColor;
        return [ratio(getComputedStyle((${M}).querySelector('.katex-html .mord')).color, ground), ratio(getComputedStyle((${N}).querySelector('.chat-note p')).color, ground), ratio(getComputedStyle((${N}).querySelector('.chat-note-kind')).color, ground)].map(v => Math.round(v * 10) / 10); })()`);
      assert.ok(contrast[0] >= 7 && contrast[1] >= 7 && contrast[2] >= 4.5, `${name}: readable (${contrast})`);
      await top(M); await shot(`${name}-maths-1440`);
      if (name === 'parchment') assert.ok(await js("getComputedStyle(document.body).backgroundColor") !== ground, 'Parchment is not Night');
      ground = await js("getComputedStyle(document.body).backgroundColor");
      await top(N); await shot(`${name}-notes-1440`);
    }
    await look({ mode: 'night' });
    for (const width of [900, 500]) {
      win.setContentSize(width, 900); await delay(400);
      await top(M); await shot(`night-maths-${width}`);
      assert.ok(await js(`(() => { const n = document.querySelector('#chat-messages'); return n.scrollWidth <= n.clientWidth + 1; })()`), `${width}: the transcript never scrolls sideways`);
      await top(N); await shot(`night-notes-${width}`);
    }
    const wide = await js(`import('/static/js/chatContent.js').then(m => { const host = document.createElement('div'); host.style.width = '300px'; document.querySelector('#chat-messages').append(host);
      m.renderMessageBody(host, '$$' + Array.from({ length: 40 }, (_, i) => 'x_{' + i + '}').join(' + ') + ' = 0$$', 's1');
      const v = host.querySelector('.chat-math-view'), r = [v.scrollWidth > v.clientWidth, host.scrollWidth <= 301, v.tabIndex]; host.remove(); return r; })`);
    assert.deepEqual(wide, [true, true, 0], 'A formula too wide scrolls inside itself, by keyboard too');
  } finally {
    Object.assign(demoState, { replyFormat: kept.format });
    await turn(kept.maths, kept.notes).catch(() => {});
    await look(appearance).catch(() => {});
    win.setContentSize(1440, 900);
    await navigate('home').catch(() => {});
  }
};
