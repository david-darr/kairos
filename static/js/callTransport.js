import { api } from './api.js';

// The call's streamed routes come as line-by-line JSON, or as an event stream (`data: <json>` and a blank line per
// event) when asked: a Cloudflare Tunnel holds back anything but an event stream until it ends (Cloudflare plan U3).
// So the client asks for the event stream and reads whichever form the desktop answers with (an older desktop: lines).
export const STREAM_ACCEPT='text/event-stream, application/x-ndjson;q=0.9';
export function eventLines(contentType, onEvent) {
  const sse=/text\/event-stream/i.test(contentType||''); let data=null;
  const dispatch=()=>{ if(data!==null){ const text=data; data=null; if(text.trim()) onEvent(JSON.parse(text)); } };
  return {
    line(raw) {
      const line=raw.endsWith('\r')?raw.slice(0,-1):raw;
      if(!sse){ if(line.trim()) onEvent(JSON.parse(line)); return; }
      if(!line){ dispatch(); return; }
      if(line.startsWith(':')) return;
      if(line.startsWith('data:')){ const value=line.slice(line[5]===' '?6:5); data=data===null?value:data+'\n'+value; }
    },
    end(rest) { if(rest) this.line(rest); dispatch(); },
  };
}

export async function readEvents(path, body, signal, onEvent, keepalive = false) {
  const response = await fetch(path, { method:'POST', headers:{'Content-Type':'application/json',Accept:STREAM_ACCEPT}, body:JSON.stringify(body), signal, keepalive });
  if (!response.ok) { let error; try { error=(await response.json()).detail; } catch {} throw new Error(error || `Call request failed (${response.status})`); }
  const reader=response.body.getReader(), decoder=new TextDecoder(), lines=eventLines(response.headers.get('content-type'),onEvent); let buffer='';
  try {
    while (true) {
      const {done,value}=await reader.read(); buffer+=decoder.decode(value,{stream:!done});
      let at; while ((at=buffer.indexOf('\n'))>=0) { const line=buffer.slice(0,at); buffer=buffer.slice(at+1); lines.line(line); }
      if (buffer.length>3000000) throw new Error('Call stream exceeded its limit.');
      if (done) { lines.end(buffer); break; }
    }
  } finally { await reader.cancel().catch(()=>{}); reader.releaseLock(); }
}

// Where a call is heard from, for the server's voice timing (2.4.0 Voice §1): the desktop app, a phone or tablet's
// browser, or a computer's browser. The audio route is not known to a web page, so it is always "unknown".
export function callDevice(win = globalThis.window) {
  if (win?.jarvis) return 'desktop';
  const coarse = win?.matchMedia?.('(pointer: coarse)')?.matches;
  if (coarse) return Math.min(win.screen?.width || 0, win.screen?.height || 0) >= 600 ? 'tablet' : 'phone';
  return win ? 'browser' : 'unknown';
}

export function callTransport(controller, onStatus, onPush) {
  let record=null, abort=null, poll=null, disposed=false, epoch=0, savedSummary='', shownLines='', soon=0, watcher=null, lastRequestId=null;
  // The generation of the reply being heard (2.4.0 Voice §2). The server moves it on at every new reply, so the record
  // from the last poll may name the previous one: it counts only when it names this turn (voice.turn_id), or when a
  // turn event carries it. Unknown: the interrupt names none, and the server takes it for the reply now playing.
  let heardGeneration=null;
  // Every reply names its own number, a report of finished work and a call's first words too.
  const told=onEvent=>event=>{ if(Number.isInteger(event?.generation)) heardGeneration=event.generation; onEvent(event); };
  const noteGeneration=(voice)=>{ if(voice&&Number.isInteger(voice.generation)&&(lastRequestId===null||voice.turn_id===lastRequestId)) heardGeneration=voice.generation; };
  // Whether the server records the microphone and the audio route (host feature voice_capture_state): its voice
  // block then says capture. Otherwise nothing is sent (the routes would answer 404).
  const voiceStates=()=>!!record&&!record.ended&&typeof record.voice?.capture==='string';
  async function check() {
    if (!record || disposed) return;
    const ident=record.id, mine=epoch;
    try { const next=await api(`/api/agent-calls/${ident}`);if(mine!==epoch||disposed)return;record=next; noteGeneration(record.voice); onStatus?.(record); if(record.summary_state==='saved'&&savedSummary!==record.summary){await controller.summarySaved?.(record);savedSummary=record.summary;}
      // What was said is in the chat before the summary is written: shown at once, then once more with the summary.
      else if(record.summary_state!=='saved'&&record.lines_saved&&shownLines!==ident){await controller.summarySaved?.(record);shownLines=ident;} }
    catch {}
    if (!disposed && record && (!record.ended || record.summary_state==='pending' || record.summary_state==='saved'&&savedSummary!==record.summary || record.jobs.some(j=>['running','ready'].includes(j.status)))) poll=setTimeout(check,record.ended&&record.summary_state==='pending'&&shownLines!==ident&&soon++<10?300:2000);
  }
  const finish=async()=> {
    if (!record || record.ended) return;
    abort?.abort(); watcher?.abort(); clearTimeout(poll);
    const ident=record.id,mine=epoch; record={...record,ended:true};soon=0;
    try { const next=await api(`/api/agent-calls/${ident}/end`,{method:'POST',keepalive:true,toast:false});if(mine!==epoch||disposed)return;record=next;onStatus?.(record); }
    catch { /* The heartbeat timeout recovers a disconnected call. */ }
    if(!disposed) check();
  };
  // The call's push channel: finished work arrives the moment it happens. The poll above stays as the fallback,
  // and this reconnects (a short pause) for as long as the call lives.
  async function watch(ident, mine) {
    let quick=0;
    while (!disposed && mine===epoch && record && !record.ended) {
      watcher=new AbortController();const opened=Date.now();
      try { await readEvents(`/api/agent-calls/${ident}/watch`,{},watcher.signal,event=>{ if(mine===epoch&&!disposed)onPush(event); }); } catch {}
      if (disposed || mine!==epoch || !record || record.ended) return;
      // A link that keeps failing at once (an older server, a proxy) is left to the poll.
      quick=Date.now()-opened<1000?quick+1:0;
      if (quick>=5) return;
      await new Promise(resolve=>setTimeout(resolve,2000));
    }
  }
  const unload=()=>{if(record&&!record.ended) navigator.sendBeacon(`/api/agent-calls/${record.id}/end`,new Blob(['{}'],{type:'application/json'}));};
  window.addEventListener('pagehide',unload);
  return {
    get record(){return record;},
    // The request id of the newest turn, so its timing marks land on the same server record (voice_trace).
    get lastRequestId(){return lastRequestId;},
    async start(agent,endpoint,model,ringId=null,realtime=false) { clearTimeout(poll);const mine=++epoch; const parent_id=await controller.ensureSession(); const room_id=controller.roomId?.()||null; const next=await api('/api/agent-calls',{method:'POST',body:JSON.stringify({parent_id,agent_id:controller.agentId?.()||agent.id,endpoint_id:endpoint,model:model||null,...(room_id?{room_id}:{}),...(ringId?{ring_id:ringId}:{}),...(realtime?{realtime:true}:{})})});if(disposed||mine!==epoch){api(`/api/agent-calls/${next.id}/end`,{method:'POST',keepalive:true,toast:false}).catch(()=>{});throw new Error('Call ended during setup.');}record=next;savedSummary='';lastRequestId=null;heardGeneration=null;check();if(onPush)watch(next.id,mine); return record; },
    async turn(text,onEvent,{typed=false,planned=false}={}) { abort=new AbortController(); const current=abort; lastRequestId=crypto.randomUUID(); heardGeneration=null; try {await readEvents(`/api/agent-calls/${record.id}/turn`,{text,request_id:lastRequestId,...(typed?{typed:true}:{}),...(planned?{speech_plan:true}:{})},current.signal,told(onEvent));}finally{if(abort===current)abort=null;} },
    // The bot's first words on a call that answers a ring: the reason it rang.
    async opening(onEvent) {abort=new AbortController();const current=abort;try{await readEvents(`/api/agent-calls/${record.id}/opening`,{},current.signal,told(onEvent));}finally{if(abort===current)abort=null;}},
    async update(taskId,onEvent) {abort=new AbortController();const current=abort;try{await readEvents(`/api/agent-calls/${record.id}/work/${taskId}/update`,{},current.signal,told(onEvent));}finally{if(abort===current)abort=null;}},
    // `spoken` = a barge-in: the user talked over the reply while it was being said, so the server marks it cut off.
    // `heard` = the sentences that had begun to play: the server keeps only those (plus an [interrupted] marker) in the history.
    // `generation` (2.4.0 Voice §2): the reply being heard, when the server shares its turn state; a late interrupt
    // for an older reply then changes nothing.
    interrupt(spoken=false,heard=null){abort?.abort();const generation=heardGeneration??(lastRequestId===null?record?.voice?.generation:null);if(record&&!record.ended)api(`/api/agent-calls/${record.id}/interrupt`,{method:'POST',toast:false,...(spoken||heard||Number.isInteger(generation)?{body:JSON.stringify({spoken:!!spoken,...(Array.isArray(heard)?{heard}:{}),...(Number.isInteger(generation)?{generation}:{})})}:{})}).catch(()=>{});},
    // Mute and unmute (2.4.0 Voice §4): the microphone is already stopped or started here; the server records it so
    // every device shows Muted and a spoken turn that still arrives is refused. Best effort: the call goes on without it.
    capture(state){ if(!voiceStates()||!['open','muted'].includes(state)) return Promise.resolve(null);
      return api(`/api/agent-calls/${record.id}/capture`,{method:'POST',toast:false,body:JSON.stringify({state})}).then(next=>{ if(next&&record?.voice) record={...record,voice:{...record.voice,...next}}; return next; },()=>null); },
    // The audio route (2.4.0 Voice §4): `lost` when the headphones or the chosen speaker went away (playback is
    // already paused here), `resume` when the person chose to hear the voice again.
    route(event){ if(!voiceStates()||!['lost','resume'].includes(event)) return Promise.resolve(null);
      return api(`/api/agent-calls/${record.id}/route`,{method:'POST',toast:false,body:JSON.stringify({event})}).then(next=>{ if(next&&record?.voice) record={...record,voice:{...record.voice,...next}}; return next; },()=>null); },
    stopWork(id){return api(`/api/agent-calls/${record.id}/work/${id}/stop`,{method:'POST'}).then(check);},
    // Look at the call record now (a pushed finish), instead of waiting out the poll.
    refresh(){clearTimeout(poll);return check();},
    end:finish,
    dispose(){finish();disposed=true;epoch++;clearTimeout(poll);watcher?.abort();window.removeEventListener('pagehide',unload);},
  };
}
