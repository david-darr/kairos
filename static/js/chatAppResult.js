// What a connected app made, in the reply that asked for it (host feature chat_app_results; Designs/Chats/Connected apps;
// the record is specs/connector-results.md). Kairos draws all of it from the record of the call, so every kind of model gives
// the same: the app line (mark, name, account, and on the right its state or what it cost), what the person has to know or
// decide, then the pictures, video, sound and files, then what can be done with them. The rules and words are
// chatAppResultModel.js; looks: ../css/chat-app-results.css.
//
// The app's words are set as text, never as markup. Files are the chat's own (/chat-files/...), never the app's address. A
// button never sends a job: "Try again", "Make another" and "Make the rest" are the person's own message to the chat
// (`kairos:app-result-act`), so the model, the price question and the one permission gate come after it as for any message.
// On a call that got no answer there is only Check, which asks the app and sends nothing again.
import { api, el, openOptionMenu, toast } from './api.js';
import { appMark } from './connectorMarks.js';
import { contentURL, itemData } from './mediaItems.js';
import { playerTime } from './mediaReplyModel.js';
import * as M from './chatAppResultModel.js';
import { mountAppScreen, noteChip } from './chatAppScreen.js';
import { hasScreen } from './chatAppScreenModel.js';
import { pagesRunHere } from './appFrame.js';
import { onceNear, whileNear } from './chatAppNear.js';

const svg = (path, size = 16) => `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${path}</svg>`;
const ICONS = {
  ring: svg('<path d="M12 3a9 9 0 0 1 9 9"/>', 14),
  bad: svg('<path d="M12 8v5M12 16.2v.1"/><circle cx="12" cy="12" r="8.5"/>', 14),
  expand: svg('<path d="M14 4h6v6M20 4l-7 7M10 20H4v-6M4 20l7-7"/>', 15),
  save: svg('<path d="M12 4v11M7 10l5 5 5-5M5 19h14"/>'),
  open: svg('<path d="M9 5H5v14h14v-4M13 5h6v6M19 5l-9 9"/>'),
  file: svg('<path d="M6 3h8l4 4v14H6zM14 3v4h4"/>', 17),
  refused: svg('<path d="M12 8v5M12 16.2v.1"/><circle cx="12" cy="12" r="8.5"/>', 17),
  play: svg('<path d="M8 5.5l11 6.5-11 6.5z"/>', 17),
  pause: svg('<path d="M9 6v12M15 6v12"/>', 17),
};
const icon = (name, cls = '') => { const node = el('span', { class: `ar-icon ${cls}`.trim(), 'aria-hidden': 'true' }); node.innerHTML = ICONS[name]; return node; };
const button = (text, onclick, { gold = false, ...attrs } = {}) => el('button', { type: 'button', class: `ar-btn${gold ? ' is-gold' : ''}`, text, onclick, ...attrs });
const iconButton = (name, label, attrs = {}, tag = 'button') => {
  const node = el(tag, { ...(tag === 'button' ? { type: 'button' } : {}), class: 'ar-icon-btn', 'aria-label': label, title: label, ...attrs });
  node.innerHTML = ICONS[name];
  return node;
};
const ONE_PRESS_MS = 1000;
// Only what changed is touched: a video that plays and a picture that is loaded stay where they are.
function fill(parent, nodes) {
  nodes = nodes.filter(Boolean);
  nodes.forEach((node, i) => { if (parent.childNodes[i] !== node) parent.insertBefore(node, parent.childNodes[i] || null); });
  while (parent.childNodes.length > nodes.length) parent.lastChild.remove();
}

// Which parts are on (GET /api/app-results/features): read once, the first time a chat has a record. An older Kairos: off.
let found = null, features = null;
export function appResultFeatures() {
  found ||= api('/api/app-results/features', { toast: false }).then(now => (features = now || {}), error => { if (!/^404\b/.test(error?.message || '')) found = null; return (features = {}); });
  return found;
}
/** Calls fn({ pages }) with whether an app's own page is shown here: at once when that is known, else as soon as it is. */
export function withAppPages(fn) { const tell = () => fn({ pages: showsPages() }); if (features) tell(); else appResultFeatures().then(tell); }
const showsPages = () => features?.chat_app_results !== false && !!features?.chat_app_pages && (pagesRunHere() || 'pictures');
const ownScreen = record => hasScreen(record) && !!features?.chat_app_pages && (pagesRunHere() || !!record.view.still);
export const forgetAppResultFeatures = () => { found = null; features = null; };

const act = detail => document.dispatchEvent(new CustomEvent('kairos:app-result-act', { detail }));
export const openAppLink = url => import('./browserPane.js').then(m => m.openOutside(url)).catch(() => toast('That page could not be opened.', 'error'));
/** Settings > Connectors, at this app. */
export const openConnectors = record => import('./connectorOpen.js').then(m => m.openConnector(record?.connector || record?.app?.product || record?.app?.name || ''));

// -- a sound: play, its wave, the time ------------------------------------------------------------------------------------
const BARS = 60, MOST_WAVE = 6 * 1048576;     // a longer sound keeps the even bars: its wave would cost too much
const waves = new Map();     // address -> promise of the bars' heights
async function waveOf(src) {
  const Context = window.OfflineAudioContext;
  const response = Context && await fetch(src);
  if (!response?.ok || Number(response.headers.get('content-length')) > MOST_WAVE) { response?.body?.cancel().catch(() => {}); return null; }
  const sound = await new Context(1, 1, 22050).decodeAudioData(await response.arrayBuffer());
  const data = sound.getChannelData(0), step = Math.max(1, Math.floor(data.length / BARS));
  const peaks = Array.from({ length: BARS }, (_, i) => { let top = 0; for (let at = i * step; at < (i + 1) * step && at < data.length; at += 8) top = Math.max(top, Math.abs(data[at])); return top; });
  const top = Math.max(...peaks) || 1;
  return peaks.map(peak => peak / top);
}
function soundPlayer(item, onUse) {
  const audio = el('audio', { preload: 'none' });       // nothing is read before the reader comes to it
  const play = el('button', { type: 'button', class: 'ar-play', 'aria-label': `Play ${item.name}` });
  const bars = Array.from({ length: BARS }, () => el('span'));
  const wave = el('span', { class: 'ar-wave', role: 'slider', tabindex: '0', 'aria-label': 'Position', 'aria-valuemin': '0' }, bars);
  const time = el('span', { class: 'ar-time' });
  const paint = () => {
    const total = Number.isFinite(audio.duration) ? audio.duration : 0, at = audio.currentTime || 0, playing = !audio.paused && !audio.ended;
    const reached = total ? at / total * BARS : 0;
    bars.forEach((bar, i) => bar.classList.toggle('is-played', i < reached));
    time.textContent = playerTime(at, total);
    wave.setAttribute('aria-valuemax', String(Math.round(total))); wave.setAttribute('aria-valuenow', String(Math.round(at)));
    wave.setAttribute('aria-valuetext', time.textContent);
    if (play.dataset.playing !== String(playing)) { play.dataset.playing = String(playing); play.innerHTML = playing ? ICONS.pause : ICONS.play; play.setAttribute('aria-label', `${playing ? 'Pause' : 'Play'} ${item.name}`); }
  };
  const seek = to => { if (Number.isFinite(audio.duration)) { audio.currentTime = Math.min(audio.duration, Math.max(0, to)); paint(); } };
  play.addEventListener('click', () => { onUse(); if (audio.paused || audio.ended) audio.play().catch(() => toast('This sound could not be played.', 'error')); else audio.pause(); });
  wave.addEventListener('click', event => { const box = wave.getBoundingClientRect(); seek((event.clientX - box.left) / Math.max(1, box.width) * audio.duration); });
  wave.addEventListener('keydown', event => {
    const to = { ArrowRight: audio.currentTime + 5, ArrowLeft: audio.currentTime - 5, Home: 0, End: audio.duration }[event.key];
    if (to !== undefined) { event.preventDefault(); seek(to); }
  });
  for (const type of ['timeupdate', 'loadedmetadata', 'durationchange', 'play', 'pause', 'ended']) audio.addEventListener(type, paint);
  const node = el('div', { class: 'ar-sound', role: 'group', 'aria-label': `Sound: ${item.name}`, ...itemData(item) }, [play, wave, time, audio]);
  onceNear(node, () => {
    audio.preload = 'metadata'; audio.src = item.src;
    if (!waves.has(item.src)) waves.set(item.src, waveOf(item.src).catch(() => null));
    waves.get(item.src).then(heights => heights && bars.forEach((bar, i) => bar.style.setProperty('--h', heights[i].toFixed(2))));
  });
  paint();
  return node;
}

// -- one call -------------------------------------------------------------------------------------------------------------
function resultView({ sessionId, mode, surface, trouble = null }) {
  let record = null, said = null, chosen = null, put = false, clock = 0, lineKey = '', later = false;
  const kept = new Map();     // media key -> its node, for as long as the reply stands
  const line = el('div', { class: 'ar-line' });
  const news = el('span', { class: 'ar-said', role: 'status' });
  const what = el('div', { class: 'ar-what', hidden: true });
  const head = el('div', { class: 'ar-head' }, [line, what]);
  const seen = el('div', { class: 'ar-seen', hidden: true });
  const videos = el('div', { class: 'ar-stack', hidden: true });
  const track = el('span', { class: 'ar-bar', role: 'progressbar', 'aria-label': 'How far it is', 'aria-valuemin': '0', 'aria-valuemax': '100', hidden: true }, [el('span')]);
  const rows = el('div', { class: 'ar-stack', hidden: true });
  const foot = el('div', { class: 'ar-actions', hidden: true });
  const node = el('section', { class: 'ar' }, [news, head, seen, videos, track, rows, foot]);

  const item = one => ({ kind: one.kind, name: one.name || 'File', url: one.url, sessionId, src: contentURL(sessionId, one.url), size: one.size });
  const usable = () => M.readyMedia(record);
  const picked = () => usable().find(one => one.key === chosen) || usable().find(one => one.kind === 'image') || usable().find(one => one.kind !== 'file') || null;
  const tell = (id, text, extra = {}) => act({ sessionId, act: id, record, text, ...extra });
  let askedAt = 0;
  const askFor = id => {
    if (Date.now() - askedAt < ONE_PRESS_MS) return;      // a double press is one wish
    askedAt = Date.now();
    const one = id === 'another' ? picked() : null;
    tell('say', M.requestWords(id, record, one), { references: one?.id ? [{ kind: 'file', id: one.id, session_id: sessionId, label: M.referenceName(one) }] : [] });
  };
  const post = (way, body) => api(`/api/app-results/${encodeURIComponent(sessionId)}/${encodeURIComponent(record.id)}/${way}`, { method: 'POST', toast: false, ...(body ? { body: JSON.stringify(body) } : {}) });
  // A press that ends in another card: the new words are said, and the focus goes to them, never on to an answer.
  const press = async (event, way, body, sorry, words = () => M.announcement('', record)) => {
    const kept = what.contains(document.activeElement);      // asked first: a button that is switched off loses the focus
    const pressed = [...what.querySelectorAll('button'), event.currentTarget]; pressed.forEach(one => { one.disabled = true; });
    try {
      const { record: next } = await post(way, body);
      if (next?.id === record.id) { node.closest('.app-results')?.appResults?.replace(next); news.textContent = words(); }
      if (kept) what.querySelector('.ar-text')?.focus?.({ preventScroll: true });
      return next;
    } catch (error) { toast(String(error?.message || '').replace(/^\d{3}:\s*/, '') || sorry, 'error'); }
    finally { pressed.forEach(one => { one.disabled = false; }); }
  };
  const answer = went => event => press(event, 'answer', { went }, 'Your answer could not be kept.');
  // One that is said not to have gone through is looked for once more: when the app shows it now, it comes in and is not asked for again.
  const again = async event => {
    const lost = one => one && M.lineState(one).kind === 'not-made';
    if (!lost(record) || lost(await press(event, 'check', null, 'The app could not be asked.'))) askFor('again');
  };
  const does = {
    look: () => openAppLink(record.asked.url), went: answer(true), not: answer(false), undo: answer(null),
    later: () => { later = true; paint(record); line.querySelector('.ar-app')?.focus?.(); },
    outside: () => openAppLink(M.appLink(record)), reopen: () => trouble.again(),
    connect: () => openConnectors(record), again, rest: () => askFor('rest'),
    change: () => tell('draft', '', { from: node }),
    check: event => press(event, 'check', null, 'The app could not be asked.', () => M.announcement('', record) || `${M.appName(record)} is still at it.`),
  };

  const ticking = () => {
    const at = line.querySelector('.ar-clock');
    if (at) at.textContent = ` · ${M.elapsedWords(Date.now() / 1000 - (record.at || Date.now() / 1000))}`;
  };
  function paintLine(state) {
    const key = JSON.stringify([record.app, state, mode.live, surface.off]);
    if (key !== lineKey) {
      lineKey = key;
      const right = el('span', { class: 'ar-state', 'data-tone': state.tone }, [
        state.ring ? icon('ring', 'is-ring') : ['failed', 'not-made'].includes(state.kind) ? icon('bad') : null,
        state.words ? el('span', { class: state.kind === 'done' ? 'ar-cost' : '', text: state.words }) : null,
        // Over, and the app still at it: how it stands is only known when it is asked.
        state.ticking && (mode.live || !state.ask) ? el('span', { class: 'ar-clock', 'aria-hidden': 'true' }) : null,
        state.ask && !mode.live && !surface.off ? button('Check', does.check, { class: 'ar-btn ar-stop', 'aria-label': `Check with ${M.appName(record)}` }) : null,
        state.stop && mode.live && surface.stop !== false ? button('Stop', () => tell('stop'), { class: 'ar-btn ar-stop', 'aria-label': `Stop ${M.appName(record)}` }) : null].filter(Boolean));
      line.replaceChildren(appMark(record.app, 22), el('span', { class: 'ar-app', text: M.appName(record) }),
        record.app?.account ? el('span', { class: 'ar-account', text: record.app.account }) : '', el('span', { class: 'ar-gap' }), right);
    }
    ticking();
    clearInterval(clock); clock = 0;
    if (state.ticking && mode.live) clock = setInterval(() => { if (put && !node.isConnected) { clearInterval(clock); return; } if (!document.hidden) ticking(); }, 1000);
  }

  function choose(key) { chosen = key; paintSeen(); paintFoot(); }
  const place = (one, counting) => { const node = el('span', { class: 'ar-empty', 'aria-hidden': 'true' }); if (counting) node.append(icon('ring', 'is-ring')); return node; };
  function thumb(one, i, counting) {
    const id = `t ${one.key} ${one.empty ? counting : one.url}`;
    if (!kept.has(id)) {
      kept.set(id, one.empty ? el('span', { class: 'ar-thumb' }, [place(one, counting)])
        : el('button', { type: 'button', class: 'ar-thumb', onclick: () => choose(one.key), ...itemData(item(one)) }, [el('img', { src: item(one).src, alt: '', loading: 'lazy', decoding: 'async', draggable: 'false' })]));
    }
    const made = kept.get(id);
    if (!one.empty) { made.setAttribute('aria-pressed', String(one.key === picked()?.key)); made.setAttribute('aria-label', `Picture ${i + 1}: ${one.name || ''}`.trim()); }
    return made;
  }
  function large(one, counting, many) {
    const id = `l ${one.key} ${one.empty ? counting : one.url} ${many}`;
    if (!kept.has(id)) {
      if (one.empty) kept.set(id, el('span', { class: 'ar-large' }, [place(one, counting)]));
      else {
        const view = item(one), picture = el('img', { src: view.src, alt: one.name || 'Picture', loading: 'lazy', decoding: 'async', draggable: 'false' });
        const frame = el('div', { class: 'ar-large', ...(many ? {} : itemData(view)) }, [picture]);
        const show = event => import('./mediaInline.js').then(m => m.openGallery(many ? [...seen.querySelectorAll('.ar-thumb')].find(t => t.dataset.viewerUrl === one.url) || frame : frame, event));
        const expand = iconButton('expand', 'Open larger', { class: 'ar-icon-btn ar-expand', onclick: show });
        picture.addEventListener('click', show);
        // The app gave no size: the picture's own, once it is here.
        picture.addEventListener('load', () => { if (!M.shapeOf(one, record) && picture.naturalWidth) { one.width = picture.naturalWidth; one.height = picture.naturalHeight; frame._shape = one.width / one.height; paintSeen(); } });
        frame.append(expand);
        kept.set(id, frame);
      }
    }
    return kept.get(id);
  }
  function paintSeen() {
    const { seen: all } = M.layout(record), counting = !!M.counted(record);
    const pictures = all.filter(one => one.kind !== 'video'), films = all.filter(one => one.kind === 'video');
    const now = pictures.find(one => !one.empty && one.key === picked()?.key) || pictures.find(one => !one.empty) || pictures[0];
    const many = pictures.length > 1, shape = now ? M.shapeOf(now, record) || large(now, counting, many)._shape || 0 : 0;
    const box = M.sizes(shape, pictures.length);
    seen.hidden = !pictures.length;
    if (now) {
      const big = large(now, counting, many);
      const strip = many ? (kept.get('strip') || kept.set('strip', el('div', { class: 'ar-thumbs', role: 'group' })).get('strip')) : null;
      if (strip) { strip.setAttribute('aria-label', M.things(pictures.length, 'image')); fill(strip, pictures.map((one, i) => thumb(one, i, counting))); }
      fill(seen, [big, strip]);
      seen.style.setProperty('--ar-shape', String(shape || 4 / 3)); seen.style.setProperty('--ar-large', `${box.large}px`);
    }
    videos.hidden = !films.length;
    fill(videos, films.map(one => {
      const id = `v ${one.key} ${one.empty ? counting : one.url}`;
      if (!kept.has(id)) {
        // The player of the replies (mediaReply.js); its place has the video's shape while that is read.
        const made = one.empty ? el('span', { class: 'ar-large is-video' }, [place(one, counting)]) : el('div', { class: 'ar-video' });
        if (!one.empty) {
          onceNear(made, () => import('./mediaReply.js').then(m => made.replaceChildren(m.replyMediaNode(item(one), ''))).catch(() => {}));
          made.addEventListener('play', () => { chosen = one.key; paintFoot(); }, true);
        }
        kept.set(id, made);
      }
      const made = kept.get(id), ratio = M.shapeOf(one, record);
      if (ratio) made.style.setProperty(one.empty ? '--ar-shape' : '--mr-video-ratio', String(ratio));
      return made;
    }));
    // The line, the bar and the buttons are as wide as what they belong to.
    node.style.setProperty('--ar-width', pictures.length && !films.length ? `${box.block}px` : `${M.WIDE}px`);
  }
  function paintRows() {
    const { sounds, rows: files } = M.layout(record), link = M.appLink(record);
    fill(rows, [...sounds.map(one => { const id = `s ${one.url}`; if (!kept.has(id)) kept.set(id, soundPlayer(item(one), () => { chosen = one.key; })); return kept.get(id); }),
      ...files.map(one => {
        const id = `r ${one.key} ${one.state} ${one.reason || ''} ${one.url || ''} ${link}`;
        if (kept.has(id)) return kept.get(id);
        const words = M.rowWords(one), ready = one.state === 'ready';
        const text = [el('span', { class: 'ar-row-name', text: words.name, title: words.name }), el('span', { class: 'ar-row-facts', text: words.facts })];
        const main = ready ? el('button', { type: 'button', class: 'ar-row-text', 'aria-label': `Open ${words.name}, ${words.facts}` }, text) : el('span', { class: 'ar-row-text' }, text);
        const row = el('div', { class: 'ar-row', ...(ready ? itemData(item(one)) : {}) }, [icon(words.bad ? 'refused' : words.arriving ? 'ring' : 'file', words.bad ? 'is-bad' : words.arriving ? 'is-ring' : ''), main,
          ready ? iconButton('save', `Save ${words.name}`, { href: contentURL(sessionId, one.url, true), download: words.name }, 'a')
            : words.bad && link ? button(`Open in ${M.appName(record)}`, () => openAppLink(link), { title: link }) : null].filter(Boolean));
        if (ready) main.addEventListener('click', event => import('./mediaInline.js').then(m => m.openGallery(row, event)));
        kept.set(id, row);
        return row;
      })]);
    rows.hidden = !rows.childNodes.length;
  }
  function paintFoot() {
    const one = record.state === 'running' ? null : picked(), link = M.appLink(record), sayable = surface.say !== false && record.state === 'done';
    foot.hidden = !one;
    const key = one && [one.url, link, sayable].join(' ');
    if (!one || foot.dataset.key === key) return;
    foot.dataset.key = key;
    const studio = button('Use in Studio', () => import('./chatAppStudio.js').then(m => m.useInStudio(studio, { sessionId, item: item(one) })), { 'aria-haspopup': 'listbox' });
    foot.replaceChildren(...[studio, sayable ? button('Make another', () => askFor('another')) : null, el('span', { class: 'ar-gap' }),
      iconButton('save', 'Save', { href: contentURL(sessionId, one.url, true), download: one.name || '' }, 'a'),
      link ? iconButton('open', `Open in ${M.appName(record)}`, { title: `Open in ${M.appName(record)}: ${link}`, onclick: () => openAppLink(link) }) : null].filter(Boolean));
  }

  function paint(next) {
    record = next;
    const state = trouble ? M.screenLine(trouble.why) : M.lineState(record), bar = M.counted(record);
    const card = trouble ? M.screenCard(record, trouble.why) : later ? null : M.stateCard(record);
    node.dataset.state = state.kind; node.dataset.record = record.id;
    node.setAttribute('role', 'group'); node.setAttribute('aria-label', M.lineLabel(record));
    paintLine(state);
    head.classList.toggle('is-card', !!card);
    what.hidden = !card;
    const cardKey = JSON.stringify([card, surface.off]);
    if (card && what.dataset.key !== cardKey) {
      what.dataset.key = cardKey;
      const buttons = list => (list || []).filter(one => !surface.off && (surface.say !== false || !['change', 'again', 'rest'].includes(one.id)))
        .map(one => button(one.label, does[one.id], { gold: one.gold, 'data-act': one.id, ...(one.quiet ? { class: 'ar-btn is-quiet' } : {}) }));
      const facts = card.facts ? [el('span', { class: 'ar-asked', text: card.facts })] : [], pair = buttons(card.pair);
      what.classList.toggle('is-asking', !!card.asks);
      what.replaceChildren(el('span', { class: 'ar-text', tabindex: '-1', text: card.text }), ...(card.asks ? facts : []), ...buttons(card.actions),
        ...(pair.length ? [el('span', { class: 'ar-pair', role: 'group', 'aria-label': 'Did it go through?' }, pair)] : []), ...(card.asks ? [] : facts));
    }
    paintSeen(); paintRows(); paintFoot();
    track.hidden = !bar;
    if (bar) { track.setAttribute('aria-valuenow', String(Math.round(bar.part * 100))); track.firstChild.style.transform = `translateX(${(bar.part - 1) * 100}%)`; }
    if (mode.live) { const words = M.announcement(said, record); if (words) news.textContent = words; }
    said = state.kind;
    if (node.isConnected) put = true;
  }
  return { node, paint, stop: () => { clearInterval(clock); } };
}

// One call: the app's own screen when it has one (chatAppScreen.js), else, and when that does not open, Kairos's own cards.
// Never both for the same result.
function callView(options) {
  const node = el('div', { class: 'ar-call' }), told = el('div', { class: 'as-notes' });
  let record = null, cards = null, screen = null, failed = false, why = '';
  const said = [], chips = new Map();             // what the app told the chat while this stands here
  const chipFor = text => { if (!chips.has(text)) chips.set(text, noteChip(record, text)); return chips.get(text); };
  const drop = () => { cards?.stop(); cards = null; };
  const notes = () => {
    const all = (record.notes || []).filter(note => note.by === 'app').map(note => note.text);
    fill(told, [...all, ...said.filter(text => !all.includes(text))].slice(-5).map(chipFor));
  };
  function paint(next) {
    record = next;
    const own = ownScreen(record) && !options.surface.off;
    if (own && !failed) {
      drop();
      screen ||= mountAppScreen({ ...options, live: options.mode.live, onNote: text => {
        said.push(text); notes();
        api(`/api/app-results/${encodeURIComponent(options.sessionId)}/${encodeURIComponent(record.id)}/note`, { method: 'POST', toast: false, body: JSON.stringify({ text, by: 'app' }) }).catch(() => {});
      }, onFail: reason => { failed = true; why = reason || ''; drop(); paint(record); } });
      screen.update(record);
      fill(node, [screen.node, told]);
    } else if (hasScreen(record) && !features) { fill(node, []); return; }      // not known yet whether screens are on
    else {
      cards ||= resultView({ ...options, trouble: own ? { why, again: () => { failed = false; drop(); paint(record); screen.again(); } } : null });
      cards.paint(record);
      fill(node, [cards.node, told]);
    }
    notes();
  }
  return { node, paint, stop() { drop(); screen?.dispose(); } };
}

/**
 * Every result of one reply, in the order of its calls. `update(list)` on each repaint; the views stay across them.
 * `live`: the reply still runs here (news is said aloud, Stop is offered). `surface`: { say: false, stop: false } where the
 * page takes no message (a room). An empty list draws nothing and asks nothing. While the feature is off, what was saved
 * before stays readable (the line, the words, the files with Save), without the buttons that need it.
 */
export function mountAppResults({ sessionId, live = false, surface = {} }) {
  const node = el('div', { class: 'app-results', hidden: true });
  const views = new Map(), mode = { live };
  let list = [];
  const here = { ...surface };
  const draw = () => {
    here.off = features?.chat_app_results === false;
    if (here.off) here.say = false;
    const shown = M.joined(list).filter(record => M.showsResult(record, { pages: showsPages() }));
    const nodes = shown.map(record => {
      if (!views.has(record.id)) views.set(record.id, callView({ sessionId, mode, surface: here }));
      const view = views.get(record.id);
      const said = JSON.stringify([record, here.off]);
      if (view.said !== said) { view.said = said; view.paint(record); }
      return view.node;
    });
    for (const [id, view] of views) if (!shown.some(record => record.id === id)) { view.stop(); views.delete(id); }
    fill(node, nodes);
    node.hidden = !nodes.length;
  };
  const handle = {
    node, sessionId,
    // One record changed after the reply was saved.
    replace(next) { if (list.some(record => record.id === next?.id)) { list = M.withRecord(list, next); draw(); } },
    update(next) {
      list = next || [];
      if (list.length && !features) appResultFeatures().then(() => { if (features.chat_app_results === false) return draw(); for (const view of views.values()) view.said = ''; draw(); });
      draw();
    },
    /** The reply is over and saved; its results stay where they are. */
    settle() { if (mode.live) { mode.live = false; for (const view of views.values()) view.said = ''; } },
    has: () => views.size > 0,
    dispose() { for (const view of views.values()) view.stop(); },
  };
  node.appResults = handle;
  whileNear(node, near => node.classList.toggle('is-away', !near));      // what turns or shimmers rests while nobody sees it
  return handle;
}

// A file that landed after the reply was saved (a long video): the reply on the screen shows it where it stands.
if (typeof document !== 'undefined') document.addEventListener('kairos:app-result-saved', event => {
  for (const node of document.querySelectorAll('.app-results')) if (node.appResults?.sessionId === event.detail?.sessionId) node.appResults.replace(event.detail.value);
});
