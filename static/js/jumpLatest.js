// "Jump to latest": the one scroll-down control of every chat (approved by David, 2026-12-17; the spec is
// "Designs\Scroll down\spec.md"). Chats (views/chat.js), the side chat (sideChat.js), a bot's conversation, a room and
// Kip's page (botsTranscript.js) and the Studio chat (forgeTranscript.js) all mount this one; its look is
// static/css/jump-latest.css and nothing else styles it.
//
//   const jump = mountJumpLatest({ scroller, host, before, bar, prepare, resolve, focusTarget, keyScope, ownsPage });
//   jump.setWorking(true);    // the model runs and nothing has arrived: faint dots
//   jump.setStreaming(true);  // a reply is arriving: gold dots
//   jump.addNew(ref);         // a reply finished; counted only while the reader is scrolled up ("2 new")
//   jump.clear();             // forget the count;  jump.reset(): the count, the dots, everything (another chat opened)
//   jump.refresh();           // read the scroll position again (content changed without a scroll event)
//   jump.dispose();
//
//   scroller    the element that scrolls.
//   host        a positioned ancestor of the scroller; the control, its fade and its live region go in it.
//   before      the node they go in front of (the prompt bar's container), so the control is the last stop before the
//               prompt bar in the Tab order. Default: appended to the host.
//   bar         () => the top element of what sits at the bottom of the chat (the prompt bar, which holds the call bar in
//               a call, or a pill or card stacked above it). The control sits 12 px above its top edge and is centred on
//               it (or on `column`). Without one: 12 px above the host's bottom, centred on the scroller.
//   column      () => the element to centre on, when not the bar.
//   prepare     ({ toEnd, ref }) => before a press scrolls: load the latest messages, turn "follow new text" on (toEnd)
//               or keep it off (a press that lands on the first new reply).
//   resolve     (ref) => the element of a counted reply (default: the ref itself, when it is an element).
//   focusTarget () => where focus goes after a keyboard jump (the prompt), or null to leave it (in a call).
//   keyScope    the part of the page where End and Ctrl+End (Cmd+Down on a Mac) belong to this chat (default: host).
//   ownsPage    () => true when keys pressed with nothing focused (on the page itself) belong to this chat.
//   topInset    () => px of header floating over the top of the scroller (a press lands below it).
//
// When it shows: scrolled up more than 160 px (or newer messages are not drawn yet: `behind`). It leaves at the
// bottom, and the count clears there, by any means. A press goes to the start of the first new reply, so nothing is
// skipped; with none, to the bottom (David's decision, 2026-12-17). Smooth, but straight there when the target is more
// than three screens away; instant under reduced motion. Positions are read in the task after a frame, as topBlur.js
// does, so a scroll never lays the chat out twice. No imports.

export const THRESHOLD = 160;
// From here on text lies behind the prompt bar: it fades out there, also before the arrow shows (David, 2026-12-24).
export const FADE_FROM = 40;
const FAR_SCREENS = 3;
const TAKE_OVER = ['wheel', 'touchstart', 'pointerdown', 'keydown'];   // the reader scrolling: a press's landing stops
const ARROW = '<svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M12 5v14M6 13l6 6 6-6"/></svg>';

// -- Pure: words -----------------------------------------------------------------------------------------------------
export const countText = n => (n > 99 ? '99+ new' : `${n} new`);
export const spokenCount = n => `${n > 99 ? 'More than 99' : n} new repl${n === 1 ? 'y' : 'ies'}`;
/**
 * What a finished turn leaves on the control (2.4.0 Chats item 6, host feature chat_peek): "Review needed · 1 issue" when a check
 * failed or a file wants a look, else "Done · View result" when the turn changed files. A count of new replies wins over both.
 */
export function noticeText(notice) {
  if (!notice) return '';
  if (notice.review > 0) return `Review needed · ${notice.review} issue${notice.review === 1 ? '' : 's'}`;
  return notice.done ? 'Done · View result' : '';
}
export function labelFor({ working = false, streaming = false, count = 0 } = {}) {
  const parts = ['Jump to latest'];
  if (count > 0) parts.push(spokenCount(count).replace(/^More/, 'more'));
  if (streaming) parts.push(count > 0 ? 'another is arriving' : 'a reply is arriving');
  else if (working && !count) parts.push('working');
  return parts.join(', ');
}
// The face's width: arrow only, a 36 px square; with dots or a count, 10 px left, 12 px right, 8 px between parts.
export function faceWidth({ dots = false, labelWidth = 0 } = {}) {
  if (!dots && !labelWidth) return 36;
  return 2 + 10 + 16 + (dots ? 8 + 18 : 0) + (labelWidth ? 8 + labelWidth : 0) + 12;
}

const mac = () => /Mac|iPhone|iPad/.test(globalThis.navigator?.platform || globalThis.navigator?.userAgent || '');
const reduced = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
const TEXT_INPUT = /^(text|search|url|email|tel|password|number|)$/i;
export function isTextField(node) {
  if (!node || node.nodeType !== 1) return false;
  if (node.isContentEditable) return true;
  if (node.tagName === 'TEXTAREA' || node.tagName === 'SELECT') return true;
  return node.tagName === 'INPUT' && TEXT_INPUT.test(node.getAttribute('type') || '');
}
// End alone, or the strong form: Ctrl+End, or Cmd+Down on a Mac.
export function jumpKey(event, isMac = mac()) {
  const bare = !event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey;
  if (event.key === 'End' && bare) return 'end';
  if (event.key === 'End' && event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey) return 'strong';
  if (isMac && event.key === 'ArrowDown' && event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey) return 'strong';
  return '';
}

export function mountJumpLatest({ scroller, host = scroller?.parentElement, before = null, bar = null, column = null, threshold = THRESHOLD,
  behind = () => false, prepare = () => {}, resolve = ref => ref, focusTarget = () => null, keyScope = host, ownsPage = () => false,
  topInset = () => 0 } = {}) {
  const make = (tag, className, attrs = {}) => {
    const node = document.createElement(tag);
    if (className) node.className = className;
    for (const [name, value] of Object.entries(attrs)) node.setAttribute(name, value);
    return node;
  };
  const fade = make('div', 'jump-latest-fade', { 'aria-hidden': 'true' });
  const button = make('button', 'jump-latest', { type: 'button', 'aria-label': 'Jump to latest', tabindex: '-1', 'aria-hidden': 'true', 'data-shown': 'false' });
  const face = make('span', 'jump-latest-face');
  const arrow = make('span', 'jump-latest-arrow');
  arrow.innerHTML = ARROW;
  const dots = make('span', 'jump-latest-dots', { 'aria-hidden': 'true' });
  dots.append(make('i'), make('i'), make('i'));
  const label = make('span', 'jump-latest-count', { 'aria-hidden': 'true' });
  face.append(arrow, dots, label);
  button.append(face);
  const live = make('span', 'jump-latest-live', { role: 'status', 'aria-live': 'polite', 'aria-atomic': 'true' });
  if (!scroller || !host) return { button, setWorking() {}, setStreaming() {}, addNew() {}, clear() {}, reset() {}, refresh() {}, jump() {}, isAway: () => false, dispose() {} };
  const at = before && before.parentNode === host ? before : null;
  host.insertBefore(fade, at); host.insertBefore(button, at); host.insertBefore(live, at);

  let notice = null, working = false, streaming = false, count = 0, firstRef = null, shown = false, faded = false, disposed = false;
  let frame = 0, timer = 0, sayTimer = 0, snapTimer = 0, drawn = '', placed = '', settleOnEnd = () => {}, stopListening = () => {};
  const distance = () => scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight;
  const isAway = () => scroller.clientHeight > 0 && (distance() > threshold || !!behind());

  function paint() {
    const hasDots = working || streaming, said = !working && !streaming && !count ? noticeText(notice) : '', text = count ? countText(count) : said;
    const key = `${hasDots}|${streaming}|${text}`;
    button.setAttribute('aria-label', said ? `Jump to latest, ${said.replace(' · ', ', ')}` : labelFor({ working, streaming, count }));
    button.dataset.notice = said ? (notice.review > 0 ? 'review' : 'done') : '';
    button.dataset.count = String(count);
    button.dataset.dots = streaming ? 'streaming' : working ? 'working' : '';
    if (key === drawn) return;
    drawn = key;
    button.classList.toggle('has-new', count > 0 || !!said);
    button.classList.toggle('has-dots', hasDots);
    button.classList.toggle('is-streaming', streaming);
    button.classList.toggle('has-extra', hasDots || count > 0 || !!said);
    label.textContent = text;
    // The label's own width is read only when the words change (a count or its first appearance), never on a scroll.
    const labelWidth = text ? Math.ceil(label.getBoundingClientRect().width) : 0;
    if (text && !labelWidth) drawn = '';                 // not laid out yet (a hidden page): measure again next time
    face.style.width = `${faceWidth({ dots: hasDots, labelWidth })}px`;
  }
  function place() {
    const hostBox = host.getBoundingClientRect();
    const bottomNode = bar?.();
    const barBox = bottomNode?.isConnected && bottomNode.getClientRects().length ? bottomNode.getBoundingClientRect() : null;
    const centreNode = column?.() || (barBox ? bottomNode : scroller);
    const centreBox = centreNode.getBoundingClientRect(), scrollBox = scroller.getBoundingClientRect();
    // Where the bar rests, not where it is this moment: a chat opened from Home slides its prompt bar down from the middle
    // (views/chat.js syncChatLayout). Nothing resizes when the slide ends, so a fade measured on the way stayed up there and
    // cut the chat off some 230 px above the bar.
    const slide = barBox && at?.contains(bottomNode) ? new DOMMatrixReadOnly(getComputedStyle(at).transform).m42 : 0;
    const bottom = Math.round(barBox ? hostBox.bottom - (barBox.top - slide) + 12 : 12);
    const x = Math.round(centreBox.left + centreBox.width / 2 - hostBox.left);
    const fadeLeft = Math.round(scrollBox.left - hostBox.left), fadeWidth = scroller.clientWidth;
    const key = `${bottom}|${x}|${fadeLeft}|${fadeWidth}`;
    if (key === placed) return;
    placed = key;
    for (const node of [button, fade]) {
      node.style.setProperty('--jl-bottom', `${bottom}px`);
      node.style.setProperty('--jl-x', `${x}px`);
    }
    fade.style.setProperty('--jl-fade-left', `${fadeLeft}px`);
    fade.style.setProperty('--jl-fade-width', `${fadeWidth}px`);
    // The fade is a mask on the messages (jump-latest.css .jl-fading), not paint: where it ends, from the scroller's bottom.
    const fadeEnd = Math.max(0, Math.round(scrollBox.bottom - (hostBox.bottom - (bottom - 12))));
    scroller.style.setProperty('--jl-fade-end', `${fadeEnd}px`);
  }
  function sync() {
    frame = 0; timer = 0;
    if (disposed || !host.isConnected) return;
    const away = isAway();
    if (!away && count) { count = 0; firstRef = null; }
    paint();
    const fades = away || (scroller.clientHeight > 0 && distance() > FADE_FROM);
    if (fades) place();
    if (fades !== faded) { faded = fades; scroller.classList.toggle('jl-fading', fades); }
    if (away === shown) return;
    shown = away;
    button.classList.toggle('is-shown', away); fade.classList.toggle('is-shown', away);
    button.dataset.shown = String(away);
    // Out of the Tab order and not read while hidden (visibility does the rest, once the fade is over).
    button.tabIndex = away ? 0 : -1;
    if (away) button.removeAttribute('aria-hidden'); else button.setAttribute('aria-hidden', 'true');
  }
  const schedule = () => { if (!frame && !timer && !disposed) frame = requestAnimationFrame(() => { frame = 0; timer = setTimeout(sync, 0); }); };
  const announce = text => {
    clearTimeout(sayTimer); live.textContent = '';
    sayTimer = setTimeout(() => { if (!disposed) live.textContent = text; }, 30);
  };

  function jump({ keyboard = false } = {}) {
    if (disposed) return;
    const useFirst = count > 0 && firstRef != null, ref = firstRef;
    prepare({ toEnd: !useFirst, ref });
    let node = useFirst ? resolve(ref) : null;
    if (node && (!node.isConnected || !scroller.contains(node))) node = null;
    if (useFirst && !node) prepare({ toEnd: true, ref: null });
    count = 0; firstRef = null; paint();
    const aim = () => node
      ? Math.max(0, Math.min(scroller.scrollHeight - scroller.clientHeight,
        Math.round(scroller.scrollTop + node.getBoundingClientRect().top - scroller.getBoundingClientRect().top - (Number(topInset()) || 0) - 16)))
      : scroller.scrollHeight - scroller.clientHeight;
    const top = aim();
    const far = Math.abs(top - scroller.scrollTop) > FAR_SCREENS * scroller.clientHeight;
    const smooth = !reduced() && !far;
    scroller.scrollTo({ top, behavior: smooth ? 'smooth' : 'instant' });
    // Heights can change on the way: older messages of a long chat are laid out only as they come near (the "Chat
    // speed" rule in chat.css), and text can arrive during the glide. Once the scroll stops, land on the real place:
    // the start of the first new reply, or the real end. A few rounds, as each correction can lay out more messages.
    clearTimeout(snapTimer); scroller.removeEventListener('scrollend', settleOnEnd);
    // The reader takes over the moment they scroll, or once the list is far from where this put it (a scroll bar).
    let rounds = 0, lastSet = top;                       // where this aimed; a reader half a screen from it has moved
    const stop = () => { clearTimeout(snapTimer); scroller.removeEventListener('scrollend', settleOnEnd); stopListening(); };
    const userMoved = () => Math.abs(scroller.scrollTop - lastSet) > scroller.clientHeight / 2;
    const settle = () => {
      clearTimeout(snapTimer); scroller.removeEventListener('scrollend', settleOnEnd);
      if (disposed || userMoved()) { stop(); schedule(); return; }
      if (node ? node.isConnected : distance() < scroller.clientHeight) {
        const want = aim();
        if (Math.abs(want - scroller.scrollTop) > 2) scroller.scrollTo({ top: want, behavior: 'instant' });
        lastSet = scroller.scrollTop;
        if (++rounds < 4) snapTimer = setTimeout(() => requestAnimationFrame(() => { if (!userMoved() && Math.abs(aim() - scroller.scrollTop) > 2) settle(); else { stop(); schedule(); } }), 0);
        else stop();
      } else stop();
      schedule();
    };
    stopListening();
    for (const type of TAKE_OVER) scroller.addEventListener(type, stop, { passive: true, once: true });
    stopListening = () => { for (const type of TAKE_OVER) scroller.removeEventListener(type, stop); stopListening = () => {}; };
    settleOnEnd = settle;
    if (smooth) { scroller.addEventListener('scrollend', settleOnEnd, { once: true }); snapTimer = setTimeout(settle, 900); }
    else requestAnimationFrame(() => { snapTimer = setTimeout(settle, 0); });
    if (keyboard) {
      const target = focusTarget();
      if (target && target.isConnected) target.focus({ preventScroll: true });
    }
    schedule();
  }

  button.addEventListener('click', event => jump({ keyboard: event.detail === 0 }));
  const onKey = event => {
    if (event.defaultPrevented || event.isComposing || disposed) return;
    const kind = jumpKey(event);
    if (!kind || !host.isConnected || !scroller.getClientRects().length) return;
    const target = event.target;
    const inside = target instanceof Node && keyScope.contains(target);
    const onPage = !target || target === document.body || target === document.documentElement;
    if (!inside && !(onPage && ownsPage())) return;
    const field = isTextField(target);
    if (kind === 'end' && field) return;                 // End in a text field moves the caret, as ever
    if (!field) event.preventDefault();                  // Ctrl+End in the prompt still moves its caret too
    jump({ keyboard: true });
  };
  document.addEventListener('keydown', onKey);
  scroller.addEventListener('scroll', schedule, { passive: true });
  const observer = new ResizeObserver(() => { placed = ''; schedule(); });
  observer.observe(host);
  observer.observe(scroller);                           // the messages resize when the prompt bar moves (a new chat's bar drops to the bottom): the fade is measured again
  const firstBar = bar?.();
  if (firstBar) observer.observe(firstBar);
  if (at) observer.observe(at);                         // what sits at the bottom can grow (a pill or a card above the prompt bar)
  paint();
  schedule();

  return {
    button,
    setWorking(on) { if (working === !!on) return; working = !!on; if (working) { streaming = false; notice = null; } paint(); },
    setStreaming(on) { if (streaming === !!on) return; streaming = !!on; if (streaming) working = false; paint(); },
    addNew(ref = null) {
      if (disposed || !isAway()) return false;
      count += 1;
      if (firstRef == null) firstRef = ref;
      paint(); schedule();
      announce(spokenCount(count));
      return true;
    },
    clear() { count = 0; firstRef = null; notice = null; paint(); },
    // A finished turn's outcome ({ review, done } or null); gone once the person jumps, or a new turn starts.
    setNotice(next) { notice = next && (next.review > 0 || next.done) ? { review: next.review | 0, done: !!next.done } : null; paint(); schedule(); },
    reset() { count = 0; firstRef = null; working = false; streaming = false; paint(); schedule(); },
    refresh: schedule,
    jump,
    isAway,
    dispose() {
      if (disposed) return;
      disposed = true;
      cancelAnimationFrame(frame); clearTimeout(timer); clearTimeout(sayTimer); clearTimeout(snapTimer);
      scroller.removeEventListener('scrollend', settleOnEnd);
      stopListening();
      document.removeEventListener('keydown', onKey);
      scroller.removeEventListener('scroll', schedule);
      observer.disconnect();
      fade.remove(); button.remove(); live.remove(); scroller.classList.remove('jl-fading'); scroller.style.removeProperty('--jl-fade-end');
    },
  };
}
