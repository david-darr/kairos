// Keeping a call alive (2.4.0 Voice §4, host feature call_keep_alive). Switching Kairos tabs, pages, chats or bots never ends
// a call: every kind of call here lives in the page, not in a view, and the floating call (chatCallFloat.js, kipCall.js'
// away pill, the bot call pill) shows while its own page is not on screen. What would end it is closing or reloading the
// browser tab (or the desktop window), so that asks first while a call is on. Pure rules first, then the one listener.
import { callInProgress, endOngoingCall } from './agentCall.js';
import { callFeature } from './callFeatures.js';
import { holdPage, mayGo } from './pageLeave.js';

// The call kinds the page runs, and what carries each one across a tab switch. The audit in scripts/test_call_keep_alive.cjs
// reads the named files, so a change that lets a view end its call fails there.
export const CALL_KINDS = [
  { kind: 'bot', carrier: 'static/js/agentCall.js', how: 'dispose() with a live call detaches it into its pill (minimize); only an idle call is torn down' },
  { kind: 'chat', carrier: 'static/js/chatCall.js', how: 'the one live call outlives the chat view; the floating call has it until the chat is back' },
  { kind: 'kip', carrier: 'static/js/kipCall.js', how: 'the call slot keeps the live call; the away pill shows on every other page' },
  { kind: 'group', carrier: 'static/js/kipCall.js', how: 'a group call is a bot call with a room: the same slot and pill' },
  { kind: 'outbound', carrier: 'static/js/outboundCallHost.js', how: 'a window-wide panel that polls on its own, never owned by a view' },
  { kind: 'realtime', carrier: 'static/js/agentCall.js', how: 'a realtime call is a bot call (realtimeVoice) with the same dispose' },
];

// Should closing or reloading the page ask first? Pure.
export const shouldAsk = ({ featureOn = false, callOn = false } = {}) => !!(featureOn && callOn);

export function mountCallKeepAlive({ win = window, active = callInProgress, feature = () => callFeature('call_keep_alive') } = {}) {
  let featureOn = false;
  Promise.resolve(feature()).then(on => { featureOn = !!on; }).catch(() => {});
  holdPage('call', () => shouldAsk({ featureOn, callOn: active() }), endOngoingCall);   // the desktop app asks with these words itself
  const handler = event => {
    if (mayGo() || !shouldAsk({ featureOn, callOn: active() })) return;
    event.preventDefault();
    event.returnValue = 'A call is on. Leaving ends it.';   // the browser shows its own words; this one is for older ones
    return event.returnValue;
  };
  win.addEventListener('beforeunload', handler);
  return () => win.removeEventListener('beforeunload', handler);
}
