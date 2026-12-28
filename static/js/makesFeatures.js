// What GET /api/makes/features says is on (2.4.0 Chats 5A and 5B), read once per page for everyone who asks: the cards for made
// things (chatDeliverableCard.js), the Makes side card and letting hidden apps go (makesSideCard.js). An error: all off, and
// asked again next time (a Kairos without the route: off for good).
import { api } from './api.js';

let read = null;
export function makesFeatures() {
  read ||= api('/api/makes/features', { toast: false }).then(found => found || {}, error => { if (!/^404\b/.test(error?.message || '')) read = null; return {}; });
  return read;
}
// Tests and the demo's switch: read again.
export function forgetMakesFeatures() { read = null; }
