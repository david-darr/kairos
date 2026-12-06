"""Serve a chat's static build output with handle-relative, no-link reads."""
import argparse
import mimetypes
import shutil
import sys
from contextlib import ExitStack
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import unquote, urlsplit

# The launcher runs this file with -I -S. Only add the installed Kairos source
# tree so the child can share the workspace's stdlib-only file guards.
if __name__ == '__main__':
    sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from core.workspace import check_credential_name
from services.confined_files import anchor


def _policy(path):
    check_credential_name(path.name)


class StaticHandler(BaseHTTPRequestHandler):
    def do_GET(self):
        self._serve(send_body=True)

    def do_HEAD(self):
        self._serve(send_body=False)

    def _serve(self, send_body):
        with ExitStack() as stack:
            try:
                target = urlsplit(self.path)
                if target.netloc or target.scheme or not target.path.startswith('/'):
                    raise ValueError('Expected a local path')
                name = unquote(target.path[1:], errors='strict')
                if not name or name.endswith('/'):
                    name += 'index.html'
                path, stream, info = stack.enter_context(self.server.root.file(name, policy=_policy))
            except (OSError, ValueError):
                self.send_error(404)
                return
            self.send_response(200)
            self.send_header('Content-Type', mimetypes.guess_type(path.name)[0] or 'application/octet-stream')
            self.send_header('Content-Length', str(info.st_size))
            self.send_header('X-Content-Type-Options', 'nosniff')
            self.end_headers()
            if send_body:
                shutil.copyfileobj(stream, self.wfile)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('port', type=int)
    parser.add_argument('--directory', type=Path, required=True)
    args = parser.parse_args()
    with anchor(args.directory) as root, ThreadingHTTPServer(('127.0.0.1', args.port), StaticHandler) as server:
        server.root = root
        server.serve_forever()


if __name__ == '__main__':
    main()
