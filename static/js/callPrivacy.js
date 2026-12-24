// A notification that appears while a call is on says only "Call in progress" (2.4.0 Voice §5, redacted previews; host
// feature call_kept_notice), so a banner on a shared or recorded screen never shows what a bot said or needs. The words
// come back as soon as the call ends. The tag and the click are untouched, so the notification still opens the right page.
import { callInProgress } from './agentCall.js';
import { callFeature } from './callFeatures.js';

export const REDACTED = { title: 'Call in progress', body: '' };
// Pure: the title and body to show.
export function noticeText(title, body, { callActive = false, featureOn = false } = {}) {
  return callActive && featureOn ? { ...REDACTED } : { title, body };
}
export async function noticeDuringCall(title, body) {
  let featureOn = false;
  try { featureOn = await callFeature('call_kept_notice'); } catch { /* shown as written */ }
  return noticeText(title, body, { callActive: callInProgress(), featureOn });
}
