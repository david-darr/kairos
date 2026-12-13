// window.kairos for an app exported as one offline HTML file (Makes unit D's export, decision D3 a; storage kept,
// fix/makes-export-storage 2026-12-01). core/chat_makes.py export_html puts the text between the markers into the file's
// head, with the placeholders filled in; this file is the only copy, and scripts/test_makes_export_storage.cjs runs it.
//
// Inside Kairos an app's storage lives on the server, per make (core/chat_makes.py storage). An exported file runs on
// its own, at the top of a normal browser tab with no Kairos to answer, so it keeps the same API in the browser's
// localStorage instead. The exported page is not sandboxed (it is the whole tab, not Kairos's frame), so localStorage
// is open to it; nothing in Kairos's own sandbox changes.
//   - Same API and answers as in Kairos: get -> value or null; set/remove -> {ok, used, quota}; keys -> sorted list;
//     clear -> {ok, used: 0, quota}. Values are plain JSON (copied in and out).
//   - Same limits: 5 MB counted as the compact UTF-8 JSON of all the app's values, at most 1000 keys, keys 1 to 200
//     characters, values nested at most 32 deep, a call's message at most 1 MB. A refused call saves nothing.
//   - Namespaced per make: one localStorage entry, __NS__ (derived from the make, never its contents), so two exported
//     apps opened from disk never share data even where the browser gives every local file one origin.
//   - Not seeded: the export carries none of the values the app saved in Kairos (unit D: the file holds no user data),
//     so the exported app starts empty and keeps its own from then on.
//   - Fail soft: if the browser will not keep data (private mode, site data blocked, a sandboxed viewer), the values
//     stay in memory for the visit and the console says so. A stored entry that is not this app's JSON is left as it
//     is (memory only), never overwritten.
//   - Another tab of the same file sees changes through the storage event.
// Kept to ES5 so an old browser opening the file still runs it.
export const EXPORT_SHIM_TEMPLATE = String.raw`/*SHIM-START*/(function(){
var NS=__NS__,Q=__QUOTA__,MK=__MAX_KEYS__,KC=__KEY_CHARS__,MD=__MAX_DEPTH__,MB=__MAX_MESSAGE__;
var LS=null,m={},own=Object.prototype.hasOwnProperty;
function say(t){try{console.warn('kairos.storage: '+t);}catch(e){}}
function bytes(t){try{return new TextEncoder().encode(t).length;}catch(e){return unescape(encodeURIComponent(t)).length;}}
function fail(t){return Promise.reject(new Error(t));}
function load(raw){if(raw===null)return {};var p=JSON.parse(raw);if(!p||typeof p!=='object'||Array.isArray(p))throw new Error('not an object');return p;}
try{LS=window.localStorage;var probe=NS+':probe';LS.setItem(probe,'1');LS.removeItem(probe);}
catch(e){LS=null;say('this browser will not keep data for this file ('+(e&&e.name||e)+'), so what the app saves lasts only until the page is closed.');}
if(LS){try{m=load(LS.getItem(NS));}catch(e){LS=null;m={};say('the data this browser holds for this app could not be read, so it is left as it is and what the app saves now lasts only until the page is closed.');}}
try{window.addEventListener('storage',function(e){if(!LS||(e.key!==NS&&e.key!==null))return;try{m=load(LS.getItem(NS));}catch(x){}});}catch(e){}
function key(k){return typeof k==='string'&&k.length>=1&&k.length<=KC&&k.indexOf('\u0000')<0;}
function deep(v){var s=[[v,0]];while(s.length){var it=s.pop(),x=it[0];if(x&&typeof x==='object'){if(it[1]>=MD)return false;for(var k in x)if(own.call(x,k))s.push([x[k],it[1]+1]);}}return true;}
function copy(v){return v===undefined?null:JSON.parse(JSON.stringify(v));}
function save(next){var text=JSON.stringify(next),used=bytes(text);
if(used>Q)return fail("This app's storage is full ("+Math.floor(Q/1048576)+' MB per app). Remove something first.');
if(LS){try{if(text==='{}')LS.removeItem(NS);else LS.setItem(NS,text);}catch(e){return fail('The browser would not keep that ('+(e&&e.name||e)+'): its storage for this file is full or blocked. Nothing was saved.');}}
m=next;return Promise.resolve({ok:true,used:used,quota:Q});}
function without(k){var n={};for(var x in m)if(own.call(m,x)&&x!==k)n[x]=m[x];return n;}
var BAD_KEY='A storage key is text, 1 to '+KC+' characters.';
var s={get:function(k){k=String(k);if(!key(k))return fail(BAD_KEY);return Promise.resolve(own.call(m,k)?copy(m[k]):null);},
set:function(k,v){var d;k=String(k);try{d=copy(v);}catch(e){return fail('kairos.storage keeps plain data: text, numbers, true/false, lists and objects.');}
if(!key(k))return fail(BAD_KEY);
if(bytes(JSON.stringify({key:k,value:d}))>MB)return fail('That message is too large.');
if(!deep(d))return fail('A stored value nests lists and objects at most '+MD+' deep.');
if(!own.call(m,k)&&Object.keys(m).length>=MK)return fail('An app keeps at most '+MK+' keys.');
var n=without(k);n[k]=d;return save(n);},
remove:function(k){k=String(k);if(!key(k))return fail(BAD_KEY);return save(without(k));},
keys:function(){return Promise.resolve(Object.keys(m).sort());},
clear:function(){return save({}).then(function(r){return {ok:true,used:0,quota:Q};});}};
try{Object.freeze(s);}catch(e){}
window.kairos={send:function(){},open:function(){},theme:{},storage:s};
})();/*SHIM-END*/`;

// The shim with its placeholders filled, as the export does (Node tests).
export function exportShim({ ns, quota, maxKeys, keyChars, maxDepth, maxMessage }) {
  return EXPORT_SHIM_TEMPLATE.replace('/*SHIM-START*/', '').replace('/*SHIM-END*/', '')
    .replace('__NS__', JSON.stringify(ns)).replace('__QUOTA__', String(quota)).replace('__MAX_KEYS__', String(maxKeys))
    .replace('__KEY_CHARS__', String(keyChars)).replace('__MAX_DEPTH__', String(maxDepth)).replace('__MAX_MESSAGE__', String(maxMessage));
}
