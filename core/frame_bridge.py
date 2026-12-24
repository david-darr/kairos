"""A reviewed, per-run, read-only image bridge for models that read pictures only through file tools (2.4.0 audit gaps,
host feature `studio_model_probes`, off).

Codex and Antigravity run as agents: they cannot be sent a picture in the message, but they can open a file. Frame
review for them is allowed through exactly this, and nothing wider:

- one temporary folder per run, made when the run starts and deleted when it ends (`revoke`, also at the end of a
  `with` block); a grant never outlives its run;
- the folder holds only that run's own generated evidence: frames the caller hands over as bytes (`add`) or evidence
  files the run itself generated under the evidence folder named when the bridge was made (`adopt`), in picture
  formats only, each copied in and made read-only; no other path is ever read, listed or exposed;
- a read names a file by its bridge name, checked against what this run added: no path separators, no `..`, no absolute
  paths, nothing that resolves outside the folder, no links;
- after `revoke` every read fails and the folder is gone.

The grant says what it exposes (`describe`) so the person's approval can show it. Without this bridge a connection
that cannot take pictures is simply "unsupported", with a reason.
"""
from __future__ import annotations

import os
import re
import secrets
import shutil
import stat
import tempfile
import threading
from pathlib import Path
from typing import Optional

PICTURE_SUFFIXES = (".jpg", ".jpeg", ".png")
MAX_FILES = 40
MAX_BYTES = 8 * 1024 * 1024
_NAME = re.compile(r"^frame-\d{3}\.(jpg|png)$")
_active: dict[str, "FrameBridge"] = {}
_lock = threading.Lock()


class BridgeClosed(PermissionError):
    """The run ended (or the grant was never this run's): nothing is readable."""


class FrameBridge:
    def __init__(self, run_id: str, evidence_root: Optional[str | Path] = None):
        if not re.fullmatch(r"[A-Za-z0-9_-]{1,40}", str(run_id or "")):
            raise ValueError("run: a run id of letters, digits, - and _")
        self.run_id = str(run_id)
        self._root = Path(tempfile.mkdtemp(prefix=f"kairos-frames-{self.run_id}-")).resolve()
        self._evidence = Path(evidence_root).resolve() if evidence_root else None
        self._files: dict[str, str] = {}      # bridge name -> label
        self._token: Optional[str] = secrets.token_urlsafe(16)
        self._open = True
        with _lock:
            _active[self.run_id] = self

    # -- what goes in: only this run's generated evidence ------------------------------------------------------------

    def _next(self, suffix: str) -> str:
        if len(self._files) >= MAX_FILES:
            raise ValueError("The bridge holds at most %d pictures for one run." % MAX_FILES)
        return f"frame-{len(self._files) + 1:03d}{'.png' if suffix == '.png' else '.jpg'}"

    def _live(self) -> None:
        if not self._open:
            raise BridgeClosed("This run's picture bridge is closed.")

    def _put(self, name: str, data: bytes, label: str) -> str:
        if len(data) > MAX_BYTES:
            raise ValueError("A picture over %d MB is not bridged." % (MAX_BYTES // (1 << 20)))
        target = self._root / name
        target.write_bytes(data)
        os.chmod(target, stat.S_IREAD)      # read-only: the reader cannot change the evidence it was shown
        self._files[name] = str(label)[:120]
        return name

    def add(self, label: str, data: bytes, suffix: str = ".jpg") -> str:
        """Hand over one generated frame as bytes. Returns its bridge name."""
        self._live()
        if suffix not in PICTURE_SUFFIXES:
            raise ValueError("Only pictures (jpg or png) are bridged.")
        return self._put(self._next(suffix), bytes(data), label)

    def adopt(self, path: str | Path, label: str = "") -> str:
        """Copy in one evidence file this run generated under the evidence folder. Anything else is refused."""
        self._live()
        if self._evidence is None:
            raise PermissionError("This bridge has no evidence folder, so it takes frames only as bytes.")
        source = Path(path)
        if source.is_symlink():
            raise PermissionError("Links are not bridged.")
        resolved = source.resolve()
        try:
            resolved.relative_to(self._evidence)
        except ValueError:
            raise PermissionError("That file is outside this run's evidence folder, so it is not bridged.") from None
        if resolved.suffix.lower() not in PICTURE_SUFFIXES or not resolved.is_file():
            raise ValueError("Only picture files this run generated are bridged.")
        return self._put(self._next(resolved.suffix.lower()), resolved.read_bytes(), label or resolved.name)

    # -- what the reader gets ----------------------------------------------------------------------------------------

    def grant(self) -> dict:
        """What to give the reader: a read-only folder and the files in it, valid until `revoke`."""
        self._live()
        return {"token": self._token, "root": str(self._root), "mode": "read", "run": self.run_id,
                "files": [{"name": n, "label": l} for n, l in self._files.items()]}

    def describe(self) -> dict:
        """What a person approving this sees: how many pictures, from which run, that nothing else is reachable."""
        self._live()
        return {"run": self.run_id, "pictures": len(self._files), "mode": "read only",
                "scope": "only this run's frames, deleted when the run ends"}

    def read(self, token: str, name: str) -> bytes:
        self._live()
        if not token or not secrets.compare_digest(str(token), self._token or ""):
            raise PermissionError("This grant is not for this run.")
        if not isinstance(name, str) or not _NAME.fullmatch(name) or name not in self._files:
            raise PermissionError("That is not one of this run's pictures.")
        path = self._root / name
        if path.is_symlink():
            raise PermissionError("Links are not read.")
        resolved = path.resolve()
        if resolved.parent != self._root:
            raise PermissionError("That is outside this run's pictures.")
        return resolved.read_bytes()

    def revoke(self) -> None:
        """End the grant: later reads fail and the folder is deleted. Safe to call twice."""
        self._open = False
        self._token = None
        self._files = {}
        def writable(function, path, _info):       # read-only files cannot be deleted on Windows until made writable
            try:
                os.chmod(path, stat.S_IWRITE)
                function(path)
            except OSError:
                pass
        shutil.rmtree(self._root, onerror=writable)
        with _lock:
            if _active.get(self.run_id) is self:
                _active.pop(self.run_id, None)

    @property
    def closed(self) -> bool:
        return not self._open

    def __enter__(self) -> "FrameBridge":
        return self

    def __exit__(self, *exc) -> None:
        self.revoke()


def active(run_id: str) -> Optional[FrameBridge]:
    with _lock:
        return _active.get(run_id)


def revoke_run(run_id: str) -> bool:
    """End one run's bridge (a cancelled run's too). False when it has none."""
    found = active(run_id)
    if found is None:
        return False
    found.revoke()
    return True
