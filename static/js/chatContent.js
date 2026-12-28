import { api, el, toast, openOptionMenu, closeOptionMenu } from './api.js';
import { marked, DOMPurify, hljs } from './vendor/chat-vendor.js';
import { installDesignAutoOpen } from './designAutoOpen.js';
import { mountChatPane } from './chatPaneLayout.js';
import { collectArtifactUrls } from './artifactUrlIndex.js';
import { desktopPanes } from './chatPaneStack.js';
import { motionMs } from './motionTokens.js';
import { createMakesControls, makesPickerRow, fullscreenPane, fadeIn, createMakesPhoneBar, openMakesSheet, makesPhoneOn } from './makesPane.js';
import { mountSharedDesignCanvas } from './sharedDesignCanvas.js';
import { mountDesignModelPicker } from './designModelPicker.js';
import { renderArtifact, loadingSkeleton, renderSource } from './artifactViewer.js';
import { mountArtifactReview } from './artifactReview.js';
import { mountForeignReview } from './artifactForeignReview.js';
import { reviewsChanged, reviewComposer } from './artifactReview.js';
import { mountMake, MAKE_URL, MAKE_BADGES } from './makesViewer.js';
import { deliverablesOn, makeCard, designCard, videoCard } from './chatDeliverableCard.js';
import { installMakesDrafts } from './makesDraft.js';
import { mobileOn } from './mobileShared.js';
import { inlineMedia, fileCard, arrangeMedia, addSourceCards } from './mediaInline.js';
import { mediaKind, isInlineMedia, contentURL } from './mediaItems.js';
import { mountMermaid, openFenceAtEnd } from './chatMermaid.js';
import { mountMath, readingLive } from './chatMath.js';
import { mayHoldMath } from './chatMathModel.js';
import { mountNotes, mayHoldNote } from './chatNotes.js';
import { mediaFeatures, loadMediaFeatures } from './chatMediaFeatures.js';
import { sideCardOn, mountSideCard, kindOver } from './makesSideCard.js';
import { onlyOwnChip } from './makesSideCardModel.js';
import { mountPartPick } from './makesPartPick.js';
import { deliverableKind, revisionName } from './chatDeliverableModel.js';
import { readPane, writePane } from './makesPaneStore.js';
import { evictions, thumbFor } from './makesEvictModel.js';
import { evictOn } from './makesSideCard.js';
import { replyMediaNode, arrangeReply, linkIsInline, copiesAfter } from './mediaReply.js';

const GENERATED = /^\/generated-(?:images|files)\/[^/?#]+$/;
const ARTIFACT_URL = /^(?:\/generated-(?:images|files)\/[^/?#]+|\/chat-files\/[a-f0-9]{24}|\/designs\/[a-f0-9]{12}|\/makes\/[a-f0-9]{12})$/;
// A design opens as a Design tab in this pane (designCanvas.js).
const DESIGN_URL = /^\/designs\/([a-f0-9]{12})$/;
const VIDEO_URL = /^\/videos\/([a-f0-9]{12})$/;
const TAGS = ['p', 'br', 'strong', 'em', 'del', 's', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'ul', 'ol', 'li', 'blockquote', 'pre', 'code', 'a', 'img', 'table', 'thead', 'tbody', 'tr', 'th', 'td', 'hr', 'input'];

export async function copyText(text) {
  try { await navigator.clipboard.writeText(text); toast('Copied to clipboard', 'success'); }
  catch { toast('Clipboard unavailable. Select the text to copy it.', 'error'); }
}

// Live replies (David, 2026-10-07): a file card, code block or table that
// appears while a reply streams forms in halftone dots (chat.css
// .is-forming). Every paint re-renders the whole body, so each block's start
// time is kept on the body and its animation resumes where it was. Blocks
// in a reply that was already there (history) never animate.
const FORM_MS = 900;
function formBlocks(body, fragment, live, counts = {}) {
  const started = body._forming ??= new Map();
  const now = performance.now();
  for (const node of fragment.querySelectorAll('.artifact-card, .chat-code-block, .chat-table-wrap')) {
    const kind = node.classList[0];
    const key = kind + ' ' + (counts[kind] = (counts[kind] || 0) + 1);
    if (!started.has(key)) started.set(key, live ? now : -Infinity);
    const elapsed = now - started.get(key);
    if (elapsed < FORM_MS) { node.classList.add('is-forming'); node.style.animationDelay = `${-Math.round(elapsed)}ms`; }
  }
}

// Sanitize into a detached fragment BEFORE insertion. No remote image loads,
// raw HTML styles, event handlers, frames, IDs, or application-local links.
// `live`: the reply is streaming in now (see formBlocks).
export function highlightCode(code, raw, language = 'text') {
  code.textContent = raw;
  code.classList.add('hljs');
  if (raw.length < 100000 && hljs.getLanguage(language)) code.innerHTML = hljs.highlight(raw, { language, ignoreIllegals: true }).value;
}

// A goal control block (<kairos-goal>{...}</kairos-goal>, core/goal_block.py) is never shown. The server keeps it
// out of new replies; this covers a reply saved before that, where the sanitizer would drop the tags and show the
// JSON between them (David, 2026-11-11).
const GOAL_BLOCK = /<kairos-goal>[\s\S]*?<\/kairos-goal>|<kairos-goal>[\s\S]*$/g;
export function withoutGoalBlocks(text) {
  if (typeof text !== 'string' || !text.includes('<kairos-goal>')) return text;
  return text.replace(GOAL_BLOCK, '').trimEnd();
}

// `remoteImage(url, alt)`: a caller that wants remote images offered rather
// than dropped (the Vault reader's click-to-load) returns the node to show.
// `finish(body)`: that reader's own last step (its callouts and links), after every painting; the chat's note boxes stay out.
// One card for each thing Kairos makes (2.4.0 Chats item 5A, host feature chat_deliverable_cards): once the server
// says the cards are on, a make's, a design's or a video's plain card gives its place to the preview card.
function asDeliverable(card, build) {
  deliverablesOn().then(on => { if (on && card.parentNode) card.replaceWith(build()); });
}

export function renderMessageBody(body, text, sessionId, rich = true, { live = false, remoteImage = null, finish = null } = {}) {
  text = withoutGoalBlocks(text);
  body._rawText = text;
  body._sessionId = sessionId;
  body._remoteImage = remoteImage;
  body._finish = finish;
  if (!live) { body._mathOpen = null; loadMediaFeatures(); }   // read once; after a failed read, asked again with the next text drawn
  body.classList.toggle('chat-prose', rich);
  if (!live) body.classList.remove('has-blocks');
  if (!rich) { body._live = null; body.textContent = text; return; }
  if (live && !remoteImage && renderLiveIncrementally(body, text, sessionId)) return;
  body._live = null;
  body.replaceChildren(buildFragment(body, text, sessionId, live, remoteImage, {}));
  finish?.(body);
}

// Replies laid out like a document (host feature chat_reply_media): the first read of the features, and a reply whose
// media changed (the feature came on, or the viewer's tools made a copy) is painted again from its own text.
loadMediaFeatures();
document.addEventListener('kairos:reply-media-changed', event => {
  const only = event.detail?.sessionId;
  const { maths, notes } = mediaFeatures();
  for (const body of document.querySelectorAll('.chat-prose')) {
    if ((only && body._sessionId !== only) || body._live || typeof body._rawText !== 'string') continue;
    const media = body._sessionId && body.matches('.msg.assistant .msg-body') && NEEDS_WHOLE.test(body._rawText);
    if (!media && (only || !((maths && mayHoldMath(body._rawText)) || (notes && mayHoldNote(body._rawText))))) continue;
    const cursor = body.querySelector(':scope > .msg-cursor');
    body.replaceChildren(buildFragment(body, body._rawText, body._sessionId, false, body._remoteImage, {}));
    body._finish?.(body);
    if (cursor) body.append(cursor);
  }
});

// A reply that is still streaming used to be parsed, sanitized, highlighted and laid out again from its first word on every
// repaint, so each repaint cost more than the last. Here the blocks that are finished (every top-level block that another block
// follows) are drawn once and left in the page; only the last block is drawn again on each repaint. The finished reply is
// always drawn whole by the call that follows it (live off), exactly as before, so a block that changes meaning later is fixed
// there. Replies with media or design links, or link reference definitions (a later line can change an earlier link), keep
// the whole redraw.
const NEEDS_WHOLE = /\/(?:generated-(?:images|files)|videos|designs|makes)\/|^ {0,3}\[[^\]\n]+\]:\s*\S/m;
function renderLiveIncrementally(body, text, sessionId) {
  if (NEEDS_WHOLE.test(text) || body._media?.size) return false;
  let state = body._live;
  const intact = state && (!state.nodes.length || (state.nodes[0].parentNode === body && state.nodes.at(-1).parentNode === body))
    && (!state.tail.length || state.tail[0].parentNode === body) && text.startsWith(state.raw);
  if (!intact) { body.replaceChildren(); state = body._live = { raw: '', nodes: [], tail: [], counts: {} }; }
  const rest = text.slice(state.raw.length);
  let tokens;
  try { tokens = readingLive(rest, () => marked.lexer(rest, { gfm: true, breaks: false })); } catch { body._live = null; return false; }
  const last = tokens.findLastIndex(token => token.type !== 'space');
  let committed = tokens.slice(0, Math.max(0, last)).map(token => token.raw).join('');
  // A tail that starts indented may still join the block before it (a list item's second paragraph): leave it all to the tail.
  if (committed && /^\n*[ \t]/.test(rest.slice(committed.length))) committed = '';
  for (const node of state.tail) node.remove();
  state.tail = [];
  if (committed) {
    const nodes = [...buildFragment(body, committed, sessionId, true, null, state.counts, true).childNodes];
    body.append(...nodes);
    state.nodes.push(...nodes); state.raw += committed;
  }
  const tail = rest.slice(committed.length);
  if (tail) {
    const nodes = [...buildFragment(body, tail, sessionId, true, null, { ...state.counts }).childNodes];
    body.append(...nodes);
    state.tail = nodes;
  }
  return true;
}

// `ended`: a finished part of a reply that is still streaming; the part after it is what is being written.
function buildFragment(body, text, sessionId, live, remoteImage, counts, ended = false) {
  const writing = live && !ended;
  const fragment = DOMPurify.sanitize(readingLive(writing ? text : null, () => marked.parse(text, { gfm: true, breaks: false })), {
    ALLOWED_TAGS: TAGS, ALLOWED_ATTR: ['href', 'src', 'alt', 'class', 'type', 'checked', 'disabled', 'start'],
    RETURN_DOM_FRAGMENT: true,
  });
  for (const node of fragment.querySelectorAll('[class]')) {
    const language = node.tagName === 'CODE' && [...node.classList].find(c => /^language-[a-z0-9_-]+$/i.test(c));
    node.removeAttribute('class');
    if (language) node.classList.add(language);
  }
  if (mediaFeatures().maths && (mayHoldMath(text) || writing)) mountMath(fragment, body, { openFence: writing && openFenceAtEnd(text) });
  if (mediaFeatures().notes && !body._finish) mountNotes(fragment, { live: writing });
  if (fragment.querySelector('.chat-note, .chat-math.is-block')) body.classList.add('has-blocks');
  for (const input of fragment.querySelectorAll('input')) {
    input.type = 'checkbox'; input.disabled = true;
  }
  // Pictures, video and audio a reply links show in the message (the media
  // viewer, 2026-11-07). Their nodes survive re-paints while a reply streams.
  const reuse = body._media ??= new Map(), used = new Set();
  // A reply from Kairos laid out like a document (host feature chat_reply_media, mediaReply.js). Only bodies with a
  // chat behind them: the person's own messages are plain text, their attachments keep today's cards.
  const asDocument = !!(sessionId && mediaFeatures().reply_media);
  body.classList.toggle('mr-reply', asDocument);
  for (const node of fragment.querySelectorAll('a, img')) {
    const url = node.getAttribute(node.tagName === 'IMG' ? 'src' : 'href') || '';
    const label = node.tagName === 'IMG' ? node.getAttribute('alt') : node.textContent;
    if (GENERATED.test(url) && sessionId) {
      let filename;
      try { filename = decodeURIComponent(url.split('/').pop()).replace(/^[a-f0-9]{12}_/, ''); }
      catch { filename = 'Generated file'; }
      const kind = mediaKind(filename);
      const item = { kind, name: filename, url, sessionId, src: isInlineMedia(kind) ? contentURL(sessionId, url) : '' };
      const shown = asDocument && replyMediaNode(item, label, { reuse, used, inline: linkIsInline(node), openInPane: openArtifact });
      if (shown) {
        node.replaceWith(shown);
        if (item.kind === 'image' && shown.classList.contains('mr-picture')) shown.after(...copiesAfter(item).map(copy => replyMediaNode(copy, copy.name, { reuse, used })));
      } else node.replaceWith(isInlineMedia(kind) ? inlineMedia(item, reuse, used) : fileCard(item, label, { openInPane: openArtifact }));
    } else if (node.tagName === 'A' && VIDEO_URL.test(url) && sessionId) {
      const videoId = url.match(VIDEO_URL)[1];
      const title = (label || 'Video').replace(/^Video:\s*/, '');
      const detail = el('span', { text: 'Video' });
      const info = el('span', { class: 'artifact-info' }, [el('strong', { text: title }), detail]);
      const action = el('button', { type: 'button', class: 'btn', text: 'Open in Studio', style: 'min-height:44px', onclick: () => {
        document.dispatchEvent(new CustomEvent('jarvis:navigate', { detail: { tab: action.dataset.enabled === 'true' ? 'studio' : 'tool-store',
          videoId, category: 'Tabs', query: 'Studio' } }));
      } });
      action.disabled = true;
      const card = el('div', { class: 'artifact-card video-card-link', style: 'flex-wrap:wrap;max-width:100%;overflow:hidden' }, [info, action]);
      asDeliverable(card, () => videoCard({ videoId, title, studio: enabled => document.dispatchEvent(new CustomEvent('jarvis:navigate', {
        detail: { tab: enabled ? 'studio' : 'tool-store', videoId, category: 'Tabs', query: 'Studio' } })) }));
      Promise.all([api(`/api/videos/${videoId}`), api('/api/system/custom-tabs')]).then(async ([p, tabs]) => {
        action.dataset.enabled = String(tabs.some(t => t.id === 'studio'));
        action.textContent = action.dataset.enabled === 'true' ? 'Open in Studio' : 'Turn on Studio';
        action.disabled = false;
        detail.textContent = `${p.beats.reduce((sum, b) => sum + b.bars, 0) * 240 / p.bpm} s · ${p.aspects.join(', ')}`;
        const image = el('iframe', { src: `/api/videos/${videoId}/player?aspect=${encodeURIComponent(p.aspects[0])}`, title: `First frame of ${p.title}`,
          sandbox: 'allow-scripts allow-same-origin', loading: 'lazy', style: 'width:160px;height:90px;max-width:100%;border:0;pointer-events:none' });
        image.addEventListener('load', () => { const w = image.contentWindow; w?.kdReady?.then(() => w.kdDrawFrame(.8)).catch(() => {}); });
        card.prepend(image);
        try {
          const resources = await api(`/api/tab-studio/videos/${videoId}/resources`);
          if (resources.thumbnail) image.replaceWith(el('img', { src: `/api/videos/${videoId}/renders/${resources.thumbnail}`, alt: `Thumbnail of ${p.title}`, style: 'width:160px;height:90px;max-width:100%;object-fit:contain' }));
          const file = resources.renders.filter(f => /\.mp4$/.test(f)).at(-1);
          if (file) card.append(el('button', { type: 'button', class: 'btn', text: 'Play video', style: 'min-height:44px', onclick: event => {
            event.currentTarget.replaceWith(el('video', { src: `/api/videos/${videoId}/renders/${file}`, controls: true, autoplay: true,
              'aria-label': `Play ${p.title}`, style: 'width:100%;max-height:280px' }));
          } }));
        } catch { /* A disabled tab may not have its helper routes mounted yet. */ }
      }).catch(() => { detail.textContent = 'Video · no longer available'; action.textContent = 'Video unavailable'; });
      node.replaceWith(card);
    } else if (node.tagName === 'A' && DESIGN_URL.test(url) && sessionId) {
      const designId = url.match(DESIGN_URL)[1];
      const title = (label || 'Design').replace(/^Design:\s*/, '');
      const detail = el('span', { text: 'Design · Open beside the chat' });
      const card = el('button', { type: 'button', class: 'artifact-card design-card-link', 'aria-label': `Open design ${title}`, onclick: () => openDesignTab(sessionId, designId, card) }, [
        el('span', { class: 'artifact-icon', text: 'DSGN' }),
        el('span', { class: 'artifact-info' }, [el('strong', { text: title }), detail]),
        el('span', { class: 'artifact-arrow', text: '↗', 'aria-hidden': 'true' }),
      ]);
      api(`/api/designs/${designId}`).then(d => { detail.textContent = `${d.title} · ${d.boards ? Object.keys(d.boards).length : 0} boards · Open`; }).catch(() => { detail.textContent = 'Design · no longer available'; });
      asDeliverable(card, () => designCard({ designId, title, open: opener => openDesignTab(sessionId, designId, opener) }));
      node.replaceWith(card);
    } else if (node.tagName === 'A' && MAKE_URL.test(url) && sessionId) {
      // A make (an app, document, diagram or code, core/chat_makes.py) opens in the Makes pane beside the chat.
      const title = (label || 'Make').replace(/^Make:\s*/, '');
      const icon = el('span', { class: 'artifact-icon', text: 'MAKE' });
      const detail = el('span', { text: 'Open beside the chat' });
      const card = el('button', { type: 'button', class: 'artifact-card make-card-link', 'aria-label': `Open ${title}`, onclick: () => openArtifact(sessionId, url, title, card) }, [
        icon, el('span', { class: 'artifact-info' }, [el('strong', { text: title }), detail]),
        el('span', { class: 'artifact-arrow', text: '↗', 'aria-hidden': 'true' }),
      ]);
      api(`/api/makes/${url.match(MAKE_URL)[1]}`).then(m => {
        // The make's stored title (a link may carry none, as a remix's first reply does).
        if (m.title) { card.querySelector('.artifact-info strong').textContent = m.title; card.setAttribute('aria-label', `Open ${m.title}`); }
        icon.textContent = (MAKE_BADGES[m.type] || 'Make').slice(0, 4).toUpperCase();
        detail.textContent = `${MAKE_BADGES[m.type] || 'Make'} · ${revisionName(deliverableKind(m.type), m.latest)} · Open beside the chat`;
      }).catch(() => { detail.textContent = 'No longer available'; });
      asDeliverable(card, () => makeCard({ sessionId, makeId: url.match(MAKE_URL)[1], title, open: opener => openArtifact(sessionId, url, title, opener) }));
      node.replaceWith(card);
    } else if (node.tagName === 'IMG' && remoteImage && /^https?:\/\//i.test(url)) {
      node.replaceWith(remoteImage(url, label || ''));
    } else if (node.tagName === 'IMG') {
      node.replaceWith(document.createTextNode(label || '[Image]'));
    } else if (/^https?:\/\//i.test(url) || /^mailto:/i.test(url)) {
      node.setAttribute('target', '_blank'); node.setAttribute('rel', 'noopener noreferrer');
    } else {
      node.replaceWith(document.createTextNode(node.textContent));
    }
  }
  for (const table of fragment.querySelectorAll('table')) {
    const wrap = el('div', { class: 'chat-table-wrap', tabindex: '0', role: 'region', 'aria-label': 'Response table' });
    table.replaceWith(wrap); wrap.append(table);
  }
  const codes = [...fragment.querySelectorAll('pre > code')];
  const lastOpen = live && openFenceAtEnd(text);
  for (const code of codes) {
    const raw = code.textContent;
    const language = [...code.classList].find(c => c.startsWith('language-'))?.slice(9) || 'text';
    highlightCode(code, raw, language);
    const pre = code.parentElement;
    const block = el('div', { class: 'chat-code-block' });
    pre.replaceWith(block);
    block.append(el('div', { class: 'chat-code-header' }, [
      el('span', { text: language }), el('button', { type: 'button', text: 'Copy code', onclick: () => copyText(raw) }),
    ]), pre);
    if (language === 'mermaid') mountMermaid(block, raw, { open: lastOpen && code === codes.at(-1) });
  }
  if (used.size || reuse.size) {
    for (const key of [...reuse.keys()]) if (!used.has(key)) reuse.delete(key);
    if (asDocument) arrangeReply(fragment, body._mediaGroups ??= new Map());
    arrangeMedia(fragment, body._mediaStacks ??= new Map());
    if (!asDocument) addSourceCards(fragment);
  }
  formBlocks(body, fragment, live, counts);
  return fragment;
}

// The Makes pane (2026-11-25, Makes unit A). One pane beside a chat holds everything the chat makes: designs and files. It replaces the
// Design pane (chatDesignPane.js, retired) and the Documents pane's tab strip. What is open is a list of makes; a picker in the header
// switches between them, and the rest of the header (Preview/Code, the version stepper, Copy, Download/Export, Maximize, Full screen,
// Close) belongs to the make that is showing. Each make keeps its own live DOM while another shows, so switching never rebuilds a design
// canvas or a file renderer. makesPane.js draws the shared header; what is open is kept per account (makesPaneStore.js).
let viewer = null;
let nextTabId = 0;
let restored = false;
let restoring = false;
let context = { sessionId: null, sessions: [] };
const MAX_MAKES = 20;
const titleFor = id => context.sessions.find(session => session.id === id)?.title || 'another chat';
const goToChat = id => import('./views/chat.js').then(module => module.openSessionById(id));
const changedMakes = () => document.dispatchEvent(new CustomEvent('kairos:makes-changed'));
const isDesign = tab => DESIGN_URL.test(tab.url);
// A make: an app, document, diagram or code with stored versions (Makes unit B, 2026-11-29; makesViewer.js draws it).
const isMake = tab => MAKE_URL.test(tab.url);
// A draft: a make the model is still writing (Makes unit C, makesDraft.js). Shown, never saved or restored. Told
// apart by its prefix alone, whatever its call id holds (review L6b).
const isDraftUrl = url => typeof url === 'string' && url.startsWith('draft:');

// Saved state, version 2: the same shape as before plus `v` and `open` (was the pane showing when the app closed). Older saves have neither;
// they are read as they were and the pane shows, as it always did.
function savePane() {
  if (!restored || restoring) return;
  // A draft (a make still being written, makesDraft.js) is never saved: the pane comes back to what it showed before it.
  const kept = (viewer?.tabs || []).filter(tab => !tab.draft);
  const shown = viewer?.active?.draft ? viewer.active.draft.previous : viewer?.active;
  writePane({ v: 2, tabs: kept.slice(0, MAX_MAKES).map(tab => ({
    sessionId: tab.sessionId, url: tab.url, name: tab.name,
    comments: tab.foreign.comments, note: tab.foreign.note, queued: tab.foreign.queued,
  })), active: Math.max(0, kept.indexOf(shown)), maximized: !!viewer?.maximized,
    // A pane open only for a draft is saved as it was before: closed (review L5).
    open: viewer ? viewer.wanted !== false && !viewer.draftOpened : false });
}

export function setArtifactContext(sessionId, sessions = context.sessions) {
  context = { sessionId, sessions };
  document.dispatchEvent(new CustomEvent('kairos:chat-session', { detail: { sessionId } }));
  if (viewer) {
    for (const tab of viewer.tabs) {
      tab.origin.hidden = sessionId === tab.sessionId;
      if (tab.designComposer) tab.designComposer.root.hidden = sessionId === tab.sessionId;
      tab.origin.textContent = `from ${titleFor(tab.sessionId)}`;
      tab.foreignReview.update();
    }
    refreshArtifactVersions(viewer);
  }
  reviewsChanged();
}

// Unregister the layout, but keep each viewer/controller and its live DOM.
// State-preserving moves also keep iframe browsing contexts on Chromium.
const parking = () => {
  let node = document.getElementById('artifact-pane-parking');
  if (!node) { node = el('div', { id: 'artifact-pane-parking', hidden: true, inert: true }); document.body.append(node); }
  return node;
};
function movePanel(parent, panel) {
  if (parent.moveBefore && parent.isConnected && panel.isConnected) parent.moveBefore(panel, null);
  else parent.append(panel);
}
export function hideArtifact({ navigation = false } = {}) {
  if (!viewer) return;
  closeOptionMenu();
  const current = viewer;
  // A pane that is full screen goes back to its place first, so parking moves it from where the layout expects it.
  current.fullscreen?.leave();
  current.maximized = current.layout?.isMaximized() ?? current.maximized;
  const layout = current.layout; current.layout = null;
  // Park first: disposing the last stacked pane removes the shared root, which would detach the panel
  // (and reload an HTML iframe) before a state-preserving move.
  movePanel(parking(), current.panel);
  layout?.dispose();
  current.messageObserver?.disconnect();
  current.visible = !navigation ? false : current.visible && window.innerWidth > 1100;
  if (!navigation) current.wanted = false;
  current.panel.classList.remove('artifact-panel', 'artifact-viewer');
  if (current.opener?.isConnected && !navigation) current.opener.focus({ preventScroll: true });
  savePane(); changedMakes();
}
// `design`: a design is about to open in it. A pane that holds a design stacks beside Browser and Computer (kind 'design', not exclusive),
// as the Design pane did; a pane of files only is the exclusive 'documents' pane, as before.
function attachViewer(current, host, { design = false } = {}) {
  // Full screen puts the panel under <body> on purpose: it is still attached.
  if (current.layout && (current.fullscreen?.isOn() || current.panel.closest('.chat-layout') === host)) return;
  // mountChatPane closes the prior pane; move the live document only after
  // that registration has released the region.
  current.panel.classList.add('artifact-panel', 'artifact-viewer');
  current.layout = mountChatPane(host, current.panel, hideArtifact, { kind: design || current.tabs.some(isDesign) ? 'design' : 'documents', keepNarrow: true });
  if (current.active) remountDesign(current.active);
  current.visible = true; current.wanted = true;
  current.layout.setMaximized(current.maximized);
  if (current.active) restoreScroll(current.active);
  const messages = host.querySelector('#chat-messages');
  current.messageObserver?.disconnect();
  if (messages) {
    current.messageObserver = new MutationObserver(() => {
      cancelAnimationFrame(current.versionFrame);
      current.versionFrame = requestAnimationFrame(() => refreshArtifactVersions(current, { quiet: true }));
    });
    current.messageObserver.observe(messages, { childList: true, subtree: true, characterData: true });
  }
  changedMakes();
}

export async function mountArtifactPane(host) {
  if (!restored) {
    restored = true;
    restoring = true;
    try {
      const saved = readPane();
      const tabs = Array.isArray(saved?.tabs) ? saved.tabs.slice(0, MAX_MAKES).filter(tab => typeof tab?.sessionId === 'string' && typeof tab.name === 'string' && typeof tab.url === 'string' && tab.url.length <= 500 && ARTIFACT_URL.test(tab.url)) : [];
      if (tabs.length && !viewer) {
        // A pane that was closed when the app closed is built parked: it never slides in and out.
        const current = createViewer(host, null, null, { parked: saved.open === false });
        current.maximized = !!saved.maximized;
        if (window.innerWidth <= 1100) hideArtifact({ navigation: true });
        for (const tab of tabs) addTab(current, tab.sessionId, tab.url, tab.name, tab);
        const preferred = current.tabs[Math.min(Math.max(0, Math.floor(Number(saved.active) || 0)), current.tabs.length - 1)];
        // Metadata validates all saved makes in one batch; inactive renderers
        // remain lazy. Transient failures retain the make for a later retry.
        let removed = 0;
        await Promise.all(current.tabs.slice().map(async tab => {
          try {
            if (isDesign(tab)) await api(`/api/designs/${tab.url.match(DESIGN_URL)[1]}`);
            else if (isMake(tab)) await api(`/api/makes/${tab.url.match(MAKE_URL)[1]}`);
            else await api(`/api/chat/artifacts?${new URLSearchParams({ session_id: tab.sessionId, url: tab.url })}`);
            if (current.tabs.includes(tab)) tab.foreignReview.resume();
          }
          catch (error) { if (/^(400|404):/.test(error.message) && current.tabs.includes(tab)) { removed++; closeTab(current, tab); } }
        }));
        if (removed) toast(`${removed} saved document${removed === 1 ? '' : 's'} removed because ${removed === 1 ? 'it is' : 'they are'} no longer available.`);
        if (viewer === current) {
          activateTab(current, current.tabs.includes(preferred) ? preferred : current.tabs[0]);
          current.layout?.setMaximized(current.maximized);
          if (window.innerWidth <= 1100) hideArtifact({ navigation: true });
        }
      }
    } finally { restoring = false; }
  } else if (viewer?.visible && window.innerWidth > 1100) attachViewer(viewer, host);
  setArtifactContext(context.sessionId);
  savePane();
}

export function showArtifactPane(opener) {
  const host = document.querySelector('.chat-layout');
  if (!host) return;
  const current = viewer || createViewer(host, null, opener);
  current.draftOpened = false;
  attachViewer(current, host);
  // The list opens once the pane has settled: the chat column narrows while it slides in, and any scroll that causes would close the menu.
  if (!current.tabs.length) setTimeout(() => { if (viewer === current && current.layout && !current.tabs.length) openMakesPicker(makesPhoneOn() ? current.phone.title : current.controls.picker); }, motionMs('--rd-dur-push', 280) + 80);
  else { remountDesign(current.active); ensureRendered(current.active); current.panel.focus({ preventScroll: true }); }
}

// The make picker: this chat's makes (designs and files), newest first, then the files open from other chats, then every other
// chat's files. A make that is open shows a close button; the rest open when picked. The 20-make cap holds, as 20 tabs did.
async function openMakesPicker(anchor) {
  const current = viewer;
  if (!current) return;
  const menu = openOptionMenu(anchor, [{ heading: 'Loading…' }], () => {});
  anchor.setAttribute('aria-expanded', 'true');
  const gone = new MutationObserver(() => { if (!menu.isConnected) { anchor.setAttribute('aria-expanded', 'false'); gone.disconnect(); } });
  gone.observe(document.body, { childList: true });
  const search = el('input', { type: 'search', class: 'documents-menu-search', placeholder: 'Find a make or file…', 'aria-label': 'Find a make or file' });
  search.classList.add('rd-menu-search');
  // A dialog holding a search box and a list of options (a listbox may hold only options), with the Delete key said out loud.
  menu.setAttribute('role', 'dialog'); menu.id = 'makes-picker-menu'; anchor.setAttribute('aria-controls', menu.id);
  menu.prepend(search); menu.classList.add('artifact-open-menu', 'makes-picker-menu', 'rd-menu'); menu.setAttribute('aria-label', 'Makes and files');
  const width = Math.min(360, window.innerWidth - 24);
  menu.style.left = `${Math.max(12, Math.min(anchor.getBoundingClientRect().left, window.innerWidth - width - 12))}px`;
  search.focus();
  const rows = el('div', { role: 'listbox', 'aria-label': 'Makes and files' }); menu.append(rows);
  menu.append(el('p', { class: 'rd-menu-empty makes-picker-hint', text: 'Delete closes the make you are on.' }));
  const origin = context.sessionId;
  const enc = encodeURIComponent;
  const results = await Promise.allSettled([origin ? api(`/api/chat/files?session_id=${enc(origin)}`) : Promise.resolve([]),
    api('/api/chat/files/library'), origin ? api(`/api/designs?chat=${enc(origin)}`) : Promise.resolve([]),
    origin ? api(`/api/sessions/${enc(origin)}`) : Promise.resolve(null),
    origin ? api(`/api/makes?chat=${enc(origin)}`) : Promise.resolve([])]);
  if (!menu.isConnected) return;
  menu.querySelector('.custom-select-heading')?.remove();
  const value = index => results[index].status === 'fulfilled' ? results[index].value : [];
  const local = value(0), groups = value(1), designs = Array.isArray(value(2)) ? value(2) : [];
  const makes = Array.isArray(value(4)) ? value(4) : [];
  // A generated file's own time is its chat's last update, so "newest" is when the reply that linked it was written.
  const linkedAt = new Map();
  for (const message of value(3)?.messages || []) {
    if (message.role !== 'assistant') continue;
    for (const url of [...(message.artifact_urls || []), ...[...(message.content || '').matchAll(/!?\[[^\]]*\]\(<?(\/generated-(?:images|files)\/[^\s)>]+)>?\)/g)].map(match => match[1])]) {
      if (!linkedAt.has(url)) linkedAt.set(url, message.ts || 0);
    }
  }
  const badgeOf = name => (name.includes('.') ? name.split('.').pop() : 'file').slice(0, 5).toUpperCase();
  const paint = () => {
    rows.replaceChildren();
    const query = search.value.toLowerCase().trim();
    const find = (sessionId, url) => current.tabs.findIndex(tab => tab.url === url && (tab.sessionId === sessionId || DESIGN_URL.test(url)));
    const rowFor = (entry, index = find(entry.sessionId, entry.url)) => {
      const tab = current.tabs[index];
      return makesPickerRow({ name: entry.name, badge: entry.badge, hint: entry.hint, active: !!tab && tab === current.active, open: !!tab, index,
        onPick: () => { closeOptionMenu(); anchor.focus({ preventScroll: true, focusVisible: false }); openArtifact(entry.sessionId, entry.url, entry.name, anchor); },
        onClose: () => {
          if (tab && current.tabs.includes(tab)) closeTab(current, tab);
          if (viewer !== current) { closeOptionMenu(); return; }
          paint(); search.focus({ preventScroll: true });
        } });
    };
    // This chat's makes: designs and files, newest first. Anything open for this chat that the lists do not know is added.
    const mine = [];
    designs.forEach((design, seq) => mine.push({ sessionId: origin, url: `/designs/${design.id}`, name: design.title || 'Design', badge: 'Design',
      hint: `${typeof design.boards === 'number' ? design.boards : Object.keys(design.boards || {}).length} boards`, time: design.updated || design.created || 0, seq }));
    makes.forEach((make, seq) => mine.push({ sessionId: origin, url: `/makes/${make.id}`, name: make.title || 'Make', badge: MAKE_BADGES[make.type] || 'Make',
      hint: revisionName(deliverableKind(make.type), make.latest), time: make.updated || make.created || 0, seq: 500 + seq }));
    local.filter(file => file.exists).forEach((file, seq) => mine.push({ sessionId: origin, url: file.url, name: file.name, badge: badgeOf(file.name), hint: '', time: linkedAt.get(file.url) ?? file.created_at ?? 0, seq: 1000 + seq }));
    for (const tab of current.tabs) if (tab.sessionId === origin && !mine.some(entry => entry.url === tab.url)) {
      mine.push({ sessionId: origin, url: tab.url, name: tab.name, badge: tab.badge.textContent, hint: '', time: tab.openedAt, seq: 5000 });
    }
    mine.sort((a, b) => b.time - a.time || b.seq - a.seq);
    const show = list => list.filter(entry => `${entry.name} ${entry.hint} ${entry.group || ''}`.toLowerCase().includes(query));
    const here = show(mine);
    if (here.length) { rows.append(el('div', { class: 'custom-select-heading', role: 'presentation', text: 'This chat' })); here.forEach(entry => rows.append(rowFor(entry))); }
    const elsewhere = show(current.tabs.filter(tab => tab.sessionId !== origin).map(tab => ({ sessionId: tab.sessionId, url: tab.url, name: tab.name, badge: tab.badge.textContent, hint: `from ${titleFor(tab.sessionId)}`, group: titleFor(tab.sessionId) })));
    if (elsewhere.length) { rows.append(el('div', { class: 'custom-select-heading', role: 'presentation', text: 'Open from other chats' })); elsewhere.forEach(entry => rows.append(rowFor(entry))); }
    for (const group of groups.filter(group => group.session_id !== origin)) {
      const files = show(group.files.filter(file => file.exists && find(group.session_id, file.url) < 0)
        .map(file => ({ sessionId: group.session_id, url: file.url, name: file.name, badge: badgeOf(file.name), hint: '', group: group.title })));
      if (!files.length) continue;
      rows.append(el('div', { class: 'custom-select-heading', role: 'presentation', text: group.title }));
      files.forEach(entry => rows.append(rowFor(entry, -1)));
    }
    if (!rows.children.length) rows.append(el('div', { class: 'meta', role: 'presentation', text: results.every(result => result.status === 'rejected') ? 'Could not load files. Try again.' : 'Nothing matches this search.' }));
  };
  search.addEventListener('input', paint); paint();
}

export function closeArtifact() {
  if (!viewer) return;
  const current = viewer;
  viewer = null;
  current.fullscreen?.leave();
  for (const tab of current.tabs) { tab.foreignReview.dispose(); tab.review?.dispose(); tab.controller.abort(); }
  current.layout?.dispose(); current.panel.remove();
  current.messageObserver?.disconnect();
  cancelAnimationFrame(current.versionFrame);
  document.removeEventListener('keydown', current.onKey);
  if (current.opener?.isConnected) current.opener.focus({ preventScroll: true });
  savePane(); changedMakes();
}

// A hidden app lets go of its running frame and shows its picture; it comes back when it is shown again (host feature
// makes_evict_hidden, makesEvictModel.js). Documents, code and designs are cheap and stay.
function evictHidden(current) {
  if (!evictOn()) return;
  const rows = current.tabs.map(tab => ({ id: tab, expensive: isMake(tab) && tab.make?.meta?.type === 'app', active: tab === current.active, evicted: !!tab.evicted, shownAt: tab.shownAt || 0 }));
  for (const tab of evictions(rows, Date.now())) {
    const meta = tab.make?.meta;
    if (!meta) continue;
    const version = tab.make.shown || meta.latest;
    tab.make.dispose?.(); tab.make = null; tab.ready = null; tab.evicted = true;
    const picture = el('img', { class: 'makes-evicted', alt: `${tab.name} (paused)`, src: thumbFor(meta.id, version) });
    picture.onerror = () => picture.remove();
    tab.content.replaceChildren(picture);
  }
}
function activateTab(current, active, focus = false) {
  current.active = active; active.shownAt = Date.now();
  if (active.evicted) { active.evicted = false; active.ready = null; }
  setTimeout(() => evictHidden(current), 31_000);
  for (const tab of current.tabs) {
    const selected = tab === active;
    tab.container.hidden = !selected;
    tab.container.inert = !selected;
  }
  current.panel.setAttribute('aria-label', `Makes: ${active.name}`);
  active.header.append(current.controls.root);
  restoreScroll(active);
  if (current.layout) { remountDesign(active); ensureRendered(active); }
  syncControls(current);
  if (focus) current.controls.picker.focus({ preventScroll: true });
  savePane();
}

let sideOn = false;
const askSideCard = () => sideCardOn().then(on => { if (on && !sideOn) { sideOn = true; if (viewer) syncControls(viewer); } }).catch(() => {});
askSideCard();
function sideCard(current, tab, version, design) {
  if (!sideOn) askSideCard();   // the first check may have failed
  // A design keeps its own header; with one layer selected on its canvas, the box says that only that layer changes.
  const layer = design && !tab.code && context.sessionId === tab.sessionId ? tab.design?.layer() : null;
  const meta = !tab || design ? null : isMake(tab) && tab.make?.shown ? tab.make.meta : null;
  current.panel.classList.toggle('is-sided', sideOn && !!meta);
  if (!sideOn || !(meta || layer)) { tab?.partPick?.read(false); current.side?.update(null); current.controls.setSided(null); return null; }
  current.side ||= mountSideCard({ foot: current.panel,
    sendChange: async ({ words, scope, make }) => {
      const tab = make.tab;
      const composer = reviewComposer();
      if (!composer || composer.sessionId() !== tab.sessionId) { toast('Open its chat to ask for a change.'); return false; }
      const own = make.item || { kind: 'make_change', make_id: make.id, version: make.n, ...(scope ? { scope } : {}), label: make.name || 'This make' };
      const nothingWritten = isEmptyBut(composer, own);   // read before this change's own chip joins
      if (!composer.add(own)) return false;
      const box = document.getElementById('chat-input');
      if (!box) return false;
      // A message being written is the person's: the change joins it and they press Send. With none, this Send is the send.
      const draft = box.value.trimEnd();
      box.value = draft ? `${draft}\n\n${words}` : words;
      box.dispatchEvent(new Event('input', { bubbles: true }));
      if (nothingWritten) composer.send();
      else { box.focus(); toast('The change is in your message. Press Send when it is ready.'); }
      return true;
    } });
  if (!meta) {
    current.controls.setSided(null);
    current.side.update({ tab, item: layer, boxOnly: true, kind: 'design', type: 'design', name: tab.name }, { layer: layer.element_ids[0], board: layer.board });
    return null;
  }
  const kind = deliverableKind(meta.type), shown = tab.make.shown;
  kindOver(tab, meta.type);
  current.controls.setSided({ app: meta.type === 'app' ? revisionName(kind, shown) : null, width: tab.width || 'desktop' });
  // One part of a document: only of the version a change would start from, as a page (not its source), beside its own chat.
  if (kind === 'document') tab.partPick ||= mountPartPick(tab.content, () => { if (viewer?.active === tab) syncControls(viewer); });
  const pick = kind === 'code' ? { version: shown, latest: meta.latest } : kind === 'document' ? tab.partPick.read(shown === meta.latest
    && tab.content.views?.mode === 'preview' && context.sessionId === tab.sessionId && !makesPhoneOn()) : {};
  const label = current.side.update({ tab, id: meta.id, type: meta.type, kind, name: meta.title, n: shown, latest: meta.latest,
    text: tab.content.copyText?.(), download: tab.download, onSource: kind === 'document' && tab.content.views?.mode === 'preview' && tab.content.views.can.code ? () => setView(current, tab, 'code') : null, sent: () => tab.partPick?.clear() }, pick);
  return version && { ...version, label };   // one version: no step control, but it can be asked for a change
}
/** The message that made the make on show: brought into view, in its own chat. */
function goToMakesMessage(current) {
  const tab = current.active, id = tab?.make?.meta?.id;
  const found = id && document.querySelector(`[data-make="${id}"]`)?.closest('.msg');
  if (found) { found.scrollIntoView({ block: 'center' }); return; }
  toast(tab?.sessionId === context.sessionId ? 'That message is further up. Scroll up to load it.' : 'It was made in another chat.');
}

// The shared header shows what the make that is showing can do: Preview/Code, a version stepper, Copy, Download or Export.
function syncControls(current) {
  const tab = current.active;
  const controls = current.controls;
  controls.setCount(current.tabs.length);
  current.panel.dataset.count = String(current.tabs.length);
  controls.setTabs(current.tabs.map(each => ({ id: each.container.id.replace(/-panel$/, ''), panelId: each.container.id, name: each.name,
    badge: each.badge.textContent, active: each === current.active })));
  if (!tab) { sideCard(current, null); current.phone.set({ share: false }); return; }
  const design = isDesign(tab);
  const view = design ? (tab.design ? (tab.code ? 'code' : 'preview') : null) : tab.content.views?.mode || null;
  const version = design ? designVersion(tab) : isMake(tab) ? tab.make?.version() || null : fileVersion(tab);
  controls.setView(view);
  // The Makes side card as drawn (host feature makes_side_card): "r3 of 3", the kind and name, Go to the message, a scoped change box.
  const sided = sideCard(current, tab, version, design);
  if (sideOn && isMake(tab) && tab.make?.meta?.type === 'document' && view === 'preview') controls.setView(null);   // its board has no second row
  controls.setVersion(sided || version);
  controls.setCopy(design ? !!tab.design : !!tab.content.copyText);
  controls.setDownload(design ? (tab.design ? 'export' : null) : tab.download || null);
  // A phone's floating pills (makesPane.js createMakesPhoneBar) show the same make.
  const canvas = design && tab.design && !tab.code ? tab.design.state() : null;
  current.phone.set({ name: tab.name, badge: tab.badge.textContent, version: version?.label || null, view,
    comments: design ? (tab.design ? tab.design.commentCount() : null) : tab.review ? tab.review.saved().length : null,
    share: design ? !!tab.design : !!(tab.download || tab.content.copyText), zoom: canvas?.view === 'canvas' ? canvas.zoom * 100 : null });
}

// -- a phone's sheets (2026-12-07): comments, share and export, versions, more. Each is a bottom sheet (makesPane.js openMakesSheet). --
function phoneComments(current, anchor) {
  const tab = current.active;
  if (!tab) return;
  if (isDesign(tab)) { tab.design?.togglePanel('comments'); return; }
  if (!tab.review) return;
  openMakesSheet({ title: 'Comments', kind: 'comments', opener: anchor, empty: 'No comments yet',
    note: 'Pick the part you mean, then say what should change. Comments go to the chat with your next message.',
    add: { label: 'Add a comment', run: () => tab.review?.select() },
    rows: tab.review.saved().map(item => ({ text: item.comment, hint: item.label, run: () => tab.review?.edit(item) })) });
}
function phoneShare(current, anchor) {
  const tab = current.active;
  if (!tab) return;
  const rows = [];
  if (isDesign(tab)) {
    if (!tab.design) return;
    for (const choice of tab.design.exportChoices()) rows.push({ id: `export-${choice.format}`, text: choice.label, hint: choice.ok ? '' : 'Needs the Kairos desktop app', disabled: !choice.ok,
      run: () => tab.design?.exportAs(choice.format) });
    rows.push({ id: 'copy', text: 'Copy the board as HTML', run: () => copyMake(tab) });
  } else {
    if (tab.download?.href) rows.push({ id: 'download', text: isMake(tab) && tab.make?.meta?.type === 'app' ? 'Download as one HTML file' : 'Download', hint: tab.download.filename || '',
      href: tab.download.href, filename: tab.download.filename || '' });
    if (tab.content.copyText) rows.push({ id: 'copy', text: 'Copy', hint: 'The version on show', run: () => copyMake(tab) });
  }
  openMakesSheet({ title: 'Share and export', kind: 'share', opener: anchor, rows, note: tab.name, empty: 'Nothing to export yet.' });
}
function phoneVersions(current, anchor) {
  const tab = current.active;
  if (!tab) return;
  if (isDesign(tab)) { tab.design?.togglePanel('versions'); return; }
  let rows = [];
  if (isMake(tab)) {
    const list = (tab.make?.meta?.versions || []).map(v => v.n);
    const at = list.indexOf(tab.make?.shown);
    rows = (tab.make?.meta?.versions || []).map((v, index) => ({ text: `Version ${v.n}`, hint: [v.n === tab.make.meta.latest ? 'Latest' : '', v.by ? `by ${v.by}` : ''].filter(Boolean).join(' · '),
      active: index === at, run: async () => { await tab.make?.step(index - at); if (viewer === current) syncControls(current); } })).reverse();
  } else {
    const versions = tab.versions || [tab.url];
    rows = versions.map((url, index) => ({ text: `Version ${index + 1}`, hint: index === versions.length - 1 ? 'Latest' : '', active: url === tab.url,
      run: () => switchArtifactVersion(current, tab, url) })).reverse();
  }
  openMakesSheet({ title: 'Versions', kind: 'versions', opener: anchor, rows, note: tab.name, empty: 'Only one version so far.' });
}
function phoneMore(current, anchor) {
  const tab = current.active;
  const rows = [];
  if (tab) {
    const design = isDesign(tab);
    const view = design ? (tab.design ? (tab.code ? 'code' : 'preview') : null) : tab.content.views?.mode || null;
    rows.push({ id: 'versions', text: 'Version history', run: () => phoneVersions(current, anchor) });
    if (view) rows.push({ id: 'view', text: view === 'code' ? 'Show the preview' : 'Show the code', run: () => setView(current, tab, view === 'code' ? 'preview' : 'code') });
    if (design && tab.design) {
      const listed = tab.design.state().view === 'list';
      rows.push({ id: 'canvas', text: listed ? 'Show the canvas' : 'Show the board list', hint: listed ? 'Pan and pinch to zoom' : '', run: () => { tab.design?.setView(listed ? 'canvas' : 'list'); syncControls(current); } },
        { id: 'fit', text: 'Fit all boards', run: () => { tab.design?.setView('canvas'); tab.design?.fit(); syncControls(current); } },
        { id: 'board', text: 'Add a board', run: () => tab.design?.addBoard() },
        { id: 'tokens', text: 'Tokens', run: () => tab.design?.togglePanel('tokens') },
        { id: 'library', text: 'Open in Library', run: () => document.dispatchEvent(new CustomEvent('jarvis:navigate', { detail: { tab: 'library', section: 'designs', designId: tab.url.match(DESIGN_URL)[1] } })) });
    }
    if (isMake(tab)) rows.push({ id: 'library', text: 'Open in Library', run: () => document.dispatchEvent(new CustomEvent('jarvis:navigate', { detail: { tab: 'library', section: 'makes', makeId: tab.url.match(MAKE_URL)[1] } })) });
    if (tab.sessionId !== context.sessionId) rows.push({ id: 'chat', text: 'Open its chat', hint: titleFor(tab.sessionId), run: () => goToChat(tab.sessionId) });
  }
  rows.push({ id: 'switch', text: 'Makes in this chat', hint: `${current.tabs.length} open`, run: () => openMakesPicker(current.phone.title) });
  if (tab) rows.push({ id: 'close', text: 'Close this make', hint: tab.name, run: () => { if (current.tabs.includes(tab)) closeTab(current, tab); } });
  openMakesSheet({ title: 'More', kind: 'more', opener: anchor, rows });
}
function phoneZoom(current, direction) {
  const canvas = current.active?.design;
  if (!canvas) return;
  if (!direction) canvas.fit(); else canvas.zoomTo(canvas.state().zoom * (direction > 0 ? 1.25 : 0.8));
  syncControls(current);
}

// Synchronous, right as the tab becomes visible: restoring a frame later
// fires a scroll event after the user may already have opened a menu, and
// app menus close on any outside scroll.
function restoreScroll(tab) {
  const offset = tab.scrollOffset();
  if (offset && tab.content.offsetParent && tab.content.scrollTop !== offset) tab.content.scrollTop = offset;
}

function ensureRendered(tab) {
  if (!tab.ready) tab.ready = isDesign(tab) ? renderDesignTab(tab) : isMake(tab) ? renderMakeTab(tab) : renderFile(tab);
  return tab.ready;
}

// A make: its versions are stored (core/chat_makes.py), so the stepper walks them; an app runs in its sandboxed frame.
function renderMakeTab(tab) {
  const make = mountMake(tab, {
    onChange: () => { if (viewer?.tabs.includes(tab)) syncControls(viewer); },
    onGone: error => tab.onError?.(error),
    fixError: report => fixMakeError(tab, report),
    draft: (line, meta, version) => draftFromMake(tab, line, meta, version),
  });
  return make.ready;
}

/** Whether the chat's prompt holds nothing of the person's: no words, no picture or file, and no chip but the change's own. */
const isEmptyBut = (composer, own) => composer.empty() && onlyOwnChip(composer.getSelected(), own);

// "Try fixing": the app's error goes to its chat as a make_error reference. The server re-reads the make and fences the
// error text (it came from the app's page) before the model sees it (core/chat_makes.py resolve_reference). Beside its own
// chat it goes through the composer, so it shows like any message; a draft the person was typing is never sent with it.
async function fixMakeError(tab, { make, version, error }) {
  const reference = { kind: 'make_error', make_id: make.id, version, error: error.slice(0, 4000), label: `${make.title} v${version}` };
  const composer = reviewComposer();
  if (composer && composer.sessionId() === tab.sessionId && context.sessionId === tab.sessionId) {
    const nothingWritten = isEmptyBut(composer, reference);
    if (!composer.add(reference)) return false;
    const input = document.getElementById('chat-input');
    if (!nothingWritten) {
      toast('The error is in your message. Press Send when it is ready.');
      return true;
    }
    if (input) { input.value = 'This app hit an error. Please fix it.'; input.dispatchEvent(new Event('input', { bubbles: true })); }
    composer.send();
    return true;
  }
  const { startTurn, getInFlight } = await import('./chatStream.js');
  if (getInFlight(tab.sessionId)?.status === 'processing') { toast('That chat is still replying. Try again when it is done.'); return false; }
  try { startTurn(tab.sessionId, titleFor(tab.sessionId), 'This app hit an error. Please fix it.', [], [reference]); }
  catch (problem) { toast(problem.message, 'error'); return false; }
  toast(`Sent to ${titleFor(tab.sessionId)}.`, 'success');
  return true;
}

// A line an app sends (window.kairos.send) never goes straight to the model (decision D5), and never into the person's
// draft as their own words (review M1, 2026-11-29): it becomes an "App message" chip in the composer of its chat. If the
// person sends it, it travels as a make_message reference that the server re-reads against the chat's own make and
// fences as the app's text (core/chat_makes.py resolve_message), and the turn is tainted. The draft is not touched.
// The chip's label is the make's title only, never the app's words: the label goes into the message text the model reads
// (review N2, 2026-11-30); the app's line shows in the chip's tooltip. Returns whether the chip was added.
function draftFromMake(tab, line, meta, version) {
  const composer = reviewComposer();
  if (!composer || composer.sessionId() !== tab.sessionId || context.sessionId !== tab.sessionId || !meta) {
    toast(`The app "${meta?.title || 'App'}" sent a message. Open its chat to add it to yours.`);
    return false;
  }
  return composer.add({ kind: 'make_message', make_id: meta.id, version, text: line.slice(0, 4000), label: meta.title });
}

// Library moves the shared canvas into its own page when it opens the same design, and hands it back parked with its callbacks cleared.
// Whenever the make shows again, the pane takes the canvas back and restores its callbacks (mountSharedDesignCanvas does both).
function remountDesign(tab) {
  if (!tab?.design || !tab.canvasOptions || tab.design.root.parentElement === tab.content) return;
  tab.design = mountSharedDesignCanvas(tab.content, tab.canvasOptions);
  tab.content.viewerRoot = tab.design.root;
  designChanged(tab);
}

// A file: its own renderer, with the pane's header owning Preview/Code, Copy and Download.
function renderFile(tab) {
  return renderArtifact(tab, { download: false, hostViews: true, onMeta: (meta, href) => {
    tab.badge.textContent = (meta.extension || badgeFor(tab.name, tab.url)).slice(0, 5).toUpperCase();
    tab.download = { href, filename: meta.filename };
    if (viewer?.tabs.includes(tab)) syncControls(viewer);
  } });
}

// A design: the shared canvas (one live canvas across Chat and Library, parked when another make shows), with its model menu above it.
// Selections become chips in this chat's composer when the design belongs to this chat; otherwise they go to the make's own composer,
// which sends to the design's linked chat.
async function renderDesignTab(tab) {
  const [{ mountDesignComposer }, { reviewComposer }] = await Promise.all([import('./designComposer.js'), import('./artifactReview.js')]);
  tab.content.replaceChildren();
  tab.content.classList.add('design-pane-content');
  const designId = tab.url.match(DESIGN_URL)[1];
  let local = null;
  const ownChat = () => { const c = reviewComposer(); return c && c.sessionId() === tab.sessionId ? c : null; };
  const toComposer = (item, previous) => {
    if (viewer?.active === tab) syncControls(viewer);   // the change box names the layer (sideCard)
    const main = ownChat();
    if (main) { if (item) main.add(item, previous); return; }
    local.setSelection(item, previous);
  };
  const modelHost = el('div', { class: 'design-model-host' });
  tab.container.insertBefore(modelHost, tab.content);
  tab.modelPicker = mountDesignModelPicker(modelHost, { getSession: () => ({ id: tab.sessionId, title: titleFor(tab.sessionId) }) });
  // The canvas is shared with Library, which takes it when it opens the same design: keep the options to take it back (remountDesign).
  const canvasOptions = tab.canvasOptions = {
    designId,
    onSelection: toComposer,
    onComments: items => { const main = ownChat(); if (main) items.forEach(item => main.add(item)); else local.addComments(items); },
    onLoaded: data => {
      tab.detail.textContent = `Design · ${Object.keys(data.boards || {}).length} boards · v${data.version}`;
      tab.title.textContent = data.title; tab.name = data.title;
      if (viewer?.active === tab) viewer.panel.setAttribute('aria-label', `Makes: ${tab.name}`);
      if (viewer?.tabs.includes(tab)) syncControls(viewer);
    },
    onState: () => designChanged(tab),
  };
  const canvas = mountSharedDesignCanvas(tab.content, canvasOptions);
  local = mountDesignComposer(tab.content, {
    getSession: () => ({ id: tab.sessionId, title: titleFor(tab.sessionId) }),
    onOpenChat: () => goToChat(tab.sessionId),
  });
  local.root.classList.add('design-pane-composer');
  // Beside its own chat, the chat's composer takes the chips; elsewhere this one does.
  tab.designComposer = local; local.root.hidden = context.sessionId === tab.sessionId;
  modelHost.append(el('button', { type: 'button', class: 'btn quiet makes-open-library', text: 'Open in Library', style: 'margin-left:auto',
    onclick: () => document.dispatchEvent(new CustomEvent('jarvis:navigate', { detail: { tab: 'library', section: 'designs', designId } })) }));
  tab.content.viewerRoot = canvas.root;
  tab.design = canvas;
  tab.modelPicker.update();
  const dispose = () => { tab.design?.dispose(); tab.canvasOptions = null; local.dispose(); tab.modelPicker?.dispose(); modelHost.remove(); tab.codeHost?.remove(); tab.design = null; tab.designComposer = null; tab.modelPicker = null; };
  tab.controller.signal.addEventListener('abort', dispose, { once: true });
  await canvas.ready;
  designChanged(tab);
  return canvas.root;
}

// The canvas reported a change (it loaded, a board was picked, a version is being previewed): refresh what the header shows.
function designChanged(tab) {
  if (!tab.design) return;
  const version = tab.design.design?.version;
  if (version && tab.versionsFor !== version) { tab.versionsFor = version; refreshDesignVersions(tab); }
  if (tab.code) refreshDesignCode(tab);
  if (viewer?.active === tab) syncControls(viewer);
}
async function refreshDesignVersions(tab) {
  const designId = tab.url.match(DESIGN_URL)[1];
  const list = await api(`/api/designs/${designId}/versions`).catch(() => null);
  if (!Array.isArray(list) || !viewer?.tabs.includes(tab)) return;
  tab.designVersions = list.map(entry => entry.n).filter(Number.isFinite).sort((a, b) => a - b);
  if (viewer.active === tab) syncControls(viewer);
}
function designVersion(tab) {
  const list = tab.designVersions || [];
  if (!tab.design || list.length < 2) return null;
  const latest = list.at(-1);
  const now = tab.design.previewState() ?? latest;
  const at = list.indexOf(now);
  // A version on show that is not in the list (pruned, or the list is a moment behind) still steps to its nearest neighbours.
  return { label: `v${now} of ${latest}`, canPrev: at > 0 || (at < 0 && list.some(n => n < now)), canNext: at >= 0 ? at < list.length - 1 : list.some(n => n > now) };
}
async function stepDesign(tab, delta) {
  const list = tab.designVersions || [];
  const latest = list.at(-1);
  // Step on from where the last click is going: the version on show changes only once it has loaded, so a
  // second quick click used to repeat the first (v1, Newer twice, stopped at v2; seen under load 2026-12-03).
  const now = tab.designStepTo ?? tab.design.previewState() ?? latest;
  const at = list.indexOf(now);
  const target = at >= 0 ? list[at + delta] : delta < 0 ? [...list].reverse().find(n => n < now) : list.find(n => n > now);
  if (target === undefined) return;
  tab.designStepTo = target;
  try {
    if (target === latest) tab.design.endPreview(); else await tab.design.previewVersion(target);
  } finally {
    if (tab.designStepTo === target) tab.designStepTo = null;
  }
  fadeIn(tab.content);
  designChanged(tab);
}

// Code for a design shows the HTML of the board that is picked (the first one when none is), at the version on show.
async function setDesignCode(tab, on) {
  if (!tab.design || !!tab.code === on) return;
  tab.code = on;
  if (on && !tab.codeHost) {
    tab.codeHost = el('div', { class: 'artifact-preview makes-design-code', role: 'region', 'aria-label': 'Board source', tabindex: '0' });
    tab.content.append(tab.codeHost);
  }
  if (tab.codeHost) tab.codeHost.hidden = !on;
  tab.design.root.inert = on;
  tab.content.classList.toggle('is-code', on);
  if (on) { loadingSkeleton(tab.codeHost); await refreshDesignCode(tab); fadeIn(tab.codeHost); }
  if (viewer?.active === tab) syncControls(viewer);
}
async function designHtml(tab) {
  const designId = tab.url.match(DESIGN_URL)[1];
  const slug = tab.design?.board();
  if (!slug) return null;
  const version = tab.design.previewState();
  const data = await api(`/api/designs/${designId}/boards/${encodeURIComponent(slug)}/html${version ? `?v=${version}` : ''}`, { signal: tab.controller.signal });
  return { slug, html: typeof data?.html === 'string' ? data.html : '' };
}
async function refreshDesignCode(tab) {
  if (!tab.code || !tab.codeHost) return;
  const ticket = tab.codeTicket = (tab.codeTicket || 0) + 1;
  try {
    const result = await designHtml(tab);
    if (ticket !== tab.codeTicket || !tab.code) return;
    if (!result) { const note = el('p', { class: 'office-note', text: 'This design has no boards yet.' }); tab.codeHost.replaceChildren(note); return; }
    renderSource(tab.codeHost, result.html, 'html');
    tab.codeHost.dataset.board = result.slug;
  } catch (error) {
    if (ticket === tab.codeTicket && error.name !== 'AbortError') tab.codeHost.replaceChildren(el('p', { class: 'office-note', text: 'The board source could not be loaded.' }));
  }
}

// Preview / Code, for whichever make is showing.
async function setView(current, tab, mode) {
  if (isDesign(tab)) await setDesignCode(tab, mode === 'code');
  else if (tab.content.views?.can[mode]) { tab.content.views.set(mode); fadeIn(tab.content); }
  if (current.active === tab) syncControls(current);
}

async function copyMake(tab) {
  try {
    if (isDesign(tab)) { const result = await designHtml(tab); if (result) copyText(result.html); return; }
    const text = await tab.content.copyText?.();
    if (typeof text === 'string') copyText(text);
  } catch { toast('Could not copy this make.', 'error'); }
}

function fileVersion(tab) {
  const versions = tab.versions || [];
  if (versions.length < 2) return null;
  const at = Math.max(0, versions.indexOf(tab.url));
  return { label: `v${at + 1} of ${versions.length}`, canPrev: at > 0, canNext: at < versions.length - 1 };
}
async function stepVersion(current, tab, delta) {
  if (isDesign(tab)) { await stepDesign(tab, delta); return; }
  if (isMake(tab)) { await tab.make?.step(delta); syncControls(current); return; }
  const versions = tab.versions || [];
  const target = versions[Math.max(0, versions.indexOf(tab.url)) + delta];
  if (target) await switchArtifactVersion(current, tab, target);
}

export async function openDesignTab(sessionId, designId, opener, options = {}) {
  let title = 'Design';
  try { title = (await api(`/api/designs/${designId}`)).title || title; } catch { toast('That design is no longer available.', 'error'); return; }
  // A design the model is making replaces the "starting the design" placeholder rather than sitting beside it.
  const placeholder = viewer?.empty.dataset.designPending;
  await openArtifact(sessionId, `/designs/${designId}`, title, opener, options);
  if (placeholder && viewer?.empty.dataset.designPending === placeholder) {
    delete viewer.empty.dataset.designPending;
    viewer.empty.querySelector('h2').textContent = 'Makes'; viewer.empty.querySelector('p').textContent = EMPTY_TEXT;
  }
}

// The pane opens with the design as soon as it exists (designAutoOpen.js).
const PENDING_TEXT = 'Starting the design. Its boards appear here as the model makes them.';
installDesignAutoOpen({
  currentSession: () => document.querySelector('.chat-layout') ? context.sessionId : null,
  isOpen: (sessionId, designId) => !!viewer?.tabs.some(tab => tab.url === `/designs/${designId}`),
  openDesign: (sessionId, designId) => openDesignTab(sessionId, designId, null, { quiet: true }).catch(() => {}),
  showPlaceholder(sessionId) {
    const host = document.querySelector('.chat-layout');
    if (!host || viewer?.tabs.length) return;
    const current = viewer || createViewer(host, sessionId, null, { design: true });
    attachViewer(current, host, { design: true });
    current.empty.dataset.designPending = sessionId;
    current.empty.querySelector('h2').textContent = 'Design';
    current.empty.querySelector('p').textContent = PENDING_TEXT;
  },
  clearPlaceholder(sessionId) {
    if (viewer?.empty.dataset.designPending !== sessionId) return;
    delete viewer.empty.dataset.designPending;
    viewer.empty.querySelector('h2').textContent = 'Makes';
    viewer.empty.querySelector('p').textContent = EMPTY_TEXT;
    if (!viewer.tabs.length) hideArtifact();
  },
});

// A make opens as soon as it exists, like a design (Makes unit B): the first make_changed for a make of the chat on screen opens it
// in the pane without taking focus from the composer; later versions redraw it in place (it follows the latest when you were on it).
// A make you closed is not opened again this visit. A phone keeps the conversation full screen; the card opens the make there.
const openedMakes = new Set();
document.addEventListener('kairos:make-changed', event => {
  const packet = event.detail || {};
  if (!packet.makeId || !/^[a-f0-9]{12}$/.test(packet.makeId)) return;
  const url = `/makes/${packet.makeId}`;
  for (const tab of viewer?.tabs || []) if (tab.url === url) tab.make?.refresh(packet).catch(() => {});
  if (!packet.sessionId || packet.sessionId !== context.sessionId || !document.querySelector('.chat-layout') || mobileOn()) return;
  if (openedMakes.has(packet.makeId) || viewer?.tabs.some(tab => tab.url === url)) { openedMakes.add(packet.makeId); return; }
  openedMakes.add(packet.makeId);
  openArtifact(packet.sessionId, url, packet.title || 'Make', null, { quiet: true }).catch(() => {});
});

// Makes unit C: a make the model is still writing shows in the pane as a draft (makesDraft.js draws it). It opens like an
// auto-opened make (no focus taken), remembers what the pane showed before, and goes back to it when the draft is thrown
// away. When the tool has run, the stored make (or design) is shown instead and the draft goes.
// A draft never takes another pane's place (review L5): on a desktop it stacks beside whatever is open (the stack's
// non-exclusive 'design' kind), and where panes cannot stack (a narrow window already showing one) it does not open, and
// the make opens when its tool has run, as without live drafts. A pane opened only for drafts is not saved as open.
installMakesDrafts({
  current: () => document.querySelector('.chat-layout') && !mobileOn() ? context.sessionId : null,
  open(sessionId, key, name, badge) {
    const host = document.querySelector('.chat-layout');
    if (!host) return null;
    const wasOpen = !!viewer?.layout;
    if (!wasOpen && !desktopPanes(host) && host.classList.contains('has-pane')) return null;
    if (viewer && viewer.tabs.length >= MAX_MAKES) return null;
    const previous = viewer?.active || null;
    const current = viewer || createViewer(host, sessionId, null, { design: true });
    if (!wasOpen) current.draftOpened = true;
    attachViewer(current, host, { design: true });
    const tab = addTab(current, sessionId, `draft:${key}`, name);
    tab.draft = { previous };
    tab.ready = Promise.resolve();
    tab.badge.textContent = badge;
    tab.detail.textContent = 'Writing…';
    activateTab(current, tab);
    return tab;
  },
  async finish(tab, url, name) {
    // The tool made or changed something: it shows, as a make_changed auto-open would, and the pane counts as open.
    if (viewer?.tabs.includes(tab)) viewer.draftOpened = false;
    try { if (viewer?.tabs.includes(tab)) await openArtifact(tab.sessionId, url, name, null, { quiet: true }); }
    catch { /* The stored make could not open: the draft still goes. */ }
    closeDraft(tab, url);
  },
  close: tab => closeDraft(tab, null),
  nameOf: url => viewer?.tabs.find(tab => tab.url === url)?.name || '',
});
function closeDraft(tab, url) {
  const current = viewer;
  if (!current || !current.tabs.includes(tab)) return;
  const { previous } = tab.draft;
  const shown = url && current.tabs.find(other => other.url === url && !other.draft);
  if (current.active === tab) {
    const back = shown || (previous && current.tabs.includes(previous) ? previous : null);
    if (back) activateTab(current, back);
  }
  closeTab(current, tab);
  // Opened only for drafts, and nothing came of them: the pane closes again, as it was. Every other pane was left open.
  if (!shown && current.draftOpened && viewer === current && current.layout && !current.tabs.some(other => other.draft)) hideQuietly(current);
  if (viewer === current && !current.tabs.some(other => other.draft)) { current.draftOpened = false; savePane(); }
}
// Closed as the person left it, without sending focus anywhere (the composer keeps it).
function hideQuietly(current) {
  const opener = current.opener;
  current.opener = null;
  hideArtifact();
  current.opener = opener;
}

function closeTab(current, tab) {
  const index = current.tabs.indexOf(tab);
  if (index < 0) return;
  // Focus in the make's own content goes to the picker after the close; focus in the shared controls (the tab row) stays there.
  const hadFocus = tab.container.contains(document.activeElement) && !current.controls.root.contains(document.activeElement);
  tab.foreignReview.dispose(); tab.review?.dispose(); tab.controller.abort();
  // The controls live in the make's header: take them out before it goes, or they go with it.
  if (current.active === tab) current.empty.querySelector('.artifact-header').append(current.controls.root);
  tab.container.remove();
  current.tabs.splice(index, 1);
  if (!current.tabs.length) { current.active = null; closeArtifact(); return; }
  if (current.active === tab) activateTab(current, current.tabs[Math.min(index, current.tabs.length - 1)], hadFocus);
  else { syncControls(current); if (hadFocus) current.controls.picker.focus({ preventScroll: true }); }
  savePane(); changedMakes();
}

const EMPTY_TEXT = 'Use the picker to open a design or a file.';

function createViewer(host, sessionId, opener, { parked = false, design = false } = {}) {
  const tabs = [];
  let current = null;
  const controls = createMakesControls({
    onPicker: anchor => (anchor.getAttribute('aria-expanded') === 'true' ? closeOptionMenu() : openMakesPicker(anchor)),
    onView: mode => { if (current.active) setView(current, current.active, mode); },
    onStep: delta => { if (current.active) stepVersion(current, current.active, delta); },
    onCopy: () => { if (current.active) copyMake(current.active); },
    onExport: anchor => current.active?.design?.openExport(anchor),
    onMaximize: () => current.layout?.setMaximized(!current.layout.isMaximized()),
    onFullscreen: () => current.fullscreen.toggle(),
    onClose: () => hideArtifact(),
    onMessage: () => goToMakesMessage(current),
    onRun: () => { const tab = current.active; if (!tab?.make) return; if (tab.content.views?.mode === 'code') setView(current, tab, 'preview'); tab.make.run?.(); },
    onWidth: width => { const tab = current.active; if (!tab) return; tab.width = width; tab.content.classList.toggle('is-phone-width', width === 'phone'); },
    onTab: index => { const tab = current.tabs[index]; if (tab && tab !== current.active) activateTab(current, tab); else if (tab) syncControls(current); },
    onTabClose: index => { const tab = current.tabs[index]; if (tab) closeTab(current, tab); },
  });
  const panel = el('aside', { class: 'artifact-panel artifact-viewer makes-pane', role: 'region', tabindex: '-1', 'aria-label': 'Makes' });
  // A phone (600px and under) shows the make full screen under these floating pills; CSS hides them on anything wider.
  const phone = createMakesPhoneBar({
    onClose: () => hideArtifact(),
    onComments: anchor => phoneComments(current, anchor),
    onShare: anchor => phoneShare(current, anchor),
    onMore: anchor => phoneMore(current, anchor),
    onPicker: anchor => (anchor.getAttribute('aria-expanded') === 'true' ? closeOptionMenu() : openMakesPicker(anchor)),
    onVersions: anchor => phoneVersions(current, anchor),
    onView: mode => { if (current.active) setView(current, current.active, mode); },
    onZoom: direction => phoneZoom(current, direction),
  });
  panel.addEventListener('design-view', () => { if (current?.active && makesPhoneOn()) syncControls(current); });
  const empty = el('div', { class: 'artifact-empty' }, [
    el('header', { class: 'artifact-header makes-head' }, [el('div', { class: 'makes-title' }, [el('h2', { text: 'Makes' })]), controls.root]),
    el('p', { class: 'meta', text: EMPTY_TEXT }),
  ]);
  // After the empty state, never the pane's first child: the desktop shell pads a pane's first child clear of the window buttons
  // (chat-workspace.css). CSS puts the bar on top at a phone's width (order: -1).
  panel.append(empty, phone.root);
  current = { panel, tabs, opener, controls, phone, empty, visible: true, wanted: true, maximized: false, transcripts: new Map(), completedEntries: new Map() };
  current.fullscreen = fullscreenPane(panel, { onChange: on => {
    controls.setFullscreen(on);
    // Full screen is the whole window: a maximized pane steps aside while it lasts and comes back after.
    if (on) { current.wasMaximized = !!current.layout?.isMaximized(); if (current.wasMaximized) current.layout.setMaximized(false); }
    else if (current.wasMaximized && current.layout) { current.layout.setMaximized(true); current.wasMaximized = false; }
    if (!on && (!document.activeElement || document.activeElement === document.body)) controls.fullscreen.focus({ preventScroll: true });
  } });
  if (parked) {
    current.layout = null; current.visible = false; current.wanted = false;
    panel.classList.remove('artifact-panel', 'artifact-viewer'); movePanel(parking(), panel);
  } else attachViewer(current, host, { design });
  panel.addEventListener('pane-maximize', event => {
    controls.setMaximized(!!event.detail, event.detail ? 'Restore chat and Makes' : 'Maximize Makes');
    if (current.layout) { current.maximized = event.detail; savePane(); }
  });
  current.onKey = event => {
    if (event.key !== 'Escape' || event.defaultPrevented) return;
    if (current.fullscreen.isOn()) { event.preventDefault(); current.fullscreen.leave(); return; }
    // Escape inside a design (its canvas, its model menu, its composer) is that part's own: it leaves a mode, a menu or a field.
    // The pane's Close button closes the pane, as it did for the Design pane.
    if (event.target.closest?.('.design-canvas, .design-model-menu, .design-composer')) return;
    const focusedPane = event.target.closest?.('.chat-stacked-pane');
    if (focusedPane && focusedPane !== current.panel) return;
    if (!current.layout || !current.panel.isConnected) return;
    event.preventDefault();
    if (current.active?.review?.leave()) return;
    if (current.layout.isMaximized()) current.layout.setMaximized(false);
    else hideArtifact();
  };
  document.addEventListener('keydown', current.onKey);
  viewer = current;
  return current;
}

function originalArtifactName(url) {
  try { return decodeURIComponent(url.split('/').pop()).replace(/^[a-f0-9]{12}_/, ''); }
  catch { return url; }
}

// The client's message bodies retain the exact source in _rawText, both for
// loaded history and streaming replies. Walk transcript order, deduplicate
// repeated links, and observe only the transcript (no polling/new endpoint).
function refreshArtifactVersions(current, { quiet = false } = {}) {
  const messages = document.querySelector('.chat-layout #chat-messages');
  const live = tab => tab.sessionId === context.sessionId && messages?.dataset.sessionId === tab.sessionId;
  // The transcript is read only when a file tab of this chat needs it; a pane of Makes and Designs has no versions to find.
  let urls = null, changed = false;
  for (const tab of current.tabs) {
    if (isDesign(tab) || isMake(tab)) continue;
    if (live(tab)) urls ??= collectArtifactUrls(messages.querySelectorAll('.msg.assistant .msg-body'));
    const source = live(tab) ? urls : current.transcripts.get(tab.sessionId) || [];
    const name = tab.url.startsWith('/chat-files/') ? tab.content.artifact?.filename || tab.name : originalArtifactName(tab.url);
    const versions = source.filter(url => originalArtifactName(url) === name);
    if (!versions.includes(tab.url)) versions.unshift(tab.url);
    const before = tab.versions;
    if (!before || before.length !== versions.length || before.some((url, i) => url !== versions[i])) { tab.versions = versions; changed = true; }
  }
  // A streamed reply that adds no version leaves the header as it is.
  if (current.active && (changed || !quiet)) syncControls(current);
}

async function fetchOriginVersions(current, sessionId, force = false) {
  const ticket = {};
  current.versionRequests ??= new Map();
  if (!force && current.versionRequests.has(sessionId)) return;
  current.versionRequests.set(sessionId, ticket);
  try {
    const session = await api(`/api/sessions/${encodeURIComponent(sessionId)}`);
    if (viewer !== current || current.versionRequests.get(sessionId) !== ticket) return;
    const urls = [];
    for (const message of session.messages || []) {
      if (message.role !== 'assistant') continue;
      for (const url of [...(message.artifact_urls || []), ...[...(message.content || '').matchAll(/!?\[[^\]]*\]\(<?(\/generated-(?:images|files)\/[^\s)>]+)>?\)/g)].map(match => match[1])]) {
        if (GENERATED.test(url) && !urls.includes(url)) urls.push(url);
      }
    }
    current.transcripts.set(sessionId, urls); refreshArtifactVersions(current);
  } catch { /* A transient transcript failure must not discard documents. */ }
  finally { if (current.versionRequests.get(sessionId) === ticket) current.versionRequests.delete(sessionId); }
}

async function switchArtifactVersion(current, tab, url) {
  if (url === tab.url) return;
  const existing = current.tabs.find(other => other !== tab && other.url === url && other.sessionId === tab.sessionId);
  if (existing) { activateTab(current, existing, true); refreshArtifactVersions(current); return; }
  tab.controller.abort(); tab.content._disposeRenderer?.();
  tab.controller = new AbortController(); tab.url = url; tab.content.viewerRoot = null;
  tab.content.views = null; tab.content.copyText = null; tab.download = null;
  tab.actions.replaceChildren();
  tab.container.dispatchEvent(new CustomEvent('artifact-version', { bubbles: true, detail: { url } }));
  refreshArtifactVersions(current);
  tab.ready = renderFile(tab);
  savePane();
  await tab.ready;
  // The new version fades in on the shared fade token.
  fadeIn(tab.content);
  if (current.active === tab) syncControls(current);
}

export async function openArtifact(sessionId, url, name, opener, { background = false, quiet = false } = {}) {
  const host = document.querySelector('.chat-layout');
  if (!host) return;
  const current = viewer || createViewer(host, sessionId, opener, { design: DESIGN_URL.test(url) });
  attachViewer(current, host, { design: DESIGN_URL.test(url) });
  current.opener = opener || current.opener;
  if (!quiet && !background) current.draftOpened = false;
  // A design is one live canvas, so it is one make whichever chat opened it.
  const existing = current.tabs.find(tab => tab.url === url && (tab.sessionId === sessionId || DESIGN_URL.test(url)));
  if (existing) { if (!background) activateTab(current, existing, !quiet); await existing.ready; return; }
  if (current.tabs.length >= MAX_MAKES) { toast('Keep at most 20 makes open. Close one to open another.'); return; }
  const tab = addTab(current, sessionId, url, name);
  tab.foreignReview.resume();
  if (!background || !current.active) {
    activateTab(current, tab);
    // Opened for you (a design as it is made) keeps your focus where it is.
    if (!quiet) (makesPhoneOn() ? current.phone.close : current.controls.close).focus({ preventScroll: true });
  }
  savePane();
  await tab.ready;
}

const badgeFor = (name, url) => DESIGN_URL.test(url) ? 'Design' : MAKE_URL.test(url) ? 'Make' : (name.includes('.') ? name.split('.').pop() : 'file').slice(0, 5).toUpperCase();

function addTab(current, sessionId, url, name, saved = {}) {
  const comments = (Array.isArray(saved.comments) ? saved.comments : []).slice(0, 10).filter(item =>
    item?.kind === 'artifact_comment' && typeof item.url === 'string' && item.url.length <= 500 && ARTIFACT_URL.test(item.url)
    && typeof item.comment === 'string' && item.comment.trim() && item.comment.length <= 4000 && typeof item.label === 'string'
    && Array.isArray(item.picks) && item.picks.length > 0 && item.picks.length <= 50
    && item.picks.every(pick => typeof pick === 'string' && pick.length <= 300)
  ).map(item => ({ kind: 'artifact_comment', url: item.url, comment: item.comment, label: item.label, picks: [...item.picks] }));
  // A send queued before a restart comes back as a draft: it never fires on
  // its own at startup, possibly hours later. The user presses Send again.
  const interrupted = !!saved.queued && !!comments.length;
  saved = { comments, note: typeof saved.note === 'string' ? saved.note.slice(0, 16000) : '', queued: false,
    status: interrupted ? 'Not sent: the app closed before these could send. Press Send.' : '' };
  if (GENERATED.test(url)) name = name.replace(/^[a-f0-9]{12}_/, '');
  else if (DESIGN_URL.test(url)) name = name.replace(/^Design: /, '');
  else if (MAKE_URL.test(url)) name = name.replace(/^Make: /, '');
  const id = `artifact-tab-${++nextTabId}`;
  const controller = new AbortController();
  const detail = el('span', { class: 'artifact-detail', text: DESIGN_URL.test(url) ? 'Design' : MAKE_URL.test(url) ? 'Make' : 'Document preview' });
  const content = el('div', { class: 'artifact-preview', 'aria-live': 'polite' });
  loadingSkeleton(content);
  // A hidden or parked make loses its scroll offset (display: none), so keep
  // the last one seen while visible and put it back when the make shows again.
  let scroll = 0;
  content.addEventListener('scroll', () => { if (content.offsetParent) scroll = content.scrollTop; }, { passive: true });
  const actions = el('div', { class: 'artifact-toolbar' });
  const origin = el('button', { type: 'button', class: 'btn quiet artifact-origin', text: `from ${titleFor(sessionId)}`, hidden: sessionId === context.sessionId, onclick: () => goToChat(sessionId) });
  const title = el('h2', { text: name });
  const badge = el('span', { class: 'makes-badge', text: badgeFor(name, url) });
  const header = el('header', { class: 'artifact-header makes-head' }, [el('div', { class: 'makes-title' }, [el('div', { class: 'makes-title-line' }, [title, badge]), origin, detail])]);
  const container = el('div', { class: 'artifact-tab-panel', id: `${id}-panel`, role: 'region', 'aria-label': name }, [header, actions, content]);
  const tab = { sessionId, url, name, controller, container, content, actions, detail, header, title, badge, origin, openedAt: Date.now() / 1000, scrollOffset: () => scroll };
  tab.onError = error => {
    if (!/^(400|404):/.test(error.message) || !current.tabs.includes(tab)) return;
    closeTab(current, tab);
    current.removed = (current.removed || 0) + 1;
    clearTimeout(current.removalToast);
    current.removalToast = setTimeout(() => {
      toast(`${current.removed} document${current.removed === 1 ? '' : 's'} removed because ${current.removed === 1 ? 'it is' : 'they are'} no longer available.`);
      current.removed = 0;
    }, 100);
  };
  tab.foreignReview = mountForeignReview(tab, {
    title: () => titleFor(sessionId), openChat: () => goToChat(sessionId), save: savePane,
    completed: entry => {
      if (current.completedEntries.get(sessionId) === entry) return;
      current.completedEntries.set(sessionId, entry);
      fetchOriginVersions(current, sessionId, true);
    },
  }, saved);
  // Picking lines to comment on is for files; a make is changed by asking in the chat (or Try fixing).
  tab.review = DESIGN_URL.test(url) || MAKE_URL.test(url) || isDraftUrl(url) ? null : mountArtifactReview(tab);
  // The renderer says when its views (Preview/Code) or Copy change; the header follows.
  container.addEventListener('artifact-views', () => { if (current.active === tab) syncControls(current); });
  container.addEventListener('artifact-root', () => { if (current.active === tab) syncControls(current); });
  current.tabs.push(tab); current.panel.append(container);
  current.panel.dataset.count = String(current.tabs.length);  // before makes-changed: the toolbar reads it
  current.empty.hidden = true;
  container.hidden = true; container.inert = true;
  refreshArtifactVersions(current);
  if (!current.transcripts.has(sessionId)) fetchOriginVersions(current, sessionId);
  changedMakes();
  return tab;
}

export async function openArtifactComment(sessionId, item, opener) {
  const filename = item.url.startsWith('/chat-files/') ? item.label?.split(' · ')[0] || 'Chat file' : originalArtifactName(item.url);
  await openArtifact(sessionId, item.url, filename, opener);
  viewer?.tabs.find(tab => tab.url === item.url && tab.sessionId === sessionId)?.review?.edit(item);
}
