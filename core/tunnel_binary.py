"""The `cloudflared` program for the Kairos address (Cloudflare plan unit U6, decision 11).

Kairos downloads one pinned release of Cloudflare's connector from Cloudflare's GitHub releases, after the person
turns the address on, and checks it against a SHA-256 written here in the source, never one fetched from the same
page. It is saved under DATA_DIR/bin, never the install folder. Each Kairos release moves the pin.

The check is repeated every time the program is started, so a file changed on disk after the download is refused
rather than run. On macOS the release is a .tgz: the checked archive is kept and the program is unpacked from it
again on each start, so what runs always comes from checked bytes. Two pins guard that path: the SHA-256 of the
.tgz as GitHub serves it, checked on download and before each start, and the SHA-256 Cloudflare publishes in the
release notes, which for the Mac files is the hash of the cloudflared program inside the .tgz (not of the .tgz),
checked on the unpacked bytes before they are written. Kairos 2.3.1 compared the .tgz with the program's hash, so
the Mac download never matched.

`cloudflared` is Apache-2.0 (THIRD_PARTY_NOTICES.md). Kairos runs it with --no-autoupdate, so the checked file is
the one that runs.
"""
from __future__ import annotations

import hashlib
import http.client
import io
import threading
import logging
import os
import platform
import sys
import tarfile
import urllib.request
from typing import Callable, Optional

from core.constants import DATA_DIR

logger = logging.getLogger(__name__)

PINNED_VERSION = "2026.12.0"
RELEASE_BASE = f"https://github.com/cloudflare/cloudflared/releases/download/{PINNED_VERSION}/"

# (os, cpu) -> (release file, the SHA-256 of that file as downloaded). Release 2026.12.0, published 2026-12-03.
# Windows and Linux: the values in the release notes' "SHA256 Checksums" list, which are the file's own hash.
# Mac .tgz: the hash of the archive as GitHub serves it (GitHub's asset digest for the file, checked against a
# download on 2026-12-15); the release notes' value for these is the program inside, pinned in ARCHIVE_PROGRAMS.
ASSETS: dict[tuple[str, str], tuple[str, str]] = {
    ("windows", "amd64"): ("cloudflared-windows-amd64.exe", "d0e5ea55d46d0d28e5b55029f5a960b08751594634eb75e43652aeeb0082bcba"),
    ("windows", "386"): ("cloudflared-windows-386.exe", "77b5d4ca359c6672b8a4904777cdb073f868cad23c52d5bedf7d245ed545e7c4"),
    ("darwin", "arm64"): ("cloudflared-darwin-arm64.tgz", "898c3fbb9660b56c1badc03e9cb978e9c503c206dc9ce611126da681de726d60"),
    ("darwin", "amd64"): ("cloudflared-darwin-amd64.tgz", "09d1bf18ac1659e14d008e4111be2e312b0227173ace39f96219c8e1fa3bf5a7"),
    ("linux", "amd64"): ("cloudflared-linux-amd64", "55a73f40dfac9bee4a3bde83d8e8ff9364ba35816c4921adca949dc4fb9ba3ef"),
    ("linux", "arm64"): ("cloudflared-linux-arm64", "113022beb797eb4bb1fa4a32f451aac7ea013dbfad1a55ee22b59c424bf2d373"),
}

# release archive -> the SHA-256 of the one cloudflared program inside it, as the 2026.12.0 release notes list it
# under the archive's name. An archive without an entry here is never unpacked.
ARCHIVE_PROGRAMS: dict[str, str] = {
    "cloudflared-darwin-arm64.tgz": "95b34a85e06aa1d11e3b62fc305fa41078f33db0774f9c6ef5a298f52b1ba9dc",
    "cloudflared-darwin-amd64.tgz": "0a36e20797f48bf8db09baa95a99a5f1293ebdc027b46ad9bc82b3166e0d791b",
}

BIN_DIR = os.path.join(DATA_DIR, "bin")
MAX_BYTES = 150 * 1024 * 1024  # the releases are about 20 to 60 MB
TIMEOUT = 60


def platform_key() -> Optional[tuple[str, str]]:
    system = {"win32": "windows", "darwin": "darwin"}.get(sys.platform, "linux" if sys.platform.startswith("linux") else None)
    machine = platform.machine().lower()
    cpu = {"amd64": "amd64", "x86_64": "amd64", "arm64": "arm64", "aarch64": "arm64",
           "x86": "386", "i386": "386", "i686": "386"}.get(machine)
    if system is None or cpu is None:
        return None
    return system, cpu


def asset() -> Optional[tuple[str, str]]:
    key = platform_key()
    return ASSETS.get(key) if key else None


def _download_path(name: str) -> str:
    return os.path.join(BIN_DIR, name)


def program_path() -> str:
    """Where the program that runs lives (for the archive release, where it is unpacked to)."""
    return os.path.join(BIN_DIR, "cloudflared.exe" if sys.platform == "win32" else "cloudflared")


def _sha256(path: str) -> Optional[str]:
    try:
        with open(path, "rb") as f:
            return hashlib.file_digest(f, "sha256").hexdigest()
    except OSError:
        return None


_status_cache: dict = {}
_install_lock = threading.Lock()


def status() -> dict:
    """Cheap enough for Settings to ask every few seconds: the hash is worked out again only when the file's size or
    time changes. checked_program() is still the real check, before every start."""
    found = asset()
    if not found:
        return {"supported": False, "installed": False, "version": PINNED_VERSION}
    name, digest = found
    path = _download_path(name)
    try:
        st = os.stat(path)
        stamp = (path, st.st_size, st.st_mtime_ns)
    except OSError:
        return {"supported": True, "installed": False, "version": PINNED_VERSION}
    if _status_cache.get("stamp") != stamp:
        _status_cache.update(stamp=stamp, ok=_sha256(path) == digest)
    return {"supported": True, "installed": _status_cache["ok"], "version": PINNED_VERSION}


def _unpack(archive_bytes: bytes, dest: str, program_digest: str) -> None:
    """The one regular file named cloudflared from the release archive, written to dest only if its SHA-256 is
    program_digest. Nothing else is extracted, so names like ../x or links in the archive go nowhere."""
    with tarfile.open(fileobj=io.BytesIO(archive_bytes), mode="r:gz") as tar:
        members = [m for m in tar.getmembers() if m.isreg() and os.path.basename(m.name) == "cloudflared"]
        if len(members) != 1 or members[0].size > MAX_BYTES:
            raise ValueError("The cloudflared archive is not the expected shape.")
        data = tar.extractfile(members[0]).read()
    if hashlib.sha256(data).hexdigest() != program_digest:
        raise ValueError("The cloudflared program in the archive does not match the pinned SHA-256.")
    tmp = dest + ".part"
    with open(tmp, "wb") as f:
        f.write(data)
    os.chmod(tmp, 0o755)
    os.replace(tmp, dest)


def checked_program() -> Optional[str]:
    """The path of a program whose bytes match the pin right now, or None. Called before every start."""
    found = asset()
    if not found:
        return None
    name, digest = found
    downloaded = _download_path(name)
    try:
        with open(downloaded, "rb") as f:
            data = f.read(MAX_BYTES + 1)
    except OSError:
        return None
    if len(data) > MAX_BYTES or hashlib.sha256(data).hexdigest() != digest:
        logger.warning("tunnel_binary: the downloaded cloudflared does not match the pinned SHA-256; not running it")
        return None
    if not name.endswith(".tgz"):
        return downloaded
    program_digest = ARCHIVE_PROGRAMS.get(name)
    if not program_digest:
        logger.warning("tunnel_binary: no pinned SHA-256 for the program inside %s; not running it", name)
        return None
    try:
        _unpack(data, program_path(), program_digest)
    except (OSError, ValueError, tarfile.TarError):
        logger.exception("tunnel_binary: could not unpack cloudflared")
        return None
    return program_path()


def install(base_url: Optional[str] = None, opener: Callable = urllib.request.urlopen) -> dict:
    """Download the pinned release and keep it only if its SHA-256 matches. Answers {"ok": True} or
    {"ok": False, "error"}. A file that does not match is deleted, never kept or run."""
    with _install_lock:  # two clicks share one download
        return _install(base_url, opener)


def _install(base_url: Optional[str], opener: Callable) -> dict:
    found = asset()
    if not found:
        return {"ok": False, "error": "Kairos can't run cloudflared on this kind of computer yet."}
    name, digest = found
    if status()["installed"]:
        return {"ok": True}
    url = (base_url or RELEASE_BASE) + name
    if base_url is None and not url.startswith("https://github.com/cloudflare/cloudflared/releases/download/"):
        return {"ok": False, "error": "The download address is not Cloudflare's."}
    os.makedirs(BIN_DIR, exist_ok=True)
    final = _download_path(name)
    tmp = final + ".part"
    hasher = hashlib.sha256()
    size = 0
    try:
        with opener(urllib.request.Request(url, headers={"User-Agent": "Kairos"}), timeout=TIMEOUT) as res, open(tmp, "wb") as out:
            while True:
                chunk = res.read(1024 * 1024)
                if not chunk:
                    break
                size += len(chunk)
                if size > MAX_BYTES:
                    raise ValueError("too large")
                hasher.update(chunk)
                out.write(chunk)
    except ValueError:
        _remove(tmp)
        return {"ok": False, "error": "The download was larger than cloudflared should be, so Kairos stopped it."}
    except (OSError, http.client.HTTPException) as e:
        _remove(tmp)
        return {"ok": False, "error": f"Couldn't download cloudflared from Cloudflare's GitHub: {e}"}
    if hasher.hexdigest() != digest:
        _remove(tmp)
        logger.warning("tunnel_binary: downloaded %s did not match the pinned SHA-256; deleted", name)
        return {"ok": False, "error": "The downloaded file did not match the copy Kairos expects, so it was deleted. Try again later."}
    os.replace(tmp, final)
    if not name.endswith(".tgz") and sys.platform != "win32":
        os.chmod(final, 0o755)
    logger.info("tunnel_binary: cloudflared %s downloaded and checked", PINNED_VERSION)
    return {"ok": True}


def _remove(path: str) -> None:
    try:
        os.remove(path)
    except OSError:
        pass
