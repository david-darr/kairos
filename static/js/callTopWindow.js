// The small call window on top, in a browser (Designs\Call setup\Call on top in a browser\spec.md, F87): the words over the
// row of controls, a waiting card in the words' place, the end of the call. callBrowserFloat.js opens it and holds its
// state; callTopModel.js has the rules; ../css/call-top.css the look. It is drawn into the browser's own small window, so
// every listener lives in that window's document, and the page may change its height only right after a press inside it.
import { el } from './api.js';
import { CALL_ICONS } from './chatCallIcons.js';
import { deviceMenus } from './chatCallDevices.js';
import { TOP, topLayout, topWords, askView } from './callTopModel.js';

const DONE_MS = 2000, END_MS = 5000;
const READABLE = 60;      // three lines: with less of a long request in sight at a time, nothing is allowed from here
const PRESS_AFTER = 400;   // a card that has just come under the pointer is not answered by a press meant for what was there

// `win`: the small window. `view()`: { snap, line, reply, heard, ask, ended, name, captions, captionsOffered, size, face(size, state),
// faceKey }. `act`: toggleMic, toggleVoice, send, hangup, back, openChat, setCaptions(on), answer(ask, choice), close, devices.
export function drawTopWindow({ win, view, act }) {
  const doc = win.document;
  let gone = false, typing = false, menu = '', styled = false;
  let card = null;      // the waiting card as it is drawn: { id, mode: 'card' | 'read' | 'unsent', failed, busy, since }
  let done = null;      // "Allowed": { text, ok, timer }
  let wordsKey = '', faceKey = '', announced = '', endKey = '', endTimer = null, over = false;

  const press = (cls, label, icon, onclick) => {
    const node = el('button', { type: 'button', class: cls, 'aria-label': label, title: label, onclick });
    node.innerHTML = icon;
    return node;
  };
  const said = el('div', { class: 'ct-said', role: 'status', 'aria-live': 'polite' });
  const words = el('div', { class: 'ct-words' });
  const light = el('button', { type: 'button', class: 'ct-light', onclick: () => act.back() });
  const mic = press('chat-call-icon chat-call-mute', 'Mute yourself', CALL_ICONS.mic, () => act.toggleMic());
  const voice = press('chat-call-icon chat-call-mute', 'Mute the voice', CALL_ICONS.voice, () => act.toggleVoice());
  const micGroup = el('span', { class: 'chat-call-device', 'data-device': 'mic' }, [mic]);
  const voiceGroup = el('span', { class: 'chat-call-device', 'data-device': 'voice' }, [voice]);
  const type = press('chat-call-icon ct-type-key', 'Type a message', CALL_ICONS.typeTop, () => showType(!typing));
  const captions = press('chat-call-icon ct-captions', 'Captions', CALL_ICONS.captionsTop, () => {
    const on = !view().captions;
    act.setCaptions(on); setHeight(on ? TOP.words : TOP.row); paint();
  });
  const controls = el('span', { class: 'ct-controls' }, [micGroup, voiceGroup, type, captions]);
  const askWords = el('span', { class: 'ct-asking-words' });
  const show = el('button', { type: 'button', class: 'ct-button is-gold is-tall', text: 'Show', onclick: () => {
    if (typing) showType(false, { focus: false });
    menus.close(); if (height() < TOP.words) grow(TOP.words);
    paint(); words.querySelector('.ct-card')?.focus();
  } });
  const asking = el('span', { class: 'ct-controls ct-asking', hidden: true }, [askWords, show]);
  const end = press('ct-end', 'End call', CALL_ICONS.end, () => act.hangup());
  const row = el('div', { class: 'ct-row', role: 'group', 'aria-label': 'Call' }, [light, controls, asking, end]);
  const input = el('input', { type: 'text', class: 'ct-input', 'aria-label': 'Type into the call', autocomplete: 'off', maxlength: '2000' });
  const field = el('div', { class: 'ct-field' }, [input, press('ct-send', 'Send message', CALL_ICONS.send, () => submit())]);
  const root = el('main', { class: 'ct', 'aria-label': 'The call, on top' }, [said, words, row]);
  doc.body.append(root);
  const menus = deviceMenus({ groups: { mic: micGroup, voice: voiceGroup }, source: act.devices, place: () => words, onToggle: kind => {
    menu = kind;
    if (kind) { if (typing) { typing = false; type.setAttribute('aria-expanded', 'false'); } grow(TOP.menu); } else shrink();
    paint();
  } });

  // ---- The height ------------------------------------------------------------------------------------------------------
  // A browser lets the page change it only right after a press in the window (Esc is not one): what a press asks for is set
  // once that press is over; what could not be set waits for the next one.
  let base = null, target = null;
  const height = () => target ?? win.innerHeight;   // what it is, or is about to be
  function apply() {
    if (gone || target === null) return;
    const by = target - win.innerHeight;
    try { if (by) win.resizeBy(0, by); } catch { return; }
    if (target === base) base = null;
    target = null;
  }
  function grow(to) { base ??= win.innerHeight; target = Math.max(to, base); }
  function shrink() { if (base !== null) target = base; }
  function setHeight(to) { base = null; target = to; }
  const pressed = () => win.setTimeout(apply, 0);
  doc.addEventListener('click', pressed, true);

  // ---- Typing ----------------------------------------------------------------------------------------------------------
  function submit() { const text = input.value.trim(); if (!text || act.send(text) === false) return; input.value = ''; input.focus(); }
  function showType(on, { focus = true } = {}) {
    if (on === typing) return;
    if (on) { menus.close(); if (height() < TOP.words) grow(TOP.words); } else { input.value = ''; shrink(); }
    typing = on; type.setAttribute('aria-expanded', String(on));
    paint();
    if (focus) (on ? input : type).focus();
  }
  type.setAttribute('aria-expanded', 'false');
  input.addEventListener('keydown', event => {
    if (event.key === 'Enter' && !event.isComposing) { event.preventDefault(); submit(); }
    else if (event.key === 'Escape') { event.stopPropagation(); showType(false); }
  });

  // ---- The waiting card ------------------------------------------------------------------------------------------------
  const button = (text, kind, name, onclick) => el('button', { type: 'button', class: `ct-button${kind ? ` is-${kind}` : ''}`, 'data-act': name, text, title: text, onclick });
  async function answer(ask, choice, words_) {
    if (!card || card.id !== ask.id || card.busy) return;
    if (choice !== 'deny' && choice !== 'skip' && Date.now() - card.since < PRESS_AFTER) return;
    const mine = card;
    mine.busy = true; for (const node of words.querySelectorAll('[data-act]')) node.disabled = true;
    const result = await act.answer(ask, choice);
    if (gone || card !== mine) return;
    mine.busy = false;
    if (result.ok) {
      card = null;
      win.clearTimeout(done?.timer);
      done = { text: words_, ok: choice !== 'deny' && choice !== 'skip', timer: win.setTimeout(() => { done = null; shrink(); paint(); apply(); }, DONE_MS) };
    } else if (result.gone) { card = null; shrink(); }
    else { mine.mode = 'unsent'; mine.failed = { choice, words: words_, line: result.line }; mine.since = Date.now(); }
    paint();
  }
  function drawCard(ask) {
    const box = (children, buttons, cls = '') => el('section', { class: `ct-card${cls}`, tabindex: '-1', 'aria-label': `${view().name} is asking` }, [el('div', { class: 'ct-card-top' }, children), el('div', { class: 'ct-buttons' }, buttons)]);
    const title = text => el('span', { class: 'ct-title', text });
    const line = (text, mono) => el('span', { class: `ct-line${mono ? ' is-mono' : ''}`, text });
    const no = ask.question ? button('Skip', 'plain', 'skip', () => answer(ask, 'skip', 'Skipped')) : button('Deny', '', 'deny', () => answer(ask, 'deny', 'Denied'));
    const yes = ask.question ? ask.choices.map(text => button(text, '', 'choice', () => answer(ask, { label: text }, text)))
      : [button('Allow', 'gold', 'allow', () => answer(ask, 'allow', 'Allowed'))];
    if (card.mode === 'unsent') {
      const { choice, words: words_, line: why } = card.failed;
      const again = choice === 'allow' ? 'Allow again' : choice === 'deny' ? 'Deny again' : 'Send again';
      // Allow again only follows an Allow, which was pressed with the whole request in sight.
      return box([title('Your answer did not reach Kairos'), line(why)], [choice === 'deny' ? button('Read it all', '', 'read', () => read()) : no,
        button(again, 'gold', 'again', () => answer(ask, choice, words_))], ' is-red');
    }
    if (card.mode === 'read') {
      const well = el('div', { class: 'ct-well', tabindex: '0', 'aria-label': 'The whole request' }, ask.full.map(text => line(text, !ask.question)));
      const top = ask.title.length > 90 ? (well.prepend(el('span', { class: 'ct-title', text: ask.title })), [well]) : [title(ask.title), ...(ask.full.length ? [well] : [])];
      const chat = button('Open the chat', 'gold', 'chat', () => act.openChat());
      const drawn = box(top, [no, ...(ask.here ? yes : []), chat], ' is-read');
      // While the request is longer than the window, a yes waits until its end has been on screen. In a window too low to read
      // it in, there is no yes at all: the chat has it.
      const answers = [...drawn.querySelectorAll('[data-act="allow"], [data-act="choice"]')], head = drawn.querySelector('.ct-card-top');
      const whole = () => !well.isConnected || well.scrollHeight <= well.clientHeight + 2;
      const seen = () => {
        if (card?.busy || well.scrollTop + well.clientHeight < well.scrollHeight - 2) return;
        for (const node of answers) { node.disabled = false; node.title = node.textContent; }
      };
      drawn.check = () => {
        const readable = styled && head.scrollHeight <= head.clientHeight + 1 && head.getBoundingClientRect().bottom <= drawn.getBoundingClientRect().bottom && (whole() || well.clientHeight >= READABLE);
        for (const node of answers) { node.hidden = !readable; if (readable && !whole()) { node.disabled = true; node.title = 'Scroll to the end first'; } }
        chat.hidden = ask.here && readable;
        if (readable) seen();
      };
      well.addEventListener('scroll', seen);
      return drawn;
    }
    if (ask.short && ask.here && card.fits !== false) return box([title(ask.title), ...(ask.line ? [line(ask.line, ask.mono)] : [])], [no, ...yes]);
    return box([title(ask.title), ...(ask.line ? [line(ask.line, ask.mono)] : [])], [no, button('Read it all', 'gold', 'read', () => read())], ' is-long');
  }
  function read() {
    if (!card) return;
    card.mode = 'read'; card.since = Date.now();
    if (height() < TOP.read) grow(TOP.read);
    paint(); words.querySelector('.ct-well')?.focus();
  }
  // Whether every word of the drawn card is in sight (not known before the window's styles are there).
  function allInSight(node) {
    const inside = part => part.scrollWidth <= part.clientWidth + 1 && part.scrollHeight <= part.clientHeight + 1;
    return styled && [node, ...node.querySelectorAll('.ct-title, .ct-line, .ct-card-top, .ct-buttons')].every(inside);
  }
  function paintCard(ask) {
    if (card?.id !== ask.id) card = { id: ask.id, mode: 'card', since: Date.now() };
    const size = `${win.innerWidth}x${win.innerHeight}:${styled}:${view().size}`;
    if (card.size !== size) { card.size = size; card.fits = undefined; }
    const key = `ask:${ask.id}:${card.mode}:${size}:${card.failed?.line || ''}`;
    if (key === wordsKey) return;
    const had = words.contains(doc.activeElement) ? doc.activeElement.dataset.act || 'card' : '';
    let node = drawCard(ask);
    words.replaceChildren(node); wordsKey = key;
    if (card.mode === 'card' && card.fits === undefined && ask.short && ask.here) {
      card.fits = allInSight(node);
      if (!card.fits) { node = drawCard(ask); words.replaceChildren(node); }
    }
    node.check?.();
    if (card.busy) for (const item of node.querySelectorAll('[data-act]')) item.disabled = true;
    if (had) (node.querySelector(`[data-act="${had}"]`) || node).focus();
  }

  // ---- The words -------------------------------------------------------------------------------------------------------
  let who = null, now = null, later = null;
  function paintWords(state) {
    const next = topWords(state), key = `words:${next.kind}:${next.who || ''}`;
    if (key !== wordsKey) {
      wordsKey = key;
      if (next.kind === 'status') { now = el('span', { class: 'ct-status' }); words.replaceChildren(now); }
      else {
        who = el('span', { class: 'ct-who' }); now = el('span'); later = el('span', { class: 'ct-later' });
        words.replaceChildren(el('div', { class: 'ct-line-said', 'data-who': next.who }, [who, el('span', { class: 'ct-text' }, [now, later])]));
      }
    }
    if (next.kind === 'status') { now.textContent = next.text; return; }
    who.textContent = next.name; now.textContent = next.now; later.textContent = next.later;
  }

  function paintEnd(state) {
    const small = topLayout({ width: win.innerWidth, height: win.innerHeight }).small, ended = state.ended, key = `${ended.title}:${small}`;
    if (key === endKey) return;
    endKey = key;
    const icon = el('span', { class: 'ct-end-icon', 'aria-hidden': 'true' }); icon.innerHTML = CALL_ICONS.end;
    const title = el('span', { class: 'ct-end-title', text: ended.title });
    const open = el('button', { type: 'button', class: `ct-button is-tall${ended.dropped ? ' is-gold' : ''}`, text: 'Open the chat', title: 'Open the chat', onclick: () => act.openChat() });
    root.dataset.view = 'ended';
    root.replaceChildren(said, small ? el('section', { class: 'ct-over is-small', 'aria-label': 'The call' }, [icon, title, open])
      : el('section', { class: 'ct-over', 'aria-label': 'The call' }, [el('div', { class: 'ct-over-top' }, [el('span', { class: 'ct-over-head' }, [icon, title]), ended.line ? el('span', { class: 'ct-over-line', text: ended.line }) : null]), el('div', { class: 'ct-buttons' }, [open])]));
    said.textContent = [ended.title, ended.line].filter(Boolean).join('. ');
    waitToClose();
  }
  // Closes by itself, but not under the pointer or the keyboard's focus. A dropped call stays until it is closed.
  function waitToClose() {
    win.clearTimeout(endTimer); endTimer = null;
    const ended = view().ended;
    if (gone || !ended || ended.stays || over || root.contains(doc.activeElement)) return;
    endTimer = win.setTimeout(() => act.close(), END_MS);
  }
  const enter = () => { over = true; waitToClose(); }, leave = () => { over = false; waitToClose(); };
  doc.documentElement.addEventListener('pointerenter', enter); doc.documentElement.addEventListener('pointermove', () => { if (!over) enter(); }); doc.documentElement.addEventListener('pointerleave', leave);
  doc.addEventListener('focusin', () => waitToClose()); doc.addEventListener('focusout', () => win.setTimeout(waitToClose, 0));

  function paint() {
    if (gone) return;
    const state = view();
    if (state.ended) { paintEnd(state); return; }
    if (endKey) { endKey = ''; wordsKey = ''; win.clearTimeout(endTimer); root.replaceChildren(said, words, row); }   // another call began
    const { snap, line, name } = state, { small, narrow } = topLayout({ width: win.innerWidth, height: win.innerHeight });
    const ask = state.ask ? askView(state.ask) : null;
    if (!ask && card) { if (!card.busy) { card = null; shrink(); } }
    root.dataset.state = line.state || 'connecting'; root.dataset.size = state.size;
    root.classList.toggle('is-small', small); root.classList.toggle('is-narrow', narrow);
    // The first piece: the light, or in a call with Kip or a bot their face.
    const label = state.face ? `Back to the call with ${name}` : 'Back to the chat';
    if (light.title !== label) { light.title = label; light.setAttribute('aria-label', label); }
    const mood = line.state === 'working' ? 'thinking' : ['you', 'listening'].includes(line.state) ? 'listening' : 'idle', nextFace = state.face ? `${state.faceKey || ''}:${mood}` : 'light';
    if (nextFace !== faceKey) { faceKey = nextFace; light.classList.toggle('is-face', !!state.face); light.replaceChildren(...(state.face ? [el('span', { class: 'ct-face' }, [state.face(36, mood)])] : [])); }
    for (const [node, muted, on, off, words_] of [[mic, snap.micMuted, CALL_ICONS.mic, CALL_ICONS.micOff, 'yourself'], [voice, snap.voiceMuted, CALL_ICONS.voice, CALL_ICONS.voiceOff, 'the voice']]) {
      if (node.getAttribute('aria-pressed') === String(!!muted)) continue;
      node.setAttribute('aria-pressed', String(!!muted)); node.innerHTML = muted ? off : on;
      node.title = `${muted ? 'Unmute' : 'Mute'} ${words_}`; node.setAttribute('aria-label', node.title);
    }
    captions.hidden = !state.captionsOffered; captions.setAttribute('aria-pressed', String(!!state.captions));
    // A card that comes while the person types or has a menu open does not take that away: the row says so, as with captions off.
    const inRow = !!ask && !done && (small || typing || !!menu);
    asking.hidden = !inRow; controls.hidden = inRow; askWords.textContent = `${name} is asking`;
    if (ask && announced !== ask.id) { announced = ask.id; said.textContent = `${name} is asking: ${ask.title}`; }
    else if (!ask) { announced = ''; said.textContent = done?.text || ''; }
    if (card?.busy && ask?.id !== card.id) return;   // answered: what the answer came to is drawn next, then the next card
    root.dataset.view = menu ? 'menu' : typing ? 'type' : done ? 'done' : ask ? 'ask' : 'words';
    if (menu) { if (wordsKey !== 'menu') { wordsKey = 'menu'; words.replaceChildren(...[...words.children].filter(node => node.classList.contains('chat-call-menu'))); } return; }
    if (typing) { if (wordsKey !== 'type') { wordsKey = 'type'; words.replaceChildren(field); } return; }
    if (done) {
      if (wordsKey === `done:${done.text}`) return;
      wordsKey = `done:${done.text}`;
      const tick = el('span', { class: `ct-tick${done.ok ? '' : ' is-no'}`, 'aria-hidden': 'true' }); tick.innerHTML = done.ok ? CALL_ICONS.tickTop : CALL_ICONS.close;
      words.replaceChildren(el('div', { class: 'ct-done' }, [tick, el('span', { text: done.text })])); return;
    }
    if (ask && !small) { paintCard(ask); return; }
    if (ask && card?.id === ask.id && card.mode === 'read') card.mode = 'card';   // made small again while it was open
    if (small || !state.captions) { if (wordsKey !== '') { wordsKey = ''; words.replaceChildren(); } return; }
    paintWords(state);
  }
  win.addEventListener('resize', paint);
  paint();

  return {
    paint, root,
    // The window's styles have loaded: what was measured without them is measured again.
    styled() { styled = true; paint(); },
    remove() {
      if (gone) return; gone = true;
      win.clearTimeout(done?.timer); win.clearTimeout(endTimer); menus.dispose();
      doc.removeEventListener('click', pressed, true); win.removeEventListener('resize', paint); root.remove();
    },
  };
}
