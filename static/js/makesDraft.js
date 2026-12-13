// A make the model is still writing (Makes unit C, 2026-11-30). The live feed carries `make_draft` packets keyed by tool
// call id (core/make_drafts.py, services/chat_live.py): start, text pieces, written, then done or dropped. This file turns
// them into a draft in the Makes pane:
//
//   start    the pane opens with a draft make (quietly: focus stays in the composer), its Code view empty
//   text     the Code view grows, line by line, as plain text (never rendered, never run: it is model output)
//   written  the model finished writing; the tool is running
//   done     the tool ran: the pane shows what it made or changed (its stored version, Preview in the sandbox as usual)
//            and the draft goes; when it made nothing, the pane goes back to what it showed before
//   dropped  the turn ended first (stopped or failed): the draft goes and the pane goes back to what it showed before
//
// A draft is never stored: not on the server, and never in the pane's saved state. A missed packet (a gap in `seq`, which
// a viewer that fell behind can get) stops the live view, which says so; the stored version still shows when it is done.
// A turn that ends without its done or dropped packet (the feed dropped it) ends its drafts too.
//
// chatContent.js owns the pane; it hands this file four small hooks (installMakesDrafts).
import { api, el } from './api.js';
import { subscribeAll } from './chatStream.js';
import { MAKE_BADGES } from './makesViewer.js';

const drafts = new Map();   // callId -> draft
const kb = n => (n < 1024 ? `${n} bytes` : `${(n / 1024).toFixed(1)} KB`);
const MAX_SHOWN = 512 * 1024;

/**
 * hooks:
 *   current()                      the chat on screen (null when no desktop chat is showing)
 *   open(sessionId, key, name, badge)  a draft make in the pane, shown without taking focus; null when it cannot open
 *   finish(tab, url, name)         the tool made or changed `url`: show it (quietly) and close the draft
 *   close(tab)                     close the draft; the pane shows what it showed before (or closes, if it was closed)
 *   nameOf(url)                    the name of an open make, for a draft that changes it
 */
export function installMakesDrafts(hooks) {
  document.addEventListener('kairos:make-draft', event => onPacket(hooks, event.detail || {}));
  // The turn ended, or a newer turn of the chat started or ended: any draft of an earlier turn is over (its done or
  // dropped packet, and even its turn's end, may have been skipped by a viewer that fell behind: review L4).
  subscribeAll((sessionId, entry) => {
    for (const draft of [...drafts.values()]) if (draft.sessionId === sessionId && turnOver(draft, entry)) end(hooks, draft, null);
  });
}

// Is this draft's turn over, going by the chat's live entry (chatStream.js)?
export function turnOver(draft, entry) {
  if (!entry) return true;
  if (entry.turnId && draft.turnId && entry.turnId !== draft.turnId) return true;   // another turn: this one is over
  return entry.status !== 'processing';
}

function onPacket(hooks, packet) {
  const callId = typeof packet.callId === 'string' ? packet.callId.slice(0, 200) : '';
  if (!callId || !Number.isInteger(packet.seq)) return;
  let draft = drafts.get(callId);
  if (!draft) {
    // Only a draft's first packet opens it, and only for the chat on screen.
    if (packet.phase !== 'start' || packet.seq !== 1 || !packet.sessionId || packet.sessionId !== hooks.current()) return;
    draft = { callId, sessionId: packet.sessionId, turnId: packet.turnId || '', tool: String(packet.tool || ''), seq: 1, meta: {},
      text: '', size: 0, gap: false, written: false, tab: null, lines: null };
    drafts.set(callId, draft);
    applyMeta(draft, packet.meta);
    draft.tab = hooks.open(draft.sessionId, callId, nameFor(hooks, draft), badgeFor(draft));
    if (!draft.tab) { drafts.delete(callId); return; }
    mount(draft);
    paintDetail(draft);
    learnName(hooks, draft);
    return;
  }
  if (packet.sessionId !== draft.sessionId) return;
  if (packet.seq <= draft.seq) return;                    // a repeat
  if (packet.seq !== draft.seq + 1) draft.gap = true;    // something was skipped: stop growing the live view
  draft.seq = packet.seq;
  if (packet.meta) { applyMeta(draft, packet.meta); retitle(hooks, draft); learnName(hooks, draft); }
  if (packet.phase === 'text' && typeof packet.text === 'string' && !draft.gap) append(draft, packet.text, !!packet.truncated);
  else if (packet.phase === 'written') draft.written = true;
  else if (packet.phase === 'done') {
    const id = /^[a-f0-9]{12}$/;
    const url = id.test(packet.makeId || '') ? `/makes/${packet.makeId}` : id.test(packet.designId || '') ? `/designs/${packet.designId}` : null;
    end(hooks, draft, packet.ok ? url : null);
    return;
  } else if (packet.phase === 'dropped') { end(hooks, draft, null); return; }
  paintDetail(draft);
}

function applyMeta(draft, meta) {
  if (!meta || typeof meta !== 'object') return;
  for (const key of ['title', 'type', 'language', 'make_id', 'design_id']) if (typeof meta[key] === 'string') draft.meta[key] = meta[key].slice(0, 200);
}

// A new version of a make that is not open: its stored title and type name the draft (read once, as any make's are).
function learnName(hooks, draft) {
  const makeId = draft.meta.make_id;
  if (draft.tool !== 'make_update' || draft.known || !/^[a-f0-9]{12}$/.test(makeId || '')) return;
  draft.known = {};
  api(`/api/makes/${makeId}`).then(meta => {
    draft.known = { title: String(meta?.title || '').slice(0, 200), type: String(meta?.type || '') };
    retitle(hooks, draft);
  }).catch(() => { /* named "Make" until its title comes */ });
}

function nameFor(hooks, draft) {
  const { title, make_id: makeId } = draft.meta;
  if (title) return title;
  if (draft.tool === 'make_update' && /^[a-f0-9]{12}$/.test(makeId || '')) return hooks.nameOf(`/makes/${makeId}`) || draft.known?.title || 'Make';
  return { make_create: 'New make', make_update: 'Make', design_create: 'New design', design_add_board: 'New board' }[draft.tool] || 'Draft';
}
function badgeFor(draft) {
  if (draft.tool.startsWith('design_')) return 'Design';
  // The type is the model's word: only a real make type names the badge (review L6a: never "constructor" and the like).
  const type = draft.meta.type || draft.known?.type;
  return typeof type === 'string' && Object.hasOwn(MAKE_BADGES, type) ? MAKE_BADGES[type] : 'Make';
}
function retitle(hooks, draft) {
  const tab = draft.tab;
  if (!tab?.container.isConnected) return;
  const name = nameFor(hooks, draft);
  tab.name = name; tab.title.textContent = name; tab.badge.textContent = badgeFor(draft);
  tab.container.setAttribute('aria-label', name);
}

// The Code view, as the stored Code view draws it (line numbers, artifact-source), built line by line as text arrives.
function mount(draft) {
  const { content } = draft.tab;
  draft.lines = el('pre', { class: 'artifact-source artifact-lines makes-draft-source', 'aria-label': 'What the model is writing' });
  draft.line = null;
  newLine(draft);
  content.replaceChildren(draft.lines);
  content.classList.add('is-draft');
  // Preview comes from the stored version only: while writing there is Code alone.
  content.views = { mode: 'code', can: { preview: false, code: true }, set() {} };
  content.copyText = () => draft.text;
  content.dispatchEvent(new CustomEvent('artifact-views', { bubbles: true }));
}

function newLine(draft) {
  const n = draft.lines.childElementCount + 1;
  const code = el('code');
  code.append(document.createTextNode(''));
  draft.lines.append(el('span', { class: 'artifact-line' }, [el('span', { class: 'artifact-line-number', text: String(n), 'aria-hidden': 'true' }), code]));
  draft.line = code.firstChild;
}

// The text is counted at once (copy, the size note) but written to the page once a frame: each packet used to read the
// scroll position, add its lines and move the scroll, forcing a layout per packet.
function append(draft, text, truncated) {
  if (!draft.tab?.container.isConnected || draft.size >= MAX_SHOWN) return;
  text = text.slice(0, MAX_SHOWN - draft.size).replace(/\r\n?/g, '\n');
  draft.text += text; draft.size += text.length;
  draft.truncated = draft.truncated || truncated;
  draft.queued = (draft.queued || '') + text;
  if (draft.writing) return;
  // A hidden window draws no frames, so a short timer is the backstop.
  const run = () => writeQueued(draft);
  draft.writing = { raf: requestAnimationFrame(run), timer: setTimeout(run, 100) };
}
function stopWriting(draft) {
  if (!draft.writing) return;
  cancelAnimationFrame(draft.writing.raf); clearTimeout(draft.writing.timer); draft.writing = null;
}
function writeQueued(draft) {
  if (!draft.writing) return;
  stopWriting(draft);
  const text = draft.queued || ''; draft.queued = '';
  if (!text || !draft.tab?.container.isConnected) return;
  const { content } = draft.tab;
  // Follow the end while the person is at the end; leave them where they are if they scrolled up to read.
  const follow = content.scrollHeight - content.scrollTop - content.clientHeight < 48;
  const parts = text.split('\n');
  parts.forEach((part, index) => {
    if (index) newLine(draft);
    if (part) draft.line.appendData(part);
  });
  if (follow) content.scrollTop = content.scrollHeight;
}

function paintDetail(draft) {
  const tab = draft.tab;
  if (!tab?.container.isConnected) return;
  const doing = draft.written ? 'Saving' : 'Writing';
  const size = draft.size ? ` · ${kb(draft.size)}` : '';
  const note = draft.gap ? ' · Live view fell behind' : draft.truncated ? ' · Too long to show live' : ' · Preview when done';
  tab.detail.textContent = `${doing}…${size}${note}`;
  // The whole sentence for the tooltip and screen readers; the line itself stays short enough for a 450px pane.
  tab.detail.title = draft.gap || draft.truncated ? 'The result shows here when it is done.' : 'Preview shows when the model has finished writing.';
  tab.container.dataset.draftState = draft.written ? 'written' : 'writing';
}

function end(hooks, draft, url) {
  if (drafts.get(draft.callId) !== draft) return;
  drafts.delete(draft.callId); stopWriting(draft);
  if (!draft.tab?.container.isConnected) return;  // the person closed it already
  if (url) hooks.finish(draft.tab, url, nameFor(hooks, draft));
  else hooks.close(draft.tab);
}
