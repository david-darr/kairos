"""Native calls use their own transcript; after the call its summary, latency and transcript enter the bot's chat."""
import asyncio
import contextlib
import json
import time
import base64
from typing import Literal, Optional
from fastapi import APIRouter, Depends, HTTPException, Query, Request, WebSocket, WebSocketDisconnect
from pydantic import BaseModel, ConfigDict, Field
from core.middleware import get_current_user, phone_device, require_admin, require_user
from services import agent_calls as calls
from core import call_voices
from services import realtime_session
from core import realtime_settings, realtime_usage
from core import call_streams

router = APIRouter(prefix='/api/agent-calls', tags=['agent calls'])

class Start(BaseModel):
    parent_id: str
    agent_id: str = Field(default='', max_length=80)   # empty: a Chats call (host feature chat_calls)
    endpoint_id: str = ''   # empty: a bot with its own list of models picks from it (services/bot_model_turn.py for_call)
    model: str | None = Field(default=None, max_length=160)
    room_id: str | None = Field(default=None, max_length=64)
    ring_id: str | None = Field(default=None, pattern='^[0-9a-f]{32}$')
    realtime: bool = False   # realtime voice will talk on this call: endpoint_id and model only write its summary

class Turn(BaseModel):
    text: str = Field(min_length=1, max_length=6000)
    request_id: str = Field(min_length=1, max_length=80)
    typed: bool = False   # typed into the call bar rather than spoken; marked in the transcript
    speech_plan: bool = False   # this page speaks the server's `speech` pieces with a local or cloud voice (voice_natural)

class VoiceServer(BaseModel):
    url: str = Field(max_length=300)
    protocol: Literal['voicebox','compatible','kokoro','elevenlabs']

class Speak(BaseModel):
    text: str = Field(min_length=1, max_length=1600)
    model: str = Field(min_length=1, max_length=160)
    voice: str = Field(min_length=1, max_length=160)
    pace: float | None = Field(default=None, ge=0.75, le=1.3)   # from the reply's `speech` pieces (voice_natural)

class Timing(BaseModel):
    end_to_audio_ms: int | None = Field(default=None,ge=0,le=600000)
    first_audio_ms: int | None = Field(default=None,ge=0,le=600000)
    since_start_ms: int | None = Field(default=None,ge=0,le=3600000)   # the call's first audio after it opened
    trace: dict[str, int | list[int]] | None = None
    # 2.4.0 Voice §1 (host feature voice_trace): which turn these marks belong to, and where the sound went.
    request_id: str | None = Field(default=None, max_length=80)
    device: Literal['desktop','phone','tablet','browser','unknown'] = 'unknown'
    route: Literal['speaker','earpiece','wired','bluetooth','unknown'] = 'unknown'

@router.get('/voice-trace')
async def voice_trace_summary(user: str = Depends(require_user)):
    """p50 and p95 voice timings per surface, transport, device and route (2.4.0); 404 while voice_trace is off."""
    from services import voice_trace
    if not voice_trace.enabled(): raise HTTPException(404, 'Voice timing is not available on this Kairos.')
    return voice_trace.summary(user)

class VoiceGuide(BaseModel):
    model_config = ConfigDict(extra='forbid')
    pace: Optional[float] = None
    words: dict[str, str] = Field(default_factory=dict, max_length=60)

@router.get('/voice-guide')
async def voice_guide_get(user: str = Depends(require_user)):
    """The person's pace and pronunciation list (2.4.0 audit, Voice §3; 404 while voice_natural is off)."""
    from core import voice_natural
    _voice_feature('voice_natural')
    guide = voice_natural.load_guide(strict=True)
    return {'guide': guide, 'kip': voice_natural.profile('kip', guide),
            'pace': [voice_natural.PACE_MIN, voice_natural.PACE_MAX]}

@router.put('/voice-guide')
async def voice_guide_put(body: VoiceGuide, user: str = Depends(require_user)):
    from core import call_voices, voice_natural
    _voice_feature('voice_natural')
    raw = body.model_dump(exclude_none=True)
    try:
        voice_natural.check_options(call_voices.configuration().get('protocol') or 'device', raw)
        return {'guide': voice_natural.save_guide(raw)}
    except ValueError as error: raise HTTPException(422, str(error)) from error

@router.post('/{ident}/timing')
async def timing(ident: str, body: Timing, user: str = Depends(require_user)):
    """One measured turn from the call screen. Kept per call (agent_calls.record_latency) and shown in More."""
    call=calls.require(ident,user)
    if body.end_to_audio_ms is not None or body.first_audio_ms is not None:
        call['last_audio_timing']=body.model_dump(exclude={'trace','since_start_ms','request_id','device','route'})
    if body.trace and len(body.trace)<=16:calls.logger.debug('call voice trace call=%s %s',ident,json.dumps(body.trace))
    if body.trace and body.request_id:
        from services import voice_trace
        voice_trace.client(call, body.request_id, {k: v for k, v in body.trace.items() if isinstance(v, int)}, body.device, body.route)
    calls.logger.info('call audio timing call=%s speech_end_to_audio_ms=%s first_audio_ms=%s',ident,body.end_to_audio_ms,body.first_audio_ms)
    latency=calls.record_latency(call,gap_ms=body.end_to_audio_ms,first_audio_ms=body.since_start_ms)
    return {'ok':True,'latency':latency,'line':calls.latency_line(latency)}

class Typed(BaseModel):
    text: str = Field(min_length=1, max_length=2000)

@router.post('/{ident}/typed')
async def typed(ident: str, body: Typed, user: str = Depends(require_user)):
    """Text the person typed in the bot's chat while this call is live: read into the call (Hermes audit)."""
    call=calls.require(ident,user)
    if call['ended']:raise HTTPException(409,'This call has ended.')
    if call.get('room_id'):raise HTTPException(409,'Type in the room; group calls do not read texts.')
    return {'ok':calls.text_into_call(call,body.text)}

@router.get('/realtime-choices')
async def realtime_choices(user: str = Depends(require_user)):
    return realtime_session.choices()

class RealtimeSettings(BaseModel):
    endpoint_id: str | None = Field(default=None, max_length=80)
    voice: str | None = Field(default=None, max_length=60)
    bot_id: str = Field(default='', max_length=80)

@router.get('/realtime-settings')
async def realtime_settings_get(user: str = Depends(require_user)):
    return realtime_settings.get()

@router.put('/realtime-settings')
async def realtime_settings_put(body: RealtimeSettings, user: str = Depends(require_user)):
    try:return realtime_settings.update(body.endpoint_id,body.voice,body.bot_id)
    except ValueError as error:raise HTTPException(422,str(error)) from error

@router.get('/realtime-usage')
async def realtime_usage_get(month: str = '', user: str = Depends(require_user)):
    return realtime_usage.summary(month if len(month)==7 else '')

def _same_origin(socket):
    origin=socket.headers.get('origin')
    if not origin:return True
    from urllib.parse import urlparse
    return urlparse(origin).netloc==socket.headers.get('host','')

@router.websocket('/{ident}/realtime')
async def realtime(socket: WebSocket, ident: str):
    """The browser's side of a realtime call: PCM16 16 kHz microphone audio in (binary), the model's audio and small events
    out (JSON). The provider key stays here; the first message says which connection and voice (and the paid consent)."""
    user=get_current_user(socket)
    try:
        if user is None or not _same_origin(socket):raise HTTPException(401,'authentication required')
        call=calls.require(ident,user)
    except HTTPException:
        await socket.close(1008);return
    await socket.accept()
    async def sink(message):
        try:await socket.send_text(json.dumps(message))
        except Exception:pass
    session=None; mine=object(); ended=False
    try:
        first=json.loads(await asyncio.wait_for(socket.receive_text(),15))
        if first.get('type')=='resume':
            # The socket dropped but the call did not end (Cloudflare plan U3b): pick up the held provider session.
            held=realtime_session.SESSIONS.get(call['id'])
            if held is None or held.closed or call['ended']:raise ValueError('This realtime call has ended.')
            await held.attach(mine,sink);session=held
        else:
            if first.get('type')!='start':raise ValueError('Send start first.')
            if not first.get('consent'):raise ValueError('Enable paid realtime voice explicitly before starting this call.')
            if call['ended'] or call.get('room_id') or call.get('chat_call'):raise ValueError('Realtime voice is not available for this call.')
            if first.get('endpoint_id') not in {c['id'] for c in realtime_session.choices()}:
                raise ValueError('Add an API connection with a key for OpenAI (Realtime or GPT-Live), xAI or Google in Settings > Models and voice > Models and connections.')
            session=realtime_session.RealtimeSession(call,first['endpoint_id'],str(first.get('voice') or ''),sink)
            session.owner=mine
            await session.start()
        while True:
            message=await socket.receive()
            if message.get('type')=='websocket.disconnect':
                ended=message.get('code')==4401        # signed out (core/middleware.py): not a dropped connection
                break
            if session.owner is not mine:break     # a newer socket took this call over
            if message.get('bytes'):await session.send_audio(message['bytes'],16000);continue
            try:event=json.loads(message.get('text') or '{}')
            except ValueError:continue
            kind=event.get('type')
            if kind=='played':await session.played(event.get('item_id'),float(event.get('ms') or 0))
            elif kind=='mute':await session.set_muted(bool(event.get('value')))
            elif kind=='end':ended=True;break
    except (ValueError,asyncio.TimeoutError) as error:
        ended=True
        await sink({'type':'error','message':str(error) if isinstance(error,ValueError) else 'Realtime voice startup timed out.'})
    except WebSocketDisconnect:
        pass
    except Exception:
        ended=True
        await sink({'type':'error','message':'Realtime voice could not connect. Check API access, billing and the selected connection.'})
    finally:
        async def expired(session=session):
            await session.close()
            if not call['ended']:calls.end(call)
        # A socket that dropped without "end" holds the session for a reconnect; anything else ends it as before.
        held=bool(session) and not ended and session.detach(mine,expired)
        if session and not held and session.owner in (mine,None) and not session.detached:
            await session.close()
            if not call['ended'] and session.ready_at is not None:calls.end(call)
        with contextlib.suppress(Exception):await socket.close()

@router.get('/voices')
async def voices(request: Request, own: bool = False, user: str = Depends(require_user)):
    """The voices a call can speak with. `own`: Kairos's built-in ones, whatever was chosen. `offer`: the Kairos voices are not on
    this computer and this person may download them."""
    try:
        found = await call_voices.catalog(own)
        if found.get('protocol') == 'kokoro':
            from core import pocket_voice
            offer = await asyncio.to_thread(pocket_voice.offer)
            if offer:
                with contextlib.suppress(HTTPException):
                    require_admin(request); found = {**found, 'offer': offer}
        return found
    except Exception: return {**call_voices.configuration(),'voices':[],'models':[],'error':'Local voice server unavailable. Start it and refresh voices.'}

@router.put('/voices')
async def configure_voice(body: VoiceServer, user: str = Depends(require_admin)):
    try: return call_voices.configure(body.url, body.protocol)
    except ValueError as error: raise HTTPException(422, str(error)) from error

@router.post('/speak')
async def speak(body: Speak, request: Request, user: str = Depends(require_user)):
    async def events():
        try:
            async for item in call_voices.pcm(body.text,body.model,body.voice,**({'pace':body.pace} if body.pace else {})):
                yield json.dumps({'audio':base64.b64encode(item['audio']).decode()} if 'audio' in item else item)+'\n'
            yield '{"done":true}\n'
        except Exception:
            yield '{"error":"Voice playback failed. Check the local voice engine and selected profile."}\n'
    return call_streams.respond(request,events())

@router.get('/choices')
async def choices(agent_id: str = Query(default='', max_length=80), room_id: str = Query(default='', max_length=64),
                  user: str = Depends(require_user)):
    return calls.choices(agent_id, room_id, user)

@router.get('/features')
async def features(user: str = Depends(require_user)):
    """Which 2.4.0 call features this Kairos has on, so the page offers only what the server will accept."""
    from core import host_features
    out = {'chat_calls': calls.chat_calls_enabled()}
    if host_features.enabled('call_screen_share'): out['call_screen_share'] = True   # named only when on: the default answer is as in 2.3
    if host_features.enabled('call_live_video'): out['call_live_video'] = True
    return out

@router.get('/voice-features')
async def voice_features(user: str = Depends(require_user)):
    """Which 2.4.0 voice features this Kairos has on (host features), so the call screen offers only what the
    server will accept. An older Kairos has no such route: the screen reads that as all off."""
    from core import host_features
    names = ('voice_duplex_fallback', 'call_browser_float', 'call_keep_alive', 'call_kept_notice', 'call_captions', 'call_finish_speaking', 'call_screen_share', 'call_recap',
             'voice_turn_state', 'voice_events', 'voice_stop_results', 'voice_approval')
    return {name: host_features.enabled(name) for name in names}

@router.get('/pending/{parent_id}')
async def pending(parent_id: str, user: str = Depends(require_user)):
    return calls.pending(parent_id, user)

@router.post('')
async def start(body: Start, user: str = Depends(require_user)):
    if body.agent_id and not body.endpoint_id:   # picking may look at a local server; look before, off the loop, and it is remembered
        from services import bot_model_turn
        await asyncio.to_thread(bot_model_turn.can_start, body.agent_id)
    try: return calls.start(body.parent_id, body.agent_id, body.endpoint_id, body.model, user, room_id=body.room_id, ring_id=body.ring_id, realtime=body.realtime)
    except ValueError as error: raise HTTPException(422, str(error)) from error

@router.get('/{ident}')
async def status(ident: str, user: str = Depends(require_user)):
    call = calls.require(ident, user)
    call['last_seen'] = time.time()
    return calls.view(call)

@router.post('/{ident}/turn')
async def turn(ident: str, body: Turn, request: Request, user: str = Depends(require_user)):
    call = calls.require(ident, user)
    async def events():
        try:
            async for event in calls.turn(call, body.text, body.request_id, typed=body.typed, planned=body.speech_plan):
                yield json.dumps(event) + '\n'
        except HTTPException as error:
            yield json.dumps({'type':'error','message':str(error.detail)}) + '\n'
    return call_streams.respond(request,events())

class Interrupt(BaseModel):
    spoken: bool = False
    heard: list[str] | None = Field(default=None, max_length=60)   # the sentences that had begun to play, in order
    generation: int | None = Field(default=None, ge=0)   # 2.4.0: the generation heard; an older one changes nothing

@router.post('/{ident}/interrupt')
async def interrupt(ident: str, body: Interrupt | None = None, user: str = Depends(require_user)):
    applied = calls.interrupt(calls.require(ident, user), spoken=bool(body and body.spoken), heard=[h[:1600] for h in body.heard] if body and body.heard is not None else None,
                              generation=body.generation if body else None)
    return {'ok':True} if applied else {'ok':True,'stale':True}

@router.post('/{ident}/reconnect')
async def reconnect(ident: str, user: str = Depends(require_user)):
    """Come back to a live call: a new generation, the destination checked again, nothing replayed (2.4.0); 404 while
    the host feature voice_turn_state is off."""
    from core import host_features
    if not host_features.enabled('voice_turn_state'): raise HTTPException(404, 'Not available on this Kairos.')
    return calls.reconnect(calls.require(ident, user), user)

def _voice_feature(name):
    from core import host_features
    if not host_features.enabled(name): raise HTTPException(404, 'Not available on this Kairos.')

class Capture(BaseModel):
    state: Literal['open', 'muted']

@router.post('/{ident}/capture')
async def capture(ident: str, body: Capture, user: str = Depends(require_user)):
    """Mute or unmute: the client has already stopped or started its microphone (2.4.0 Voice §4, voice_capture_state)."""
    _voice_feature('voice_capture_state')
    return calls.capture(calls.require(ident, user), body.state)

class Route(BaseModel):
    event: Literal['lost', 'resume']

@router.post('/{ident}/route')
async def audio_route(ident: str, body: Route, user: str = Depends(require_user)):
    """The audio route was lost (playback pauses) or the person chose to resume (2.4.0 Voice §4)."""
    _voice_feature('voice_capture_state')
    return calls.route(calls.require(ident, user), body.event)

class Connection(BaseModel):
    state: Literal['lost', 'back']

@router.post('/{ident}/connection')
async def connection(ident: str, body: Connection, user: str = Depends(require_user)):
    """The page lost or regained its link to this call: "reconnecting" is its primary state meanwhile (voice_events)."""
    _voice_feature('voice_events')
    return calls.connection(calls.require(ident, user), body.state)

class Engines(BaseModel):
    model_config = ConfigDict(extra='forbid')
    transcription: Optional[str] = Field(default=None, max_length=80)
    speaker: Optional[str] = Field(default=None, max_length=80)

@router.post('/{ident}/engines')
async def engines(ident: str, body: Engines, user: str = Depends(require_user)):
    """Which recognition and voice the page is using, shown apart from the model and the transport (voice_events)."""
    _voice_feature('voice_events')
    return calls.set_engines(calls.require(ident, user), body.transcription, body.speaker)

class StopBody(BaseModel):
    model_config = ConfigDict(extra='forbid')
    task_id: Optional[str] = Field(default=None, max_length=80)

@router.post('/{ident}/stop')
async def stop(ident: str, body: StopBody | None = None, user: str = Depends(require_user)):
    """Stop: the audio now, and a named job only as far as its run acknowledges it (voice_stop_results)."""
    _voice_feature('voice_stop_results')
    call = calls.require(ident, user)
    if call['ended']: raise HTTPException(409, 'This call has ended.')
    return await calls.stop(call, body.task_id if body else None)

class ScreenFrame(BaseModel):
    model_config = ConfigDict(extra='forbid')
    frame: str = Field(min_length=20, max_length=2_400_000)
    source: Literal['screen', 'camera'] = 'screen'   # camera: a paired phone's own (call_live_video)

@router.post('/{ident}/screen')
async def share_screen(ident: str, body: ScreenFrame, request: Request, user: str = Depends(require_user)):
    """One still frame of the shared screen (call_screen_share), or of the paired phone's camera (call_live_video), for the next
    turn; never stored."""
    camera = body.source == 'camera'
    _voice_feature('call_live_video' if camera else 'call_screen_share')
    device = phone_device(request) if camera else None
    if camera and (not device or device.get('kind', 'phone') != 'phone'): raise HTTPException(403, 'Only a paired phone can show its camera.')
    return calls.share_screen(calls.require(ident, user), body.frame, body.source, (device or {}).get('id', ''))

@router.delete('/{ident}/screen')
async def stop_sharing(ident: str, user: str = Depends(require_user)):
    from core import host_features
    if not host_features.enabled('call_live_video'): _voice_feature('call_screen_share')
    return calls.stop_sharing(calls.require(ident, user))

class ApprovalOffer(BaseModel):
    model_config = ConfigDict(extra='forbid')
    request_id: str = Field(min_length=1, max_length=80)

class ApprovalHeard(BaseModel):
    model_config = ConfigDict(extra='forbid')
    text: str = Field(default='', max_length=300)
    confidence: Optional[float] = Field(default=None, ge=0, le=1)
    noise: bool = False

@router.post('/{ident}/approval/offer')
async def approval_offer(ident: str, body: ApprovalOffer, user: str = Depends(require_user)):
    """Read a waiting approval back, with the phrase that approves it (voice_approval; the one gate still decides)."""
    _voice_feature('voice_approval')
    from core import voice_approval
    call = calls.require(ident, user)
    if call['ended']: raise HTTPException(409, 'This call has ended.')
    try: return voice_approval.offer(call, body.request_id, user)
    except voice_approval.VoiceApprovalRefused as error: raise HTTPException(409, str(error)) from error

@router.post('/{ident}/approval/hear')
async def approval_hear(ident: str, body: ApprovalHeard, request: Request, user: str = Depends(require_user)):
    """What the paired phone heard while an approval is open. Only a paired phone's own token can approve."""
    _voice_feature('voice_approval')
    from core import phone_devices, voice_approval
    call = calls.require(ident, user)
    if call['ended']: raise HTTPException(409, 'This call has ended.')
    return voice_approval.hear(call, user, text=body.text, confidence=body.confidence, noise=body.noise,
                               device=phone_devices.device_for(request))

class KeepTranscript(BaseModel):
    model_config = ConfigDict(extra='forbid')
    keep: bool
    keep_days: Optional[Literal[7, 30]] = None   # call_recap: None keeps it until the person deletes it


class RecapLink(BaseModel):
    model_config = ConfigDict(extra='forbid')
    title: str = Field(default='', max_length=300)
    url: str = Field(max_length=2000)


class RecapSaved(BaseModel):
    model_config = ConfigDict(extra='forbid')
    title: str = Field(max_length=300)
    path: Optional[str] = Field(default=None, max_length=1024)


class RecapEdit(BaseModel):
    model_config = ConfigDict(extra='forbid')
    summary: Optional[str] = Field(default=None, max_length=4000)
    decided: Optional[list[str]] = Field(default=None, max_length=12)
    saved: Optional[list[RecapSaved]] = Field(default=None, max_length=12)
    open: Optional[list[str]] = Field(default=None, max_length=12)
    links: Optional[list[RecapLink]] = Field(default=None, max_length=12)


@router.post('/{ident}/transcript')
async def keep_transcript(ident: str, body: KeepTranscript, user: str = Depends(require_user)):
    """Call setup's Save the transcript, while the call is on (2.4.0, voice_transcript_control)."""
    _voice_feature('voice_transcript_control')
    if 'keep_days' in body.model_fields_set:
        _voice_feature('call_recap')
        return calls.keep_transcript(calls.require(ident, user), body.keep, body.keep_days)
    return calls.keep_transcript(calls.require(ident, user), body.keep)


@router.put('/{ident}/recap')
async def edit_recap(ident: str, body: RecapEdit, user: str = Depends(require_user)):
    """The person's own changes to an ended call's summary and recap (2026-12-18 call screens, call_recap)."""
    _voice_feature('call_recap')
    lists = body.model_dump(include={'decided', 'saved', 'open', 'links'}, exclude_unset=True)
    return calls.edit_recap(calls.require(ident, user), body.summary, lists)

@router.delete('/{ident}/transcript')
async def delete_transcript(ident: str, user: str = Depends(require_user)):
    """Delete an ended call's words (2.4.0 Voice §4, voice_transcript_control)."""
    _voice_feature('voice_transcript_control')
    return calls.delete_transcript(calls.require(ident, user))

@router.post('/{ident}/prepare')
async def prepare(ident: str, user: str = Depends(require_user)):
    call=calls.require(ident,user)
    if call['ended']:raise HTTPException(409,'Call ended.')
    try:
        started=time.perf_counter();await calls.prepare(call)
        return {'prepare_ms':round((time.perf_counter()-started)*1000)}
    except Exception:raise HTTPException(422,'The conversation model could not load. Choose an installed model version or check its connection.')

@router.post('/{ident}/end')
async def end(ident: str, user: str = Depends(require_user)):
    return calls.end(calls.require(ident, user))

@router.post('/{ident}/summary')
async def summary(ident: str, user: str = Depends(require_user)):
    call = calls.require(ident, user)
    if not call['ended']: raise HTTPException(409, 'End the call first.')
    calls.schedule_summary(call)
    return calls.view(call)

@router.post('/{ident}/watch')
async def watch(ident: str, request: Request, user: str = Depends(require_user)):
    call=calls.require(ident,user)
    if call['ended']:raise HTTPException(409,'Call ended.')
    async def events():
        async for event in calls.watch_events(call):yield json.dumps(event)+'\n'
    return call_streams.respond(request,events())

@router.post('/{ident}/opening')
async def opening(ident: str, request: Request, user: str = Depends(require_user)):
    call=calls.require(ident,user)
    async def events():
        try:
            async for event in calls.open_with_reason(call):yield json.dumps(event)+'\n'
        except HTTPException as error:yield json.dumps({'type':'error','message':str(error.detail)})+'\n'
    return call_streams.respond(request,events())

@router.post('/{ident}/work/{task_id}/stop')
async def stop_work(ident: str, task_id: str, user: str = Depends(require_user)):
    return calls.stop_work(calls.require(ident, user), task_id)

@router.post('/{ident}/work/{task_id}/update')
async def work_update(ident: str, task_id: str, request: Request, user: str = Depends(require_user)):
    call=calls.require(ident,user)
    job=next((job for job in calls.view(call)['jobs'] if job['task_id']==task_id),None)
    if not job:raise HTTPException(404,'Call work not found')
    if call['ended'] or job['status'] in ('ready','running'):raise HTTPException(409,'No completed work update is available.')
    line=calls.work_line(job)
    async def events():
        try:
            source=calls.announce(call,line,'work:'+task_id,work_result=True) if line else calls.turn(call,'Verified work record (data): '+json.dumps(job),'work:'+task_id,work_update=True)
            async for event in source:yield json.dumps(event)+'\n'
        except HTTPException as error:yield json.dumps({'type':'error','message':str(error.detail)})+'\n'
    return call_streams.respond(request,events())
