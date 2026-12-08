"""Path confinement and diff helpers shared by Forge (services/forge_sessions.py) and the chat workspace
(services/chat_workspace.py). Read-only helpers: nothing here writes a file."""
import difflib
import errno
import hashlib
import json
import os
import re
import stat
from contextlib import ExitStack, contextmanager
from pathlib import Path

if os.name == 'nt':
    from core import windows_file_handles as win

TEXT_CAP = 1024 * 1024
READ_CHUNK = 1024 * 1024


def read_capped(stream, limit):
    """Up to limit + 1 bytes of the stream, so a caller's "longer than limit" check still works.

    stream.read(limit + 1) reserves the whole limit up front: with a 256 MB cap that cost about 50 ms
    for every small file, and listing 1,492 checkpoint events took over a minute (2026-12-08). Reading
    in chunks costs only what the file holds."""
    parts, total = [], 0
    while total <= limit:
        block = stream.read(min(READ_CHUNK, limit + 1 - total))
        if not block:
            break
        parts.append(block)
        total += len(block)
    return b"".join(parts)


def linked(path):
    try:
        info = path.lstat()
    except FileNotFoundError:
        return False
    return stat.S_ISLNK(info.st_mode) or bool(getattr(info, 'st_file_attributes', 0) & 0x400)


def components(name, directory=False):
    if not isinstance(name, str) or len(name) > 1024 or '\\' in name or ':' in name or '\0' in name:
        raise ValueError('Use a relative worktree path with forward slashes.')
    parts = name.split('/') if name else []
    if any(p in ('', '.', '..') or p.casefold() == '.git' or p.endswith(('.', ' '))
           or re.match(r'^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)', p, re.I)
           or any(ord(c) < 32 or 0xD800 <= ord(c) <= 0xDFFF for c in p) for p in parts):
        raise ValueError('Unsafe worktree path.')
    if not parts and not directory:
        raise ValueError('Choose a file in the worktree.')
    return parts


def private_guard(account):
    """Check paths against the account storage boundary using canonical component names."""
    from core import accounts
    prefix = Path(accounts.ACCOUNTS_DIR).resolve().parts

    def check(path):
        parts = path.parts
        if len(parts) >= len(prefix) and parts[:len(prefix)] == prefix:
            if len(parts) == len(prefix) or parts[len(prefix)] != account:
                raise ValueError('This workspace path is private.')
    return check


def _open_child(stack, parent, name, directory, write=False):
    if os.name == 'nt':
        handle = win.child(parent, name, directory, write)
        stack.callback(win.close, handle)
        attrs = win.attributes(handle)
        if attrs & 0x440:  # reparse point or device
            raise ValueError('Links and special files cannot be opened.')
        actual = Path(win.canonical(handle)).name
        is_dir = bool(attrs & 0x10)
    else:
        flags = (os.O_RDWR if write else os.O_RDONLY) | os.O_NOFOLLOW | os.O_NONBLOCK | os.O_NOCTTY
        if directory:
            flags |= os.O_DIRECTORY
        try:
            handle = os.open(name, flags, dir_fd=parent)
        except OSError as error:
            if error.errno in (errno.ELOOP, errno.ENOTDIR):
                raise ValueError('Links and non-directory ancestors cannot be opened.') from error
            raise
        stack.callback(os.close, handle)
        mode = os.fstat(handle).st_mode
        is_dir = stat.S_ISDIR(mode)
        if not is_dir and not stat.S_ISREG(mode):
            raise ValueError('Choose a regular file.')
        actual = name
    if directory is not None and directory != is_dir:
        raise ValueError('Unexpected file type.')
    return handle, actual, is_dir


@contextmanager
def anchor(root):
    """Open each root ancestor without following links, then keep the root handle."""
    root = Path(os.path.abspath(root))
    with ExitStack() as stack:
        if os.name == 'nt':
            handle = win.drive(root.anchor)
            stack.callback(win.close, handle)
            if win.attributes(handle) & 0x400:
                raise ValueError('Linked workspace root.')
        else:
            handle = os.open(root.anchor, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
            stack.callback(os.close, handle)
        for part in root.parts[1:]:
            handle, _, _ = _open_child(stack, handle, part, True)
        if os.name == 'nt':
            canonical = Path(win.canonical(handle))
            identity = win.root_identity(handle)
        else:
            canonical = root
            info = os.fstat(handle)
            identity = f'{info.st_dev}:{info.st_ino}:{getattr(info, "st_birthtime", "")}'
        yield Root(handle, canonical, identity)


class Root:
    def __init__(self, handle, path, identity):
        self.handle, self.path, self.identity = handle, path, identity

    @contextmanager
    def open(self, name, directory=None, *, allow_missing=False, policy=None, write=False):
        parts = components(name, directory is not False)
        path, handle = self.path, self.handle
        is_dir = True
        with ExitStack() as stack:
            for index, part in enumerate(parts):
                if policy:
                    policy(path / part)
                try:
                    handle, actual, is_dir = _open_child(
                        stack, handle, part, True if index < len(parts) - 1 else directory,
                        write and index == len(parts) - 1)
                except FileNotFoundError:
                    if not allow_missing:
                        raise
                    for missing in parts[index:]:
                        path /= missing
                        if policy:
                            policy(path)
                    yield path, None, None
                    return
                components(actual)
                path /= actual
                if policy:
                    policy(path)
            yield path, handle, is_dir

    @contextmanager
    def file(self, name, *, policy=None, write=False):
        with self.open(name, False, policy=policy, write=write) as (path, handle, _):
            if os.name == 'nt':
                # The CRT owns its handle; keep the original open until the confined read ends.
                fd = win.fd(win.duplicate(handle), write)
            else:
                fd = os.dup(handle)
            with os.fdopen(fd, 'r+b' if write else 'rb') as stream:
                yield path, stream, os.fstat(fd)

    @contextmanager
    def scan(self, name, *, policy=None):
        with self.open(name, True, policy=policy) as (path, handle, _):
            if os.name == 'nt':
                yield path, win.entries(handle)
            else:
                with os.scandir(handle) as entries:
                    yield path, (_entry(entry) for entry in entries)


def _entry(entry):
    try:
        info = entry.stat(follow_symlinks=False)
        return entry.name, stat.S_ISDIR(info.st_mode), info.st_size, not (
            stat.S_ISREG(info.st_mode) or stat.S_ISDIR(info.st_mode))
    except OSError:
        return entry.name, False, 0, True


def confined(root, name, directory=False):
    """Return the checked pathname for callers that need it for a Git operation."""
    components(name, directory)
    with anchor(root) as opened, opened.open(name, True if directory else None, allow_missing=True) as (path, _, _):
        return path


def hunks(path, patch):
    lines = patch.splitlines(keepends=True)
    starts = [i for i, line in enumerate(lines) if line.startswith('@@ ')]
    result = []
    for n, start in enumerate(starts):
        body = ''.join(lines[start:starts[n + 1] if n + 1 < len(starts) else len(lines)])
        match = re.match(r'@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@', lines[start])
        if not match:
            raise ValueError('Could not parse Git hunk.')
        result.append(dict(hash=hashlib.sha256((path + '\0' + body).encode()).hexdigest(),
                           old_start=int(match[1]), old_count=int(match[2] or 1),
                           new_start=int(match[3]), new_count=int(match[4] or 1), patch=body))
    return ''.join(lines[:starts[0]]) if starts else patch, result


def new_patch(name, text):
    def quote(value):
        return json.dumps(value, ensure_ascii=False)
    lines = list(difflib.unified_diff([], text.splitlines(keepends=True),
                                    fromfile='/dev/null', tofile=quote('b/' + name)))
    body = ''
    for line in lines:
        body += line if line.endswith('\n') else line + '\n\\ No newline at end of file\n'
    return f'diff --git {quote("a/" + name)} {quote("b/" + name)}\nnew file mode 100644\n' + body if lines else ''


def read_text(root, name, cap=TEXT_CAP):
    with anchor(root) as opened, opened.file(name) as (_, stream, _):
        body = stream.read(cap + 1)
    if len(body) > cap:
        raise ValueError('File exceeds the text size limit.')
    if b'\0' in body:
        raise ValueError('Binary files cannot be opened as text.')
    try:
        return body.decode('utf-8')
    except UnicodeDecodeError as exc:
        raise ValueError('Binary or non-UTF-8 file cannot be opened as text.') from exc
