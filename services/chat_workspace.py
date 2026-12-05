"""Owner-only, read-only filesystem view of a chat's work."""
import difflib
import json
import logging
import os
import re
import threading
import zlib
from collections import OrderedDict
from contextlib import ExitStack, contextmanager
from itertools import islice
from pathlib import Path
from types import SimpleNamespace

from core import accounts, file_checkpoints, workspace as workspace_guard
from core.auth import SINGLE_USER, auth_manager
from core.session_manager import session_manager
from core.vault import chosen_vault_dir
from services import confined_files
from services.confined_files import TEXT_CAP

logger = logging.getLogger(__name__)

MAX_TURNS = 50
MAX_ENTRIES = 2000
MAX_SCAN = 4000
MAX_OUTSIDE = 200
MAX_CHANGES = 200
MAX_SHELL_BYTES = 8 * TEXT_CAP
MAX_EVENTS_SCANNED = 4096
MAX_EVENT_BYTES = 2 * 1024 * 1024
MAX_METADATA_BYTES = 16 * 1024 * 1024
MAX_RESPONSE_BYTES = 1024 * 1024
MAX_FILE_RESPONSE_BYTES = 2 * TEXT_CAP
PATCH_CAP = 100_000
MAX_DIFF_LINES = 1200
MAX_DIFF_PAIR_WORK = 300_000
HIDDEN = file_checkpoints.SKIP_DIRS | {'.obsidian', '.trash'}
CREDENTIAL_STORES = {
    '.aws', '.azure', '.kube', '.docker', '.password-store', '.config', '.git-credentials',
    '.npmrc', '.pypirc', '.netrc', '_netrc', '.vault-token', '.terraformrc', '.secret_key',
    '.envrc', '.pgpass', 'pgpass.conf', '.keyring', '.credentials', '.secrets',
    'credentials', 'credentials.json', 'application_default_credentials.json', 'service-account.json',
    'secrets.json', 'secrets.yaml', 'secrets.yml', 'login data', 'logins.json', 'key4.db', 'cookies',
    'auth.json', 'token.json', 'tokens.json', 'hosts.yml', 'htpasswd', '.htpasswd', 'file_checkpoints',
}
CREDENTIAL_SUFFIXES = {'.key', '.pem', '.p12', '.pfx', '.kdbx'}
LANGUAGES = {'.py': 'python', '.js': 'javascript', '.mjs': 'javascript', '.cjs': 'javascript', '.jsx': 'jsx',
             '.ts': 'typescript', '.tsx': 'tsx', '.json': 'json', '.md': 'markdown', '.markdown': 'markdown',
             '.html': 'html', '.htm': 'html', '.css': 'css', '.sql': 'sql', '.yml': 'yaml', '.yaml': 'yaml',
             '.toml': 'toml', '.sh': 'shell', '.ps1': 'powershell', '.rs': 'rust', '.go': 'go', '.java': 'java',
             '.c': 'c', '.h': 'c', '.cpp': 'cpp', '.cs': 'csharp', '.rb': 'ruby', '.php': 'php', '.txt': 'text'}

_lock = threading.Lock()
_meta = OrderedDict()
_meta_bytes = 0
_touched: dict[tuple, dict] = {}


def owned(session_id: str, user: str) -> dict:
    """Resolve old ownerless records through the account that actually stores the chat."""
    session = session_manager.get_session(session_id)
    if not session or (session.get('forge') and not auth_manager.is_admin(user)):
        raise KeyError('session not found')
    owner = session.get('owner_user')
    if owner is None:
        account = accounts.effective_account()
        real_owner = auth_manager.username_for_account(account)
        if user != real_owner and not (user == SINGLE_USER and account == accounts.local_account()):
            raise KeyError('session not found')
    elif owner != user:
        raise KeyError('session not found')
    return session


def _allowed_name(name):
    folded = name.casefold()
    if (folded in HIDDEN or folded in CREDENTIAL_STORES or folded.startswith('.env.')
            or Path(folded).suffix in CREDENTIAL_SUFFIXES or workspace_guard._is_sensitive_path(name)):
        raise ValueError('This file is not shown.')


@contextmanager
def _root(session, requested=None):
    account = accounts.effective_account()
    privacy = confined_files.private_guard(account)
    pinned = session.get('workspace_dir')
    kind = 'folder' if pinned or session.get('forge') else 'vault'
    if requested and kind != requested:
        raise KeyError('root not found')
    if kind == 'folder':
        accounts.require_machine_access('Workspace')
        if not pinned:
            raise ValueError('Forge workspace is unavailable.')
        path = Path(os.path.abspath(pinned))
    else:
        path = Path(os.path.abspath(chosen_vault_dir(account)))

    def check_root(canonical):
        privacy(canonical)
        if len(canonical.parts) < 2:
            raise ValueError('Choose a folder within the filesystem.')
        for part in canonical.parts[1:]:
            _allowed_name(part)
        if not accounts.has_machine_access(account):
            own = Path(accounts.account_dir(account, create=False)).resolve()
            if canonical.parts[:len(own.parts)] != own.parts:
                raise ValueError(accounts.MACHINE_ACCESS_MESSAGE)

    def policy(child):
        privacy(child)
        _allowed_name(child.name)

    with ExitStack() as stack:
        try:
            opened = stack.enter_context(confined_files.anchor(path))
        except FileNotFoundError:
            if kind != 'vault':
                raise
            # A new vault has no files yet. Check its existing ancestors before exposing its label.
            parent = path.parent
            while True:
                try:
                    existing = stack.enter_context(confined_files.anchor(parent))
                    break
                except FileNotFoundError:
                    parent = parent.parent
            check_root(existing.path.joinpath(*path.parts[len(parent.parts):]))
            opened = None
        else:
            path = opened.path
            check_root(path)
            if session.get('forge'):
                from services.forge_sessions import forge_sessions
                verified = forge_sessions.workspace(session['id'])
                with confined_files.anchor(verified) as forge_root:
                    if forge_root.identity != opened.identity:
                        raise ValueError('Forge workspace changed.')
        yield SimpleNamespace(id=kind, label='Vault' if kind == 'vault' else path.name or str(path),
                              path=path, opened=opened, policy=policy,
                              identity=opened.identity if opened else None)


def _public(root):
    return dict(id=root.id, kind=root.id, label=root.label, path=str(root.path))


def _relative(root, path):
    return '/'.join(path.parts[len(root.path.parts):])


def _visible(root, name, *, must_match=True):
    if not root.opened:
        return False
    try:
        with root.opened.open(name, allow_missing=True, policy=root.policy) as (path, _, is_dir):
            return not is_dir and (not must_match or name == _relative(root, path))
    except (OSError, ValueError):
        return False


def _event_meta(event):
    running = event['status'] == 'running'
    roots = [
        dict(identity=r.get('identity'), changes=r.get('workspace_changes', [])[:MAX_CHANGES],
             created_unprotected=r.get('workspace_unprotected', [])[:MAX_CHANGES],
             before_files=r.get('before_files', {}) if running else {})
        for r in event['roots'][:8]
    ]
    outside = event.get('workspace_outside', [])[:MAX_OUTSIDE]
    if running or outside or any(r['changes'] or r['created_unprotected'] for r in roots):
        return dict(id=event['id'], source=event['source'], created=event['created'], finished=event.get('finished'),
                    status='running' if running else 'changed', roots=roots, outside=outside)


def _event_file(file, stamp, size):
    global _meta_bytes
    key = str(file)
    with _lock:
        hit = _meta.get(key)
        if hit and hit[0] == stamp:
            _meta.move_to_end(key)
            return hit[1]
    try:
        with file.open('rb') as stream:
            raw = stream.read(MAX_EVENT_BYTES + 1)
        meta = _event_meta(json.loads(raw)) if len(raw) <= MAX_EVENT_BYTES else None
    except (OSError, ValueError, KeyError, TypeError, RecursionError):
        meta = None
    with _lock:
        if not _meta:
            _meta_bytes = 0
        old = _meta.pop(key, None)
        if old:
            _meta_bytes -= old[2]
        _meta[key] = (stamp, meta, size)
        _meta_bytes += size
        while len(_meta) > 512 or _meta_bytes > MAX_METADATA_BYTES:
            _meta_bytes -= _meta.popitem(last=False)[1][2]
    return meta


def _events(session_id):
    source = f'chat:{session_id}'
    found, spent, truncated = [], 0, False
    archive = file_checkpoints.store() / 'events'
    try:
        with os.scandir(archive) as entries:
            recent = []
            for index, entry in enumerate(islice(entries, MAX_EVENTS_SCANNED + 1)):
                if index == MAX_EVENTS_SCANNED:
                    truncated = True
                    break
                if not entry.name.endswith('.json') or not entry.is_file(follow_symlinks=False):
                    continue
                try:
                    info = entry.stat(follow_symlinks=False)
                except OSError:
                    continue
                recent.append((info.st_mtime_ns, info.st_size, info.st_ino, entry.name))
        for mtime, size, inode, filename in sorted(recent, reverse=True):
            if size > MAX_EVENT_BYTES or spent + size > MAX_METADATA_BYTES:
                truncated = True
                continue
            spent += size
            meta = _event_file(archive / filename, (mtime, size, inode), size)
            if meta and meta['source'] == source and meta['status'] in ('changed', 'running'):
                found.append(meta)
    except FileNotFoundError:
        pass
    return sorted(found, key=lambda e: e['created'], reverse=True), truncated


def _root_event(event, root):
    return next((info for info in event['roots'] if root.identity and root.identity == info['identity']), None)


def _live(session_id, root):
    if not _processing(session_id):
        return {}, (), None
    with _lock:
        note = _touched.get((accounts.effective_account(), session_id), {})
        return (dict(note.get('paths', {}).get(root.identity, {})), tuple(note.get('outside', ())),
                note.get('checkpoint'))


def _decode(body):
    if body is None:
        return ''
    if b'\0' not in body:
        try:
            return body.decode('utf-8')
        except UnicodeDecodeError:
            pass
    return None


class DiffBudget:
    def __init__(self):
        self.bytes = 8 * TEXT_CAP
        self.work = 2_000_000

    def row(self, root, name, before, after, *, live=False):
        row = dict(path=name, status='added' if before is None else 'deleted' if after is None and not live
                   else 'modified', added=None, removed=None, binary=False, too_large=False, patch='', hunks=[])
        if before == 'unprotected' or after == 'unprotected':
            row['too_large'] = True
            return row
        if self.bytes < 2 * TEXT_CAP or self.work <= 0:
            row['too_large'] = True
            return row
        # Charge each operation at its maximum input, including failed reads.
        self.bytes -= 2 * TEXT_CAP
        try:
            old = _blob(root, before)
            new = _disk(root, name) if live else _blob(root, after)
        except file_checkpoints.ObjectTooLarge:
            row['too_large'] = True
            return row
        except (OSError, ValueError, KeyError, zlib.error):
            row['unavailable'] = 'This change could not be read back.'
            return row
        self.bytes += 2 * TEXT_CAP - len(old or b'') - len(new or b'')
        row['status'] = 'added' if old is None else 'deleted' if new is None else 'modified'
        if max(len(old or b''), len(new or b'')) > TEXT_CAP:
            row['too_large'] = True
            return row
        if live and after != (file_checkpoints.blob_oid(new) if new is not None else None):
            row['unavailable'] = 'The file changed after the reported write.'
            return row
        return self.diff(row, old, new)

    def diff(self, row, old, new):
        before, after = _decode(old), _decode(new)
        if before is None or after is None:
            row['binary'] = True
            return row
        a, b = before.splitlines(True), after.splitlines(True)
        work = max(1, len(a)) * max(1, len(b))
        if max(len(a), len(b)) > MAX_DIFF_LINES or work > min(self.work, MAX_DIFF_PAIR_WORK):
            row['too_large'] = True
            return row
        self.work -= work
        name = row['path']
        lines, size, added, removed = [], 0, 0, 0
        for index, line in enumerate(difflib.unified_diff(a, b, 'a/' + name, 'b/' + name)):
            if index >= 2:
                added += line.startswith('+')
                removed += line.startswith('-')
            if not line.endswith('\n'):
                line += '\n\\ No newline at end of file\n'
            size += len(line.encode('utf-8'))
            if size <= PATCH_CAP:
                lines.append(line)
        patch = ''.join(lines)
        _, hunks = confined_files.hunks(name, patch)
        row.update(added=added, removed=removed, patch=patch,
                   hunks=[{k: v for k, v in h.items() if k != 'patch'} for h in hunks])
        if size > PATCH_CAP:
            row['patch_truncated'] = True
        return row


def _blob(root, oid):
    if oid is None:
        return None
    return file_checkpoints.read_blob(root.opened, oid, cap=TEXT_CAP)


def _disk(root, name):
    try:
        with root.opened.file(name, policy=root.policy) as (_, stream, _):
            return stream.read(TEXT_CAP + 1)
    except FileNotFoundError:
        return None


def _history(events, root):
    """Only previously attributed files under this exact filesystem root."""
    for event in islice((event for event in events if event['status'] == 'changed'), MAX_TURNS):
        info = _root_event(event, root)
        if info:
            yield event, info


def _changes_for(info):
    yield from info['changes']
    for name in info['created_unprotected']:
        yield dict(path=name, before=None, after='unprotected')


def _summary(session_id, root, events):
    rows = {}
    for event, info in reversed(list(_history(events, root))):
        for change in _changes_for(info):
            name = change['path']
            if name not in rows and len(rows) == MAX_CHANGES:
                continue
            row = rows.setdefault(name, dict(before=change['before'], turns=0))
            row.update(after=change['after'], last_changed=event['created'], turns=row['turns'] + 1, live=False)
            for flag in ('via_shell', 'uncertain'):
                if change.get(flag):
                    row[flag] = True
    live, _, _ = _live(session_id, root)
    for name, observed in live.items():
        if name not in rows and len(rows) == MAX_CHANGES:
            continue
        row = rows.setdefault(name, dict(before=None, after=None, turns=0))
        row.update(last_changed=None, turns=row['turns'] + 1, live=True, observed=observed)
    return {name: row for name, row in rows.items()
            if (row['before'] != row['after'] or row['live']) and _visible(root, name)}


def _running(events, root, checkpoint):
    event = next((event for event in events if event['status'] == 'running' and event['id'] == checkpoint), None)
    return event, _root_event(event, root) if event else None


def _live_diff(root, name, running, budget, observed):
    if running is not None:
        return dict(budget.row(root, name, running['before_files'].get(name), observed, live=True), base='turn')
    return dict(path=name, status='deleted' if observed is None else 'modified', added=None, removed=None, binary=False,
                too_large=False, patch='', hunks=[], base='none')


def _size(value):
    return len(json.dumps(value, ensure_ascii=False, separators=(',', ':')).encode('utf-8'))


def _outside_name(candidate, account):
    if '..' in candidate.parts or not accounts.has_machine_access(account):
        return None
    try:
        with confined_files.anchor(candidate.parent) as parent:
            for part in parent.path.parts[1:]:
                _allowed_name(part)
            with parent.open(candidate.name, False, allow_missing=True) as (path, _, _):
                confined_files.private_guard(account)(path)
                _allowed_name(path.name)
                return path.name
    except (OSError, ValueError):
        return None


def changes(session):
    sid = session['id']
    with _root(session) as root:
        events, truncated = _events(sid)
        live, live_outside, checkpoint = _live(sid, root)
        running, base = _running(events, root, checkpoint)
        budget = DiffBudget()
        turns, files, outside = [], [], dict.fromkeys(live_outside)
        remaining, count, inspected = MAX_RESPONSE_BYTES, MAX_CHANGES, 0

        def append_row(target, row):
            nonlocal remaining, count, truncated
            size = _size(row) + 1
            if size > remaining or not count:
                truncated = True
                return False
            remaining -= size
            count -= 1
            target.append(row)
            return True

        for event in events[:MAX_TURNS]:
            for name in event['outside']:
                if len(outside) < MAX_OUTSIDE:
                    outside.setdefault(name, None)
        outside_rows = [dict(name=name, outside=True) for name in sorted(outside)]
        remaining -= _size(outside_rows) + 16_384  # envelope and turn metadata
        whole = _summary(sid, root, events)
        # Reserve the summary before spending the response budget on patches.
        for name, entry in whole.items():
            if entry['live'] and entry['turns'] == 1:
                row = _live_diff(root, name, base, budget, entry['observed'])
            else:
                row = budget.row(root, name, entry['before'],
                                 entry['observed'] if entry['live'] else entry['after'],
                                 live=entry['live'])
            row = {key: row[key] for key in ('path', 'status', 'added', 'removed', 'binary', 'too_large')}
            row.update({key: entry[key] for key in ('turns', 'last_changed', 'live')})
            if not entry['live']:
                row.update({flag: True for flag in ('via_shell', 'uncertain') if entry.get(flag)})
            remaining -= _size(row) + 1
            files.append(row)
        if live:
            rows = []
            for name, observed in live.items():
                if _visible(root, name) and not append_row(rows, _live_diff(root, name, base, budget, observed)):
                    break
            if rows:
                turns.append(dict(id=running['id'] if running else None, created=running['created'] if running else None,
                                  finished=None, running=True, files=rows))
        for event, info in _history(events, root):
            rows = []
            for change in _changes_for(info):
                if not count or remaining < 1024 or inspected >= 2 * MAX_CHANGES:
                    truncated = True
                    break
                inspected += 1
                name = change['path']
                if _visible(root, name):
                    row = budget.row(root, name, change['before'], change['after'])
                    row.update({flag: True for flag in ('via_shell', 'uncertain') if change.get(flag)})
                    if not append_row(rows, row):
                        break
            if rows:
                turns.append(dict(id=event['id'], created=event['created'], finished=event['finished'],
                                  running=False, files=rows))
        files.sort(key=lambda row: (not row['live'], -(row['last_changed'] or 0), row['path']))
        return dict(root=_public(root), turns=turns, files=files,
                    outside=outside_rows,
                    totals=dict(files=len(files), added=sum(r['added'] or 0 for r in files),
                                removed=sum(r['removed'] or 0 for r in files)),
                    running=_processing(sid),
                    truncated=truncated or len(events) > MAX_TURNS)


def _processing(sid):
    from services import chat_live
    return chat_live.is_processing(sid)


def _marks(session, root):
    events, _ = _events(session['id'])
    rows = _summary(session['id'], root, events)
    return {name: ('modified' if row['live'] or (row['before'] and row['after'])
                   else 'deleted' if row['before'] else 'added') for name, row in rows.items()}


def reason(session):
    """Why this chat has a workspace to show, or that it has none: a pinned folder, files it made or changed, or a file
    being written now. Read from the chat's own record (no folder is listed, no checkpoint is read), so the family and
    rail routes can carry it for every chat that opens. A plain question-and-answer chat has no reason."""
    why = []
    if session.get('workspace_dir'):
        why.append('folder')
    made = sum(1 for entry in session.get('chat_files') or [] if entry.get('origin') == 'created')
    with _lock:
        note = _touched.get((accounts.effective_account(), session['id']), {})
        live = bool(note.get('paths') or note.get('outside'))
    if made or session.get('workspace_touched') or live:
        why.append('files')
    return dict(show=bool(why), why=why, made=made)


def describe(session):
    with _root(session) as root:
        changed = _marks(session, root)
        parent = []
        if root.id == 'vault' and changed:
            for parts in zip(*(name.split('/')[:-1] for name in changed)):
                if any(part != parts[0] for part in parts):
                    break
                parent.append(parts[0])
        # The checked-out branch of a chat's own folder, for the workspace header (the vault is not shown as a repo).
        branch = None
        if root.id != 'vault':
            from services import chat_rail
            branch = chat_rail._branch(str(root.path))
        return dict(roots=[dict(_public(root), start='/'.join(parent), branch=branch)],
                    changed=len(changed), can_pin=root.id == 'vault')


def tree(session, root_id, name=''):
    with _root(session, root_id) as root:
        confined_files.components(name, True)
        if not root.opened:
            if name:
                raise FileNotFoundError('Folder not found.')
            return dict(root=root.id, path=name, entries=[], truncated=False)
        changed = _marks(session, root)
        parents = {name[:offset] for name in changed for offset, char in enumerate(name) if char == '/'}
        entries, truncated, remaining = [], False, MAX_RESPONSE_BYTES
        with root.opened.scan(name, policy=root.policy) as (folder, listing):
            prefix = _relative(root, folder)
            for index, (item, directory, size, blocked) in enumerate(islice(listing, MAX_SCAN + 1)):
                if index == MAX_SCAN or len(entries) == MAX_ENTRIES:
                    truncated = True
                    break
                if blocked or item in ('.', '..'):
                    continue
                try:
                    confined_files.components(item)
                    root.policy(folder / item)
                except ValueError:
                    continue
                child = f'{prefix}/{item}' if prefix else item
                row = dict(name=item, path=child, directory=directory, size=None if directory else size,
                           changed=('modified' if child in parents else None) if directory else changed.get(child))
                remaining -= _size(row) + 1
                if remaining < 1024:
                    truncated = True
                    break
                entries.append(row)
        entries.sort(key=lambda e: (not e['directory'], e['name'].casefold()))
        return dict(root=root.id, path=name, entries=entries, truncated=truncated)


def _line_marks(row):
    added, removed, new_line = [], [], None
    for line in row['patch'].splitlines():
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


def read_file(session, root_id, name):
    with _root(session, root_id) as root:
        confined_files.components(name)
        if not root.opened:
            raise FileNotFoundError('File not found.')
        with root.opened.file(name, policy=root.policy) as (path, stream, info):
            body = stream.read(TEXT_CAP + 1) if info.st_size <= TEXT_CAP else None
        out = dict(root=root.id, path=name, name=path.name, size=info.st_size, mtime=str(info.st_mtime_ns),
                   language=LANGUAGES.get(path.suffix.lower(), 'text'), content='', binary=False, too_large=False)
        if body is None or len(body) > TEXT_CAP:
            return dict(out, too_large=True)
        text = _decode(body)
        if text is None:
            return dict(out, binary=True)
        out.update(content=text, lines=len(text.splitlines()))
        events, _ = _events(session['id'])
        canonical = _relative(root, path)
        entry = _summary(session['id'], root, events).get(canonical)
        if entry:
            _, _, checkpoint = _live(session['id'], root)
            _, running = _running(events, root, checkpoint)
            budget = DiffBudget()
            if entry['live'] and entry['turns'] == 1:
                row = _live_diff(root, canonical, running, budget, entry['observed'])
            else:
                row = budget.row(root, canonical, entry['before'],
                                 entry['observed'] if entry['live'] else entry['after'],
                                 live=entry['live'])
            out['changed'] = row['status']
            # Stored marks apply only to the content version the viewer actually opened.
            if (entry.get('observed') if entry['live'] else entry['after']) == file_checkpoints.blob_oid(body):
                out.update(_line_marks(row))
        if _size(out) > MAX_FILE_RESPONSE_BYTES:
            out.pop('added_lines', None)
            out.pop('removed_lines', None)
            out.pop('lines', None)
            return dict(out, content='', too_large=True)
        return out


def note_write(session_id, turn_id, targets, *, checkpoint_id=None, checkpoint=None):
    """Record explicit successful file-tool targets. Packets carry only relative paths and basenames."""
    try:
        session = session_manager.get_session(session_id)
        if not session:
            return None
        with _root(session) as root:
            if not root.opened:
                return None
            inside, outside = {}, {}
            remaining = 8 * TEXT_CAP
            for target in targets[:MAX_CHANGES]:
                candidate = Path(target)
                if candidate.is_absolute():
                    parts = candidate.parts
                    within = parts[:len(root.path.parts)] == root.path.parts
                    if not within and len(parts) > len(root.path.parts):
                        try:
                            with confined_files.anchor(Path(*parts[:len(root.path.parts)])) as prefix:
                                within = prefix.identity == root.identity
                        except (OSError, ValueError):
                            pass
                    if not within:
                        name = _outside_name(candidate, accounts.effective_account())
                        if name:
                            outside[name] = None
                        continue
                    name = _relative(root, candidate)
                else:
                    name = target.replace('\\', '/') if os.name == 'nt' else target
                try:
                    with root.opened.open(name, False, allow_missing=True, policy=root.policy) as (path, handle, _):
                        relative = _relative(root, path)
                    seen = None if handle is None else 'unprotected'
                    if handle is not None and remaining > 0:
                        try:
                            with root.opened.file(relative, policy=root.policy) as (_, stream, info):
                                if info.st_size <= min(TEXT_CAP, remaining):
                                    body = stream.read(min(TEXT_CAP, remaining) + 1)
                                    if len(body) <= min(TEXT_CAP, remaining):
                                        seen = file_checkpoints.blob_oid(body)
                                    remaining -= len(body)
                        except FileNotFoundError:
                            seen = None
                    inside[relative] = seen
                except (OSError, ValueError):
                    continue
            key = accounts.effective_account(), session_id
            with _lock:
                note = _touched.get(key)
                # A successful tool can leave a file's contents unchanged. Compare to the
                # before snapshot, while still refreshing any paths already shown live.
                if checkpoint:
                    baseline = _root_event(checkpoint, root)
                    if baseline:
                        before = baseline['before_files']
                        skipped = set(baseline['before_skipped'])
                        shown = note['paths'].get(root.identity, {}) if note and note['turn'] == turn_id else {}
                        inside = {name: seen for name, seen in inside.items()
                                  if name in shown or name in skipped or seen != before.get(name)}
                if not inside and not outside:
                    return None
                if not note or note['turn'] != turn_id:
                    note = _touched[key] = dict(turn=turn_id, checkpoint=checkpoint_id, paths={}, outside={})
                paths = note['paths'].setdefault(root.identity, {})
                for name, seen in inside.items():
                    if name in paths or len(paths) < MAX_CHANGES:
                        paths[name] = seen
                for name in outside:
                    if len(note['outside']) < MAX_OUTSIDE:
                        note['outside'][name] = None
            return dict(type='workspace_changed', sessionId=session_id, turnId=turn_id,
                        paths=[dict(root=root.id, path=name) for name in inside], outside=list(outside))
    except (OSError, ValueError, KeyError):
        return None
    except Exception:
        logger.exception('could not note a workspace change for %s', session_id)
        return None


def _shell_changes(root, info, paths, *, overlapping, limit):
    """Confirm the final snapshot against the pinned filesystem and its current path policy."""
    remaining = MAX_SHELL_BYTES
    for change in islice(info['changes'], MAX_SCAN):
        if not limit:
            break
        name, after = change['path'], change['after']
        if name in paths:
            continue
        try:
            if after is None:
                with root.opened.open(name, allow_missing=True, policy=root.policy) as (path, handle, _):
                    if handle is not None or name != _relative(root, path):
                        continue
            else:
                if not remaining:
                    continue
                with root.opened.file(name, policy=root.policy) as (path, stream, stat):
                    if name != _relative(root, path) or stat.st_size > remaining:
                        continue
                    remaining = max(0, remaining - stat.st_size - 1)
                    body = stream.read(stat.st_size + 1)
                if len(body) != stat.st_size or file_checkpoints.blob_oid(body) != after:
                    continue
        except (OSError, ValueError):
            continue
        label = {'uncertain': True} if overlapping else {'via_shell': True}
        yield dict(change, **label)
        limit -= 1


def attribute(event, *, overlapping=False):
    """Keep recovery snapshots intact and project verified changes into workspace history."""
    sid = event['source'].removeprefix('chat:')
    with _lock:
        key = accounts.effective_account(), sid
        note = _touched.get(key)
        if note and note['checkpoint'] == event['id']:
            _touched.pop(key)
        else:
            note = dict(paths={}, outside={})
    if note['outside']:
        event['workspace_outside'] = list(note['outside'])
    for info in event['roots']:
        paths = note['paths'].get(info['identity'], {})
        if paths:
            info['workspace_changes'] = [
                dict(change, after='unprotected') if paths[change['path']] == 'unprotected' else change
                for change in info['changes'] if change['path'] in paths
                and paths[change['path']] in (change['after'], 'unprotected')
            ]
            info['workspace_unprotected'] = [
                name for name in info['created_unprotected'] if paths.get(name) == 'unprotected'
            ]
    identity = event.get('workspace_identity')
    if not identity or not any(info['identity'] == identity and info['changes'] for info in event['roots']):
        return
    session = session_manager.get_session(sid)
    if not session:
        return
    try:
        with _root(session) as root:
            if root.identity != identity:
                return
            info = _root_event(event, root)
            rows = info.setdefault('workspace_changes', [])
            rows.extend(_shell_changes(root, info, note['paths'].get(identity, {}), overlapping=overlapping,
                                       limit=MAX_CHANGES - len(rows)))
    except (OSError, ValueError, KeyError):
        return


def forget(session_id):
    with _lock:
        _touched.pop((accounts.effective_account(), session_id), None)
