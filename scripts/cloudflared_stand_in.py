"""A stand-in for `cloudflared`, for scripts/test_cloudflared_manager.py. It never contacts Cloudflare.

It takes the same arguments Kairos passes, serves cloudflared's /ready on the --metrics address, writes what it
was given to STANDIN_REPORT (the token's SHA-256 only, never the token), prints one line that looks like a token
(so the test can check Kairos masks it in its log) and stays up until stopped, or exits after STANDIN_DIE_AFTER
seconds.
"""
import hashlib
import http.server
import json
import os
import sys
import threading
import time

args = sys.argv[1:]
metrics = args[args.index("--metrics") + 1] if "--metrics" in args else "127.0.0.1:20241"
host, port = metrics.rsplit(":", 1)
ready = int(os.environ.get("STANDIN_READY", "1"))
token = os.environ.get("TUNNEL_TOKEN", "")

report = os.environ.get("STANDIN_REPORT")
if report:
    with open(report, "w", encoding="utf-8") as f:
        json.dump({"argv": args, "token_sha256": hashlib.sha256(token.encode()).hexdigest() if token else None,
                   "pid": os.getpid()}, f)


class Ready(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        status = 200 if ready else 503
        body = json.dumps({"status": status, "readyConnections": ready}).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *a):
        pass


server = http.server.ThreadingHTTPServer((host, int(port)), Ready)
threading.Thread(target=server.serve_forever, daemon=True).start()
print("INF Starting tunnel tunnelID=demo", flush=True)
print("INF token eyJhIjoiZmFrZS1hY2NvdW50IiwidCI6ImZha2UtdHVubmVsIiwicyI6ImZha2Utc2VjcmV0In0= seen", flush=True)
die_after = float(os.environ.get("STANDIN_DIE_AFTER", "0") or 0)
start = time.time()
while not die_after or time.time() - start < die_after:
    time.sleep(0.1)
