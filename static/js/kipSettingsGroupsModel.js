// Kip's Settings in six groups (2.4.0, host feature kip_page), as data. Pure: no DOM, no network; tested by scripts/test_kip_page_model.cjs.
// kipSettingsGroups.js draws them.
import { approvalOf, levelOf } from './kipSettingsModel.js';

// Custom (Behaviour > Asks before acting > Custom): one line per kind of action, each Ask, Auto or Never.
export const RULE_KINDS = Object.freeze([['read_files', 'Read files'], ['edit_files', 'Edit files'], ['run_commands', 'Run commands'], ['browse_web', 'Browse the web'],
  ['use_computer', 'Use its computer'], ['send_messages', 'Send messages'], ['spend_money', 'Spend money'], ['delete_forever', 'Delete for good']]);
export const RULE_CHOICES = Object.freeze([['ask', 'Ask'], ['auto', 'Auto'], ['never', 'Never']]);
// Notices and reminders > Look for ways to help: what Kip watches, and how often.
export const WATCH_SOURCES = Object.freeze([['mail', 'Mail'], ['calendar', 'Calendar'], ['files', 'Files']]);
export const WATCH_CADENCES = Object.freeze([['live', 'As things happen'], ['hourly', 'Every hour'], ['morning', 'Morning note only']]);
export const watchWords = cadence => ({ hourly: 'Checks your day every hour', morning: 'Checks your day before the morning note' }[cadence] || 'Checks your day every 15 minutes');
// Quiet hours: the days (0 Monday .. 6 Sunday, as core/reach_me.py keeps them) and what still gets through.
export const DAYS = Object.freeze([[0, 'M', 'Monday'], [1, 'T', 'Tuesday'], [2, 'W', 'Wednesday'], [3, 'T', 'Thursday'], [4, 'F', 'Friday'], [5, 'S', 'Saturday'], [6, 'S', 'Sunday']]);
export const THROUGH = Object.freeze([['reminders', 'Reminders I set'], ['needs', 'Things that need me'], ['calls', 'Calls']]);

// Thinking: Low, Medium, High, from the levels the chosen model supports (none: the line is left out).
export function thinkingLevels(entry) {
  const known = new Set((entry?.supported_efforts || []).map(item => String(item?.effort || item)));
  return [['low', 'Low'], ['medium', 'Medium'], ['high', 'High']].filter(([value]) => known.has(value)).map(([value, label]) => ({ value, label }));
}

// The value at the right of each of the six lines.
export function settingValues({ rec = null, record = {}, lookWords = '', models = null, daily = null } = {}) {
  const endpoint = (models || []).find(item => item.id === rec?.endpoint_id);
  const model = [endpoint?.name || 'Claude', rec?.model_override || endpoint?.model || ''].filter(Boolean).join(' : ');
  const morning = daily?.morning_on === false ? 'Morning note off' : `Morning note ${daily?.morning_time || '8:00'}`.replace(/ 0(\d):/, ' $1:');
  return {
    look: record?.picture ? 'Your own picture' : lookWords || 'Classic',
    model: rec ? model : '',
    voice: rec?.voice_id ? 'Chosen voice' : 'Default voice',
    behaviour: rec ? approvalOf(levelOf(rec)).label : '',
    notify: morning,
    data: rec?.memory_enabled === false ? 'Not remembering' : 'Remembering',
  };
}

// Kip's processing state (2.4.0 K1, host feature kip_prep_status; the daily route's `status`: { checked_at, paused }): when it last checked and,
// if it could not go on, why. Without the feature there is no `status` and nothing is shown. `now` is in milliseconds.
export function prepStatus(status, now = Date.now()) {
  if (!status || typeof status !== 'object') return null;
  const at = Number(status.checked_at);
  const checked = Number.isFinite(at) && at > 0 ? `Last checked ${agoWords(at, now)}` : 'Not checked yet';
  const paused = typeof status.paused === 'string' ? status.paused.trim() : '';
  return { checked, paused, text: paused ? `${paused} ${checked}` : checked };
}
function agoWords(at, now) {
  const seconds = Math.max(0, Math.round(now / 1000 - at));
  if (seconds < 60) return 'just now';
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} ${minutes === 1 ? 'minute' : 'minutes'} ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 48) return `${hours} ${hours === 1 ? 'hour' : 'hours'} ago`;
  return `${Math.round(hours / 24)} days ago`;
}

// Settings > Notices and reminders > Reach me, the owner's rules (host feature kip_contact_intents; GET and PATCH /api/front-desk/contact-rules).
export const contactRules = (name = 'Kip') => [['sms', 'Private texts', 'A text says only that something is ready. The details open in Kairos after you sign in.'],
  ['urgent_call', 'One urgent call', `If an urgent text is not read in 5 minutes and more than 5 minutes remain, ${name} calls once. Never twice.`]];
