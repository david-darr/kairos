// Kip's settings view and its custom face, as data (2026-12-04). Pure: no DOM, no network; tested by scripts/test_kip_settings_model.cjs.
// kipSettings.js draws the settings; kipPicture.js draws the picture editor.

// The groups of Kip's settings, in the order they are drawn. Every row belongs to one; the check walks this list against the page.
export const SETTING_GROUPS = Object.freeze([
  { id: 'look', title: 'Look' },
  { id: 'voice', title: 'Voice and calls' },
  { id: 'behaviour', title: 'Behaviour' },
  { id: 'notify', title: 'Notifications and proactive' },
  { id: 'data', title: 'Data and memory' },
]);

// How much Kip does without asking (the bot's approval_mode). The same five levels the bot settings had.
export const APPROVALS = Object.freeze([
  { value: 'full', label: 'Full access', hint: 'It acts on its own. You can stop it at any time.' },
  { value: 'auto', label: 'Auto', hint: 'Reviews eligible actions and asks when unsure.' },
  { value: 'ask', label: 'Ask first', hint: 'Asks before changing anything.' },
  { value: 'edits', label: 'Edits', hint: 'Allows edits within its granted folders and Kairos data.' },
  { value: 'custom', label: 'Custom', hint: 'Asks unless an exact rule allows the action.' },
]);
export const approvalOf = mode => APPROVALS.find(item => item.value === mode) || APPROVALS[0];
// The level in force. Kip starts at Full access although his record says Edits, until the person picks a level for him
// (core/full_autonomy.py `applies`); the server says which one holds (`approval_in_force`).
export const levelOf = rec => rec?.approval_in_force || rec?.approval_mode || 'full';
// What asks at Full access, on one line and in full. The words follow the switches in core/full_autonomy.py `screen_words`
// (scripts/test_full_autonomy_promises.py holds them together).
export const FULL_ASKS_SHORT = 'still asks about money, deleting for good, sign-ins, public links, calls to other people and a few other things.';
export const FULL_ASKS = 'It asks before it spends or moves money, deletes something for good, cancels a meeting that has guests, signs in, makes something public or changes its own limits; when an email or a page would have it contact a stranger, send a link you did not give, run something or change a bot; about anything you told it to check first; and once the sends for the day are used up. It also asks about calls to other people, sharing with someone you did not name, mail filters, files on your Mac, actions on your iPhone, new tool servers, Python in Blender, scheduled emails and lists of emails and emails after reading outside content that are not an answer in the same conversation.';

export const REPLY_STYLES = Object.freeze([{ value: 'default', label: 'Default' }, { value: 'conversational', label: 'Conversational' }]);

// Call mode: "live" is the older name for realtime. Realtime is only offered when a realtime voice is connected.
export function callModeOf(agent, realtimeChoices) {
  const wanted = agent?.call_mode === 'live' ? 'realtime' : agent?.call_mode || 'turns';
  const available = Array.isArray(realtimeChoices) && realtimeChoices.length > 0;
  return { value: wanted === 'realtime' && !available ? 'turns' : wanted, realtimeAvailable: available };
}
export const CALL_MODES = Object.freeze([{ value: 'turns', label: 'Same as Settings' }, { value: 'local', label: 'Local' }, { value: 'realtime', label: 'Realtime' }]);

// The voices the server can offer: [{id, name}]; none when no voice is connected.
export function voiceChoices(catalog) {
  return (Array.isArray(catalog?.voices) ? catalog.voices : []).map(voice => ({ id: String(voice?.id ?? voice?.name ?? voice), name: String(voice?.name ?? voice?.id ?? voice) }));
}

// The standing instructions: the byte counter, and whether the file on disk still agrees (when it does not, the editor stays closed).
export const SOUL_BYTES = 24000;
export function soulFacts(soul, soulFile) {
  const used = new TextEncoder().encode(String(soul ?? '')).length;
  const drift = !soulFile || soulFile.in_sync ? 'same' : soulFile.file_text === null || soulFile.file_text === undefined ? 'file-missing' : 'file-differs';
  return { used, limit: SOUL_BYTES, over: used > SOUL_BYTES, drift, text: `${used.toLocaleString('en-US')} / ${SOUL_BYTES.toLocaleString('en-US')} bytes` };
}

// The daily limit on runs: "12 a day, 3 used today".
export function runsLine(agent) {
  const cap = Number(agent?.daily_run_cap) || 12, used = Math.max(0, Number(agent?.runs_today) || 0);
  return { cap, used, text: `${cap} a day, ${used} used today` };
}

// -- the custom face ---------------------------------------------------------------------------------------------------
// What the file picker offers and what the page checks before sending (the server decodes the bytes and decides for itself:
// services/bot_avatar_service.py; an SVG, a script or a file that only claims to be a picture is refused there).
export const PICTURE_TYPES = Object.freeze(['image/png', 'image/jpeg', 'image/webp']);
export const PICTURE_MAX_BYTES = 10 * 1024 * 1024;
export const PICTURE_SHAPES = Object.freeze([['circle', 'Circle'], ['rounded', 'Rounded'], ['square', 'Square'], ['kip', 'Kip shape']]);
// The sentence to show for a file that will not do, or '' when it can be sent.
export function checkPicture(file) {
  if (!file) return 'Choose a picture to upload.';
  if (!PICTURE_TYPES.includes(file.type)) return 'Use a PNG, JPEG or WebP picture.';
  if (!(file.size > 0)) return 'That file is empty.';
  if (file.size > PICTURE_MAX_BYTES) return `That picture is larger than ${PICTURE_MAX_BYTES / (1024 * 1024)} MB.`;
  return '';
}
// "Picture, circle" for the Look row.
export function pictureWords(picture) {
  if (!picture) return '';
  const shape = PICTURE_SHAPES.find(([value]) => value === picture.shape)?.[1] || 'Circle';
  return `A picture, ${shape.toLowerCase()}`;
}
// The sizes Kip's face is shown at, for the preview strip (the Kip page header, the sidebar row, the panel's top).
export const FACE_SIZES = Object.freeze([64, 44, 22]);
