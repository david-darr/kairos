// Panels that take over the notch's left card (Kairos Notch build spec, 4a,
// phase 2), drawn to the boards NotchQuestion and NotchError: an approval, a
// question, a terminal pairing (never answered here), an error, recovering
// and done. The notch shell decides which one shows (highest priority
// first); this module only draws one and sends its answer.
//
// Security (spec section 6), all enforced here:
// - Everything a request carries is text (textContent), as permissionPrompt.js.
// - An answer is only ever a deliberate pointer click on a button: a keyboard
//   activation, a synthetic click or a click in the first 400 ms after the
//   panel appears (or the notch opens on it) does nothing. Collapsing, hovering
//   or closing a panel never answers; the server denies on silence.
// - A terminal pairing prompt shows "Open Kairos" only.
// - "Always" states its scope in words and defaults to this chat.
// - An email, a text to somebody or an invitation is allowed here only with who it goes to and its whole text in the
//   panel (outgoing); else in its chat.
// - A second answer (409) or an expired request says so instead of acting.
import { createMascot, KAIROS_SPEC } from './mascot.js';
import { promptBar } from './notchComposerBar.js';

export const CLICK_GUARD_MS = 400;
export const CLI_TOOL = 'kairos_cli_pair';

// A click that may answer: real, from a pointer, and not too soon.
export function acceptsClick(event, shownAt, now = performance.now()) {
  return !!event && event.isTrusted !== false && event.detail > 0 && now - shownAt >= CLICK_GUARD_MS;
}

// The choices an approval offers in the notch: once, always in this chat
// (when the request has a scope), reject. "Always allow" for every chat stays
// in the app, so the notch's Always is this conversation by default. A folder
// grant (core/notch_folders.py) is already once, always and reject.
export function notchChoices(request) {
  const choices = Array.isArray(request?.choices) ? request.choices : [];
  if (!choices.some(choice => choice.scope === 'session') || request.tool === 'folder_access') return choices;
  return choices.filter(choice => choice.scope !== 'forever');
}

// What goes to other people (an email, a text, an invitation) says who it goes to and all of its text, or it is not
// allowed from the notch.
const PANEL_LINES = 8, LINE_UNITS = 38;   // what the panel holds on its narrowest edge (380 px); a wide letter counts twice
const TO = { to: 'To', recipient: 'To', recipients: 'To', cc: 'Cc', bcc: 'Bcc' };
const THERE = { ...TO, phone: 'To', phone_number: 'To', number: 'To', chat: 'To', chat_id: 'To', channel: 'To', channel_id: 'To' };
const EVENT = { summary: 'Event', subject: 'Event', title: 'Event', start: 'Starts', end: 'Ends', location: 'Where' };
const TEXT = ['body', 'text', 'message', 'content', 'description'];
const FROM = { from_account: 'From', from: 'From', account: 'Account', calendar_id: 'Calendar' };   // said unless the title does
const GUEST = /attendee|guest|invitee|participant/i;
const unseen = /(?!\u200d)[\p{Cc}\p{Cf}\u2028\u2029]/u;   // letters that hide or reorder others
const parsed = value => { try { return typeof value === 'string' ? JSON.parse(value) : value; } catch { return null; } };
const plain = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const listed = (value, one) => { const all = (Array.isArray(value) ? value : [value]).map(one); return all.every(v => typeof v === 'string' && v) ? all.join(', ') : null; };
const words = value => listed(value, v => v);
const person = value => listed(value, v => (plain(v) ? v.email || v.address || v.emailAddress?.address : v));
const when = value => (plain(value) ? (value.dateTime || value.date || '') + (value.timeZone ? ` ${value.timeZone}` : '') : words(value) || '').replace(/(\d)T(?=\d)/, '$1 ') || null;
const rows = line => Math.max(1, Math.ceil([...line].reduce((sum, c) => sum + (c.codePointAt(0) >= 0x1100 ? 2 : 1), 0) / LINE_UNITS));
const nameWords = name => name.replace(/([a-z])([A-Z])/g, '$1_$2').toLowerCase().split(/[^a-z0-9]+/);

const CONNECTOR = /^mcp__(?!hive_mind__)/;
// A connector's own tool names: these send, whatever its fields are called; the second kind only when nothing says it reads.
const SENDS = /^(re)?send(?!er)|^(reply|forward|dm|sms|invite|broadcast)$/, NAMES = /^(post|message|email|mail|text|notify|tweet)$/;
// What gives somebody else access to something, by its name: a connector's, and Kairos's own for Google and Microsoft files.
const SHARES = new RegExp('(^|_)(share(?!d|s?_?points?(_|$)|holder)|grant(_|$))'
  + '|(^|_)(add|create|insert|give|set|update|change|assign|allow|transfer)_(\\w+_)?(permissions?|sharing|collaborators?|members?|access|viewers?|editors?|owners?|ownership)(_|$)'
  + '|(^|_)(add|give|assign)_(users?|people|person)(_(to|in)_|$)');
const OWN_SHARES = /^(google_drive_(share|update_permission)|microsoft_files_(share|link))$/;
const WITH = ['email', 'emails', 'email_address', 'emailAddress', 'user_email', 'to', 'recipient', 'recipients', 'collaborator', 'collaborators', 'member', 'members', 'people'];
// What is shared, said so that a person knows it: never a field that may hold an id, and `name` only where it cannot be the person's.
const WHAT = ['filename', 'file_name', 'folder_name', 'path', 'file_path'], ACCESS = ['role', 'access', 'permission', 'access_level'];
const READS = /^(get|list|read|search|find|fetch|view|show|count|check|describe|download|delete|remove|mark)$/;

// The kind of what goes to other people, null when nothing does. A connector whose name says it sends counts with fields
// nobody here knows: outgoing() has no line for them, so it is read in the chat.
function outgoingKind(tool, sent) {
  const name = tool.split('__').pop(), does = nameWords(name), has = list => sent.some(([key]) => list.includes(key));
  if (/_calendar_(invite|cancel)$/.test(name) || (/calendar|event|meeting/i.test(tool) && sent.some(([key]) => GUEST.test(key)))) return 'invitation';
  if (OWN_SHARES.test(name) || (CONNECTOR.test(tool) && SHARES.test(does.join('_')))) return 'share';
  if (/mail|outlook/i.test(tool) && does.some(word => /^(send|reply|forward|schedule|draft)/.test(word))) return 'email';
  if (has(TEXT) && sent.some(([key, value]) => TO[key] && /@/.test(words(value) || ''))) return 'email';
  if (CONNECTOR.test(tool) && does.some(word => SENDS.test(word) || (NAMES.test(word) && !does.some(other => READS.test(other)))))
    return does.includes('invite') ? 'invitation' : 'message';
  return has(TEXT) && has(Object.keys(THERE)) && does.some(word => ['send', 'post', 'reply', 'forward', 'text', 'sms', 'dm', 'message'].includes(word)) ? 'message' : null;
}

// null: it goes to nobody else. Else { kind, lines, whole, to }: `to` is who it goes to, when that much fits; `whole` is
// false when the panel cannot show everything the request says, a request cut short on its way or a field it has no line
// for included.
export function outgoing(request) {
  let tool = String(request?.tool || ''), args = parsed(request?.arguments);
  if (tool === 'kairos_tool_call' && args) { tool = String(args.name || ''); args = parsed(args.arguments); }
  const { event, ...rest } = plain(args) ? args : {};
  const sent = [...Object.entries(rest), ...(plain(event) ? Object.entries(event) : event ? [['event', event]] : [])]
    .filter(([, value]) => !(value === null || value === '' || value === false || (Array.isArray(value) && !value.length)));
  const kind = outgoingKind(tool, sent), name = tool.split('__').pop(), title = String(request?.title || '');
  if (!kind) return null;
  const invitation = kind === 'invitation', who = [], about = [], body = [];
  // What Kairos found before it asked stands first in the request's own words (services/send_guard.py, core/unconfirmed.py).
  const start = { send_email: /^(?:Approval covers |To: )/m, schedule_email: /^1\. /m }[name] || (/^(google|microsoft)_calendar_/.test(name) ? /^This changes /m : null);
  const found = start ? String(request.description || '').split(start)[0].split('\n') : [];
  // A Mac text's title names the chat; its arguments hold only the chat's id. A calendar event's id says nothing to a reader.
  const inTitle = name === 'mac_messages_send' && !/ to this chat by /.test(title);
  let whole = name !== 'mac_messages_send' || inTitle;
  if (/_calendar_cancel$/.test(name)) whole = false;   // who is told is not in the request
  const add = (list, label, text) => { if (text) list.push(`${label}: ${text}`); else whole = false; };
  for (const [key, value] of sent) {
    if (name === 'mac_messages_send' && key === 'chat') continue;
    if (key === 'in_reply_to' || (key === 'send_at' && name === 'schedule_email') || (invitation && (key === 'action' || key === 'event_id')) || (key === 'calendar_id' && value === 'primary')) continue;
    if (invitation && GUEST.test(key)) add(who, key === 'guests' ? 'Guests' : 'Invites', person(value));
    else if (kind === 'share' && WITH.includes(key)) { const people = person(value); add(who, 'With', people?.split(', ').every(one => one.includes('@')) ? people : null); }
    else if (kind === 'share' && (WHAT.includes(key) || (['name', 'title'].includes(key) && nameWords(name).includes('share')))) add(about, 'What', words(value));
    else if (kind === 'share' && ACCESS.includes(key)) add(about, 'Access', words(value));
    else if (invitation && EVENT[key]) add(about, EVENT[key], ['start', 'end'].includes(key) ? when(value) : words(plain(value) ? value.displayName : value));
    else if (!invitation && kind !== 'share' && (kind === 'email' ? TO : THERE)[key]) add(who, THERE[key], words(value));
    else if (key === 'subject') add(about, 'Subject', words(value));
    else if (key === 'attachments') add(about, 'Attached', words(value));
    else if (FROM[key]) { if (!title.includes(value)) add(about, FROM[key], words(value)); }
    else if (TEXT.includes(key) && typeof value === 'string') body.push(...value.split(/\r?\n/));
    else whole = false;
  }
  const lines = [...found, ...who, ...about, ...body].map(line => line.replaceAll('\t', ' ').trimEnd()).filter(Boolean);
  const said = body.some(line => line.trim());
  whole &&= (who.length > 0 || inTitle || (invitation && /@/.test(body.join(' ')))) && (kind === 'share' ? about.some(line => line.startsWith('What: ')) : said || (invitation && about.some(line => line.startsWith('Event: '))))
    && !lines.some(line => unseen.test(line)) && lines.reduce((sum, line) => sum + rows(line), 0) <= PANEL_LINES;
  return { kind, lines, whole, to: !who.some(line => unseen.test(line)) && who.reduce((sum, line) => sum + rows(line), 0) <= 3 ? who : [] };
}

// A line whose long words (an address, a path) may break where the panel ends, so none of it is cut off.
function breakable(text) {
  const line = build('div', 'n-panel-detail');
  for (const part of text.match(/\S{1,16}|\s+/g) || []) line.append(part, build('wbr'));
  return line;
}

export function countdown(expiresAt, now = Date.now()) {
  const left = Math.max(0, Math.round(expiresAt * 1000 - now) / 1000);
  return `${Math.floor(left / 60)}:${String(Math.floor(left % 60)).padStart(2, '0')}`;
}

const RETRY = '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="M20 12a8 8 0 1 1-2.3-5.6M20 4v5h-5"/></svg>';

function build(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

// One panel's frame: Kip, the words, the buttons, and a status line.
function frame({ key, kind, kip, glow, label, role = 'dialog' }) {
  const node = build('section', 'n-panel');
  node.dataset.kind = kind;
  node.setAttribute('role', role);
  node.setAttribute('aria-label', label);
  const face = createMascot({ state: kip, size: 64, spec: KAIROS_SPEC });
  face.classList.add('n-panel-kip');
  const copy = build('div', 'n-panel-copy'), actions = build('div', 'n-panel-actions');
  const note = build('div', 'n-panel-note'); note.setAttribute('role', 'status');
  node.append(face, copy, actions);
  copy.append(note);
  const panel = { key, kind, kip, glow, node, copy, actions, note, face, shownAt: performance.now(), closed: false, timers: [],
    line(className, text) { if (text) copy.insertBefore(build('div', className, text), note); },
    // The words that name the chat, said again when it is renamed while the panel is open; nothing else in it changes.
    chatIs(title, label, className, words) {
      const line = words && copy.querySelector(`.${className}`);
      panel.title = title;
      panel.rename = next => { panel.title = next; panel.node.setAttribute('aria-label', label(next)); node.setAttribute('aria-label', label(next)); if (line) line.textContent = words(next); panel.onRename?.(next); };
    },
    setKip(state) { panel.kip = state; face.setAttribute('state', state); },
    dispose() { for (const timer of panel.timers) clearInterval(timer); panel.onDispose?.(); },
    button(text, { tone = '', aria, icon, guard = true } = {}, onClick) {
      const button = build('button', `n-act${tone ? ' n-act-' + tone : ''}`, icon ? undefined : text);
      button.type = 'button';
      if (icon) button.innerHTML = icon;
      if (aria) button.setAttribute('aria-label', aria);
      else button.title = text;  // a long scope reads in full on hover
      button.addEventListener('click', event => {
        event.stopPropagation();
        if (guard && !acceptsClick(event, panel.shownAt)) return;
        onClick(event);
      });
      return button;
    },
    lock(on) { for (const button of node.querySelectorAll('.n-act')) button.disabled = on; },
    say(text, tone = '') { note.textContent = text; note.dataset.tone = tone; },
  };
  return panel;
}

async function send(deps, url, body) {
  try { return await deps.post(url, body); } catch { return { ok: false, status: 0 }; }
}

// A terminal pairing (core/cli_access.py): only the app window approves it.
export function cliPanel(request, deps) {
  const panel = frame({ key: `cli:${request.id}`, kind: 'cli', kip: 'needs', glow: 'gold', label: 'A terminal wants to use Kairos' });
  panel.line('n-eyebrow', 'Terminal · waiting in Kairos');
  panel.line('n-panel-title', 'A terminal wants to use Kairos');
  panel.line('n-panel-detail', 'Approve terminals only in the Kairos window, where you can compare the words it shows.');
  panel.actions.append(panel.button('Open Kairos', { tone: 'gold', guard: false }, () => deps.openApp()));
  return panel;
}

export function approvalPanel(request, { title, sessionId }, deps) {
  if (request.tool === CLI_TOOL) return cliPanel(request, deps);
  const folder = request.tool === 'folder_access';
  const panel = frame({ key: `approval:${request.id}`, kind: 'approval', kip: 'needs', glow: 'gold',
    label: folder ? 'Allow Kairos to read a folder?' : `${title || 'A chat'} needs your approval` });
  panel.line('n-eyebrow', folder ? 'Dropped folder · needs your answer' : `${title || 'Chat'} · needs your approval`);
  panel.line('n-panel-title', request.title || request.tool);
  if (!folder) panel.chatIs(title, name => `${name} needs your approval`, 'n-eyebrow', name => `${name} · needs your approval`);
  const sends = folder ? null : outgoing(request), toChat = !!sends && !sends.whole;
  if (sends) for (const text of sends.whole ? sends.lines : sends.to) panel.copy.insertBefore(breakable(text), panel.note);
  else if (!folder && request.target) panel.line('n-panel-target', request.target);
  if (toChat) panel.line('n-panel-detail', sends.kind === 'share' ? 'See in the chat who gets access, and to what, before you allow it.' : `Read the whole ${sends.kind} in the chat before you allow it.`);
  // The redesign (board Dark-approve) leaves the tool line out: the title and target already say it.
  if (folder || (!deps.v2 && !sends)) panel.line('n-panel-detail', folder ? request.description : `Tool: ${request.tool}`);
  const expired = () => request.expires_at && request.expires_at * 1000 <= Date.now();
  const tick = () => {
    if (panel.closed) return;
    if (expired()) { panel.closed = true; panel.lock(true); panel.setKip('idle'); panel.say('This request has expired.', 'muted'); return; }
    if (request.expires_at) panel.say(`Answer within ${countdown(request.expires_at)}`);
  };
  async function answer(choice) {
    if (panel.closed || panel.busy) return;
    if (expired()) { tick(); return; }
    panel.busy = true; panel.lock(true); panel.say('Sending…');
    const response = await send(deps, `/api/permissions/${encodeURIComponent(request.id)}/answer`, { choice: choice.id });
    panel.busy = false;
    if (response.ok) {
      panel.closed = true;
      panel.say(choice.behavior === 'deny' ? 'Rejected.' : 'Allowed.', choice.behavior === 'deny' ? 'muted' : 'good');
      deps.answered?.(request.id, choice);
    } else if (response.status === 409) {
      panel.closed = true;
      panel.say(expired() ? 'This request has expired.' : 'This was already answered.', 'muted');
    } else if (response.status === 404 || response.status === 403) {
      panel.closed = true;
      panel.say('Open Kairos to answer this request.', 'muted');
    } else {
      panel.lock(false); panel.say('The answer did not reach Kairos. Try again.', 'bad');
    }
  }
  const open = tone => panel.button(sessionId ? 'Open chat' : 'Open Kairos', { tone, guard: false }, () => (sessionId ? deps.openChat(sessionId) : deps.openApp()));
  if (toChat) panel.actions.append(open('gold'));
  for (const choice of notchChoices(request)) {
    if (toChat && choice.behavior !== 'deny') continue;
    const tone = choice.behavior === 'deny' ? 'quiet' : choice.scope === 'once' || choice.id === 'once' ? 'gold' : '';
    const button = panel.button(choice.label, { tone }, () => answer(choice));
    button.dataset.choice = choice.id;
    panel.actions.append(button);
  }
  if (!folder && sessionId && !toChat) panel.actions.append(open('link'));
  tick();
  panel.timers.push(setInterval(tick, 1000));
  return panel;
}

// ask_user: one question with options, or one line of text. More than that
// (several questions, or several picks) is answered in the chat.
export function questionPanel(request, { title, sessionId }, deps) {
  const panel = frame({ key: `question:${request.id}`, kind: 'question', kip: 'needs', glow: 'gold', label: `${title || 'A chat'} needs your answer` });
  const questions = Array.isArray(request.questions) ? request.questions : [];
  const question = questions[0] || { question: 'A question is waiting.', options: [] };
  panel.line('n-eyebrow', `${title || 'Chat'} · waiting for your ${deps.v2 ? 'answer' : 'response'}`);
  panel.chatIs(title, name => `${name} needs your answer`, 'n-eyebrow', name => `${name} · waiting for your ${deps.v2 ? 'answer' : 'response'}`);
  panel.line('n-panel-title', question.question);
  const simple = questions.length === 1 && !question.multiSelect;
  const expired = () => request.expires_at && request.expires_at * 1000 <= Date.now();
  if (!simple) {
    panel.line('n-panel-detail', questions.length > 1 ? `${questions.length} questions. Answer them in the chat.` : 'Answer this one in the chat.');
    if (sessionId) panel.actions.append(panel.button('Open chat', { tone: 'gold', guard: false }, () => deps.openChat(sessionId)));
    return panel;
  }
  let picked = null;
  const options = build('div', 'n-options');
  const other = build('input', 'n-other');
  other.type = 'text'; other.maxLength = 4000; other.hidden = true;
  other.setAttribute('aria-label', 'Your answer');
  const select = (button, label) => {
    picked = label;
    for (const node of options.querySelectorAll('.n-opt')) node.setAttribute('aria-pressed', String(node === button));
    other.hidden = label !== null;
  };
  for (const option of question.options || []) {
    const button = panel.button(option.label, {}, () => select(button, option.label));
    button.classList.add('n-opt'); button.setAttribute('aria-pressed', 'false');
    if (option.description) button.title = option.description;
    options.append(button);
  }
  const otherButton = panel.button('Other…', {}, () => {
    select(otherButton, null); other.hidden = false;
    // Typing needs the window's keyboard, only while this line is open.
    deps.focus(true); other.focus();
  });
  otherButton.classList.add('n-opt', 'n-opt-other'); otherButton.setAttribute('aria-pressed', 'false');
  options.append(otherButton);
  panel.copy.insertBefore(options, panel.note);
  panel.copy.insertBefore(other, panel.note);
  panel.onDispose = () => { if (!other.hidden) deps.focus(false); };
  panel.sticky = () => !other.hidden;
  async function respond(body) {
    if (panel.closed || panel.busy) return;
    if (expired()) { panel.closed = true; panel.lock(true); panel.say('This question has expired.', 'muted'); return; }
    panel.busy = true; panel.lock(true); panel.say('Sending…');
    const response = await send(deps, `/api/permissions/${encodeURIComponent(request.id)}/respond`, body);
    panel.busy = false;
    if (response.ok) { panel.closed = true; panel.say(body.skip ? 'Skipped.' : 'Answered.', 'good'); if (!other.hidden) deps.focus(false); }
    else if (response.status === 409) { panel.closed = true; panel.say(expired() ? 'This question has expired.' : 'This was already answered.', 'muted'); }
    else if (response.status === 404) { panel.closed = true; panel.say('Open Kairos to answer this question.', 'muted'); }
    else { panel.lock(false); panel.say('The answer did not reach Kairos. Try again.', 'bad'); }
  }
  const sendButton = panel.button('Send', { tone: 'gold' }, () => {
    const value = picked ?? other.value.trim();
    if (!value) { panel.say('Pick an answer or write one first.', 'muted'); return; }
    respond({ answers: { [question.question]: value } });
  });
  panel.actions.append(sendButton, panel.button('Skip', { tone: 'quiet' }, () => respond({ skip: true })));
  other.addEventListener('keydown', event => { if (event.key === 'Escape') { other.hidden = true; deps.focus(false); } });
  if (request.expires_at) panel.say(`Answer within ${Math.max(1, Math.round((request.expires_at * 1000 - Date.now()) / 60000))} min`);
  return panel;
}

// Fixed copy only; a raw exception never reaches the notch. Retry exists only
// where it is safe (re-reading usage, reconnecting); a failed chat turn opens
// the chat, where "Retry with another model" lives.
// The redesign (board Dark-error) names the chat in the eyebrow (`eyebrow`) and says what stopped in the title.
export function errorPanel({ key, title, reason, note, retry, sessionId, eyebrow, chat }, deps) {
  const panel = frame({ key, kind: 'error', kip: 'error', glow: 'ember', label: deps.v2 && eyebrow ? `${eyebrow} couldn't finish` : title, role: 'alert' });
  if (deps.v2 && eyebrow) panel.line('n-eyebrow', eyebrow);
  panel.line('n-panel-title', title);
  if (chat) panel.chatIs(chat, name => (deps.v2 ? `${name} couldn't finish` : `Couldn't finish ${name}`), deps.v2 ? 'n-eyebrow' : 'n-panel-title', name => (deps.v2 ? name : `Couldn't finish ${name}`));
  panel.line('n-panel-reason', reason);
  panel.line('n-panel-detail', note);
  if (retry) {
    panel.actions.append(panel.button('Retry', { tone: 'round', aria: 'Retry', icon: RETRY }, async () => {
      panel.lock(true); panel.say('Trying again…');
      const ok = await retry().catch(() => false);
      panel.lock(false); panel.say(ok ? 'Done.' : 'Still not working. Try again shortly.', ok ? 'good' : 'muted');
    }));
  } else if (sessionId) {
    panel.actions.append(panel.button('Open chat', { tone: 'gold', guard: false }, () => { deps.openChat(sessionId); deps.dismiss(key); }));
  }
  panel.actions.append(panel.button('Dismiss', { tone: deps.v2 ? '' : 'link', guard: false }, () => deps.dismiss(key)));
  return panel;
}

export function recoveringPanel({ key, line, sessionId }, deps) {
  const panel = frame({ key, kind: 'recovering', kip: 'sleeping', glow: 'recover', label: 'Kairos is recovering' });
  const typed = build('div', 'n-panel-title');
  panel.copy.insertBefore(typed, panel.note);
  // Typed in at 30 ms a character, at most 900 ms; still under reduced motion.
  const still = deps.reducedMotion();
  const step = Math.min(30, 900 / Math.max(1, line.length));
  let shown = still ? line.length : 0;
  typed.textContent = line.slice(0, shown);
  if (!still) {
    const timer = setInterval(() => { shown += 1; typed.textContent = line.slice(0, shown); if (shown >= line.length) clearInterval(timer); }, step);
    panel.timers.push(timer);
  }
  typed.setAttribute('aria-label', line);
  panel.actions.append(panel.button('Open', { tone: 'gold', guard: false }, () => (sessionId ? deps.openChat(sessionId) : deps.openApp())),
    panel.button('Dismiss', { tone: deps.v2 ? '' : 'link', guard: false }, () => deps.dismiss(key)));
  return panel;
}

export function donePanel({ key, title, sessionId }, deps) {
  const panel = frame({ key, kind: 'done', kip: 'success', glow: 'sage', label: deps.v2 ? `Reply ready · ${title}` : 'Reply ready', role: 'status' });
  // The redesign (board Dark-done): "Reply ready" as the eyebrow and the chat as the title.
  if (deps.v2) { panel.line('n-eyebrow', 'Reply ready'); panel.line('n-panel-title', title); }
  else { panel.line('n-panel-title', 'Reply ready'); panel.line('n-panel-detail', title); }
  panel.chatIs(title, name => (deps.v2 ? `Reply ready · ${name}` : 'Reply ready'), deps.v2 ? 'n-panel-title' : 'n-panel-detail', name => name);
  panel.actions.append(panel.button('Open', { tone: 'gold', guard: false }, () => { deps.openChat(sessionId); deps.dismiss(key); }));
  // Kip plays its success once, then rests (mascot.js); the panel keeps the pose.
  panel.face.addEventListener('mascot-settled', event => event.preventDefault());
  return panel;
}

// One of Kip's notices that needs the person (host feature kip_notices, shown with notch_redesign; board
// Dark-notice). Its words are Kip's card title, shown as text. Open Kip goes to Kip's conversation, where the card
// and its own actions are; Not now puts it off for an hour through Kip's own route
// (POST /api/front-desk/notices/{key}/snooze), and it comes back unread then.
// A step waiting for an answer (`waiting`) is not in that conversation: its button opens it in the Inbox, where it is answered.
export function noticePanel({ key, notice, name = 'Kip' }, deps) {
  const panel = frame({ key, kind: 'notice', kip: 'needs', glow: 'gold', label: `${name} · ${notice.label || 'Needs you'} · ${notice.title}`, role: 'status' });
  panel.line('n-eyebrow', `${name} · ${(notice.label || 'Needs you').toLowerCase()}`);
  panel.line('n-panel-title', notice.title || `${name} needs you`);
  if (notice.detail) panel.line('n-panel-detail', notice.detail);
  panel.actions.append(
    panel.button(notice.waiting ? 'Open Inbox' : `Open ${name}`, { tone: 'gold', guard: false }, () => {
      // Opening it is reading it, so the notice does not ask again when the notch next starts.
      if (notice.waiting) deps.openInbox(notice.key); else deps.openKip();
      deps.dismiss(key); send(deps, '/api/front-desk/notices/read', { keys: [notice.key] });
    }),
    panel.button('Not now', {}, async () => {
      const response = await send(deps, `/api/front-desk/notices/${encodeURIComponent(notice.key)}/snooze`, { minutes: 60 });
      if (response.ok) deps.dismiss(key);
    }));
  return panel;
}

// The first line of a reply, as the reply panel's title says it.
export function firstLine(text, max = 140) {
  const line = String(text || '').split(/\n+/).map(part => part.replace(/[#>*_`]+/g, ' ').replace(/\s+/g, ' ').trim()).find(Boolean) || '';
  return line.length > max ? line.slice(0, max - 1) + '…' : line;
}

// Reply to a finished chat (host feature notch_actions; board Dark-reply): the reply-ready tile, then a prompt bar
// "Reply in <chat>". Send starts one turn in that chat through POST /api/chat/live with a request id kept until it is
// accepted, as the composer does; it never sends by itself. The window takes the keyboard only while the field has it.
export function replyPanel({ key, title, sessionId, text }, deps) {
  const panel = frame({ key, kind: 'done', kip: 'success', glow: 'sage', label: `Reply ready · ${title}`, role: 'status' });
  panel.line('n-eyebrow', `${title} · reply ready`);
  panel.chatIs(title, name => `Reply ready · ${name}`, 'n-eyebrow', name => `${name} · reply ready`);
  panel.line('n-panel-title', firstLine(text) || 'Reply ready');
  panel.actions.append(panel.button('Open chat', { guard: false }, () => { deps.openChat(sessionId); deps.dismiss(key); }));
  panel.face.addEventListener('mascot-settled', event => event.preventDefault());
  const tile = panel.node, node = build('section', 'n-reply');
  node.dataset.kind = 'done'; node.setAttribute('aria-label', tile.getAttribute('aria-label'));
  // What is written, kept outside the panel (deps.replies) with the one request id its send is tried with.
  const kept = deps.replies?.get(key) || { text: '', requestId: null };
  deps.replies?.set(key, kept);
  let sending = false, focused = false, recorder = null;
  // Dictate, as the composer's: the words go into the field, never sent by themselves.
  async function dictate() {
    const button = bar.node.querySelector('[aria-label="Dictate"], [aria-label="Stop dictation"]');
    try {
      const voice = await import('./voiceInput.js');
      if (recorder) {
        const was = recorder; recorder = null; status.textContent = 'Writing down what you said…';
        button?.setAttribute('aria-label', 'Dictate'); button?.classList.remove('on');
        const audio = await was.stop(); const words = audio ? await voice.transcribeBlob(audio) : '';
        if (words) { kept.text = `${kept.text}${kept.text && !/\s$/.test(kept.text) ? ' ' : ''}${words}`; bar.field.value = kept.text; }
        status.textContent = ''; return;
      }
      if (!voice.isRecordingSupported()) { status.textContent = 'This computer has no microphone Kairos can use.'; return; }
      const next = voice.createRecorder(); await next.start(); recorder = next;
      button?.setAttribute('aria-label', 'Stop dictation'); button?.classList.add('on');
      status.textContent = 'Listening. Press the mic again to stop.';
    } catch (error) { recorder = null; status.textContent = error?.message || 'Dictation did not work.'; }
  }
  const status = build('div', 'n2-note'); status.setAttribute('role', 'status');
  async function submit() {
    const message = kept.text.trim();
    if (sending || !message) return;
    sending = true; kept.requestId ||= crypto.randomUUID(); status.textContent = 'Sending…'; bar.node.querySelector('.n2-send').disabled = true;
    const response = await send(deps, '/api/chat/live', { session_id: sessionId, message, attachment_ids: [], references: [], request_id: kept.requestId });
    sending = false; bar.node.querySelector('.n2-send').disabled = false;
    if (response.ok) { status.textContent = ''; if (focused) deps.focus(false); deps.replied?.(sessionId); deps.dismiss(key); }
    else status.textContent = response.status === 409 ? 'That chat is busy. Try again when it finishes.' : 'The reply did not reach Kairos. Try again.';
  }
  const bar = promptBar({ placeholder: `Reply in ${title}`, value: kept.text, onInput: value => { kept.text = value; },
    onKeyDown: event => {
      if (event.key === 'Escape') { event.preventDefault(); bar.field.blur(); }
      else if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) { event.preventDefault(); submit(); }
    },
    // Files go into the chat itself, where they can be read before anything is sent.
    onAdd: () => deps.openChat(sessionId), onDictate: () => dictate(), onVoice: () => deps.openTalk?.(), onSend: () => submit(),
    // The keyboard comes to the notch only while this field has it (electron/usage-overlay-focus.js).
    onFieldFocus: on => { if (on !== focused) { focused = on; deps.focus(on); } } });
  node.append(tile, bar.node, status);
  panel.node = node;
  panel.onRename = name => { bar.field.placeholder = `Reply in ${name}`; };
  panel.sticky = () => focused || !!kept.text.trim() || sending || !!recorder;
  panel.onDispose = () => { if (focused) deps.focus(false); if (recorder) { recorder.stop().catch?.(() => {}); recorder = null; } };
  return panel;
}
// Where the current panel lives: one at a time, kept while its key holds, so
// a re-render never restarts its 400 ms guard or its countdown. `want` is
// { key, make } or null; a panel is built only when the key changes. `frame`
// is what shows and hides with it (the card around the slot).
export function createTakeover(slot, frame = slot) {
  let current = null;
  return {
    get panel() { return current; },
    show(want) {
      if ((want?.key ?? null) === (current?.key ?? null)) {
        if (current && want.chat && current.rename && current.title !== want.chat) current.rename(want.chat);
        return current;
      }
      current?.dispose();
      current = want ? want.make() : null;
      slot.replaceChildren(...(current ? [current.node] : []));
      frame.hidden = !current;
      if (current) current.shownAt = performance.now();
      return current;
    },
    // The notch opened onto this panel: it appears now, so the guard restarts.
    revealed() { if (current) current.shownAt = performance.now(); },
  };
}
