// Every popup, menu, popover and side panel that opens inside a chat session (2026-11-24, chat popups round).
// Run with `ui-smoke.cjs --chat-popups-only`; the full run includes it too.
//
// For each popup, at desktop and phone width, in Night and Parchment: open it with the real control, check it is on
// screen and inside the window, take a picture, press Escape, check it closed and that focus went back to the control
// that opened it. Pictures go to data/ui-review/chat-popups/<stage>/ (stage: POPUPS_STAGE, default "run").
// With POPUPS_SOFT=1 a failed check is printed instead of thrown, so the "before" pictures can be taken of a build
// that does not pass yet.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

module.exports = async ({ js, win, waitFor, delay, navigate, demoState, root }) => {
  const stage = process.env.POPUPS_STAGE || 'run';
  const soft = process.env.POPUPS_SOFT === '1';
  const only = (process.env.POPUPS_ONLY || '').split(',').filter(Boolean);
  const folder = path.join(root, 'data', 'ui-review', 'chat-popups', stage);
  fs.mkdirSync(folder, { recursive: true });
  const problems = [];
  const check = (condition, message) => {
    if (condition) return;
    if (soft) { problems.push(message); console.log('  (soft) ' + message); return; }
    assert.fail(message);
  };
  const shot = async name => {
    await delay(450);
    fs.writeFileSync(path.join(folder, name + '.png'), (await win.webContents.capturePage()).toPNG());
  };
  const key = async (name, code, vk, text) => {
    const base = { key: name, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk };
    await win.webContents.debugger.sendCommand('Input.dispatchKeyEvent', { type: text ? 'keyDown' : 'rawKeyDown', ...(text ? { text } : {}), ...base });
    await win.webContents.debugger.sendCommand('Input.dispatchKeyEvent', { type: 'keyUp', ...base });
  };
  const escape = () => key('Escape', 'Escape', 27);
  const q = s => JSON.stringify(s);
  // Visible: has a box, is not faded out, and no ancestor hides it.
  const visibleJs = selector => `(() => { const n = document.querySelector(${q(selector)}); if (!n) return false;
    if (!n.getClientRects().length) return false; const s = getComputedStyle(n); return s.visibility !== 'hidden' && Number(s.opacity) > 0.05 && !n.closest('[hidden], .hidden'); })()`;
  const insideJs = selector => `(() => { const n = document.querySelector(${q(selector)}); const r = n.getBoundingClientRect();
    return r.width > 0 && r.height > 0 && r.left >= -1 && r.top >= -1 && r.right <= innerWidth + 1 && r.bottom <= innerHeight + 1; })()`;
  const rectJs = selector => `(() => { const r = document.querySelector(${q(selector)}).getBoundingClientRect(); return [r.left, r.top, r.right, r.bottom, innerWidth, innerHeight].map(Math.round).join(','); })()`;

  const startTheme = await js("import('/static/js/appearance.js').then(m => m.getAppearance().mode)");
  const setTheme = async mode => { await js(`import('/static/js/appearance.js').then(m => m.updateAppearance({ mode: ${q(mode)} }))`); await delay(250); };
  const setSize = async (w, h) => { win.setContentSize(w, h); await delay(450); };
  const openChat = async () => {
    await navigate('chat', { sessionId: 's1' });
    await waitFor("!!document.querySelector('#chat-input') && document.querySelectorAll('#chat-messages .msg').length > 0");
    await waitFor("!!document.querySelector('#model-picker-label') && !document.querySelector('#model-picker-label').textContent.includes('Set up')");
    await js('document.activeElement && document.activeElement.blur(); document.body.click(); true');
  };
  const click = selector => js(`(() => { const n = document.querySelector(${q(selector)}); if (!n) throw Error('Nothing at ' + ${q(selector)}); n.focus(); n.click(); return true; })()`);
  const clickText = (scope, text) => js(`(() => { const n = [...document.querySelectorAll(${q(scope)})].find(b => b.textContent.trim().startsWith(${q(text)}) && b.getClientRects().length); if (!n) throw Error('No item ' + ${q(text)}); n.click(); return true; })()`);
  const packet = items => `document.dispatchEvent(new CustomEvent('kairos:bg-tasks', { detail: { sessionId: 's1', items: ${JSON.stringify(items)}, notes: [] } })), true`;
  const now = Date.now() / 1000;
  const bgItems = [{ id: 't1', kind: 'command', label: 'npm test', status: 'running', startedAt: now - 30, activity: 'Running 40 tests' },
    { id: 't2', kind: 'agent', label: 'Research helper', status: 'waiting', startedAt: now - 90 }];
  const typeInto = text => js(`(() => { const i = document.querySelector('#chat-input'); i.focus(); i.value = ${q(text)}; i.setSelectionRange(i.value.length, i.value.length); i.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
  const plus = () => click('#overflow-plus-btn');
  const toolbar = label => `.chat-pane-toolbar [aria-label^=${q(label)}]`;

  // id, where it runs, how to open it, its surface, the control focus must return to, and what closes it.
  // `opener: null` means the popup keeps focus where it was (the composer's own box).
  const POPUPS = [
    { id: 'plus-menu', keys: 'menu', reach: 'plus', sizes: ['desktop', 'phone'], open: () => plus(), surface: '#overflow-menu', opener: '#overflow-plus-btn' },
    // On a desktop (2.4.0 prompt bar) the full menu opens from the model button's card: All models, then More options.
    { id: 'model-menu', keys: 'menu', reach: 'model', sizes: ['desktop', 'phone'], open: async () => {
      if (!(await js("!!document.querySelector('#chat-model-btn')?.getClientRects().length"))) return click('#model-picker-btn');
      await click('#chat-model-btn'); await waitFor("!!document.querySelector('.mep-pop:not([hidden]) .mep-model')");
      await click('.mep-pop .mep-model'); await waitFor("[...document.querySelectorAll('.mep-pop .mep-opt')].at(-1)?.textContent === 'All models'");
      await click('.mep-pop .mep-more'); await waitFor("document.querySelector('.mep-pop')?.dataset.face === 'all' && !!document.querySelector('.mep-pop .mep-full-menu')");
      await click('.mep-pop .mep-full-menu');
    }, surface: '#model-picker-menu, .ms-model-sheet', opener: '#chat-model-btn, #model-picker-btn, .chat-header-model button, .chat-phone-tools > button' },
    { id: 'permission-menu', keys: 'menu', sizes: ['desktop'], open: () => click('#chat-permission-pill'), surface: '#chat-permission-menu', opener: '#chat-permission-pill' },
    { id: 'documents-menu', keys: 'menu', sizes: ['desktop', 'phone'], open: async () => { await plus(); await clickText('#overflow-menu .overflow-menu-item', 'Documents'); }, surface: '.documents-popover', opener: '#overflow-plus-btn' },
    { id: 'chat-tools-menu', keys: 'menu', sizes: ['desktop', 'phone'], open: () => click('.chat-phone-tools > button'), surface: '.chat-phone-tools .overflow-menu', opener: '.chat-phone-tools > button' },
    { id: 'slash-menu', sizes: ['desktop', 'phone'], open: () => typeInto('/'), surface: '.slash-command-picker', opener: '#chat-input' },
    { id: 'mention-menu', sizes: ['desktop', 'phone'], open: () => typeInto('@'), surface: '.chat-reference-picker:not(.slash-command-picker)', opener: '#chat-input' },
    { id: 'workspace-dialog', keys: 'dialog', sizes: ['desktop', 'phone'], open: async () => { await plus(); await clickText('#overflow-menu .overflow-menu-item', 'Workspace'); }, surface: '.modal-backdrop:not(.hidden) .modal-panel', opener: '#overflow-plus-btn' },
    // + > Connectors is a popover over the composer since feat/connector-accounts (2026-12-03), no longer a dialog.
    { id: 'connectors-menu', keys: 'menu', sizes: ['desktop', 'phone'], open: async () => { await plus(); await clickText('#overflow-menu .overflow-menu-item', (await js("matchMedia('(max-width: 768px)').matches")) ? 'Connectors' : 'Manage connectors'); }, surface: '.connectors-popover', opener: '#overflow-plus-btn' },
    { id: 'chat-summary-dialog', keys: 'dialog', sizes: ['desktop', 'phone'], open: async () => { await js("(() => { if (!window.__summaryStub) { window.__summaryStub = true; const real = window.fetch.bind(window); window.fetch = (input, init) => String(typeof input === 'string' ? input : input.url).indexOf('/api/chat/summary') >= 0 ? Promise.resolve(new Response(JSON.stringify({ summary: 'A short summary of this chat.', summarized_count: 4, stale: false }), { status: 200, headers: { 'Content-Type': 'application/json' } })): real(input, init); } const t = document.querySelector('.chat-summary-trigger'); t.hidden = false; t.style.display = 'inline-flex'; t.focus(); t.click(); return true; })()"); }, surface: '.modal-backdrop .chat-summary-dialog', opener: '.chat-summary-trigger' },
    { id: 'recording-dialog', keys: 'dialog', sizes: ['desktop', 'phone'], open: async () => { await js("document.querySelector('#chat-input').focus(); import('/static/js/recordingReview.js').then(m => { m.openRecordingReview({ steps: [{ kind: 'click', label: 'Open the page' }] }); return true; })"); }, surface: '.modal-backdrop .recording-review', opener: '#chat-input' },
    // The list is the first Makes request of a part 1 run, which starts the real Makes server (makes-app-checks.cjs, allowed
    // 60 s): the picker shows Loading until it answers.
    { id: 'documents-pane', sizes: ['desktop'], open: async () => { await click(toolbar('Makes')); await waitFor("!!document.querySelector('.artifact-open-menu .makes-pick')", 60000); await js("document.querySelector('.artifact-open-menu .makes-pick').click()"); await waitFor("!!document.querySelector('.makes-pane .artifact-tab-panel:not([hidden])')"); await delay(500); }, surface: '.artifact-viewer', opener: toolbar('Makes') },
    { id: 'documents-open-menu', sizes: ['desktop'], open: () => click(toolbar('Makes')), surface: '.artifact-open-menu', opener: '.makes-picker-btn, ' + toolbar('Makes') },
    { id: 'files-pane', sizes: ['desktop', 'phone'], open: async () => { await click('.chat-phone-tools > button'); await clickText('.chat-phone-tools .overflow-menu .overflow-menu-item', 'Files in this chat'); await waitFor("!!document.querySelector('.chat-file-row')"); }, surface: '.chat-files-panel', opener: '.chat-phone-tools > button' },
    { id: 'computer-pane', sizes: ['desktop'], open: async () => { await js("document.querySelector('#chat-input').focus(); import('/static/js/chatComputerPane.js').then(m => m.openChatComputer('s1', { closed_at: 1, title: 'Saved computer' }))"); }, surface: '.chat-computer-pane', opener: '#chat-input' },
    { id: 'browser-pane', sizes: ['desktop'], open: () => click(toolbar('Browser')), surface: '.browser-panel', opener: toolbar('Browser') },
    { id: 'background-pane', sizes: ['desktop'], open: async () => { await js(packet(bgItems)); await waitFor("!document.querySelector(" + q(toolbar('Background tasks')) + ").hidden"); await click(toolbar('Background tasks')); }, surface: '.chat-background-pane', opener: toolbar('Background tasks') },
    { id: 'design-in-makes-pane', sizes: ['desktop'], open: async () => { await js("document.querySelector('#chat-input').focus(); import('/static/js/chatContent.js').then(m => m.openDesignTab('s1', 'f7f7f7f7f7f7', null))"); await waitFor("!!document.querySelector('.makes-pane .design-model-btn')"); }, surface: '.makes-pane', opener: '#chat-input' },
    { id: 'design-model-menu', sizes: ['desktop'], open: async () => { await js("document.querySelector('#chat-input').focus(); import('/static/js/chatContent.js').then(m => m.openDesignTab('s1', 'f7f7f7f7f7f7', null))"); await waitFor("!!document.querySelector('.makes-pane .design-model-btn')"); await delay(500); await click('.makes-pane .design-model-btn'); }, surface: '.design-model-menu', opener: '.makes-pane .design-model-btn' },
    { id: 'makes-picker-menu', sizes: ['desktop'], open: async () => { await js("import('/static/js/chatContent.js').then(m => m.openArtifact('s1', '/generated-files/012345abcdef_project-brief.md', 'project-brief.md', null))"); await waitFor("!!document.querySelector('.makes-pane .makes-picker-btn')"); await delay(400); await click('.makes-pane .makes-picker-btn'); await waitFor("!!document.querySelector('.makes-picker-menu .makes-pick')"); }, surface: '.makes-picker-menu', opener: '.makes-picker-btn' },
  ].filter(p => !only.length || only.includes(p.id));

  const closePanes = () => js(`(async () => {
    (await import('/static/js/chatFilesPane.js')).closeChatFiles(); (await import('/static/js/chatComputerPane.js')).closeChatComputer(false);
    (await import('/static/js/browserPane.js')).closeBrowser();
    (await import('/static/js/chatContent.js')).closeArtifact?.(); return true; })()`).catch(() => {});

  await js("window.__popupErrors = []; window.addEventListener('error', e => window.__popupErrors.push(String(e.error && e.error.stack || e.message).slice(0, 600))); window.addEventListener('focusout', e => { if (window.__trackFocus) window.__trackFocus.push(String(e.target.id || e.target.className).slice(0, 40) + ' -> ' + String(e.relatedTarget && (e.relatedTarget.id || e.relatedTarget.className)).slice(0, 40)); }); true");
  let done = 0;
  for (const theme of [['night', 'night'], ['parchment', 'default']]) {
    await setTheme(theme[1]);
    for (const size of [['desktop', 1440, 900], ['phone', 390, 844]]) {
      await setSize(size[1], size[2]);
      for (const popup of POPUPS.filter(p => p.sizes.includes(size[0]))) {
        const label = `${popup.id} (${theme[0]}, ${size[0]})`;
        try {
          await openChat();
          await closePanes();
          await popup.open();
          // Wait for whichever of the listed surfaces appears.
          const any = popup.surface.split(/,(?![^(]*\))/).map(s => s.trim());
          await waitFor(any.map(s => visibleJs(s)).join(' || '), 6000);
          const used = (await Promise.all(any.map(async s => (await js(visibleJs(s))) ? s : null))).find(Boolean);
          await delay(500);
          check(await js(visibleJs(used)), `${label}: the surface is on screen (${await js(`(() => { const n = document.querySelector(${q(used)}); if (!n) return 'gone'; const s = getComputedStyle(n); return 'opacity ' + s.opacity + ' display ' + s.display + ' class ' + n.className; })()`)})`);
          check(await js(insideJs(used)), `${label}: the surface is inside the window (${await js(rectJs(used))})`);
          await shot(`${theme[0]}-${size[0]}-${popup.id}`);
          if (popup.keys === 'menu' && !(popup.id === 'model-menu' && size[0] === 'phone')) {
            // Arrow keys move between rows inside the menu; the first row has focus when it opens.
            const inside = sel => `(() => { const m = document.querySelector(${q(used)}); return !!m && m.contains(document.activeElement); })()`;
            check(await js(inside()), `${label}: focus is inside the menu when it opens (focus is on ${await js("document.activeElement ? document.activeElement.tagName + '.' + document.activeElement.className + '#' + document.activeElement.id : 'nothing'")})`);
            const first = await js('document.activeElement.textContent.trim().slice(0, 30)');
            await key('ArrowDown', 'ArrowDown', 40); await delay(80);
            const second = await js('document.activeElement.textContent.trim().slice(0, 30)');
            check(await js(inside()) && (second !== first || popup.id === 'documents-menu'), `${label}: ArrowDown moves to the next row (${first} -> ${second})`);
            await key('ArrowUp', 'ArrowUp', 38); await delay(80);
            check(await js(inside()), `${label}: ArrowUp stays inside the menu`);
            // Every control in the menu is reachable by keyboard: the arrow keys visit them all, and Tab walks them without closing the menu.
            const visit = async (wanted, steps = 40) => {
              for (let i = 0; i < steps; i++) {
                if (await js(wanted)) return true;
                // Arrow keys belong to a select or a text field; Tab carries on from there.
                if (await js("/^(SELECT|TEXTAREA)$/.test(document.activeElement.tagName) || document.activeElement.type === 'text'")) await key('Tab', 'Tab', 9); else await key('ArrowDown', 'ArrowDown', 40);
                await delay(40);
              }
              return await js(wanted);
            };
            const menuOpen = () => js(visibleJs(used));
            if (popup.reach === 'plus' && size[0] === 'desktop') {
              // Open Mic was the last row until 2026-11-30 (it is beside Send now); the last row is whatever shows last (Compact appears only once the chat has context).
              check(await visit("(() => { const items = [...document.querySelectorAll('#overflow-menu button, #overflow-menu select, #overflow-menu input, #overflow-menu textarea')].filter(n => n.getClientRects().length && !n.disabled); return items.length > 0 && document.activeElement === items.at(-1); })()"), `${label}: the last row of the + menu is reachable with the arrow keys`);
            }
            if (popup.reach === 'plus' && size[0] === 'phone') {
              check(await visit("document.activeElement.tagName === 'SUMMARY'"), `${label}: More tools is reachable with the arrow keys`);
              await key('Enter', 'Enter', 13, '\r'); await delay(150);
              check(await visit("document.activeElement.closest('details.composer-extra-tools') && document.activeElement.tagName !== 'SUMMARY'"), `${label}: a tool inside More tools is reachable once it is open`);
              check(await visit("document.activeElement.tagName === 'SELECT'"), `${label}: the permission mode select is reachable`);
              const before = await js('document.activeElement.value');
              await key('ArrowDown', 'ArrowDown', 40); await delay(80);
              // The app turns every select into its own list (api.js customSelect): ArrowDown either keeps focus on the select or opens that list.
              check(await js("!document.activeElement.matches('.rd-menu-row, .chat-openmic-btn, summary')"), `${label}: ArrowDown on the mode select is left to the select, not taken by the menu (${before})`);
              await escape(); await delay(100);
            }
            if (popup.reach === 'model' && size[0] === 'desktop') {
              check(await visit("document.activeElement.tagName === 'SUMMARY'"), `${label}: More options is reachable with the arrow keys`);
              await key('Enter', 'Enter', 13, '\r'); await delay(200);
              await key('Tab', 'Tab', 9); await delay(80);
              check(await js("document.activeElement.id === 'chat-model-id'") && await menuOpen(), `${label}: Tab reaches the custom model ID without closing the menu`);
              await key('Tab', 'Tab', 9); await delay(80);
              check(await js("document.activeElement.textContent.trim() === 'Apply model'") && await menuOpen(), `${label}: Tab reaches Apply model`);
            }
          } else if (popup.keys === 'dialog') {
            // Tab never leaves a dialog, in either direction.
            for (let i = 0; i < 12; i++) await key('Tab', 'Tab', 9);
            check(await js(`document.querySelector(${q(used)}).closest('.modal-panel').contains(document.activeElement)`), `${label}: Tab stays inside the dialog`);
            await win.webContents.debugger.sendCommand('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9, modifiers: 8 });
            await win.webContents.debugger.sendCommand('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9, modifiers: 8 });
            check(await js(`document.querySelector(${q(used)}).closest('.modal-panel').contains(document.activeElement)`), `${label}: Shift+Tab stays inside the dialog`);
          }
          await js('window.__trackFocus = []; true');
          if (popup.closeWith) await click(popup.closeWith); else await escape();
          await delay(500);
          check(!(await js(visibleJs(used))), `${label}: ${popup.closeWith ? 'its close button' : 'Escape'} closes it`);
          const openers = popup.opener.split(/,(?![^(]*\))/).map(s => s.trim());
          const back = await js(`(() => { const a = document.activeElement; if (!a) return false; return ${JSON.stringify(openers)}.some(s => { const n = document.querySelector(s); return n && (n === a || (n.getClientRects().length && n.contains(a))); }); })()`);
          check(back, `${label}: focus returns to ${popup.opener} (focus is on ${await js("document.activeElement ? document.activeElement.tagName + '.' + document.activeElement.className + '#' + document.activeElement.id : 'nothing'")})`);
          done++;
        } catch (error) {
          if (soft) { problems.push(`${label}: ${error.message.split('\n')[0]}`); console.log('  (soft) ' + label + ': ' + error.message.split('\n')[0]); }
          else throw error;
        }
        await closePanes();
        // A dialog that did not close on Escape (the "before" build) must not sit over the next picture.
        await js("document.querySelectorAll('.modal-backdrop:not(.hidden)').forEach(n => n.classList.add('hidden')); document.activeElement && document.activeElement.blur(); document.body.click(); true");
      }
    }
  }
  if (soft) { console.log('Page errors: ' + JSON.stringify(await js('window.__popupErrors'))); }
  // -- Messages run to the top of the window and dissolve under the header (2026-12-01): the transcript starts at the top
  // of the chat with the header floating over it, and its first message starts below the header; no fade at the top of a
  // chat, the whole fade once scrolled, from the top edge; one blur layer behind the header that takes no pointer, so every
  // header button is still hit where it is drawn; the header keeps no band of its own.
  for (const [size, w, h] of [['desktop', 1440, 900], ['phone', 390, 844]]) {
    for (const mode of ['night', 'default']) {
      await setSize(w, h); await setTheme(mode); await openChat();
      const label = `header fade, ${size}, ${mode}`;
      await js("(() => { const m = document.getElementById('chat-messages'); const pad = document.createElement('div'); pad.className = 'fade-check-pad'; pad.style.cssText = 'height:2400px;flex:none'; m.append(pad); m.scrollTop = 0; m.dispatchEvent(new Event('scroll')); return true; })()");
      await delay(250);
      const fade = () => js(`(() => { const main = document.getElementById('chat-main'), m = document.getElementById('chat-messages'), f = main.querySelector('.top-blur-layer'), head = f?.parentElement;
        if (!f) return null; const s = getComputedStyle(f), r = f.getBoundingClientRect(), hr = head.getBoundingClientRect(), mr = m.getBoundingClientRect(), cr = main.getBoundingClientRect();
        const first = m.querySelector('.msg')?.getBoundingClientRect();
        const buttons = [...head.querySelectorAll('button')].filter(b => b.getClientRects().length && getComputedStyle(b).visibility !== 'hidden');
        const hit = buttons.every(b => { const q = b.getBoundingClientRect(); const n = document.elementFromPoint(q.left + q.width / 2, q.top + q.height / 2); return !!n && b.contains(n); });
        const band = getComputedStyle(head).backgroundColor; const alpha = band === 'transparent' ? 0 : band.includes('/') ? parseFloat(band.split('/')[1]) : band.startsWith('rgba') ? parseFloat(band.slice(band.lastIndexOf(',') + 1)) : 1;
        return { amount: main.style.getPropertyValue('--top-blur'), on: main.classList.contains('has-top-blur'), shown: s.visibility === 'visible', pointer: s.pointerEvents,
          blur: /blur/.test(s.backdropFilter), fromTop: Math.abs(r.top - mr.top) <= 1 && r.bottom > hr.bottom, transcriptTop: Math.round(mr.top - cr.top), headTop: Math.round(hr.top - cr.top),
          headBottom: Math.round(hr.bottom), firstTop: first ? Math.round(first.top) : null, room: getComputedStyle(m).scrollPaddingTop, headH: Math.round(hr.height), band: alpha,
          mask: /gradient/.test(getComputedStyle(m).maskImage || getComputedStyle(m).webkitMaskImage), hit, buttons: buttons.length,
          // Jump to latest's own bottom fade is a mask on the messages while the control shows (c81e8bd9, David 2026-12-18), so a
          // long chat read from its top has a mask: what matters here is that its top edge is whole (its first stop opaque).
          jl: m.classList.contains('jl-fading'), topStop: (() => { const v = getComputedStyle(m).maskImage || getComputedStyle(m).webkitMaskImage || '';
            const at = v.indexOf('linear-gradient('); if (at < 0) return null; let depth = 0, part = '', parts = [];
            for (const ch of v.slice(at + 16)) { if (ch === '(') depth++; if (ch === ')' && depth-- === 0) break; if (ch === ',' && depth === 0) { parts.push(part.trim()); part = ''; } else part += ch; }
            parts.push(part.trim()); return parts.find(x => !/^to\\s|deg$/.test(x)) || null; })() }; })()`);
      const opaque = stop => !!stop && (/^(black|rgb\(0, 0, 0\)|rgba\(0, 0, 0, 1\))(\s|$)/.test(stop));
      const top = await fade();
      // 2026-12-18: "!mask" became "no mask, or only Jump to latest's bottom fade with the top edge whole" (c81e8bd9 made that
      // fade a mask on the messages; at the top of a long chat the control shows).
      check(top && (top.amount === '0' || top.amount === '') && !top.on && !top.shown && (!top.mask || (top.jl && opaque(top.topStop))),
        `${label}: nothing fades at the top of a chat ${JSON.stringify(top)}`);
      check(top && top.transcriptTop <= 1 && top.headTop <= 1 && Math.abs(parseFloat(top.room) - top.headH) <= 1 && top.band < 0.05,
        `${label}: the transcript starts at the top of the chat, under a header with no band ${JSON.stringify(top)}`);
      check(top && top.firstTop !== null && top.firstTop >= top.headBottom, `${label}: at the top of a chat its first message starts below the header ${JSON.stringify(top)}`);
      await js("(() => { const m = document.getElementById('chat-messages'); m.scrollTop = 400; m.dispatchEvent(new Event('scroll')); return true; })()");
      await delay(250);
      const down = await fade();
      check(down && down.amount === '1' && down.on && down.shown && down.mask && down.blur && down.fromTop && down.pointer === 'none',
        `${label}: once scrolled, the transcript fades and blurs from the top edge to below the header ${JSON.stringify(down)}`);
      check(down && down.hit && down.buttons > 0, `${label}: every header button is still hit where it is drawn ${JSON.stringify(down)}`);
      await js("document.querySelector('.fade-check-pad')?.remove(); true");
    }
  }
  await setSize(1440, 900);
  await setTheme(startTheme);
  if (soft) console.log(`Chat popups (${stage}): ${done} opened and closed cleanly, ${problems.length} problems.`);
  return problems;
};
