// What a chat or a call asks this window to do for the person (services/app_reach.py, services/chat_settings.py): open a page, or
// change a setting that each device keeps. The server asks every window of the person; only one that is in use for that chat may
// take it: the one that holds the call, or one that shows the chat. The server gives it to the first that asks.
import { parseRoute } from './routes.js';

// Whether this window is the one in use for that chat. Pure, for the Node test.
export function mine(sessionId, { callIn = '', path = '', visible = true, single = false, kipThread = '' } = {}) {
  if (!sessionId || single) return false;                    // a chat's own small window never leaves its chat
  if (callIn) return callIn === sessionId;                    // while this window holds a call it acts for that call alone
  const shows = path.split('/').includes(sessionId) || (path === '/kip' && kipThread === sessionId);
  return visible && shows;
}

export function mountAppReach({ open, single = false, win = window, doc = document, request = (...a) => fetch(...a),
  callSession = async () => (await import('./agentCall.js')).ongoingCallSession(),
  changeSetting = async id => (await import('./settingChangeCard.js')).changeWhatWaits(id) } = {}) {
  const post = path => request(path, { method: 'POST' }).then(res => (res.ok ? res.json() : {}), () => ({}));
  const act = async packet => {
    const here = { callIn: await callSession(), path: win.location.pathname, visible: doc.visibilityState !== 'hidden', single,
      kipThread: packet.kip ? packet.sessionId : '' };
    if (!mine(packet.sessionId, here)) return false;
    if (packet.type === 'device_setting') { await changeSetting(packet.changeId); return true; }
    if (!/^\/(?![/\\])/.test(packet.route || '')) return false;
    const route = parseRoute(packet.route, win.location.origin);
    if (route.kind !== 'page' && route.kind !== 'settings') return false;      // only an address of this app
    if (!(await post(`/api/app-reach/${encodeURIComponent(packet.id)}/take`)).yours) return false;
    await open(route);
    return true;
  };
  const listen = event => { act(event.detail).catch(() => {}); };
  doc.addEventListener('kairos:app-reach', listen);
  return { act, stop: () => doc.removeEventListener('kairos:app-reach', listen) };
}
