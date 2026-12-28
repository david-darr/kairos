// The wording and rules of a bot's shared skill (2.4.0 "Last screens" rows 7 and 8, host feature skill_sharing_by_level).
// Pure: no page, no requests. Drawn by botsSkillCard.js (the side card), botsPageInbox.js (the Inbox line) and
// botsAttentionDrawn.js (the Activity line). Tests: scripts/test_bots_skill_share_model.cjs.

const DAY = 86400000;
const startOfDay = ms => { const day = new Date(ms); day.setHours(0, 0, 0, 0); return day.getTime(); };
export const clockOf = at => new Date(at * 1000).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }).replace(/\s?[AP]M$/i, '');
const dateOf = (at, now) => { const d = new Date(at * 1000);
  return `${d.getDate()} ${d.toLocaleDateString('en-GB', { month: 'long' })}${d.getFullYear() === new Date(now).getFullYear() ? '' : ` ${d.getFullYear()}`}`; };

// "today at 9:12", "yesterday at 9:12", "14 December".
export function dayAndTime(at, now = Date.now()) {
  if (!at) return '';
  const start = startOfDay(now), ms = at * 1000;
  if (ms >= start) return `today at ${clockOf(at)}`;
  if (ms >= startOfDay(start - DAY / 2)) return `yesterday at ${clockOf(at)}`;
  return dateOf(at, now);
}
const dayWord = (at, now) => { const said = dayAndTime(at, now); return said.replace(/ at .*/, ''); };
const capital = text => text.charAt(0).toUpperCase() + text.slice(1);

export function lasted(seconds) {
  const count = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
  if (seconds < 60) return 'less than a minute';
  if (seconds < 3600) return count(Math.floor(seconds / 60), 'minute');
  if (seconds < 86400) return count(Math.floor(seconds / 3600), 'hour');
  return count(Math.floor(seconds / 86400), 'day');
}

const names = list => (list || []).map(bot => bot.name).filter(Boolean);
const and = list => (list.length < 2 ? list.join('') : `${list.slice(0, -1).join(', ')} and ${list[list.length - 1]}`);

// The first line under the card's name: {icon, tone, text}.
export function cardStatus(card) {
  if (card.state === 'shared') return { icon: 'check', tone: 'good', text: 'Shared with every bot' };
  const others = names(card.who);
  return { icon: 'lock', tone: 'quiet', text: others.length ? `${and([card.bot.name, ...others])} have it` : `Only ${card.bot.name} has it` };
}

// The card's rows: [label, words].
export function cardRows(card, now = Date.now()) {
  const who = card.bot.name, rows = [];
  if (card.state === 'shared') {
    rows.push(['Shared', `By ${card.shared_by === 'person' ? 'you' : who}, ${dayAndTime(card.shared_at, now)}`]);
    if (card.updated_at) rows.push(['Updated', `${capital(dayAndTime(card.updated_at, now))}. Every bot has the ${card.went_back ? 'old' : 'new'} version`]);
    else rows.push(['Who has it', [...names(card.who), names(card.who).length ? 'and every new bot' : 'Every new bot'].join(', ')]);
    const own = names(card.own);
    if (own.length) rows.push(['Not changed', own.length === 1 ? `${own[0]} keeps its own skill with this name` : `${and(own)} keep their own skills with this name`]);
  } else if (card.state === 'stopped') {
    rows.push([`Until ${dayWord(card.stopped_at, now)}`, `Every bot had it for ${lasted(Math.max(0, card.stopped_at - card.shared_at))}`]);
    if (card.wont_share_again) rows.push(['From now on', `${who} won’t share this version again by itself`]);
  }
  return rows;
}

// The callout over a skill that waits because of outside text. The reason itself is the server's.
export function outsideWords(card) {
  if (!card.outside) return '';
  const reason = String(card.outside).replace(/\.$/, '').replace(/ while writing this skill$/, ' while writing it');
  return `${reason}, so it waits for you, even at Full.`;
}

// One Inbox line: {line, tone, status, buttons}. `failed` is the action that did not go through.
//   status: {text, tone, icon}   buttons: [{action, label, gold, icon}]
export function inboxLine(row, failed = '') {
  const skill = row.skill || {}, can = action => (row.actions || []).includes(action);
  const button = (action, label, extra = {}) => ({ action, label, ...extra });
  let line = row.snippet || '', status = null, buttons = [];
  if (skill.state === 'ask') {
    buttons = [button('read', 'Read'), button('deny', 'Don’t share'), button('share', 'Share', { gold: true })];
  } else if (skill.state === 'changed') {
    if (skill.changed_at) line = line.replace(/ changed it\. /, ` changed it at ${clockOf(skill.changed_at)}. `);
    buttons = [button('deny', 'Don’t share'), button('read', 'Read again', { gold: true })];
  } else if (skill.state === 'gone') buttons = [button('dismiss', 'Dismiss')];
  else if (skill.state === 'shared' || skill.state === 'not-shared') {
    const shared = skill.state === 'shared';
    status = shared ? { text: 'Shared', tone: 'good', icon: 'check' } : { text: 'Not shared', tone: 'quiet' };
    if (skill.answered_on === 'phone') line = `Answered on your phone at ${clockOf(skill.answered_at)}`;
    else buttons = [button('undo', 'Undo', { icon: 'undo-2', bare: !shared })];
  }
  buttons = buttons.filter(item => can(item.action));
  if (!failed) return { line, tone: '', status, buttons };
  const words = { share: 'Could not share it. Nothing changed.', undo: 'Could not undo. Nothing changed.', read: 'Could not open it. Nothing changed.' }[failed] || 'Could not save that. Nothing changed.';
  const again = button(failed, 'Try again', { gold: true });
  return { line: words, tone: 'bad', status: null, buttons: failed === 'share' && can('deny') ? [button('deny', 'Don’t share'), again] : [again] };
}

// The Activity line's right side: {state: '' | 'undo' | 'going' | 'failed' | 'undone', text}.
export function activityState(entry, local = '') {
  const share = entry.share;
  if (!share) return { state: '', text: '' };
  if (share.state === 'undone') return { state: 'undone', text: `Undone. Only ${entry.botName || 'this bot'} has it` };
  if (local) return local === 'going' ? { state: 'going', text: 'Undoing' } : { state: 'failed', text: 'Could not undo' };
  return share.undo ? { state: 'undo', text: 'Undo' } : { state: '', text: '' };
}
