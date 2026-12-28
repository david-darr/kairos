// Editing a make in its Library tab (Library Redesign build spec section 3; phase 4b, 2026-12-11): pick a part of the
// make, then Edit text, Tweak its look, Comment on it with a pin, or Ask Kairos to change just that part.
//
// How a part is picked, by type:
//   app       the element picker inside the app's sandboxed frame (makesBridge.js PICKER_TEMPLATE, added by the frame
//             route only for this view). It sends element paths, names and boxes over the bridge; the bridge hears it
//             only from that frame's window, on its channel, with this frame's random nonce, and readPick() checks
//             every field. Nothing in the frame changes: no sandbox flag is added.
//   diagram   the same picker in a sandboxed srcdoc frame of its own (allow-scripts only, so an opaque origin), with
//             a content policy that runs only this frame's nonce'd scripts and loads nothing. The SVG goes in through
//             DOMParser with its scripts, foreign objects and on* attributes dropped.
//   document  the rendered blocks (data-pick="md:lines=a-b"), in Kairos's own page.
//   code      the rendered lines (data-pick="text:line=N").
//
// Every edit goes to the server as a small patch (POST /api/makes/{id}/edits: a place plus words or a few Tweak looks
// from a fixed list), which core/make_patch.py applies to the stored source and saves as the next version. A pick is
// treated as data from the make (its app code shares the frame): the server checks its place again, its name shows as
// text, and Ask Kairos fences it.
import { api, el } from './api.js';
import { iconButton, numberField, segmented, slider, swatchPicker, textArea, textButton, textField, toast, tooltip } from './libraryControls.js';
import { newChannel, newNonce, pagePicker, readPick } from './makesBridge.js';
import { savedWords } from './makesSideCardModel.js';

// The Tweak colours, by token: core/make_patch.py COLOURS. Their values are the theme's --make-tweak-* tokens
// (static/css/style.css :root; scripts/test_library_make.py keeps the two the same). The make's page has none of
// Kairos's CSS, so the preview sends the value itself, read from the theme.
export const TWEAK_TOKENS = ['ink', 'ink-soft', 'paper', 'cream', 'gold', 'gold-deep', 'sage', 'clay', 'sky', 'night'];
export const tweakColour = token => getComputedStyle(document.documentElement).getPropertyValue(`--make-tweak-${token}`).trim();
const COLOUR_NAMES = { ink: 'Ink', 'ink-soft': 'Soft ink', paper: 'Paper', cream: 'Cream', gold: 'Gold', 'gold-deep': 'Deep gold',
  sage: 'Sage', clay: 'Clay', sky: 'Sky', night: 'Night' };
const DOC_TEXT = /^(H[1-6]|P)$/;

// The document a diagram is drawn in for picking. Exported for the checks.
export function diagramDocument(svg, channel, nonce) {
  const data = JSON.stringify(String(svg)).replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
  const policy = `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'unsafe-inline'; img-src data:; font-src data:`;
  return `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${policy}">`
    + '<style>html,body{margin:0;height:100%;background:transparent}body{display:flex;align-items:center;justify-content:center;overflow:hidden}'
    + 'body>svg{max-width:100%;max-height:100%;height:auto}</style></head><body>'
    + `<script nonce="${nonce}">(function(){var d=new DOMParser().parseFromString(${data},'image/svg+xml'),s=d.documentElement;`
    + "if(!s||s.localName!=='svg'||d.getElementsByTagName('parsererror').length)return;"
    + "[].slice.call(s.querySelectorAll('script,foreignObject,iframe,embed,object,use[href^=\"http\"]')).forEach(function(n){n.remove();});"
    + "[s].concat([].slice.call(s.querySelectorAll('*'))).forEach(function(n){[].slice.call(n.attributes).forEach(function(a){if(/^on/i.test(a.name))n.removeAttribute(a.name);});});"
    + `document.body.appendChild(document.importNode(s,true));})();</script><script nonce="${nonce}">${pagePicker(channel, 'svg')}</script></body></html>`;
}

export function mountMakeEdit(view) {
  const cleanups = [];
  let selecting = false, picked = null, hover = null, mode = 'bar', pending = {}, previewing = false;
  let frameBoxes = new Map();
  let diagram = null; // { frame, channel, nonce, listener }
  const kind = () => view.meta?.type;
  const framed = () => kind() === 'app' || kind() === 'diagram';

  // -- the layers over the canvas --------------------------------------------------------------------------------------
  const hoverBox = el('div', { class: 'lib-make-hover', hidden: true, 'aria-hidden': 'true' });
  const pickBox = el('div', { class: 'lib-make-pick', hidden: true, 'aria-hidden': 'true' });
  const pins = el('div', { class: 'lib-make-pins' });
  const bar = el('div', { class: 'lib-make-pickbar', role: 'toolbar', hidden: true });
  view.overlay.append(hoverBox, pickBox, pins, bar);

  // Select is never a button that silently does nothing: when this person may not edit the make it says so (the button stays
  // reachable, aria-disabled, so the reason shows as its tooltip and when pressed). Whoever may edit is the make's owner or an
  // admin (routes/make_routes.py _can_edit), which the make's own summary says (can_edit).
  const SELECT_TIP = 'Pick a part of this make to change it or comment on it';
  const NO_EDIT_TIP = 'Only the owner of this make, or an admin, can pick parts of it to change.';
  const canEdit = () => view.meta?.can_edit !== false;
  const selectButton = textButton({ label: 'Select', kind: 'secondary', iconName: 'pin', onClick: () => {
    if (!canEdit()) { toast(NO_EDIT_TIP); return; }
    setSelecting(!selecting);
  } });
  selectButton.classList.add('lib-make-tool', 'lib-make-select'); selectButton.setAttribute('aria-pressed', 'false');
  tooltip(selectButton, SELECT_TIP);
  view.extraTools.append(selectButton);
  function paintAvailable() {
    const off = !canEdit();
    selectButton.setAttribute('aria-disabled', String(off));
    selectButton.setTooltip?.(off ? NO_EDIT_TIP : SELECT_TIP);
    if (off && selecting) setSelecting(false);
  }

  // -- talking to the picker -----------------------------------------------------------------------------------------
  function pickerFrame() { return kind() === 'diagram' ? diagram?.frame : view.make.frame; }
  function post(method, params) {
    if (kind() === 'diagram') {
      if (!diagram?.frame?.contentWindow) return;
      const message = { jsonrpc: '2.0', method, params: method === 'pick/mode' ? { ...params, nonce: diagram.nonce } : params };
      diagram.frame.contentWindow.postMessage(message, '*');
    } else if (kind() === 'app') view.make.pick(method, params);
  }
  function onPick(pick) {
    if (pick.type === 'boxes') { frameBoxes = new Map(pick.boxes.map(b => [b.path, b.box])); paint(); return; }
    if (!selecting) return;
    const prefix = kind() === 'diagram' ? 'svg:path=' : 'html:path=';
    if (pick.type === 'hover') { hover = pick.path ? { place: prefix + pick.path, box: pick.box } : null; paint(); return; }
    choose({ place: prefix + pick.path, path: pick.path, name: pick.name || 'This part', box: pick.box, leaf: pick.leaf,
      text: pick.text, x: pick.x, y: pick.y, look: pick.look });
  }
  view.onPick = onPick;
  view.onPickReady = () => { post('pick/mode', { on: selecting }); locate(); };

  // A diagram: drawn in its own sandboxed frame, with the picker (makesViewer calls this in place of its <img>).
  view.diagramFrame = (preview, body) => {
    dropDiagram();
    const channel = newChannel(), nonce = newNonce(), csp = newNonce();
    const frame = el('iframe', { class: 'lib-make-svg-frame', sandbox: 'allow-scripts', 'aria-label': view.meta?.title || 'Diagram', referrerpolicy: 'no-referrer' });
    frame.srcdoc = diagramDocument(body, channel, csp);
    const listener = event => {
      if (event.source !== frame.contentWindow || !event.data || event.data.jsonrpc !== '2.0' || event.data.channel !== channel) return;
      const pick = readPick(event.data.method, event.data.params, { nonce, root: 'svg' });
      if (pick) onPick(pick);
    };
    window.addEventListener('message', listener);
    frame.addEventListener('load', () => view.onPickReady());
    diagram = { frame, channel, nonce, listener };
    preview.replaceChildren(el('div', { class: 'artifact-svg-viewport lib-make-svg-viewport' }, [frame]));
  };
  function dropDiagram() {
    if (!diagram) return;
    window.removeEventListener('message', diagram.listener);
    diagram = null;
  }
  cleanups.push(dropDiagram);

  // A document's blocks and code's lines are in Kairos's own page.
  const pickNode = event => {
    const node = event.target.closest?.('[data-pick]');
    return node && view.content.contains(node) && /^(md:lines|text:line)=/.test(node.dataset.pick) ? node : null;
  };
  const onMove = event => {
    if (!selecting || framed()) return;
    const node = pickNode(event);
    hover = node ? { place: node.dataset.pick } : null; paint();
  };
  const onClick = event => {
    if (!selecting || framed()) return;
    const node = pickNode(event);
    if (!node) return;
    event.preventDefault(); event.stopPropagation();
    const r = node.getBoundingClientRect();
    const textual = kind() === 'code' || (node.children.length === 1 && DOC_TEXT.test(node.firstElementChild?.tagName || ''));
    const text = kind() === 'code' ? (node.querySelector('code')?.textContent || '').replace(/​/g, '') : node.textContent.replace(/\s+/g, ' ').trim();
    const label = kind() === 'code' ? `Line ${node.dataset.pick.split('=')[1]}` : `${{ H: 'Heading', P: 'Paragraph' }[node.firstElementChild?.tagName?.[0]] || 'Block'}: ${text.slice(0, 40)}`;
    choose({ place: node.dataset.pick, name: label, leaf: textual, text, x: r.width ? (event.clientX - r.left) / r.width : 0.5, y: r.height ? (event.clientY - r.top) / r.height : 0.5 });
  };
  view.content.addEventListener('mousemove', onMove);
  view.content.addEventListener('click', onClick, true);
  const onScroll = () => paint();
  view.panel.addEventListener('scroll', onScroll, true);
  cleanups.push(() => { view.content.removeEventListener('mousemove', onMove); view.content.removeEventListener('click', onClick, true); view.panel.removeEventListener('scroll', onScroll, true); });

  // -- selecting -----------------------------------------------------------------------------------------------------
  function setSelecting(on) {
    selecting = on;
    selectButton.setAttribute('aria-pressed', String(on));
    view.root.classList.toggle('is-selecting', on);
    post('pick/mode', { on });
    if (!on) { hover = null; paint(); }
    view.setStatus(on ? `Pick a part of the ${kind() === 'code' ? 'code' : 'make'} to change it, or to comment on it.` : '');
  }
  function choose(pick) {
    endTweak();
    picked = pick; hover = null; mode = 'bar';
    locate(); drawBar(); paint();
    bar.querySelector('button')?.focus({ focusVisible: true });
  }
  function clearPick() {
    endTweak();
    picked = null; mode = 'bar'; bar.hidden = true; bar.replaceChildren(); paint(); locate();
  }
  const onKey = event => {
    if (event.key !== 'Escape' || !picked || document.documentElement.classList.contains('panel-dialog-open')) return;
    if (mode !== 'bar') { mode = 'bar'; drawBar(); paint(); event.preventDefault(); return; }
    if (view.root.contains(event.target)) { event.preventDefault(); clearPick(); }
  };
  document.addEventListener('keydown', onKey);
  cleanups.push(() => document.removeEventListener('keydown', onKey));

  // -- where things are ------------------------------------------------------------------------------------------------
  function locate() {
    if (!framed()) { frameBoxes.clear(); paint(); return; }
    const prefix = kind() === 'diagram' ? 'svg:path=' : 'html:path=';
    const paths = new Set(shownPins().map(c => c.pin.path));
    if (picked) paths.add(picked.place);
    post('pick/locate', { paths: [...paths].filter(p => p.startsWith(prefix)).map(p => p.slice(prefix.length)) });
  }
  // A place's box on the overlay, or null when it is not drawn now.
  function boxOf(place, frameBox) {
    const canvas = view.canvas.getBoundingClientRect();
    if (framed()) {
      const frame = pickerFrame();
      const box = frameBox || frameBoxes.get(place.split('=').slice(1).join('='));
      if (!frame || !box || !frame.isConnected) return null;
      const f = frame.getBoundingClientRect(), k = f.width / (frame.offsetWidth || f.width || 1);
      return clip({ x: f.left - canvas.left + box.x * k, y: f.top - canvas.top + box.y * k, w: box.w * k, h: box.h * k }, f, canvas);
    }
    const node = view.content.querySelector(`[data-pick="${CSS.escape(place)}"]`);
    if (!node) return null;
    const r = node.getBoundingClientRect(), p = view.panel.getBoundingClientRect();
    return clip({ x: r.left - canvas.left, y: r.top - canvas.top, w: r.width, h: r.height }, p, canvas);
  }
  // Only what shows inside the board's own window.
  function clip(box, frame, canvas) {
    const left = frame.left - canvas.left, top = frame.top - canvas.top, right = left + frame.width, bottom = top + frame.height;
    if (box.x > right || box.y > bottom || box.x + box.w < left || box.y + box.h < top) return null;
    return box;
  }
  const place = (node, box) => {
    node.hidden = !box;
    if (box) Object.assign(node.style, { left: `${box.x}px`, top: `${box.y}px`, width: `${box.w}px`, height: `${box.h}px` });
  };
  function paint() {
    if (view.signal.aborted) return;
    place(hoverBox, hover && (!picked || hover.place !== picked.place) ? boxOf(hover.place, hover.box) : null);
    const pickedAt = picked ? boxOf(picked.place) || (picked.box && framed() ? boxOf(picked.place, picked.box) : null) : null;
    place(pickBox, pickedAt);
    if (picked && !bar.hidden) {
      const canvas = view.canvas.getBoundingClientRect();
      const width = bar.offsetWidth || 360, height = bar.offsetHeight || 48;
      const at = pickedAt || { x: 24, y: 24, w: 0, h: 0 };
      let y = at.y + at.h + 8;
      if (y + height > canvas.height - 8) y = Math.max(8, at.y - height - 8);
      bar.style.left = `${Math.round(Math.min(Math.max(8, at.x), Math.max(8, canvas.width - width - 8)))}px`;
      bar.style.top = `${Math.round(Math.min(y, Math.max(8, canvas.height - height - 8)))}px`;
    }
    paintPins();
  }
  view.onLayout.add(paint);
  let lastShown = null;
  view.onSync.add(() => {
    paintAvailable();
    if (view.shown !== lastShown) { lastShown = view.shown; if (picked) clearPick(); frameBoxes.clear(); }
    // The Tweak drawer closed without Save: the part goes back to how it is saved.
    if (previewing && view.drawerOpen() !== 'tweak' && picked) { post('pick/preview', { path: picked.place.split('=').slice(1).join('='), reset: true }); previewing = false; pending = {}; }
    drawPinsList(); locate(); paint();
  });

  // -- the bar over a picked part ---------------------------------------------------------------------------------------
  function canEditText() { return !!picked?.leaf && (kind() !== 'document' || !!picked.text); }
  function drawBar() {
    if (!picked) return;
    bar.hidden = false;
    bar.setAttribute('aria-label', `Picked: ${picked.name}`);
    const name = el('span', { class: 'lib-make-pickbar-name', text: picked.name });
    const close = iconButton({ iconName: 'close', label: 'Clear the pick', onClick: () => clearPick() });
    if (mode === 'text' || mode === 'comment') {
      const editing = mode === 'text';
      const area = textArea({ label: editing ? 'New words' : 'Comment', value: editing ? picked.text : '', minRows: 2, maxRows: 6,
        placeholder: editing ? '' : 'Comment on this part...', onSubmit: () => save.click() });
      const save = textButton({ label: editing ? 'Save as a new version' : 'Comment', kind: 'primary', onClick: async () => {
        const value = area.textarea.value;
        if (!value.trim()) { area.textarea.focus(); return; }
        save.setBusy(true);
        const done = editing ? await saveEdit({ text: value }) : await addPinned(value);
        if (save.isConnected) save.setBusy(false);
        if (done && picked) { mode = 'bar'; drawBar(); paint(); }
      } });
      const cancel = textButton({ label: 'Cancel', kind: 'quiet', onClick: () => { mode = 'bar'; drawBar(); paint(); } });
      bar.replaceChildren(el('div', { class: 'lib-make-pickbar-head' }, [name, close]), area, el('div', { class: 'lib-make-pickbar-row' }, [cancel, save]));
      bar.classList.add('is-wide');
      requestAnimationFrame(() => { area.textarea.focus(); if (editing) area.textarea.select(); });
      return;
    }
    bar.classList.remove('is-wide');
    const buttons = [];
    if (canEditText()) buttons.push(textButton({ label: 'Edit text', kind: 'quiet', iconName: 'edit', onClick: () => { mode = 'text'; drawBar(); paint(); } }));
    if (framed()) buttons.push(textButton({ label: 'Tweak', kind: 'quiet', iconName: 'tweak', onClick: () => openTweak() }));
    buttons.push(textButton({ label: 'Comment', kind: 'quiet', iconName: 'comment', onClick: () => { mode = 'comment'; drawBar(); paint(); } }));
    const ask = textField({ label: `Change ${picked.name}`, placeholder: 'Change this...', hideLabel: true });
    ask.classList.add('lib-make-pickbar-ask');
    const go = async () => { if (await view.askKairos(ask.value, { place: picked.place, name: picked.name })) ask.value = ''; };
    ask.input.addEventListener('keydown', event => { if (event.key === 'Enter' && !event.isComposing) { event.preventDefault(); go(); } });
    const askButton = textButton({ label: 'Ask Kairos', kind: 'primary', iconName: 'ask', onClick: go });
    bar.replaceChildren(name, ...buttons, ask, askButton, close);
  }

  // -- saving ------------------------------------------------------------------------------------------------------------
  async function saveEdit(patch) {
    const meta = view.meta;
    if (!meta || !picked) return false;
    if (view.shown !== meta.latest) { toast(`Show the latest version (v${meta.latest}) to edit this make.`); return false; }
    const body = { version: meta.latest, place: picked.place, ...patch };
    // The words as picked, for Tweak too (review 4b S3): the server refuses the edit if the part there now differs.
    if (kind() !== 'document' && picked.text) body.expect = picked.text.slice(0, 4000);
    try {
      const result = await api(`/api/makes/${view.makeId}/edits`, { method: 'POST', body: JSON.stringify(body), toast: false });
      previewing = false;
      await view.make.refresh({ version: result.version });
      view.setStatus(savedWords(result));
      toast(savedWords(result), result.conflict ? undefined : 'success');
      return true;
    } catch (error) {
      toast(error.message || 'Could not save that edit.', 'error');
      return false;
    }
  }
  async function addPinned(text) {
    try {
      await view.addComment(text, { path: picked.place, x: picked.x ?? 0.5, y: picked.y ?? 0.5, name: picked.name });
      toast('Comment added.', 'success');
      return true;
    } catch (error) { toast(error.message || 'Could not save the comment.', 'error'); return false; }
  }

  // -- Tweak ---------------------------------------------------------------------------------------------------------------
  function cssOf(style) {
    const out = {};
    for (const [name, value] of Object.entries(style)) {
      if (name === 'color') out[kind() === 'diagram' ? 'fill' : 'color'] = tweakColour(value);
      else if (name === 'text-align') out[name] = value;
      else out[name] = `${Math.round(value * 10) / 10}px`;
    }
    return out;
  }
  function preview() {
    if (!picked) return;
    const path = picked.place.split('=').slice(1).join('=');
    if (Object.keys(pending).length) { post('pick/preview', { path, style: cssOf(pending) }); previewing = true; }
    else if (previewing) { post('pick/preview', { path, reset: true }); previewing = false; }
  }
  function endTweak() {
    if (previewing && picked) post('pick/preview', { path: picked.place.split('=').slice(1).join('='), reset: true });
    previewing = false; pending = {};
    if (view.drawerOpen() === 'tweak') view.closeDrawer();
  }
  function openTweak() {
    pending = {};
    view.openDrawer('tweak', 'Tweak', renderTweak);
  }
  view.drawers = { ...(view.drawers || {}), tweak: () => { if (picked && framed()) openTweak(); else toast('Pick a part of the make first.'); } };
  function renderTweak() {
    const body = view.root.querySelector('.lib-make-drawer-body');
    if (!picked) { body.replaceChildren(el('p', { class: 'lib-make-empty', text: 'Pick a part of the make first.' })); return; }
    const set = (name, value) => { pending[name] = value; preview(); };
    // Every field starts from the part's current look, as the picker read it from the page (makesBridge readPick).
    // The colour row leads with that current colour, so no theme colour looks chosen when none is.
    const look = picked.look || {};
    const clamp = (value, low, high, step) => Math.min(high, Math.max(low, Math.round((value ?? 0) / step) * step));
    const current = look.color ? [{ value: '', name: 'Current colour', color: look.color }] : [];
    const colours = swatchPicker({ label: 'Colour', value: pending.color ?? '',
      swatches: [...current, ...TWEAK_TOKENS.map(token => ({ value: token, name: COLOUR_NAMES[token], color: `var(--make-tweak-${token})` }))],
      onChange: token => { if (token) set('color', token); else { delete pending.color; preview(); } } });
    const fields = [el('p', { class: 'lib-make-tweak-for', text: `Changing ${picked.name}. It shows here at once; Save keeps it as a new version.` }),
      el('div', { class: 'lib-make-tweak-row' }, [el('span', { class: 'lib-make-foot-label', text: kind() === 'diagram' ? 'Fill' : 'Colour' }), colours]),
      numberField({ label: 'Text size', value: pending['font-size'] ?? clamp(look['font-size'] ?? 16, 8, 160, 1), min: 8, max: 160, step: 1, unit: 'px', onChange: v => set('font-size', v) }),
      slider({ label: 'Letter spacing', value: pending['letter-spacing'] ?? clamp(look['letter-spacing'], -5, 20, 0.5), min: -5, max: 20, step: 0.5, valueText: v => `${v} px`, onChange: v => set('letter-spacing', v) })];
    if (kind() === 'app') {
      fields.push(numberField({ label: 'Corner radius', value: pending['border-radius'] ?? clamp(look['border-radius'], 0, 200, 1), min: 0, max: 200, step: 1, unit: 'px', onChange: v => set('border-radius', v) }),
        el('div', { class: 'lib-make-tweak-row' }, [el('span', { class: 'lib-make-foot-label', text: 'Align' }),
          segmented({ label: 'Align', value: pending['text-align'] ?? look['text-align'] ?? null, options: ['left', 'center', 'right', 'justify'].map(v => ({ value: v, text: v[0].toUpperCase() + v.slice(1) })),
            onChange: v => set('text-align', v) })]));
    }
    const save = textButton({ label: 'Save as a new version', kind: 'primary', onClick: async () => {
      if (!Object.keys(pending).length) { toast('Change something first.'); return; }
      save.setBusy(true);
      const done = await saveEdit({ style: { ...pending } });
      if (save.isConnected) save.setBusy(false);
      if (done) { pending = {}; view.closeDrawer(); }
    } });
    const reset = textButton({ label: 'Reset', kind: 'quiet', onClick: () => { pending = {}; preview(); renderTweak(); } });
    body.replaceChildren(el('div', { class: 'lib-make-tweak' }, [...fields, el('div', { class: 'lib-make-tweak-actions' }, [reset, save])]));
  }

  // -- comment pins ------------------------------------------------------------------------------------------------------
  const shownPins = () => (view.comments?.() || []).filter(c => c.pin && !c.resolved && c.version === view.shown);
  let pinNodes = new Map();
  function drawPinsList() {
    const list = shownPins();
    pinNodes = new Map(list.map((c, i) => {
      const button = el('button', { type: 'button', class: 'lib-make-pin', 'data-comment': c.id, 'aria-label': `Comment ${i + 1} on ${c.pin.name || 'a part'}: ${c.text}` },
        [el('span', { text: String(i + 1), 'aria-hidden': 'true' })]);
      button.addEventListener('click', () => {
        view.openDrawer('comments', 'Comments', () => view.refreshComments());
        view.refreshComments();
        requestAnimationFrame(() => view.root.querySelector(`.lib-make-comment[data-comment="${c.id}"]`)?.scrollIntoView({ block: 'nearest' }));
      });
      return [c.id, { comment: c, node: button }];
    }));
    pins.replaceChildren(...[...pinNodes.values()].map(p => p.node));
  }
  function paintPins() {
    for (const { comment, node } of pinNodes.values()) {
      const box = boxOf(comment.pin.path);
      node.hidden = !box;
      if (box) { node.style.left = `${Math.round(box.x + box.w * comment.pin.x)}px`; node.style.top = `${Math.round(box.y + box.h * comment.pin.y)}px`; }
    }
  }
  // "Show" on a pinned comment in the drawer: its version, then its pin.
  view.showPin = async comment => {
    if (comment.version !== view.shown) await view.showVersion?.(comment.version);
    drawPinsList(); locate(); paint();
    setTimeout(() => { const pin = pinNodes.get(comment.id)?.node; if (pin && !pin.hidden) { pin.focus({ focusVisible: true }); pin.classList.add('is-flash'); setTimeout(() => pin.classList.remove('is-flash'), 1200); } else toast('That part is not drawn on this version.'); }, 300);
  };
  // Pins once both the comments and the version on show are known.
  Promise.all([view.make.ready, view.loadComments?.()]).then(() => { if (!view.signal.aborted) { drawPinsList(); locate(); paint(); } }).catch(() => {});

  return {
    dispose() {
      cleanups.forEach(fn => { try { fn(); } catch { /* keep going */ } });
      view.onLayout.delete(paint);
    },
  };
}
