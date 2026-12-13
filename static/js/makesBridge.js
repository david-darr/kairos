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

// The element picker (Library phase 4b, 2026-12-11). In the Library's make tab only, the frame route adds this script
// after the shim (core/chat_makes.picker; for a diagram the Library puts it in a sandboxed srcdoc frame with the SVG).
// It runs inside the sandboxed frame, never with more rights than the app, and speaks only through the same door:
//   host -> page:  pick/mode {on, nonce}, pick/locate {paths}, pick/preview {path, style | reset}
//   page -> host:  pick/hover {path, name, box}, pick/select {path, name, box, leaf, text, x, y}, pick/boxes {boxes}
// It sends element paths (body>div:nth-of-type(2)>h1:nth-of-type(1)), short names and boxes: data, never code. The host
// checks the frame's window, the channel and a per-frame nonce, and readPick() takes only those three types, each
// field checked. The app's own code shares the frame, so it could still forge a pick; that is why a pick is treated
// as untrusted data: a path the server checks again (core/make_patch.py), a name shown as text and fenced for the model.
export const PICKER_TEMPLATE = String.raw`/*PICKER-START*/(function(){var C=__CHANNEL__,R=__ROOT__,H=window.__kairosHost,N='',on=false,want=[],raf=0,hov=null;
var AL=['color','fill','font-size','letter-spacing','border-radius','text-align'],OK=/^(#[0-9a-f]{6}|-?\d{1,3}(\.\d)?px|left|center|right|justify)$/;
var NAMES={h1:'Heading',h2:'Heading',h3:'Heading',h4:'Heading',h5:'Heading',h6:'Heading',p:'Paragraph',a:'Link',button:'Button',img:'Image',li:'List item',ul:'List',ol:'List',span:'Text',label:'Label',input:'Field',section:'Section',header:'Header',footer:'Footer',nav:'Menu',div:'Box',text:'Label',tspan:'Label',rect:'Box',circle:'Circle',ellipse:'Ellipse',path:'Shape',line:'Line',g:'Group',td:'Cell',th:'Cell',table:'Table'};
function send(m,p){if(!N)return;p.nonce=N;var d={jsonrpc:'2.0',method:m,params:p,channel:C};try{if(H)H.post(d);else parent.postMessage(d,'*');}catch(e){}}
function top(){return R==='svg'?document.querySelector('svg'):document.body;}
function path(el){var t=top(),s=[],d=0;if(!t||!el||el===t||!t.contains(el))return null;while(el&&el!==t){if(++d>40)return null;var p=el.parentElement,n=1,k=el.localName;if(!p)return null;for(var c=p.firstElementChild;c&&c!==el;c=c.nextElementSibling)if(c.localName===k)n++;s.unshift(k+':nth-of-type('+n+')');el=p;}s.unshift(R);return s.join('>');}
function find(p){var t=top();if(!t||typeof p!=='string')return null;var parts=p.split('>');if(parts.shift()!==R)return null;var el=t;for(var i=0;i<parts.length;i++){var m=/^([A-Za-z][\w-]*)(?::nth-of-type\((\d+)\))?$/.exec(parts[i]);if(!m)return null;var n=+(m[2]||1),hit=null;for(var c=el.firstElementChild;c;c=c.nextElementSibling)if(c.localName===m[1]&&--n===0){hit=c;break;}if(!hit)return null;el=hit;}return el;}
function box(el){var r=el.getBoundingClientRect();return{x:Math.round(r.left),y:Math.round(r.top),w:Math.round(r.width),h:Math.round(r.height)};}
function look(el){var c=getComputedStyle(el),n=function(v){v=parseFloat(v);return isFinite(v)?v:0;};return{color:R==='svg'?c.fill:c.color,'font-size':n(c.fontSize),'letter-spacing':c.letterSpacing==='normal'?0:n(c.letterSpacing),'border-radius':n(c.borderTopLeftRadius),'text-align':c.textAlign};}
function name(el){var t=(el.textContent||'').replace(/\s+/g,' ').trim();return ((NAMES[el.localName]||el.localName)+(t?': '+t.slice(0,40):'')).slice(0,80);}
function target(e){var el=e.target;if(el&&el.nodeType!==1)el=el.parentElement;return el&&el!==document.documentElement&&el!==document.body?el:null;}
document.addEventListener('mousemove',function(e){if(!on)return;var el=target(e);if(el===hov)return;hov=el;var p=el&&path(el);send('pick/hover',p?{path:p,name:name(el),box:box(el)}:{path:null});},true);
document.addEventListener('click',function(e){var a=e.target&&e.target.closest&&e.target.closest('a');if(R==='svg'&&a)e.preventDefault();if(!on)return;e.preventDefault();e.stopPropagation();var el=target(e),p=el&&path(el);if(!p)return;var r=el.getBoundingClientRect(),leaf=!el.firstElementChild&&(R!=='svg'||/^(text|tspan)$/.test(el.localName));
send('pick/select',{path:p,name:name(el),box:box(el),leaf:leaf,text:leaf?(el.textContent||'').slice(0,2000):'',x:r.width?(e.clientX-r.left)/r.width:0,y:r.height?(e.clientY-r.top)/r.height:0,look:look(el)});},true);
['mousedown','mouseup','pointerdown','pointerup','dblclick','submit','contextmenu','keydown'].forEach(function(t){document.addEventListener(t,function(e){if(on&&!(t==='keydown'&&e.key==='Tab')){e.preventDefault();e.stopPropagation();}},true);});
function boxes(){if(!want.length)return;var out=[];for(var i=0;i<want.length;i++){var el=find(want[i]);if(el)out.push({path:want[i],box:box(el)});}send('pick/boxes',{boxes:out});}
function later(){if(raf)return;raf=requestAnimationFrame(function(){raf=0;boxes();});}
addEventListener('scroll',later,true);addEventListener('resize',later);
window.addEventListener('message',function(e){if(e.source!==parent)return;var d=e.data||{};if(d.jsonrpc!=='2.0'||typeof d.method!=='string')return;var q=d.params||{};
if(d.method==='pick/mode'){if(typeof q.nonce==='string'&&q.nonce.length>=16)N=q.nonce;on=!!q.on;hov=null;document.documentElement.style.cursor=on?'crosshair':'';}
else if(d.method==='pick/locate'){want=Array.isArray(q.paths)?q.paths.filter(function(p){return typeof p==='string';}).slice(0,200):[];boxes();}
else if(d.method==='pick/preview'){var el=find(q.path);if(!el)return;if(!('k0' in el.dataset))el.dataset.k0=el.getAttribute('style')||'';if(q.reset){if(el.dataset.k0)el.setAttribute('style',el.dataset.k0);else el.removeAttribute('style');delete el.dataset.k0;later();return;}
var st=q.style||{};for(var k in st){if(AL.indexOf(k)>=0&&OK.test(String(st[k])))el.style.setProperty(k,String(st[k]));}later();}});
})();/*PICKER-END*/`;
export function pagePicker(channel, root = 'body') {
  return PICKER_TEMPLATE.replace('/*PICKER-START*/', '').replace('/*PICKER-END*/', '')
    .replace('__CHANNEL__', JSON.stringify(String(channel).replace(/[^A-Za-z0-9_-]/g, '')))
    .replace('__ROOT__', JSON.stringify(root === 'svg' ? 'svg' : 'body'));
}
export const PICK_METHODS = ['pick/hover', 'pick/select', 'pick/boxes'];
const PICK_PATH = {
  body: /^body(?:>[a-z][a-z0-9-]{0,40}:nth-of-type\([1-9][0-9]{0,4}\)){1,40}$/,
  svg: /^svg(?:>[A-Za-z][A-Za-z0-9-]{0,40}:nth-of-type\([1-9][0-9]{0,4}\)){1,40}$/,
};
const num = (value, low, high) => (typeof value === 'number' && Number.isFinite(value) ? Math.min(high, Math.max(low, value)) : null);
function pickBox(box) {
  if (!box || typeof box !== 'object') return null;
  const out = { x: num(box.x, -1e5, 1e5), y: num(box.y, -1e5, 1e5), w: num(box.w, 0, 1e5), h: num(box.h, 0, 1e5) };
  return Object.values(out).some(v => v === null) ? null : out;
}
const pickText = (value, max) => (typeof value === 'string' ? value.replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, ' ').slice(0, max) : '');
// The part's current look, as the picker read it from the page (Tweak starts from it): a colour as the browser writes
// it (rgb or rgba), sizes as numbers within sane bounds, an alignment from a fixed list. Anything else is dropped.
const ALIGN = { left: 'left', start: 'left', center: 'center', right: 'right', end: 'right', justify: 'justify', '-webkit-center': 'center' };
function pickLook(look) {
  if (!look || typeof look !== 'object') return null;
  const out = {};
  if (typeof look.color === 'string' && /^rgba?\(\s*\d{1,3}(\.\d+)?\s*,\s*\d{1,3}(\.\d+)?\s*,\s*\d{1,3}(\.\d+)?\s*(,\s*(0|1|0?\.\d+)\s*)?\)$/.test(look.color)) out.color = look.color;
  for (const [name, low, high] of [['font-size', 0, 2000], ['letter-spacing', -500, 500], ['border-radius', 0, 100000]]) {
    const value = num(look[name], low, high);
    if (value !== null) out[name] = Math.round(value * 10) / 10;
  }
  if (typeof look['text-align'] === 'string' && Object.hasOwn(ALIGN, look['text-align'])) out['text-align'] = ALIGN[look['text-align']];
  return out;
}
// A pick as the frame sent it, checked field by field; null for anything else (a wrong nonce, an unknown type, a bad
// path). root: 'body' (an app) or 'svg' (a diagram).
export function readPick(method, params, { nonce, root = 'body' } = {}) {
  if (!PICK_METHODS.includes(method) || !params || typeof params !== 'object') return null;
  if (typeof nonce !== 'string' || nonce.length < 16 || params.nonce !== nonce) return null;
  const okPath = p => typeof p === 'string' && p.length <= 1200 && PICK_PATH[root === 'svg' ? 'svg' : 'body'].test(p);
  if (method === 'pick/boxes') {
    if (!Array.isArray(params.boxes) || params.boxes.length > 200) return null;
    const boxes = params.boxes.map(b => (b && okPath(b.path) && pickBox(b.box) ? { path: b.path, box: pickBox(b.box) } : null)).filter(Boolean);
    return { type: 'boxes', boxes };
  }
  if (method === 'pick/hover' && params.path === null) return { type: 'hover', path: null };
  if (!okPath(params.path) || !pickBox(params.box)) return null;
  const pick = { type: method === 'pick/hover' ? 'hover' : 'select', path: params.path, box: pickBox(params.box),
    name: pickText(params.name, 80).replace(/\s+/g, ' ').trim() };
  if (pick.type === 'select') {
    pick.leaf = params.leaf === true;
    pick.text = pick.leaf ? pickText(params.text, 2000) : '';
    pick.x = num(params.x, 0, 1) ?? 0; pick.y = num(params.y, 0, 1) ?? 0;
    pick.look = pickLook(params.look);
  }
  return pick;
}

// Where the sandboxed frame loads an app's page from (routes/make_routes.py frame). `edit` (the Library's make tab
// only) adds the element picker.
export function frameUrl(makeId, version, channel, edit = false) {
  return `/api/makes/${encodeURIComponent(makeId)}/frame?v=${encodeURIComponent(version)}&channel=${encodeURIComponent(channel)}${edit ? '&edit=1' : ''}`;
}
export const newNonce = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2, '0')).join('');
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
export function createMakesBridge({ getWindow, channel, clock, onReady, onError, onMessage, onOpen, onStorage, onPick, pickNonce } = {}) {
  const limits = { message: makeLimiter(BRIDGE_LIMITS.message, clock), openLink: makeLimiter(BRIDGE_LIMITS.openLink, clock),
    pick: makeLimiter([{ count: 600, ms: 10_000 }], clock),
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
        // The element picker (Library phase 4b): heard only when this frame was opened for editing, with its nonce.
        case 'pick/hover': case 'pick/select': case 'pick/boxes': {
          const pick = onPick ? readPick(data.method, params, { nonce: pickNonce, root: 'body' }) : null;
          if (pick && limits.pick.allow()) onPick(pick);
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
