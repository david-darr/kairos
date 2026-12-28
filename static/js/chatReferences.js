// Composer @ picker. Selected IDs stay separate from the visible draft and
// are resolved again by the server when the message is sent.
import { api, toast } from './api.js';
import { isComposingKey } from './composerKeyboard.js';
import { agentAvatar } from './agentHandoff.js';
import { APP, CONNECT, NEEDS, addAppChips, appsOn, fillRow, mountAppChips } from './chatApps.js';
import { openConnector } from './connectorOpen.js';
import { bindReviewComposer, reviewsChanged, reviewKey, openReview } from './artifactReview.js';

export { addAppChips };
const MAX_REFERENCES = 5;
const KINDS = { [APP]: 'App', file: 'File', note: 'Vault note', chat: 'Chat', agent: 'Agent', skill: 'Skill', tool: 'Tool', automation: 'Automation', document: 'Document', artifact_comment: 'Comment', design_comment: 'Design', make_error: 'App error', make_message: 'App message', make_change: 'Change' };
// Selected or pinned design elements (designSelection.js) count with artifact comments, not references; so does an app's error
// sent by "Try fixing" in the Makes pane (make_error, 2026-11-29: the server re-reads the make and fences the error text), and
// a message an app sent (make_message: the app's words, fenced by the server, never put in the draft as the person's own),
// and the make a change is asked for beside the chat (make_change: which one, which version, and what may change in it).
const isComment = kind => kind === 'artifact_comment' || kind === 'design_comment' || kind === 'make_error' || kind === 'make_message' || kind === 'make_change';
const designKey = item => JSON.stringify([item.design_id, item.board, item.element_ids, item.comment || '', item.point || null]);
const makeErrorKey = item => JSON.stringify([item.kind, item.make_id, item.version, item.error ?? item.text]);
const makeChangeKey = item => JSON.stringify([item.kind, item.make_id, item.version, item.scope || null]);
const GROUPS = { [APP]: 'Apps', agent: 'Agents', skill: 'Skills', tool: 'Tools', automation: 'Automations', document: 'Documents', file: 'Files', note: 'Notes', chat: 'Chats' };
// The word on a reference card's tile: short enough for 40 px.
const TILE_WORDS = { file: 'FILE', note: 'VAULT', chat: 'CHAT', skill: 'SKILL', tool: 'TOOL', automation: 'AUTO', document: 'DOC', artifact_comment: 'NOTE', design_comment: 'DESIGN', make_error: 'ERROR', make_message: 'APP', make_change: 'CHANGE' };
let pickerNumber = 0;

export function renderReferenceChips(references = []) {
  const chips = document.createElement('div');
  chips.className = 'chat-reference-chips';
  chips.setAttribute('aria-label', 'Message references');
  for (const item of references) {
    if (!KINDS[item.kind] || item.kind === 'artifact_comment' || item.kind === APP) continue;   // an app sits in the message's own line (addAppChips)
    const chip = document.createElement('span');
    chip.className = 'chat-reference-chip';
    if (item.kind === 'agent') chip.append(agentAvatar(item.label, item.color, item.id, item.avatar_spec, 20));
    const label = document.createElement('span');
    label.textContent = `${KINDS[item.kind]} · ${item.label}`;
    chip.append(label);
    chips.append(chip);
  }
  return chips;
}

/** `composer`: what else the main chat's box offers the panes beside it (artifactReview.js reviewComposer): `empty()` and `send()`. */
export function mountChatReferences(input, inputTop, getSessionId, composer = {}) {
  const list = document.createElement('div');
  list.className = 'chat-reference-picker';
  list.id = `chat-reference-picker-${++pickerNumber}`;
  list.setAttribute('role', 'listbox');
  list.setAttribute('aria-label', 'References');
  list.hidden = true;
  inputTop.append(list);
  input.setAttribute('aria-controls', list.id);

  const chips = document.createElement('div');
  chips.className = 'chat-reference-chips';
  chips.setAttribute('aria-label', 'Selected references');
  inputTop.append(chips);
  inputTop.classList.add('has-references');  // the input takes a row of its own above the chips (chat.css)

  let selected = [];
  let results = [];
  let active = 0;
  let range = null;
  let timer = null;
  let requestNumber = 0;
  let typed = false;   // letters after the @ of the list that is open
  let filterKind = null;
  // Connected apps in the list (host feature chat_app_results): "@" alone offers Apps, then Bots, then Connect an app, as drawn;
  // a letter after it searches every kind, and the + menu still opens each kind on its own.
  let withApps = false;
  appsOn().then(on => { withApps = on; });

  const key = item => item.kind === 'artifact_comment' ? reviewKey(item) : item.kind === 'design_comment' ? designKey(item) : item.kind === 'make_error' || item.kind === 'make_message' ? makeErrorKey(item) : item.kind === 'make_change' ? makeChangeKey(item) : `${item.kind}:${item.session_id || ''}:${item.id}`;
  const getSelected = () => selected.map(item => item.kind === 'artifact_comment'
    ? { kind: item.kind, url: item.url, comment: item.comment, picks: [...item.picks], label: item.label }
    : item.kind === 'make_message'
    ? { kind: item.kind, make_id: item.make_id, version: item.version, text: item.text, label: item.label }
    : item.kind === 'make_change'
    ? { kind: item.kind, make_id: item.make_id, version: item.version, ...(item.scope ? { scope: { ...item.scope } } : {}), label: item.label }
    : item.kind === 'make_error'
    ? { kind: item.kind, make_id: item.make_id, version: item.version, error: item.error, label: item.label }
    : item.kind === 'design_comment'
    ? { kind: item.kind, design_id: item.design_id, board: item.board, element_ids: [...(item.element_ids || [])], point: item.point || null, comment: item.comment || '', comment_id: item.comment_id || null, label: item.label }
    : { kind: item.kind, id: item.id, session_id: item.session_id, label: item.label, color: item.color, avatar_spec: item.avatar_spec,
      ...(item.kind === APP ? { account: item.account, mark: item.mark } : {}) });
  const hide = () => {
    const wasOpen = !list.hidden;
    clearTimeout(timer);
    requestNumber++;
    list.hidden = true;
    list.replaceChildren();
    results = [];
    range = null;
    filterKind = null;
    if (input.getAttribute('aria-activedescendant')?.startsWith(list.id)) input.removeAttribute('aria-activedescendant');
    if (wasOpen) input.setAttribute('aria-expanded', 'false');
  };
  const paintChips = () => {
    chips.replaceChildren();
    apps.paint(selected.filter(item => item.kind === APP));
    for (const item of selected) {
      if (item.kind === APP) continue;   // in the prompt's own line (chatApps.js)
      const chip = document.createElement('span');
      chip.className = 'chat-reference-chip';
      if (item.kind === 'agent') chip.append(agentAvatar(item.label, item.color, item.id, item.avatar_spec, 20));
      else {
        // The card's tile in the prompt bar (prompt-bar.css shows it there only): the kind as a word, drawn from data-word.
        const tile = document.createElement('i');
        tile.className = 'chat-reference-tile'; tile.setAttribute('aria-hidden', 'true');
        tile.dataset.word = TILE_WORDS[item.kind] || 'ITEM';
        chip.append(tile);
      }
      const label = document.createElement(item.kind === 'artifact_comment' ? 'button' : 'span');
      if (item.kind === 'artifact_comment') {
        chip.classList.add('artifact-comment-chip'); label.type = 'button'; label.className = 'artifact-comment-open';
        label.title = `${item.label}\n${item.comment}`;
        const name = document.createElement('span'), comment = document.createElement('span');
        name.textContent = item.label; comment.textContent = item.comment;
        label.append(name, comment);
        label.addEventListener('click', () => openReview(item, getSessionId(), label).catch(error => toast(error.message, 'error')));
      } else if (item.kind === 'design_comment') {
        chip.classList.add('design-select-chip'); label.textContent = `${KINDS[item.kind]} · ${item.label}`;
        label.title = item.comment || 'Selected on the design; say in your message what to change.';
      } else {
        // Kind and name as their own pieces, so the bar can draw a card (name over kind, David 2026-12-16); the text stays "Kind · name".
        label.className = 'chat-reference-label';
        chip.dataset.kind = item.kind;
        const kind = document.createElement('span'), sep = document.createElement('span'), name = document.createElement('span');
        kind.className = 'chat-reference-kind-word'; sep.className = 'chat-reference-sep'; name.className = 'chat-reference-name';
        kind.textContent = KINDS[item.kind]; sep.textContent = ' · '; name.textContent = item.label; name.title = item.label;
        label.append(kind, sep, name);
        // An app's message: its words show here for the person, never in the label the message text carries (review N2).
        if (item.kind === 'make_message') label.title = item.text;
      }
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.textContent = '×';
      remove.setAttribute('aria-label', `Remove ${item.label}`);
      remove.addEventListener('click', () => {
        drop(item);
        input.focus();
      });
      chip.append(label, remove);
      chips.append(chip);
    }
  };
  const drop = item => {
    selected = selected.filter(ref => key(ref) !== key(item));
    paintChips();
    reviewsChanged();
  };
  const apps = mountAppChips(input, inputTop, drop);
  const clear = () => { selected = []; paintChips(); hide(); reviewsChanged(); };
  const add = (item, previous = null) => {
    if (!KINDS[item.kind]) return false;
    const index = previous ? selected.findIndex(ref => key(ref) === key(previous)) : -1;
    if (index < 0 && selected.some(ref => key(ref) === key(item))) return true;
    const comment = isComment(item.kind);
    if (index < 0 && selected.filter(ref => isComment(ref.kind) === comment).length >= (comment ? 10 : MAX_REFERENCES)) {
      toast(comment ? 'Add at most 10 comments or selections per message' : 'Select at most 5 references', 'error'); return false;
    }
    if (index < 0) selected.push(item); else selected[index] = item;
    paintChips();
    reviewsChanged(); return true;
  };
  const choose = item => {
    if (!range) return;
    const before = input.value.slice(0, range.start);
    const after = input.value.slice(range.end);
    input.value = before + after;
    input.setSelectionRange(before.length, before.length);
    const settings = item.kind === CONNECT.kind ? ['', { add: true }] : item.kind === APP && NEEDS[item.state] ? [item.id] : null;
    if (!settings) add(item);
    hide();
    input.dispatchEvent(new Event('input'));
    if (settings) openConnector(...settings); else input.focus();
  };
  // With apps in it the list is as wide as the prompt bar itself, not only as the words' own column in it (board Mention).
  const placeList = () => {
    const from = withApps && !list.hidden && input.closest('.chat-input-bar, .side-chat-composer'), within = list.offsetParent;
    if (!from || !within) { list.style.left = list.style.right = ''; return; }
    const own = within.getBoundingClientRect(), wide = from.getBoundingClientRect();
    list.style.left = `${wide.left - own.left - within.clientLeft}px`;
    list.style.right = `${own.right - wide.right - (own.width - within.clientWidth - within.clientLeft)}px`;
  };
  const paintResults = () => {
    list.replaceChildren();
    list.classList.toggle('is-apps', withApps);
    if (!results.some(item => item.kind !== CONNECT.kind) && (!withApps || typed || filterKind)) {
      const empty = document.createElement('div');
      empty.className = 'chat-reference-empty';
      empty.textContent = filterKind === 'skill' ? 'No matching skills. Add skills in Tool Store.' : 'No matching references';
      list.append(empty);
    }
    let group = null, previousKind = null;
    results.forEach((item, index) => {
      if (item.kind !== previousKind) {
        group = document.createElement('div');
        group.setAttribute('role', 'group');
        const title = withApps && item.kind === 'agent' ? 'Bots' : GROUPS[item.kind] || CONNECT.label;
        group.setAttribute('aria-label', title);
        const heading = document.createElement('div');
        heading.className = 'chat-reference-heading';
        heading.setAttribute('aria-hidden', 'true');
        heading.textContent = title;
        if (item.kind === CONNECT.kind) group.className = 'chat-at-connect'; else group.append(heading);
        list.append(group);
        previousKind = item.kind;
      }
      const button = document.createElement('button');
      button.type = 'button';
      button.id = `${list.id}-option-${index}`;
      button.className = 'chat-reference-option';
      button.setAttribute('role', 'option');
      button.setAttribute('aria-selected', String(index === active));
      if (withApps) fillRow(button, item);
      else {
        const kind = document.createElement('span');
        kind.className = 'chat-reference-kind';
        kind.textContent = KINDS[item.kind];
        if (item.kind === 'agent') kind.prepend(agentAvatar(item.label, item.color, item.id, item.avatar_spec, 20));
        const name = document.createElement('span');
        name.className = 'chat-reference-name';
        name.textContent = item.label;
        const detail = document.createElement('span');
        detail.className = 'chat-reference-detail';
        detail.textContent = item.detail || '';
        button.append(kind, name, detail);
      }
      button.addEventListener('mousedown', event => event.preventDefault());
      button.addEventListener('click', () => choose(item));
      group.append(button);
    });
    list.hidden = false;
    placeList();
    input.setAttribute('aria-expanded', 'true');
    if (results.length) input.setAttribute('aria-activedescendant', `${list.id}-option-${active}`);
    else input.removeAttribute('aria-activedescendant');
  };
  const update = event => {
    clearTimeout(timer);
    if (event?.detail?.restored) { requestNumber++; hide(); return; }   // words put back (chatDrafts.js), not typed
    const before = input.value.slice(0, input.selectionStart);
    const match = /(^|\s)@([^@\n]{0,80})$/.exec(before);
    if (!match || selected.filter(ref => !isComment(ref.kind)).length >= MAX_REFERENCES || input.selectionStart !== input.selectionEnd) {
      requestNumber++;
      hide();
      return;
    }
    range = { start: before.length - match[0].length + match[1].length, end: input.selectionStart };
    const query = match[2].trim();
    const thisRequest = ++requestNumber;
    timer = setTimeout(async () => {
      try {
        const matches = await api(`/api/chat/references?q=${encodeURIComponent(query)}&session_id=${encodeURIComponent(getSessionId() || '')}${filterKind ? `&kind=${encodeURIComponent(filterKind)}` : ''}`);
        if (thisRequest !== requestNumber) return;
        typed = !!query;
        const kinds = withApps && !typed && !filterKind ? [APP, 'agent'] : Object.keys(GROUPS);
        results = kinds.flatMap(kind => matches.filter(item => item.kind === kind && (!filterKind || kind === filterKind) && !selected.some(ref => key(ref) === key(item))).slice(0, kind === APP ? undefined : 4));
        if (withApps && !filterKind) results.push(CONNECT);
        active = 0;
        paintResults();
      } catch {
        if (thisRequest === requestNumber) hide();
      }
    }, 180);
  };
  const onKeydown = event => {
    if (list.hidden || isComposingKey(event)) return;
    if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); requestNumber++; hide(); }
    else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      event.stopPropagation();
      if (!results.length) return;
      active = (active + (event.key === 'ArrowDown' ? 1 : -1) + results.length) % results.length;
      paintResults();
      list.querySelector(`#${list.id}-option-${active}`)?.scrollIntoView({ block: 'nearest' });
    } else if ((event.key === 'Enter' || event.key === 'Tab') && results.length) {
      event.preventDefault();
      event.stopPropagation();
      choose(results[active]);
    }
  };
  const openPicker = ({ kind = null } = {}) => {
    if (input.disabled) return;
    if (selected.filter(ref => !isComment(ref.kind)).length >= MAX_REFERENCES) {
      toast('Select at most 5 references', 'error'); return;
    }
    hide();
    filterKind = GROUPS[kind] ? kind : null;
    const start = input.selectionStart, end = input.selectionEnd;
    const before = input.value.slice(0, start);
    if (!/(^|\s)@([^@\n]{0,80})$/.test(before) || start !== end) {
      const token = (before && !/\s$/.test(before) ? ' ' : '') + '@';
      input.setRangeText(token, start, end, 'end');
      input.dispatchEvent(new Event('input'));
    }
    input.focus();
    update();
  };
  input.addEventListener('input', update);
  input.addEventListener('click', update);
  input.addEventListener('keydown', onKeydown, true);
  const onOutside = event => { if (!inputTop.contains(event.target) && !list.contains(event.target)) hide(); };
  document.addEventListener('pointerdown', onOutside);
  // The artifact pane belongs to the main chat, not an independently mounted
  // side/agent composer. Opening one must not steal the main review draft.
  const releaseReview = input.id === 'chat-input' ? bindReviewComposer({ ...composer, add, getSelected, sessionId: getSessionId }) : () => {};
  return {
    getSelected, add, clear, hide, openPicker,
    dispose() {
      releaseReview();
      clearTimeout(timer);
      requestNumber++;
      document.removeEventListener('pointerdown', onOutside);
      input.removeEventListener('input', update);
      input.removeEventListener('click', update);
      input.removeEventListener('keydown', onKeydown, true);
      input.removeAttribute('aria-controls');
      input.removeAttribute('aria-activedescendant');
      input.removeAttribute('aria-expanded');
      list.remove();
      chips.remove();
      apps.dispose();
    },
  };
}
