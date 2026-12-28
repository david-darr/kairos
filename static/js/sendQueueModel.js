// What a row of the morning send queue says (Settings > Safety; views/settingsSendSafety.js; services/send_queue.py). Pure:
// scripts/test_send_queue_model.cjs. Approve sends the whole message to everyone on it, so everyone is named, a text is shown
// whole, a long email says that Edit opens the rest, and a row written after reading outside content says so.
export const SHOWN = 280;
export const OUTSIDE = 'Written after reading outside content, such as an email or a page. Check who it goes to and what it says.';
export const RESTORED = 'From a restored backup, so it may have gone out already. Check Sent before you approve it.';

export const rowTitle = ({ kind, message }) => kind === 'text' ? `Text to ${message.to.join(', ')}` : `${message.to.join(', ')}: ${message.subject}`;

const body = ({ kind, message }) => kind === 'text' || message.body.length <= SHOWN ? message.body : `${message.body.slice(0, SHOWN)}… Open Edit to read all of it.`;

export function rowLines(item) {
  const cc = item.message.cc?.length ? [`Cc: ${item.message.cc.join(', ')}`] : [];
  if (item.status !== 'queued') return [...cc, `${item.status}${item.result ? `: ${item.result}` : ''}`];
  return [...cc, ...(item.outside ? [OUTSIDE] : []), ...(item.restored ? [RESTORED] : []), body(item)];
}
