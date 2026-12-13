"""The streamed call and bot-voice routes, in the form the client asks for (Cloudflare plan U3, 2026-12-11).

The call routes stream line-by-line JSON (`application/x-ndjson`). A Cloudflare Tunnel holds back every answer whose
type is not `text/event-stream` until it is complete, so through one a reply's words, each sentence's voice and the
finished-work notices would only arrive at the end. A client that sends `Accept: text/event-stream` gets the same
events as an event stream instead: one `data: <json>` line and a blank line per event. Any other client gets the
lines exactly as before, byte for byte.
"""
from collections.abc import AsyncIterator

from fastapi import Request
from fastapi.responses import StreamingResponse

NDJSON = 'application/x-ndjson'
EVENT_STREAM = 'text/event-stream'


def wants_event_stream(request: Request) -> bool:
    """True when the client lists `text/event-stream` in its Accept header (and does not refuse it with q=0)."""
    for part in request.headers.get('accept', '').lower().split(','):
        kind, *params = [piece.strip() for piece in part.split(';')]
        if kind != EVENT_STREAM:
            continue
        quality = next((p[2:] for p in params if p.startswith('q=')), '1')
        try:
            return float(quality) > 0
        except ValueError:
            return True
    return False


async def _as_events(lines: AsyncIterator[str]) -> AsyncIterator[str]:
    async for chunk in lines:
        for line in chunk.splitlines():
            if line.strip():
                yield f'data: {line}\n\n'


def respond(request: Request, lines: AsyncIterator[str], headers: dict | None = None) -> StreamingResponse:
    """Stream `lines` (each a JSON document ending in a newline) as NDJSON, or as an event stream when asked."""
    headers = dict(headers or {'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no'})
    if wants_event_stream(request):
        # no-transform: a proxy must not compress or rewrite the stream (compressing can hold bytes back).
        headers['Cache-Control'] = 'no-store, no-transform'
        headers['X-Accel-Buffering'] = 'no'
        return StreamingResponse(_as_events(lines), media_type=EVENT_STREAM, headers=headers)
    return StreamingResponse(lines, media_type=NDJSON, headers=headers)
