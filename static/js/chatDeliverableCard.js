// One card for each thing Kairos makes (2.4.0 Chats item 5A, approved by David 2026-12-18; Designs/Chats spec
// "5. One card for each thing Kairos makes"; host feature chat_deliverable_cards: GET /api/makes/features).
// A reply's link to a make (an app, document, diagram or code), a design or a video becomes one preview card: the first
// view on top (a document's first page, a design's picture, a video's frame with play and length, an app in a small
// window frame), then "KIND · REVISION" in small gold capitals with the status at the right, then the name, the kind's
// own action and gold Open. One card per artifact id: every card of the same thing in a chat shows its newest revision
// (make_changed repaints them), and a later card of a thing already shown points to the same one.
// Open shows it in the Makes side card (chatContent.js openArtifact / openDesignTab). Styles: ../css/chat-deliverable.css.
import { api, el } from './api.js';
import { fileMark } from './chatFileMarks.js';
import { makesFeatures, forgetMakesFeatures } from './makesFeatures.js';
import { deliverableKind, kindAction, revisionLine, videoLength, firstPage, stateView } from './chatDeliverableModel.js';

/** Whether the cards are on (read once per page, makesFeatures.js). */
export const deliverablesOn = () => makesFeatures().then(found => !!found.deliverable_cards);
export function _forgetDeliverables() { forgetMakesFeatures(); }

// The chat's cards by artifact key ("make:<id>", "design:<id>", "video:<id>"), so a newer revision repaints them all.
// Held weakly (2026-12-18): the card keeps its own paint, so a card whose chat view is gone can be freed; held
// strongly, every card ever drawn kept its whole chat view in memory.
const shown = new Map();
function remember(key, card, paint) {
  let set = shown.get(key);
  if (!set) shown.set(key, set = new Set());
  const ref = new WeakRef(card);
  card._paint = paint;
  set.add(ref);
  return () => set.delete(ref);
}
document.addEventListener('kairos:make-changed', event => {
  const id = event.detail?.makeId;
  const set = shown.get(`make:${id}`);
  for (const ref of set || []) { const card = ref.deref(); if (card) card._paint(); else set.delete(ref); }
});

// The make drafts in flight (the live feed's make_draft packets, chatStream.js): a card of a make still being written shows
// Starting with Stop; a card of a make being changed shows its newest revision as a Draft (Designs/Chats 5A).
const writing = new Map();   // callId -> { sessionId, tool, makeId }
document.addEventListener('kairos:make-draft', event => {
  const p = event.detail || {}, id = typeof p.callId === 'string' ? p.callId : '';
  if (!id) return;
  if (p.phase === 'done' || p.phase === 'dropped') { const was = writing.get(id); writing.delete(id); if (was) for (const set of shown.values()) for (const ref of set) ref.deref()?._paint?.(); return; }
  const was = writing.get(id) || { sessionId: p.sessionId || '', tool: String(p.tool || ''), makeId: '' };
  if (p.meta?.make_id) was.makeId = String(p.meta.make_id);
  writing.set(id, was);
  for (const set of shown.values()) for (const ref of set) ref.deref()?._paint?.();
});
const draftOf = (makeId, sessionId) => [...writing.values()].find(d => (d.makeId === makeId || (!d.makeId && d.tool === 'make_create' && !makeId)) && (!d.sessionId || d.sessionId === sessionId));

const button = (text, gold, onclick) => el('button', { type: 'button', class: `dv-btn${gold ? ' is-gold' : ''}`, text, onclick });
const PLAY = '<svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="currentColor"><path d="M8 5.5v13l11-6.5z"/></svg>';

function shell({ kind, title, label }) {
  const view = el('div', { class: `dv-view is-${kind}`, 'aria-hidden': 'true' }, [el('span', { class: 'dv-placeholder' }, [
    el('span', { class: 'dv-bar' }), el('span', { class: 'dv-bar' }), el('span', { class: 'dv-bar is-short' })])]);
  const line = el('span', { class: 'dv-kind', text: revisionLine({ kind, starting: true }) });
  const status = el('span', { class: 'dv-status' });
  const name = el('strong', { class: 'dv-name', text: title });
  const actions = el('span', { class: 'dv-actions' });
  const card = el('div', { class: 'dv-card', role: 'group', 'aria-label': `${label}: ${title}`, 'data-kind': kind }, [view,
    el('div', { class: 'dv-text' }, [el('span', { class: 'dv-line' }, [line, el('span', { class: 'dv-gap' }), status]),
      el('span', { class: 'dv-line' }, [name, el('span', { class: 'dv-gap' }), actions])])]);
  return { card, view, line, status, name, actions };
}
function setStatus(node, mark, words) {
  node.replaceChildren(...(mark ? [fileMark(mark, { size: 13 })] : []), el('span', { text: words }));
}
// The thing could not be read: gone for good only when the server says so; anything else is read again with Retry.
function notRead({ line, status, actions }, error, again) {
  const missing = /^404\b/.test(error?.message || '');
  line.textContent = missing ? 'NO LONGER AVAILABLE' : 'COULD NOT LOAD';
  status.replaceChildren(); actions.replaceChildren(...(missing ? [] : [button('Retry', false, again)]));
}
function frame(inner) {
  return el('span', { class: 'dv-window' }, [el('span', { class: 'dv-window-bar' }, [el('i'), el('i'), el('i')]), el('span', { class: 'dv-window-body' }, [inner])]);
}

/** A make's card: `open(card)` shows it in the Makes side card, `opened()` is that pane's step control after opening. */
export function makeCard({ sessionId, makeId, title, open }) {
  const parts = shell({ kind: 'document', title, label: 'Make' });
  const { card, view, line, status, name, actions } = parts;
  let make = null, ticket = 0;
  const openIt = () => open(card);
  async function paint() {
    const mine = ++ticket;
    try { make = await api(`/api/makes/${makeId}`, { toast: false }); } catch (error) {
      if (mine !== ticket) return;
      // Not there yet while the model is still writing it: Starting, with Stop (the same stop as the chat's).
      if (/^404\b/.test(error?.message || '') && writing.size && [...writing.values()].some(d => d.tool === 'make_create' && (!d.sessionId || d.sessionId === sessionId))) {
        const v = stateView({ state: 'starting', kind: card.dataset.kind });
        line.textContent = v.line; setStatus(status, v.mark, v.status);
        actions.replaceChildren(button('Stop', false, () => api('/api/chat/live/stop', { method: 'POST', body: JSON.stringify({ session_id: sessionId }), toast: false }).catch(() => null)));
        card.dataset.state = 'starting'; return;
      }
      delete card.dataset.state; notRead(parts, error, () => paint()); return;
    }
    if (mine !== ticket) return;
    delete card.dataset.state;
    const kind = deliverableKind(make.type);
    card.dataset.kind = kind; view.className = `dv-view is-${kind}`;
    const newest = make.versions?.find(v => v.n === make.latest) || {};
    line.textContent = revisionLine({ kind, latest: make.latest, named: !!newest.name });
    setStatus(status, 'passed', make.latest > 1 ? `Saved · ${make.latest} revisions` : 'Saved');
    name.textContent = make.title || title;
    card.setAttribute('aria-label', `${kind[0].toUpperCase()}${kind.slice(1)}: ${make.title || title}`);
    const second = kindAction(kind);
    const extra = second === 'Export'
      ? el('a', { class: 'dv-btn', text: 'Export', href: `/api/makes/${makeId}/download`, download: '' })
      : second === 'Compare' ? button('Compare', false, async () => { await open(card); document.querySelector('.makes-step-prev:not([disabled])')?.click(); })
        : button(second, false, openIt);
    if (second === 'Compare' && make.latest < 2) { extra.disabled = true; extra.title = 'Only one revision so far'; }
    actions.replaceChildren(extra, button('Open', true, openIt));
    card.querySelectorAll('.dv-label, .dv-failed').forEach(node => node.remove());
    if (draftOf(makeId, sessionId) && make.latest >= 1) {
      // The model is changing it: the picture stays and says Draft; only Open is offered until the revision lands.
      const v = stateView({ state: 'draft', kind, latest: make.latest });
      line.textContent = v.line; setStatus(status, v.mark, v.status); actions.replaceChildren(button('Open', true, openIt));
      card.dataset.state = 'draft';
    }
    await paintView(kind, mine);
    if (card.dataset.state === 'draft') view.append(el('span', { class: 'dv-label', text: 'Draft' }));
  }
  async function paintView(kind, mine) {
    if (kind === 'code' && make.type === 'app') {
      const picture = el('img', { class: 'dv-shot', alt: '', src: `/api/makes/${makeId}/thumb?v=${make.latest}` });
      picture.onerror = async () => {
        // No picture is not a failure: without the desktop app nothing draws one. Only a picture the server says failed is.
        const failed = make.latest > 1 && !picture.dataset.fallback
          && await api(`/api/makes/${makeId}/thumb?v=${make.latest}`, { toast: false }).then(() => false, error => /^404: The picture failed/.test(error?.message || ''));
        if (mine !== ticket || !picture.parentNode) return;
        // The newest revision would not render: the last good one stays with a line that says so, and Retry (Designs/Chats 5A).
        if (failed) {
          picture.dataset.fallback = '1'; picture.src = `/api/makes/${makeId}/thumb?v=${make.latest - 1}`;
          const v = stateView({ state: 'failed', kind, latest: make.latest - 1, draft: make.latest });
          card.dataset.state = 'failed'; line.textContent = v.line; setStatus(status, v.mark, v.status);
          actions.replaceChildren(button('Retry', false, () => paint()), button('Open', true, openIt));
          card.querySelectorAll('.dv-failed').forEach(node => node.remove());
          card.querySelector('.dv-text').append(el('span', { class: 'dv-failed', role: 'status', text: v.note }));
        } else picture.replaceWith(el('span', { class: 'dv-window-empty', text: make.title || title }));
      };
      view.replaceChildren(frame(picture));
    } else if (kind === 'design' && make.type === 'diagram') {
      // A diagram is SVG: drawn as an image, so nothing in it runs.
      let text = '';
      try { text = (await api(`/api/makes/${makeId}/versions/${make.latest}`, { toast: false })).content || ''; } catch { /* placeholder */ }
      if (mine !== ticket || !/<svg[\s>]/i.test(text)) return;
      const picture = el('img', { class: 'dv-picture is-diagram', alt: '', src: `data:image/svg+xml;charset=utf-8,${encodeURIComponent(text)}` });
      picture.onerror = () => picture.remove();
      view.replaceChildren(picture);
    } else {
      let text = '';
      try { text = (await api(`/api/makes/${makeId}/versions/${make.latest}`, { toast: false })).content || ''; } catch { /* the card keeps its placeholder */ }
      if (mine !== ticket) return;
      if (kind === 'code') view.replaceChildren(frame(el('pre', { class: 'dv-source', text: text.split('\n').slice(0, 9).join('\n') })));
      else {
        const page = firstPage(text, make.title || title);
        view.replaceChildren(el('span', { class: 'dv-page' }, [el('span', { class: 'dv-page-title', text: page.title }),
          ...page.lines.map(item => el('span', { class: item.heading ? 'dv-page-head' : 'dv-page-line', text: item.text }))]));
      }
    }
  }
  card._forget = remember(`make:${makeId}`, card, paint);
  card.dataset.make = makeId;
  paint();
  return card;
}

/** A design's card: the first board's picture; Compare and Open both open it beside the chat. */
export function designCard({ designId, title, open }) {
  const parts = shell({ kind: 'design', title, label: 'Design' }), { card, view, line, status, name, actions } = parts;
  card.dataset.design = designId;
  const paint = () => api(`/api/designs/${designId}`, { toast: false }).then(design => {
    const boards = Object.keys(design.boards || {}), first = design.first_board || boards[0];
    name.textContent = design.title || title;
    line.textContent = revisionLine({ kind: 'design', latest: Math.max(1, Number(design.version) || 1) });
    setStatus(status, 'passed', `${boards.length} board${boards.length === 1 ? '' : 's'}`);
    if (first) {
      const picture = el('img', { class: 'dv-picture', alt: '', src: `/api/designs/${designId}/boards/${encodeURIComponent(first)}/thumb` });
      picture.onerror = () => picture.remove();
      view.replaceChildren(picture);
    }
    actions.replaceChildren(button('Compare', false, () => open(card)), button('Open', true, () => open(card)));
  }).catch(error => notRead(parts, error, paint));
  paint();
  return card;
}

/** A video's card: its frame with a play button and the length; Studio opens it there, Open plays the newest render. */
export function videoCard({ videoId, title, studio }) {
  const parts = shell({ kind: 'video', title, label: 'Video' }), { card, view, line, status, name, actions } = parts;
  card.dataset.video = videoId;
  const paint = () => Promise.all([api(`/api/videos/${videoId}`, { toast: false }), api('/api/system/custom-tabs', { toast: false }).catch(() => [])]).then(async ([project, tabs]) => {
    const on = tabs.some(tab => tab.id === 'studio');
    name.textContent = project.title || title;
    line.textContent = revisionLine({ kind: 'video', latest: Number(project.cut || project.revision || 1) || 1 });
    const play = el('span', { class: 'dv-play' }); play.innerHTML = PLAY;
    const length = el('span', { class: 'dv-length', text: videoLength(project) });
    let render = '';
    try {
      const resources = await api(`/api/tab-studio/videos/${videoId}/resources`, { toast: false });
      if (resources.thumbnail) view.replaceChildren(el('img', { class: 'dv-picture', alt: '', src: `/api/videos/${videoId}/renders/${resources.thumbnail}` }));
      render = (resources.renders || []).filter(file => /\.mp4$/.test(file)).at(-1) || '';
    } catch { /* Studio may be off: the frame stays a placeholder */ }
    view.append(play, length);
    setStatus(status, render ? 'passed' : null, render ? 'Rendered' : 'Not rendered yet');
    const openIt = () => {
      if (!render) { studio(on); return; }
      view.replaceChildren(el('video', { src: `/api/videos/${videoId}/renders/${render}`, controls: true, autoplay: true, 'aria-label': `Play ${project.title || title}` }));
      view.removeAttribute('aria-hidden');
    };
    actions.replaceChildren(button(on ? 'Studio' : 'Turn on Studio', false, () => studio(on)), button('Open', true, openIt));
  }).catch(error => notRead(parts, error, paint));
  paint();
  return card;
}
