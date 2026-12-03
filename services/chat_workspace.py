"""A chat's workspace: a read-only view of the files that chat works on (2026-12-03).

One service answers for one chat and its owner. Its root is exactly what the chat's file tools reach and what
file checkpoints already watch: the pinned folder if the chat has one, otherwise the vault. It never writes a
file. "Changes" come from the chat's checkpoint events (core/file_checkpoints.py), so they need no Git; during a
running turn the event's saved starting manifest is the diff base for the files a tool just wrote.

Files outside the root (a shell command that wrote elsewhere) are returned as names only, `outside: True`.
"""
import difflib
import json
import logging
import os
import re
import threading
import zlib
from collections import OrderedDict
from pathlib import Path

from core import file_checkpoints, workspace as workspace_guard
from core.auth import SINGLE_USER
from core.session_manager import session_manager
from core.vault import resolve_vault_dir
from services import confined_files
from services.confined_files import TEXT_CAP, confined

logger = logging.getLogger(__name__)

MAX_TURNS = 50          # newest finished replies the Changes list reads
MAX_ENTRIES = 2000      # one folder's listing
MAX_OUTSIDE = 200
PATCH_CAP = 100_000
HIDDEN = set(file_checkpoints.SKIP_DIRS) | {'.obsidian', '.trash'}
# The tool names whose finished step means "a file was just written" (Claude, Codex, Kairos tools).
WRITE_TOOLS = {'write', 'edit', 'multiedit', 'notebookedit', 'apply_patch', 'str_replace_editor',
               'create_file', 'write_file', 'edit_file', 'replace_in_file'}
LANGUAGES = {'.py': 'python', '.js': 'javascript', '.mjs': 'javascript', '.cjs': 'javascript', '.jsx': 'jsx',
             '.ts': 'typescript', '.tsx': 'tsx', '.json': 'json', '.md': 'markdown', '.markdown': 'markdown',
             '.html': 'html', '.htm': 'html', '.css': 'css', '.sql': 'sql', '.yml': 'yaml', '.yaml': 'yaml',
             '.toml': 'toml', '.sh': 'shell', '.ps1': 'powershell', '.rs': 'rust', '.go': 'go', '.java': 'java',
             '.c': 'c', '.h': 'c', '.cpp': 'cpp', '.cs': 'csharp', '.rb': 'ruby', '.php': 'php', '.txt': 'text'}

_lock = threading.Lock()
_meta: dict[str, tuple] = {}          # event file -> ((mtime_ns, size), meta or None)
_diffs: OrderedDict = OrderedDict()    # diff cache, keyed by what it was computed from
_touched: dict[str, dict] = {}         # session id -> {"turn": id, "paths": {(root id, path)}}, the running turn only
_outside: dict[str, dict] = {}         # session id -> names a write tool put outside the root


# -- who may ask -------------------------------------------------------------------------------------------------

def owned(session_id: str, user: str) -> dict:
    """The chat, or KeyError (a 404): only its owner, never another account's, never an admin flag alone."""
    from services.chat_live import require_session
    from fastapi import HTTPException
    try:
        session = require_session(session_id, user)
    except HTTPException as error:
        raise KeyError('session not found') from error
    owner = session.get('owner_user')
    if owner != user and not (owner is None and user == SINGLE_USER):
        from core.auth import auth_manager
        if not (owner is None and auth_manager.is_admin(user)):
            raise KeyError('session not found')
    return session


# -- roots -------------------------------------------------------------------------------------------------------

def roots(session: dict) -> list[dict]:
    """What this chat's file tools reach: its pinned folder, else the vault."""
    pinned = session.get('workspace_dir')
    if pinned and Path(pinned).is_dir():
        path = Path(pinned).resolve()
        return [dict(id='folder', kind='folder', label=path.name or str(path), path=path)]
    path = Path(resolve_vault_dir()).resolve()
    return [dict(id='vault', kind='vault', label='Vault', path=path)]


def _root(session: dict, root_id: str | None) -> dict:
    found = roots(session)[0]
    if root_id and root_id != found['id']:
        raise KeyError('root not found')
    return found


def _readable(root: Path, name: str, directory: bool = False) -> Path:
    path = confined(root, name, directory)
    if name and workspace_guard._is_sensitive_path(name.replace('/', os.sep)):
        raise ValueError('This file is not shown.')
    return path


# -- checkpoint events -------------------------------------------------------------------------------------------

def _event_meta(event: dict, source: str):
    if event.get('source') != source:
        return None
    return dict(id=event['id'], created=event['created'], finished=event.get('finished'), status=event['status'],
                roots=[dict(path=r['path'], changes=r.get('changes', []),
                            created_unprotected=r.get('created_unprotected', []),
                            before_files=r.get('before_files') if event['status'] == 'running' else None)
                       for r in event['roots']])


def _events(session_id: str) -> list[dict]:
    """This chat's checkpoint events, newest first. Each file is parsed once per change of its stamp."""
    source = f'chat:{session_id}'
    try:
        files = list((file_checkpoints.store() / 'events').glob('*.json'))
    except OSError:
        return []
    found = []
    for file in files:
        try:
            info = file.stat()
        except OSError:
            continue
        stamp, key = (info.st_mtime_ns, info.st_size), str(file)
        with _lock:
            hit = _meta.get(key)
        if hit is None or hit[0] != stamp:
            try:
                meta = _event_meta(json.loads(file.read_text(encoding='utf-8')), source)
            except (OSError, ValueError, KeyError):
                meta = None
            with _lock:
                _meta[key] = (stamp, meta)
        else:
            meta = hit[1]
        if meta and meta['status'] in ('changed', 'running'):
            found.append(meta)
    return sorted(found, key=lambda e: e['created'], reverse=True)


def _same(a: str, b) -> bool:
    return os.path.normcase(a) == os.path.normcase(str(b))


def _processing(session_id: str) -> bool:
    from services import chat_live
    return chat_live.is_processing(session_id)


def _running(session_id: str, events: list[dict]) -> dict | None:
    if not _processing(session_id):
        return None
    return next((e for e in events if e['status'] == 'running'), None)


# -- diffs -------------------------------------------------------------------------------------------------------

def _cache(key, make):
    with _lock:
        if key in _diffs:
            _diffs.move_to_end(key)
            return _diffs[key]
    value = make()
    with _lock:
        _diffs[key] = value
        while len(_diffs) > 600:
            _diffs.popitem(last=False)
    return value


def _decode(body: bytes | None):
    if body is None:
        return ''
    if b'\0' in body:
        return None
    try:
        return body.decode('utf-8')
    except UnicodeDecodeError:
        return None


def _unified(name: str, old: str, new: str) -> str:
    out = ''
    for line in difflib.unified_diff(old.splitlines(True), new.splitlines(True), 'a/' + name, 'b/' + name):
        out += line if line.endswith('\n') else line + '\n\\ No newline at end of file\n'
    return out


def diff_of(name: str, old: bytes | None, new: bytes | None) -> dict:
    """One file's change: status, line counts and a unified patch. Binary and oversized files carry no patch."""
    status = 'added' if old is None else 'deleted' if new is None else 'modified'
    row = dict(path=name, status=status, added=None, removed=None, binary=False, too_large=False, patch='', hunks=[])
    if max(len(old or b''), len(new or b'')) > TEXT_CAP:
        row['too_large'] = True
        return row
    before, after = _decode(old), _decode(new)
    if before is None or after is None:
        row['binary'] = True
        return row
    patch = _unified(name, before, after)
    header, parsed = confined_files.hunks(name, patch)
    body = [line for line in patch.splitlines()[2:] if not line.startswith(('@@', '\\'))]
    row.update(added=sum(line.startswith('+') for line in body), removed=sum(line.startswith('-') for line in body),
               hunks=[{k: v for k, v in h.items() if k != 'patch'} for h in parsed])
    row['patch'] = patch[:PATCH_CAP]
    if len(patch) > PATCH_CAP:
        row['patch_truncated'] = True
    return row


def _blob(root: Path, oid: str | None) -> bytes | None:
    return None if oid is None else file_checkpoints.read_blob(root, oid)


def _disk(path: Path) -> bytes | None:
    try:
        if not path.is_file():
            return None
        with path.open('rb') as handle:
            return handle.read(TEXT_CAP + 2) if path.stat().st_size <= TEXT_CAP else b'\0' * (TEXT_CAP + 1)
    except OSError:
        return None


def _turn_file(root: dict, event_id: str, change: dict) -> dict:
    name = change['path']

    def make():
        try:
            return diff_of(name, _blob(root['path'], change['before']), _blob(root['path'], change['after']))
        except (OSError, ValueError, KeyError, zlib.error):
            return dict(path=name, status='modified', added=None, removed=None, binary=False, too_large=False,
                        patch='', hunks=[], unavailable='This change could not be read back.')
    return dict(_cache(('turn', event_id, root['id'], name), make))


def _visible(root: Path, name: str) -> bool:
    try:
        _readable(root, name)
        return True
    except ValueError:
        return False


def _live_files(session_id: str, root: dict, running: dict | None) -> list[dict]:
    """Files a tool wrote during the running turn, against that turn's starting snapshot when the store has it."""
    note = _touched.get(session_id)
    if not note or not _processing(session_id):
        return []
    names = sorted(name for rid, name in note['paths'] if rid == root['id'])
    info = next((r for r in (running or {}).get('roots', []) if _same(r['path'], root['path'])), None)
    base = (info or {}).get('before_files')
    rows = []
    for name in names:
        if not _visible(root['path'], name):
            continue
        try:
            current = _disk(root['path'] / name)
            if base is None:
                # No stored start for this turn: the file is marked changed, with no line tint until it ends.
                rows.append(dict(path=name, status='modified' if current is not None else 'deleted', added=None,
                                 removed=None, binary=False, too_large=False, patch='', hunks=[], base='none'))
                continue
            row = diff_of(name, _blob(root['path'], base.get(name)), current)
            row['base'] = 'turn'
            rows.append(row)
        except (OSError, ValueError, KeyError, zlib.error):
            continue
    return rows


def changes(session: dict) -> dict:
    """Every file this chat changed: per reply (newest first, with diffs), and one line per file for the whole chat."""
    session_id = session['id']
    root = _root(session, None)
    events = _events(session_id)
    running = _running(session_id, events)
    finished = [e for e in events if e['status'] == 'changed']
    turns, per_file, outside = [], {}, {}
    live = _live_files(session_id, root, running)
    if live:
        turns.append(dict(id=running['id'] if running else None, created=running['created'] if running else None,
                          finished=None, running=True, files=live))
    for event in finished[:MAX_TURNS]:
        files = []
        for info in event['roots']:
            if _same(info['path'], root['path']):
                for change in info['changes']:
                    if _visible(root['path'], change['path']):
                        files.append(_turn_file(root, event['id'], change))
                for name in info['created_unprotected']:
                    if _visible(root['path'], name):
                        files.append(dict(path=name, status='added', added=None, removed=None, binary=False,
                                          too_large=True, patch='', hunks=[], unavailable='Too large to track.'))
            else:
                for change in info['changes']:
                    outside.setdefault(f"{info['path']}/{change['path']}", True)
        if files:
            turns.append(dict(id=event['id'], created=event['created'], finished=event['finished'],
                              running=False, files=files))
    # Per file, the whole chat: first stored "before" against what is on disk now.
    firsts = {}
    for event in reversed(finished[:MAX_TURNS]):
        for info in event['roots']:
            if _same(info['path'], root['path']):
                for change in info['changes']:
                    entry = firsts.setdefault(change['path'], dict(before=change['before'], turns=0, last=event['created']))
                    entry['turns'] += 1
                    entry['last'] = event['created']
    for row in live:
        entry = firsts.setdefault(row['path'], dict(before=None, turns=0, last=0, live_base=True))
        entry['turns'] += 1
        entry['last'] = float('inf')
        entry['live'] = row
    rows = []
    for name, entry in firsts.items():
        if not _visible(root['path'], name):
            continue
        row = _cumulative(root, name, entry)
        if row:
            rows.append(dict(path=name, status=row['status'], added=row['added'], removed=row['removed'],
                             binary=row['binary'], too_large=row['too_large'], turns=entry['turns'],
                             last_changed=None if entry['last'] == float('inf') else entry['last'],
                             live=bool(entry.get('live'))))
    rows.sort(key=lambda r: (not r['live'], -(r['last_changed'] or 0), r['path']))
    for name, mark in list(_outside.get(session_id, {}).items()):
        outside.setdefault(name, mark)
    out = [dict(name=name, outside=True) for name in sorted(outside)[:MAX_OUTSIDE]]
    return dict(root=_public(root), turns=turns, files=rows, outside=out,
                totals=dict(files=len(rows), added=sum(r['added'] or 0 for r in rows),
                            removed=sum(r['removed'] or 0 for r in rows)),
                running=bool(running or live), truncated=len(finished) > MAX_TURNS)


def _cumulative(root: dict, name: str, entry: dict) -> dict | None:
    """The file against where the chat found it. None when it ended where it began."""
    path = root['path'] / name
    if entry.get('live_base') and entry.get('live'):
        return entry['live']
    try:
        stat = path.stat()
        stamp = (stat.st_size, stat.st_mtime_ns) if path.is_file() else None
    except OSError:
        stamp = None

    def make():
        try:
            old, new = _blob(root['path'], entry['before']), _disk(path)
            if old is None and new is None:
                return None
            return diff_of(name, old, new)
        except (OSError, ValueError, KeyError, zlib.error):
            return None
    row = _cache(('whole', str(root['path']), name, entry['before'], stamp), make)
    if row and row['status'] == 'modified' and not row['added'] and not row['removed'] \
            and not row['binary'] and not row['too_large']:
        return None
    return row


def _public(root: dict) -> dict:
    return dict(id=root['id'], kind=root['kind'], label=root['label'], path=str(root['path']))


# -- roots, tree, file -------------------------------------------------------------------------------------------

def _changed_names(session: dict) -> dict[str, str]:
    """Name to status for every file this chat changed, from event metadata alone (no diffs)."""
    root = _root(session, None)
    events = _events(session['id'])
    ends: dict[str, list] = {}   # name -> [first before id, last after id]
    for event in reversed(events):
        if event['status'] != 'changed':
            continue
        for info in event['roots']:
            if _same(info['path'], root['path']):
                for change in info['changes']:
                    ends.setdefault(change['path'], [change['before'], None])[1] = change['after']
                for name in info['created_unprotected']:
                    ends.setdefault(name, [None, 'unprotected'])
    status = {name: ('added' if before is None else 'deleted' if after is None else 'modified')
              for name, (before, after) in ends.items() if not (before is None and after is None)}
    note = _touched.get(session['id'])
    if note and _processing(session['id']):
        for rid, name in note['paths']:
            if rid == root['id']:
                status.setdefault(name, 'modified')
    return {name: mark for name, mark in status.items() if _visible(root['path'], name)}


def describe(session: dict) -> dict:
    """The roots, and where each tree opens: a pinned folder at its top, the vault at the common parent of
    the files this chat changed (never the whole vault)."""
    root = _root(session, None)
    changed = _changed_names(session)
    start = ''
    if root['kind'] == 'vault' and changed:
        parents = [os.path.dirname(name) for name in changed]
        start = os.path.commonpath(parents).replace('\\', '/') if parents and all(parents) else ''
    return dict(roots=[dict(_public(root), start=start)], changed=len(changed),
                can_pin=root['kind'] == 'vault')


def tree(session: dict, root_id: str | None, name: str = '') -> dict:
    """One folder, one level. Links, hidden service folders and unsafe names are left out."""
    root = _root(session, root_id)
    folder = _readable(root['path'], name, directory=True)
    if not folder.is_dir():
        raise FileNotFoundError('Folder not found.')
    changed = _changed_names(session)
    prefix = name + '/' if name else ''
    entries, truncated = [], False
    try:
        scan = list(os.scandir(folder))
    except OSError as error:
        raise ValueError('This folder cannot be listed.') from error
    for item in scan:
        child = prefix + item.name
        try:
            if item.name in HIDDEN or confined_files.linked(Path(item.path)):
                continue
            is_dir = item.is_dir(follow_symlinks=False)
            if not is_dir and not item.is_file(follow_symlinks=False):
                continue
            _readable(root['path'], child, directory=is_dir)
            size = None if is_dir else item.stat(follow_symlinks=False).st_size
        except (ValueError, OSError):
            continue
        mark = changed.get(child) if not is_dir else \
            ('modified' if any(n.startswith(child + '/') for n in changed) else None)
        entries.append(dict(name=item.name, path=child, directory=is_dir, size=size, changed=mark))
    entries.sort(key=lambda e: (not e['directory'], e['name'].casefold()))
    if len(entries) > MAX_ENTRIES:
        entries, truncated = entries[:MAX_ENTRIES], True
    return dict(root=root['id'], path=name, entries=entries, truncated=truncated)


def _line_marks(row: dict | None) -> dict:
    """The viewer's green and red: new-file line numbers added, and removed text with the line it sat before."""
    added, removed, new_line = [], [], None
    for line in ((row or {}).get('patch') or '').splitlines():
        if line.startswith('@@ '):
            match = re.match(r'@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@', line)
            new_line = int(match[1]) if match else None
        elif new_line is None or line.startswith('\\'):
            continue
        elif line.startswith('+'):
            added.append(new_line)
            new_line += 1
        elif line.startswith('-'):
            removed.append(dict(at=new_line, text=line[1:]))
        else:
            new_line += 1
    return dict(added_lines=added, removed_lines=removed)


def read_file(session: dict, root_id: str | None, name: str) -> dict:
    """One file as text. Binary and oversized files are named, never sent."""
    root = _root(session, root_id)
    path = _readable(root['path'], name)
    if not path.is_file():
        raise FileNotFoundError('File not found.')
    stat = path.stat()
    out = dict(root=root['id'], path=name, name=path.name, size=stat.st_size, mtime=str(stat.st_mtime_ns),
               language=LANGUAGES.get(path.suffix.lower(), 'text'), content='', binary=False, too_large=False)
    if stat.st_size > TEXT_CAP:
        out['too_large'] = True
        return out
    with path.open('rb') as handle:
        body = handle.read(TEXT_CAP + 1)
    if len(body) > TEXT_CAP:
        out['too_large'] = True
        return out
    text = _decode(body)
    if text is None:
        out['binary'] = True
        return out
    out.update(content=text, lines=len(text.splitlines()))
    mark = _changed_names(session).get(name)
    if mark:
        out['changed'] = mark
        out.update(_line_marks(_file_change(session, root, name)))
    return out


def _file_change(session: dict, root: dict, name: str) -> dict | None:
    """The whole-chat diff of one file, for the viewer's green and red lines."""
    events = _events(session['id'])
    first = None
    for event in reversed(events):
        if event['status'] != 'changed':
            continue
        for info in event['roots']:
            if _same(info['path'], root['path']):
                for change in info['changes']:
                    if change['path'] == name and first is None:
                        first = dict(before=change['before'])
    running = _running(session['id'], events)
    live = next((r for r in _live_files(session['id'], root, running) if r['path'] == name), None)
    if first is None:
        return live
    return _cumulative(root, name, dict(first, live=live) if live and live.get('base') == 'none' else first)


# -- live: what a finished tool step wrote -----------------------------------------------------------------------

def step_paths(session: dict, step: dict) -> list[str]:
    """The file names a finished, successful write-tool step names, as the step's own target text."""
    name = str(step.get('name') or '').rsplit('__', 1)[-1].casefold()
    if step.get('phase') != 'finished' or step.get('ok') is False or name not in WRITE_TOOLS:
        return []
    target = str(step.get('summary') or '').strip()
    return [target] if target else []


def note_step(session_id: str, turn_id: str, step: dict) -> dict | None:
    """Called for each tool step on the live feed. Returns the `workspace_changed` packet (paths only) when the
    step wrote a file inside the chat's root, else None. Never raises: a live feed must not stop for this."""
    try:
        session = session_manager.get_session(session_id)
        if not session:
            return None
        targets = step_paths(session, step)
        if not targets:
            return None
        root = roots(session)[0]
        base = root['path']
        inside, outside = [], []
        for target in targets:
            whole = Path(target) if Path(target).is_absolute() else base / target
            for piece in ([target] if ', ' not in target or whole.exists() else [p.strip() for p in target.split(', ')]):
                candidate = Path(piece)
                full = candidate if candidate.is_absolute() else base / candidate
                try:
                    resolved = full.resolve()
                except OSError:
                    continue
                if resolved.is_relative_to(base):
                    name = resolved.relative_to(base).as_posix()
                    if name and _visible(base, name) and name not in inside:
                        inside.append(name)
                elif candidate.is_absolute() and resolved.name:
                    outside.append(str(resolved))
        if not inside and not outside:
            return None
        with _lock:
            note = _touched.get(session_id)
            if not note or note['turn'] != turn_id:
                note = _touched[session_id] = dict(turn=turn_id, paths=set())
            for name in inside:
                note['paths'].add((root['id'], name))
            mine = _outside.setdefault(session_id, {})
            for name in outside:
                if len(mine) < MAX_OUTSIDE:
                    mine[name] = True
        return {'type': 'workspace_changed', 'sessionId': session_id, 'turnId': turn_id,
                'paths': [dict(root=root['id'], path=name) for name in inside], 'outside': outside}
    except Exception:
        logger.exception('could not note a workspace change for %s', session_id)
        return None


def forget(session_id: str) -> None:
    with _lock:
        _touched.pop(session_id, None)
