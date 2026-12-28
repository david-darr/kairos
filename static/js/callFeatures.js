// Which 2.4.0 call features this Kairos has on (GET /api/agent-calls/voice-features), read once. An older Kairos has none: all off.
// A read that failed counts as off for that moment and is asked again.
import { api } from './api.js';

let read = null;
export function callFeatures(request = api) {
  read ||= request('/api/agent-calls/voice-features', { toast: false }).then(found => (found && typeof found === 'object' ? found : {}), error => { if (!/^404\b/.test(error?.message || '')) read = null; return {}; });
  return read;
}
export async function callFeature(name, request = api) { return !!(await callFeatures(request))[name]; }
export function _forgetCallFeatures() { read = null; }
