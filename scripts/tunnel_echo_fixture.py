"""A stand-in backend for scripts/test_remote_tunnel.py: answers the client address and scheme uvicorn gave it, so
the test can start it with electron/main.js's exact arguments and see whether X-Forwarded-For was believed."""
import json


async def app(scope, receive, send):
    if scope["type"] != "http":
        return
    body = json.dumps({"client": scope["client"][0] if scope.get("client") else None, "scheme": scope["scheme"]}).encode()
    await send({"type": "http.response.start", "status": 200, "headers": [(b"content-type", b"application/json")]})
    await send({"type": "http.response.body", "body": body})
