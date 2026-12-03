"""Path confinement and diff helpers shared by Forge (services/forge_sessions.py) and the chat workspace
(services/chat_workspace.py). Read-only helpers: nothing here writes a file."""
import difflib
import hashlib
import json
import re
from pathlib import Path

TEXT_CAP = 1024 * 1024


def linked(path):
    return path.is_symlink() or (hasattr(path, 'is_junction') and path.is_junction())


def confined(root, name, directory=False):
    """Reject escapes, Git metadata, Windows aliases and every linked component."""
    if not isinstance(name, str) or '\\' in name or ':' in name or '\0' in name:
        raise ValueError('Use a relative worktree path with forward slashes.')
    parts = name.split('/') if name else []
    if any(p in ('', '.', '..') or p.casefold() == '.git' or p.endswith(('.', ' '))
           or re.match(r'^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)', p, re.I)
           or any(ord(c) < 32 for c in p) for p in parts):
        raise ValueError('Unsafe worktree path.')
    if not parts and not directory:
        raise ValueError('Choose a file in the worktree.')
    path = root
    for part in parts:
        path = path / part
        if linked(path):
            raise ValueError('Links cannot be opened or reverted.')
    if not path.resolve().is_relative_to(root):
        raise ValueError('Path escapes the worktree.')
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


def read_text(path, cap=TEXT_CAP):
    if not path.is_file():
        raise ValueError('Choose a regular text file.')
    with path.open('rb') as handle:
        body = handle.read(cap + 1)
    if len(body) > cap:
        raise ValueError('File exceeds the text size limit.')
    if b'\0' in body:
        raise ValueError('Binary files cannot be opened as text.')
    try:
        return body.decode('utf-8')
    except UnicodeDecodeError as exc:
        raise ValueError('Binary or non-UTF-8 file cannot be opened as text.') from exc
