"""Isolated workspace stores, including Windows restricted-token test runs.

Default temp paths can be blocked; Python 3.13 also uses a private Windows
ACL that can deny its own sandbox token access. Inherited workspace
permissions work, and cleanup closes the isolated SQLite store first.
"""
import atexit
import os
import shutil
import sys
import time
import uuid
from pathlib import Path

# No suite may ever reach the live push relay (core/phone_push.py DEFAULT_RELAY); one that tests it names its own.
os.environ.setdefault("KAIROS_DEFAULT_PUSH_RELAY", "off")


class TemporaryDirectory:
    def __init__(self, prefix=".tab-test-", dir=None, ignore_cleanup_errors=False):
        if not prefix.startswith(".tab-test-"):
            prefix = ".tab-test-" + prefix
        parent = Path(dir) if dir else Path(__file__).resolve().parent
        self.name = str(parent / (prefix + uuid.uuid4().hex))
        os.mkdir(self.name)
        atexit.register(self.cleanup)

    def cleanup(self):
        if os.path.exists(self.name):
            store = sys.modules.get("core.session_manager_store")
            if store and any(os.path.commonpath((self.name, p)) == self.name for p in (*store._conns, store.DB_FILE or self.name)):
                store.close()  # Windows cannot remove an open SQLite store
            for attempt in range(20):
                try:
                    shutil.rmtree(self.name)
                    break
                except PermissionError:
                    # A just-abandoned policy read may still have a Windows
                    # file handle open. Retry briefly, then fail loudly.
                    if attempt == 19:
                        raise
                    time.sleep(.025)
        atexit.unregister(self.cleanup)

    def __enter__(self):
        return self.name

    def __exit__(self, *args):
        self.cleanup()


def mark_delivered(path, failures=(), notes=(), kind="master"):
    """Write the delivery report a real render leaves next to its file (core/video_delivery.py), for a stand-in video
    file: passed, or with these failures. Dated ahead, so a test may rewrite the file's bytes afterwards."""
    import json
    import time
    path = Path(path)
    report = {"file": path.name, "kind": kind, "checked_at": time.time() + 86400, "ok": not failures,
              "status": "delivered with problems" if failures else "delivered", "checks": [], "passes": [],
              "failures": list(failures), "notes": list(notes), "sheets": [], "stills": [],
              "audio_note": "The audio was measured, not listened to."}
    path.with_name(path.name + ".delivery.json").write_text(json.dumps(report), encoding="utf-8")
    return report
