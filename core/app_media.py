"""Pictures, video, sound and files that a connected app returns, brought into the chat's own files (host feature
`chat_app_results`, core/app_results.py; specs/connector-results.md).

An app answers with bytes, or with an address. Nothing is ever shown from the app's address: the server fetches it once,
at once (such addresses often expire), and the chat keeps a copy.

- Every connection goes through core/net_guard.py's CheckedBackend, for every account, machine access or not: the name is
  resolved once and refused when any answer is this computer or its network. Each redirect is a new, checked connection.
- https only; no sign-in, cookie or address of this Kairos is sent, and no proxy setting of the computer is used.
- A size limit per kind, enforced while reading, never from the length the other side states.
- What a file is comes from its first bytes, not from its name or the type the app claims. Something that says it is a
  picture and is not one is refused.

Files live in the account's own folder (`app_files`), named by their content, and are listed among the chat's files.
"""
import hashlib
import logging
import os
import re
from pathlib import Path
from typing import Optional
from urllib.parse import unquote, urljoin, urlsplit

from core import accounts, net_guard
from core.atomic_io import temp_beside

logger = logging.getLogger(__name__)

FOLDER = "app_files"
MB = 1024 * 1024
LIMITS = {"image": 25 * MB, "audio": 60 * MB, "video": 400 * MB, "file": 50 * MB}
MAX_REDIRECTS = 4
CONNECT_SECONDS, READ_SECONDS, TOTAL_SECONDS = 15, 45, 600
SNIFF_BYTES = 64

EXTENSIONS = {"image/png": ".png", "image/jpeg": ".jpg", "image/gif": ".gif", "image/webp": ".webp",
              "video/mp4": ".mp4", "video/webm": ".webm", "video/quicktime": ".mov",
              "audio/mpeg": ".mp3", "audio/mp4": ".m4a", "audio/wav": ".wav", "audio/ogg": ".ogg", "audio/flac": ".flac",
              "application/pdf": ".pdf"}
# Files that are not media: kept under an ending the chat knows how to show or save, anything else as plain bytes.
FILE_TYPES = {"text/plain": ".txt", "text/csv": ".csv", "text/markdown": ".md", "application/json": ".json", "application/zip": ".zip",
              "application/vnd.openxmlformats-officedocument.wordprocessingml.document": ".docx",
              "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": ".xlsx",
              "application/vnd.openxmlformats-officedocument.presentationml.presentation": ".pptx"}
MIME_BY_ENDING = {**{end: mime for mime, end in EXTENSIONS.items()}, ".jpeg": "image/jpeg", ".m4v": "video/mp4", ".oga": "audio/ogg",
                  ".opus": "audio/ogg", ".aac": "audio/mpeg", **{end: mime for mime, end in FILE_TYPES.items()}}

# A test's stand-ins for the name lookup and the network below it. None: the real ones, always checked.
RESOLVER = None
NETWORK = None


class Refused(Exception):
    """Why a file was not kept: too_large, wrong_type, private_address, unreachable or expired."""

    def __init__(self, reason: str):
        super().__init__(reason)
        self.reason = reason


def folder() -> Path:
    return Path(accounts.account_dir()) / FOLDER


def base_mime(mime) -> str:
    return str(mime or "").split(";")[0].strip().lower()


def kind_of(mime: str) -> str:
    head = base_mime(mime).split("/")[0]
    return head if head in ("image", "video", "audio") else "file"


def ending_mime(url: str) -> Optional[str]:
    """What the end of an address's path says it is ("…/clip.mp4?sig=…" is a video), or None."""
    try:
        return MIME_BY_ENDING.get(Path(unquote(urlsplit(url).path)).suffix.lower())
    except ValueError:
        return None


def web_address(url) -> bool:
    """An https address with a host and no sign-in in it."""
    try:
        parts = urlsplit(url) if isinstance(url, str) and len(url) <= 8000 else None
        return bool(parts and parts.scheme == "https" and parts.hostname and not parts.username and not parts.password and parts.port != 0)
    except ValueError:
        return False


def sniff(head: bytes) -> Optional[str]:
    """The type the bytes themselves show, for the kinds a chat plays or draws. None: none of them."""
    if head.startswith(b"\x89PNG\r\n\x1a\n"):
        return "image/png"
    if head.startswith(b"\xff\xd8\xff"):
        return "image/jpeg"
    if head[:6] in (b"GIF87a", b"GIF89a"):
        return "image/gif"
    if head[:4] == b"RIFF" and head[8:12] == b"WEBP":
        return "image/webp"
    if head[:4] == b"RIFF" and head[8:12] == b"WAVE":
        return "audio/wav"
    if head[4:8] == b"ftyp":
        brand = head[8:12]
        return "audio/mp4" if brand[:3] in (b"M4A", b"M4B") else "video/quicktime" if brand == b"qt  " else \
            None if brand in (b"avif", b"avis", b"heic", b"heix", b"mif1") else "video/mp4"
    if head.startswith(b"\x1a\x45\xdf\xa3"):
        return "video/webm"
    if head.startswith(b"OggS"):
        return "audio/ogg"
    if head.startswith(b"fLaC"):
        return "audio/flac"
    if head.startswith(b"ID3") or (len(head) > 1 and head[0] == 0xFF and head[1] & 0xE0 == 0xE0 and head[1] & 0x06):
        return "audio/mpeg"
    if head.startswith(b"%PDF-"):
        return "application/pdf"
    return None


def settle_type(claimed: str, kind: str, head: bytes, name: str = "") -> tuple[str, str]:
    """(type, ending) a file is kept as. A picture, a video or a sound must be one; other files are never given an ending
    that a browser or this computer would run."""
    found = sniff(head)
    if kind != "file":
        if found and kind_of(found) == kind:
            return found, EXTENSIONS[found]
        # A webm or mp4 that holds only sound, and the other way round, says so in the claimed type alone.
        if found and {kind_of(found), kind} == {"video", "audio"}:
            return found, EXTENSIONS[found]
        raise Refused("wrong_type")
    if found:
        return found, EXTENSIONS[found]
    claimed = base_mime(claimed)
    ending = FILE_TYPES.get(claimed)
    if ending is None:
        ending = Path(str(name)).suffix.lower()
        ending = ending if ending in FILE_TYPES.values() else ".bin"
    return claimed or "application/octet-stream", ending


def shown_name(name, url: str = "", kind: str = "file", ending: str = "") -> str:
    """A file's name for the screen: the app's own words, one line, no path, with the ending it was kept under."""
    text = str(name or "") or (unquote(Path(urlsplit(url).path).name) if url else "")
    text = re.sub(r"[\x00-\x1f\x7f<>:\"/\\|?*\u200e\u200f\u202a-\u202e\u2066-\u2069]+", " ", text).strip(" .")[:80].strip()
    text = text or {"image": "Picture", "video": "Video", "audio": "Sound"}.get(kind, "File")
    return text if not ending or text.lower().endswith(ending) or (ending == ".jpg" and text.lower().endswith(".jpeg")) else text + ending


def _place(staged: str, digest: str, ending: str) -> Path:
    target = folder() / (digest + ending)
    if target.exists():
        os.utime(target)      # in use again: the sweep's grace starts over
        os.unlink(staged)
    else:
        os.replace(staged, target)
    return target


def _stage():
    """(an open file to write, its path): beside where it will stand, under a name the sweep and a backup leave out."""
    folder().mkdir(parents=True, exist_ok=True)
    handle, path = temp_beside(folder() / "incoming", suffix=".tmp")
    return os.fdopen(handle, "wb"), path


MAX_SIDE = 20000


def _mp4_sides(stream) -> Optional[tuple[int, int]]:
    """The size of an mp4's or mov's picture, from the headers of its tracks: only its index is read, never the film."""
    def boxes(end):
        for _ in range(200):
            at = stream.tell()
            head = stream.read(8)
            if at + 8 > end or len(head) < 8:
                return
            size, kind, begins = int.from_bytes(head[:4], "big"), head[4:], at + 8
            if size == 1:
                size, begins = int.from_bytes(stream.read(8), "big"), at + 16
            stop = end if size == 0 else at + size
            if stop < begins or stop > end:
                return
            yield kind, begins, stop
            stream.seek(stop)

    def looks(end):
        for kind, begins, stop in boxes(end):
            stream.seek(begins)
            if kind in (b"moov", b"trak"):
                if found := looks(stop):
                    return found
            elif kind == b"tkhd" and stop - begins <= 200:
                data = stream.read(stop - begins)
                if len(data) < 84:
                    continue
                wide, high = (int.from_bytes(data[-8:][at:at + 4], "big") >> 16 for at in (0, 4))
                if wide and high:       # a sound track has neither
                    turned = int.from_bytes(data[-44:][4:8], "big", signed=True) and not int.from_bytes(data[-44:][:4], "big")
                    return (high, wide) if turned else (wide, high)
        return None
    end = stream.seek(0, os.SEEK_END)
    stream.seek(0)
    return looks(end)


def sides(path: Path, mime: str) -> dict:
    """{width, height} of a kept picture or video as it is shown, so that a screen can hold its place before it has loaded; {} when
    its headers do not say. Nothing of it is drawn or decoded, and a file that says nonsense is only one without a size."""
    try:
        if kind_of(mime) == "image":
            from PIL import Image
            with Image.open(path, formats=("PNG", "JPEG", "GIF", "WEBP")) as picture:
                found = picture.size
                if picture.format == "JPEG" and picture.getexif().get(0x0112) in (5, 6, 7, 8):
                    found = found[::-1]        # taken with the camera on its side: the browser turns it
        elif mime in ("video/mp4", "video/quicktime"):
            with Path(path).open("rb") as stream:
                found = _mp4_sides(stream)
        else:
            return {}
        return {"width": found[0], "height": found[1]} if found and all(0 < side <= MAX_SIDE for side in found) else {}
    except Exception as error:      # whatever a broken file makes of its reader
        logger.info("the size of an app's file could not be read: %s", type(error).__name__)
        return {}


def keep_bytes(data: bytes, mime: str, name: str = "") -> dict:
    """Keep what the app sent as bytes. {path, mime, ending, size}. Raises Refused."""
    kind = kind_of(mime)
    if len(data) > LIMITS[kind]:
        raise Refused("too_large")
    mime, ending = settle_type(mime, kind, data[:SNIFF_BYTES], name)
    out, staged = _stage()
    with out:
        out.write(data)
    return {"path": _place(staged, hashlib.sha256(data).hexdigest(), ending), "mime": mime, "ending": ending, "size": len(data)}


def keep_file(source: Path, mime: str, name: str = "") -> dict:
    """The same for a file already on this computer that the caller has checked (what Claude Code saved for us)."""
    kind, size = kind_of(mime), source.stat().st_size
    if size > LIMITS[kind]:
        raise Refused("too_large")
    digest, head = hashlib.sha256(), b""
    out, staged = _stage()
    with source.open("rb") as stream, out:
        while piece := stream.read(MB):
            head = head or piece[:SNIFF_BYTES]
            digest.update(piece)
            out.write(piece)
    try:
        mime, ending = settle_type(mime, kind, head, name)
    except Refused:
        os.unlink(staged)
        raise
    return {"path": _place(staged, digest.hexdigest(), ending), "mime": mime, "ending": ending, "size": size}


def _client():
    import httpx2
    transport = httpx2.AsyncHTTPTransport(trust_env=False)
    transport._pool._network_backend = net_guard.CheckedBackend(RESOLVER, NETWORK)
    return httpx2.AsyncClient(transport=transport, trust_env=False, follow_redirects=False, headers={"User-Agent": "Kairos", "Accept": "*/*"},
                              timeout=httpx2.Timeout(READ_SECONDS, connect=CONNECT_SECONDS))


def _refused_address(error: Optional[BaseException]) -> bool:
    seen = set()
    while error is not None and id(error) not in seen:
        if isinstance(error, net_guard.RefusedAddress):
            return "did not resolve" not in str(error)
        seen.add(id(error))
        error = error.__cause__ or error.__context__
    return False


async def fetch(url: str, mime: str = "", name: str = "") -> dict:
    """Fetch one address into the account's app files. {path, mime, ending, size}. Raises Refused; never anything else."""
    import asyncio
    try:
        return await asyncio.wait_for(_fetch(url, mime, name), TOTAL_SECONDS)
    except Refused:
        raise
    except Exception as error:
        if _refused_address(error):
            raise Refused("private_address") from None
        logger.info("an app's file could not be fetched: %s", type(error).__name__)    # never the address: it can carry a key
        raise Refused("unreachable") from None


async def _fetch(url: str, mime: str, name: str) -> dict:
    async with _client() as client:
        for _ in range(MAX_REDIRECTS + 1):
            if not web_address(url):
                raise Refused("unreachable")
            async with client.stream("GET", url) as answer:
                if answer.status_code in (301, 302, 303, 307, 308) and answer.headers.get("location"):
                    url = urljoin(url, answer.headers["location"])
                    client.cookies.clear()
                    continue
                if answer.status_code in (401, 403, 404, 410):
                    raise Refused("expired")
                if answer.status_code != 200:
                    raise Refused("unreachable")
                claimed = base_mime(mime) or base_mime(answer.headers.get("content-type")) or ending_mime(url) or ""
                return await _save(answer, claimed, name or Path(unquote(urlsplit(url).path)).name)
    raise Refused("unreachable")


async def _save(answer, mime: str, name: str) -> dict:
    kind = kind_of(mime)
    limit, size, head, digest = LIMITS[kind], 0, b"", hashlib.sha256()
    kept = None
    out, staged = _stage()
    try:
        with out:
            async for piece in answer.aiter_bytes():
                size += len(piece)
                if size > limit:
                    raise Refused("too_large")
                if len(head) < SNIFF_BYTES:
                    head += piece[:SNIFF_BYTES]
                    if len(head) >= SNIFF_BYTES:
                        settle_type(mime, kind, head, name)     # a page that says it is a picture stops here
                digest.update(piece)
                out.write(piece)
        mime, ending = settle_type(mime, kind, head, name)
        kept = {"path": _place(staged, digest.hexdigest(), ending), "mime": mime, "ending": ending, "size": size}
        return kept
    finally:
        if kept is None:
            Path(staged).unlink(missing_ok=True)
