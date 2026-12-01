// The host bridge between an app a chat made (a "make", in a sandboxed frame) and Kairos (Makes unit B, 2026-11-29).
// Spec: design-flow-spec section 5. JSON-RPC 2.0 over postMessage, like the Bots app bridge (botsAppBridge.js), whose
// limits and checks it reuses. The page lives in an iframe with sandbox="allow-scripts allow-forms" (never with
// allow-same-origin), served by routes/make_routes.py under core/chat_makes.py's policy: no cookies, no storage, no
// network, no popups, no window.jarvis. This file is the only door, and it opens on very little:
//
//   page -> host:  ui/ready, ui/error {kind, message, where}, ui/message {text}, ui/open-link {url},
//                  storage/get {key}, storage/set {key, value}, storage/remove {key}, storage/keys, storage/clear
//   host -> page:  ui/theme {vars}, and the answer to each storage call
//
// ui/error feeds the pane's "Try fixing"; ui/message becomes an "app message" chip in the composer, sent (if the person
// sends it) as a make_message reference the server fences as the app's text, never as the person's own words (review
// M1; an app never calls the model, decision D5); ui/open-link offers a link that opens only after a click in Kairos.
// storage/* (Makes unit D, decision D4) is window.kairos.storage: the pane answers it from the make it shows (never a
// make the app names), through routes/make_routes.py's owner-only storage route, 5 MB per make, rate limited here.
// The shim also removes WebRTC from the page before the app's code runs, but nothing rests on that: in the desktop shell
// the app runs in a <webview> whose session reaches nothing and whose every frame has WebRTC removed by the main
// process's preload (electron/makesFrameGuard.js, review N1). There the page posts through window.__kairosHost (that
// preload's bridge to the pane) instead of parent.postMessage, and the pane's messages come back as window messages.
// Pure parts load in plain Node; the DOM is touched only by createMakesBridge.
import { makeLimiter, httpLink, messageBytes, BRIDGE_LIMITS } from './botsAppBridge.js';

export const SANDBOX = 'allow-scripts allow-forms';
export const MAKES_LIMITS = { errors: [{ count: 20, ms: 60_000 }], errorChars: 1000, whereChars: 300,
  storage: [{ count: 40, ms: 10_000 }, { count: 1200, ms: 600_000 }], keyChars: 200 };
export const STORAGE_OPS = ['get', 'set', 'remove', 'keys', 'clear'];

// The script the page runs first: window.kairos {send, open, theme, storage} and the error reporter. storage's calls
// return Promises, answered by the host on the same channel (15 s at most); values are plain JSON. The text between the markers
// is the only copy: core/chat_makes.py reads it from this file to build the page the frame route serves.
export const SHIM_TEMPLATE = String.raw`/*SHIM-START*/(function(){var C=__CHANNEL__,n=0,sent=0;
var H=window.__kairosHost,P={};
function post(method,params,notify){var m={jsonrpc:'2.0',method:method,params:params,channel:C};if(!notify)m.id=++n;try{if(H)H.post(m);else parent.postMessage(m,'*');}catch(e){}}
function report(kind,message,where){if(sent>=10)return;sent++;post('ui/error',{kind:kind,message:String(message||'Unknown error').slice(0,1000),where:String(where||'').slice(0,300)},true);}
function place(e){var f=String(e.filename||'');f=f.indexOf('/api/makes/')>=0?'':f.replace(/^.*\//,'');return (f?f+' ':'')+(e.lineno?'line '+e.lineno:'')+(e.colno?':'+e.colno:'');}
window.addEventListener('error',function(e){var t=e.target;if(t&&t!==window&&t.tagName){report('load','Could not load '+(t.src||t.href||t.tagName.toLowerCase()),'');return;}report('error',e.message||(e.error&&e.error.message),place(e));},true);
window.addEventListener('unhandledrejection',function(e){var r=e.reason;report('promise','Unhandled promise rejection: '+(r&&r.message?r.message:String(r)),'');});
document.addEventListener('securitypolicyviolation',function(e){report('blocked','The app sandbox blocked '+e.effectiveDirective+(e.blockedURI?' '+e.blockedURI:''),'');});
['RTCPeerConnection','webkitRTCPeerConnection','RTCDataChannel','RTCIceCandidate','RTCSessionDescription','RTCRtpSender','RTCRtpReceiver','RTCRtpTransceiver'].forEach(function(k){try{Object.defineProperty(window,k,{value:undefined,configurable:false,writable:false});}catch(e){}});
function call(method,params){return new Promise(function(ok,no){var id=++n;P[id]={ok:ok,no:no,t:setTimeout(function(){if(P[id]){delete P[id];no(new Error('Kairos did not answer the storage call.'));}},15000)};var m={jsonrpc:'2.0',method:method,params:params,channel:C,id:id};try{if(H)H.post(m);else parent.postMessage(m,'*');}catch(e){clearTimeout(P[id].t);delete P[id];no(e);}});}
function plain(v){try{return JSON.parse(JSON.stringify(v===undefined?null:v));}catch(e){throw new Error('kairos.storage keeps plain data: text, numbers, true/false, lists and objects.');}}
var store={get:function(k){return call('storage/get',{key:String(k)}).then(function(r){return r&&r.value!==undefined?r.value:null;});},
set:function(k,v){var d;try{d=plain(v);}catch(e){return Promise.reject(e);}return call('storage/set',{key:String(k),value:d});},
remove:function(k){return call('storage/remove',{key:String(k)});},keys:function(){return call('storage/keys',{}).then(function(r){return r&&r.keys||[];});},
clear:function(){return call('storage/clear',{});}};try{Object.freeze(store);}catch(e){}
var api={send:function(t){post('ui/message',{text:String(t)});},open:function(u){post('ui/open-link',{url:String(u)});},theme:{},storage:store};
try{Object.defineProperty(window,'kairos',{value:api,configurable:false,writable:false});}catch(e){window.kairos=api;}
window.addEventListener('message',function(e){if(e.source!==parent)return;var d=e.data||{};
if(d.jsonrpc==='2.0'&&!d.method&&d.id&&P[d.id]){var w=P[d.id];delete P[d.id];clearTimeout(w.t);if(d.error)w.no(new Error(String(d.error.message||'Kairos refused the storage call.')));else w.ok(d.result||{});return;}
if(d.method==='ui/theme'&&d.params){api.theme=d.params;var s=document.documentElement.style;for(var k in d.params){if(k.indexOf('--k-')===0)s.setProperty(k,d.params[k]);}if(d.params.scheme)s.colorScheme=d.params.scheme;}});
if(document.readyState==='complete')post('ui/ready',{},true);else window.addEventListener('load',function(){post('ui/ready',{},true);});
})();/*SHIM-END*/`;
export function pageShim(channel) {
  return SHIM_TEMPLATE.replace('/*SHIM-START*/', '').replace('/*SHIM-END*/', '').replace('__CHANNEL__', JSON.stringify(String(channel).replace(/[^A-Za-z0-9_-]/g, '')));
}

// Where the sandboxed frame loads an app's page from (routes/make_routes.py frame).
export function frameUrl(makeId, version, channel) {
  return `/api/makes/${encodeURIComponent(makeId)}/frame?v=${encodeURIComponent(version)}&channel=${encodeURIComponent(channel)}`;
}
export const newChannel = () => `m${Math.random().toString(36).slice(2, 12)}`;

// An error as the page reported it, cut to plain bounded text: it is the app's, so it is data, never markup.
export function cleanError(params) {
  const kind = ['error', 'promise', 'load', 'blocked'].includes(params?.kind) ? params.kind : 'error';
  const message = String(params?.message ?? '').replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, ' ').trim().slice(0, MAKES_LIMITS.errorChars) || 'Unknown error';
  const where = String(params?.where ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, MAKES_LIMITS.whereChars);
  return { kind, message, where };
}

// Host side. `getWindow()` returns the frame's contentWindow; only messages whose source is that window, on this
// channel, are heard. `onStorage(op, {key, value})` answers a storage call for the make the host shows (resolves to the
// answer, throws to refuse). Returns {handle(event), post(method, params), destroy()}.
export function createMakesBridge({ getWindow, channel, clock, onReady, onError, onMessage, onOpen, onStorage } = {}) {
  const limits = { message: makeLimiter(BRIDGE_LIMITS.message, clock), openLink: makeLimiter(BRIDGE_LIMITS.openLink, clock),
    rpc: makeLimiter(BRIDGE_LIMITS.rpc, clock), errors: makeLimiter(MAKES_LIMITS.errors, clock),
    storage: makeLimiter(MAKES_LIMITS.storage, clock) };
  let alive = true;
  const reply = (id, payload) => { if (id === undefined || !alive) return; try { getWindow()?.postMessage({ jsonrpc: '2.0', id, ...payload }, '*'); } catch { /* the frame is gone */ } };
  const refuse = (id, code, message) => reply(id, { error: { code, message } });
  async function handle(event) {
    if (!alive) return false;
    const win = getWindow?.();
    if (!win || event.source !== win) return false;
    const data = event.data;
    if (!data || typeof data !== 'object' || data.jsonrpc !== '2.0' || typeof data.method !== 'string') return false;
    if (channel && data.channel !== channel) return false;
    if (messageBytes(data) > BRIDGE_LIMITS.maxBytes) { refuse(data.id, -32600, 'That message is too large.'); return true; }
    const params = data.params && typeof data.params === 'object' ? data.params : {};
    const id = data.id;
    try {
      switch (data.method) {
        case 'ui/ready': onReady?.(); break;
        case 'ui/error': if (limits.errors.allow()) onError?.(cleanError(params)); break;
        case 'ui/message':
          if (typeof params.text !== 'string' || !params.text.trim()) return refuse(id, -32602, 'There is nothing to send.'), true;
          if (!limits.rpc.allow() || !limits.message.allow()) return refuse(id, -32000, 'That app is sending too fast.'), true;
          onMessage?.(params.text.replace(/\u0000/g, '').slice(0, 4000));
          reply(id, { result: { ok: true, drafted: true } });
          break;
        case 'ui/open-link': {
          const href = httpLink(params.url);
          if (!href) return refuse(id, -32602, 'Only http and https links can be opened.'), true;
          if (!limits.openLink.allow()) return refuse(id, -32000, 'That app is opening links too fast.'), true;
          onOpen?.(href);
          reply(id, { result: { ok: true, pending: true } });
          break;
        }
        case 'storage/get': case 'storage/set': case 'storage/remove': case 'storage/keys': case 'storage/clear': {
          const op = data.method.slice('storage/'.length);
          if (!onStorage) return refuse(id, -32601, 'This app has no storage here.'), true;
          const key = params.key;
          if (op !== 'keys' && op !== 'clear' && (typeof key !== 'string' || !key || key.length > MAKES_LIMITS.keyChars))
            return refuse(id, -32602, `A storage key is text, 1 to ${MAKES_LIMITS.keyChars} characters.`), true;
          if (!limits.storage.allow()) return refuse(id, -32000, 'That app is using its storage too fast.'), true;
          const result = await onStorage(op, op === 'set' ? { key, value: params.value ?? null } : op === 'keys' || op === 'clear' ? {} : { key });
          if (alive) reply(id, { result });
          break;
        }
        default: refuse(id, -32601, 'That call is not supported.');
      }
    } catch (error) { refuse(id, -32000, String(error?.message || 'That did not go through.').slice(0, 200)); }
    return true;
  }
  return {
    handle,
    post(method, params) { if (alive) try { getWindow()?.postMessage({ jsonrpc: '2.0', method, params }, '*'); } catch { /* gone */ } },
    destroy() { alive = false; },
    limits,
  };
}
