"""Owner-only, read-only filesystem view of a chat's work."""
import difflib
import hashlib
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
from urllib.parse import unquote, urlsplit

from core import accounts, file_checkpoints, host_features, workspace as workspace_guard
from core.constants import DATA_DIR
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
MAX_CHANGES = 1000    # files of one turn, and of a chat: a turn that changes several hundred is counted whole
MAX_SHELL_BYTES = 8 * TEXT_CAP
MAX_EVENTS_SCANNED = 4096
MAX_EVENT_BYTES = 2 * 1024 * 1024
MAX_METADATA_BYTES = 16 * 1024 * 1024
MAX_RESPONSE_BYTES = 1024 * 1024
ROW_BYTES = 560         # a changed file's row without its lines, kept free for every file of a turn
REVISION_BYTES = 160    # the two revision ids turn_changes adds to a row
MAX_FILE_RESPONSE_BYTES = 2 * TEXT_CAP
MAX_PREVIEW_IMAGE_BYTES = 8 * TEXT_CAP
PATCH_CAP = 100_000
MAX_DIFF_LINES = 1200
MAX_DIFF_PAIR_WORK = 300_000
MAX_TOUCHED = 200
MAX_ROOTS = 6
OPENED = 8  # folders opened in the Workspace card (core/session_manager.OPENED_FOLDERS)
MAX_SKIPPED = 20_000
CLIP = ' … '
HIDDEN = file_checkpoints.SKIP_DIRS | {'.obsidian', '.trash'}
LANGUAGES = {'.py': 'python', '.js': 'javascript', '.mjs': 'javascript', '.cjs': 'javascript', '.jsx': 'jsx',
             '.ts': 'typescript', '.tsx': 'tsx', '.json': 'json', '.md': 'markdown', '.markdown': 'markdown',
             '.html': 'html', '.htm': 'html', '.css': 'css', '.sql': 'sql', '.yml': 'yaml', '.yaml': 'yaml',
             '.toml': 'toml', '.sh': 'shell', '.ps1': 'powershell', '.rs': 'rust', '.go': 'go', '.java': 'java',
             '.kt': 'kotlin', '.kts': 'kotlin', '.c': 'c', '.h': 'c', '.cpp': 'cpp', '.cs': 'csharp', '.rb': 'ruby', '.php': 'php', '.txt': 'text'}
PREVIEW_IMAGE_TYPES = {
    '.avif': 'image/avif', '.gif': 'image/gif', '.ico': 'image/x-icon', '.jpeg': 'image/jpeg',
    '.jpg': 'image/jpeg', '.png': 'image/png', '.svg': 'image/svg+xml', '.webp': 'image/webp',
}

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
    elif not accounts.same_person(owner, user):
        raise KeyError('session not found')
    return session


def _allowed_name(name):
    if name.casefold() in HIDDEN:
        raise ValueError('This file is not shown.')
    workspace_guard.check_credential_name(name)


def _same(a, b):
    return os.path.normcase(os.path.abspath(a)) == os.path.normcase(os.path.abspath(b))


def _under(path, folder):
    """Whether `path` is `folder` or inside it, by name (case-folded on Windows). Nothing is opened."""
    child, parent = os.path.normcase(os.path.abspath(path)), os.path.normcase(os.path.abspath(folder))
    return child == parent or child.startswith(parent.rstrip(os.sep) + os.sep)


def _unclip(text):
    """A file as a step's target names it: whole, or clipped for display as `head … tail` (core/runs.clip_ends). A
    clipped one is the single file in its folder whose name starts with the head (the tail can be cut JSON)."""
    if CLIP not in text:
        return Path(text)
    head = text.partition(CLIP)[0].replace('\\', '/')
    folder, _, start = head.rpartition('/')
    if not folder or not start or not os.path.isabs(folder + '/'):
        return None
    try:
        with os.scandir(folder) as entries:
            names = [entry.name for entry in islice(entries, MAX_SCAN) if entry.name.startswith(start)]
    except OSError:
        return None
    return Path(folder, names[0]) if len(names) == 1 else None


def _edit_targets(session):
    """Files the chat's own replies say they edited or wrote (each reply's `work`, core/work_steps.py), oldest first."""
    for message in session.get('messages') or []:
        for step in (message.get('work') or {}).get('steps') or []:
            if step.get('kind') == 'edit' and step.get('ok') is not False and step.get('target'):
                yield from (part for part in re.split(r',\s*', str(step['target'])) if part)


def _download_names(session):
    """Account-local downloads the chat published or linked in its own replies."""
    from core.chat_artifacts import LINK
    from core.image_gen import GENERATED_FILES_URL_PREFIX

    prefix = GENERATED_FILES_URL_PREFIX + '/'
    standalone = re.compile(r'(?<!\S)<?(' + re.escape(prefix) + r'[^\s<>()[\]]+)>?(?=\s|$)')

    def urls():
        for message in session.get('messages') or []:
            if message.get('role') == 'assistant':
                content = message.get('content') or ''
                yield from (match[1] for match in LINK.finditer(content))
                yield from (match[1] for match in standalone.finditer(content))
        yield from session.get('artifact_urls') or []

    for url in urls():
        if not url.startswith(prefix):
            continue
        try:
            parsed = urlsplit(url)
            name = unquote(parsed.path[len(prefix):])
            if not parsed.query and not parsed.fragment and len(confined_files.components(name)) == 1:
                _allowed_name(name)
                yield name
        except ValueError:
            continue


def touched_files(session):
    """Whole paths of the files this chat's own tools made or changed, newest last: files it made (chat_files),
    writes recorded as they happened (`workspace_files`, note_write) and the edit steps its replies kept. The workspace's
    roots are derived from these alone, so no folder the chat never worked in becomes browsable."""
    seen = OrderedDict()

    def add(path):
        if path is None or not path.is_absolute() or '..' in path.parts:
            return
        key = os.path.normcase(str(path))
        seen.pop(key, None)
        seen[key] = path

    for entry in session.get('chat_files') or []:
        if entry.get('origin') == 'created' and entry.get('root') and entry.get('path'):
            add(Path(entry['root'], entry['path']))
    for name in session.get('workspace_files') or []:
        add(Path(name))
    for target in islice(_edit_targets(session), MAX_TOUCHED * 2):
        path = _unclip(target)
        if path is not None and not path.anchor:
            path = Path(session.get('workspace_dir') or chosen_vault_dir(accounts.effective_account())) / path
        add(path)
    downloads = list(islice(_download_names(session), MAX_TOUCHED))
    if downloads:
        folder = generated_roots(False)[0]
        for name in downloads:
            add(folder / name)
    return list(seen.values())[-MAX_TOUCHED:]


def _home_like(folder):
    """A folder too wide to be a workspace: a drive or filesystem root, the home folder or anything holding it."""
    home = Path.home()
    return len(folder.parts) < 3 or _under(home, folder)


def generated_roots(machine):
    """The folders a model is told to build downloadable files in: this account's generated files, and (on the machine
    owner's account) the shared one older chats were told about before accounts had their own (core/image_gen.py)."""
    from core import image_gen
    folders = [Path(os.path.abspath(image_gen.generated_files_dir()))]
    legacy = Path(os.path.abspath(os.path.join(DATA_DIR, 'generated_files')))
    return folders + [legacy] if machine and not _same(legacy, folders[0]) else folders


def _private_generated_root(folder, account):
    own = accounts.account_dir(account, create=False)
    return not _same(folder, own) and _under(folder, own) and _same(folder, generated_roots(False)[0])


def _root_of(file, pinned, vault, machine=True):
    """The folder a touched file is shown in: the chat's own folder, the vault, a generated files folder, the git repo
    it is in, or its own folder. Never anything else in the app's data folder."""
    if pinned and _under(file, pinned):
        return pinned
    if _under(file, vault):
        return vault
    for folder in generated_roots(machine):
        if _under(file, folder):
            return folder
    if _under(file, DATA_DIR):
        return None
    for parent in islice(file.parents, 24):
        if _home_like(parent):
            break
        if (parent / '.git').exists():
            return parent
    return None if _home_like(file.parent) else file.parent


def roots_of(session):
    """This chat's roots as (id, path), the one its newest touched file is in first. The pinned folder is always one;
    the vault is one when the chat has no folder and no other root (the old default) or when it worked there."""
    account = accounts.effective_account()
    machine = accounts.has_machine_access(account)
    pinned = session.get('workspace_dir') if machine else None
    pinned = Path(os.path.abspath(pinned)) if pinned else None
    vault = Path(os.path.abspath(chosen_vault_dir(account)))
    found = OrderedDict()
    for file in reversed(touched_files(session)):
        folder = _root_of(file, pinned, vault, machine)
        if folder is None or (not machine and folder != vault and not _private_generated_root(folder, account)):
            continue
        rid = ('folder' if pinned and _same(folder, pinned) else 'vault' if _same(folder, vault)
               else 'p' + hashlib.sha1(os.path.normcase(str(folder)).encode()).hexdigest()[:12])
        found.setdefault(rid, folder)
        if len(found) == MAX_ROOTS:
            break
    if pinned or session.get('forge'):
        found.setdefault('folder', pinned)
    elif not found:
        found['vault'] = vault
    # Folders the person opened in the Workspace card (2.4.0, workspace_repo_actions): the card's view only, never the
    # chat's own folder. Only the owner can add one (open_folder), and only with machine access, so only then are they roots.
    if machine and host_features.enabled('workspace_repo_actions'):
        for folder in (session.get('workspace_opened') or [])[:OPENED]:
            path = Path(os.path.abspath(str(folder)))
            if not any(_same(path, known) for known in found.values()):
                found['o' + hashlib.sha1(os.path.normcase(str(path)).encode()).hexdigest()[:12]] = path
    return list(found.items())


def open_folder(session, raw):
    """Open a folder in this chat's Workspace card: vetted as a chat's own folder is (core/workspace.vet_workspace),
    then first in the card's list. The chat's tools keep their folder. Returns the folder's root id."""
    accounts.require_machine_access('Workspace')
    folder = workspace_guard.vet_workspace(str(raw or ''))
    if not folder:
        raise ValueError('Choose a folder that exists and is not a system or private one.')
    confined_files.private_guard(accounts.effective_account())(Path(folder))
    kept = [f for f in (session.get('workspace_opened') or []) if not _same(Path(os.path.abspath(str(f))), Path(folder))]
    session['workspace_opened'] = session_manager.set_workspace_opened(session['id'], [folder, *kept])
    rid = next((rid for rid, path in roots_of(session) if _same(path, Path(folder))), None)
    if rid is None:
        raise ValueError('This folder could not be opened here.')
    return dict(root=rid, path=folder)


def close_folder(session, rid):
    """Take a folder the person opened off the card's list (the chat's own roots cannot be closed)."""
    path = dict(roots_of(session)).get(rid)
    opened = session.get('workspace_opened') or []
    if path is None or not str(rid).startswith('o'):
        raise KeyError('root not found')
    kept = [f for f in opened if not _same(Path(os.path.abspath(str(f))), path)]
    session['workspace_opened'] = session_manager.set_workspace_opened(session['id'], kept)
    return dict(closed=rid)


@contextmanager
def _root(session, requested=None):
    """One root of this chat, opened. None is its own folder (or the vault): the root checkpoints are attributed to.
    Any other id must be one roots_of() derives from this chat's own record, so a tampered id finds nothing."""
    account = accounts.effective_account()
    privacy = confined_files.private_guard(account)
    pinned = session.get('workspace_dir')
    kind = 'folder' if pinned or session.get('forge') else 'vault'
    derived = None
    if requested and requested != kind:
        derived = dict(roots_of(session)).get(requested)
        if derived is None:
            raise KeyError('root not found')
    if derived is not None:
        if requested != 'vault' and not _private_generated_root(derived, account):
            accounts.require_machine_access('Workspace')
        kind, path = ('vault' if requested == 'vault' else 'folder'), derived
    elif kind == 'folder':
        accounts.require_machine_access('Workspace')
        if not pinned:
            raise ValueError('Forge workspace is unavailable.')
        path = Path(os.path.abspath(pinned))
    else:
        path = Path(os.path.abspath(chosen_vault_dir(account)))
    rid = requested or kind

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
            if session.get('forge') and derived is None:
                from services.forge_sessions import forge_sessions
                verified = forge_sessions.workspace(session['id'])
                with confined_files.anchor(verified) as forge_root:
                    if forge_root.identity != opened.identity:
                        raise ValueError('Forge workspace changed.')
        generated = derived is not None and any(_same(path, folder) for folder in generated_roots(True))
        yield SimpleNamespace(id=rid, kind=kind, label='Vault' if kind == 'vault' else 'Generated files' if generated
                              else path.name or str(path),
                              path=path, opened=opened, policy=policy,
                              identity=opened.identity if opened else None)


class OtherFolder(ValueError):
    """The card asked for something in a folder this chat no longer shows under that root id. The routes answer 409."""


def same_folder(root, folder, *, required=False):
    """Refuse a step the card asked for while it showed another folder. A root's id ("folder", "vault") stays when the
    chat gets another folder, so the card names the real path it last read. It is only compared with the root that was
    opened, never used to choose one. None (an older page) passes, except where the step cannot be undone (`required`)."""
    if folder is None:
        if required:
            raise OtherFolder('This page did not say which folder it shows, so nothing was done. Reload Kairos and try again.')
    elif os.path.normcase(folder) != os.path.normcase(str(root.path)):
        raise OtherFolder('This chat shows another folder now. Nothing was done.')


def _public(root):
    return dict(id=root.id, kind=root.kind, label=root.label, path=str(root.path))


def preview_folder(session):
    """Open only the chat's explicitly pinned folder, with workspace path checks."""
    if session.get('forge'):
        raise ValueError('Use Forge to preview this session.')
    if not session.get('workspace_dir'):
        raise ValueError('Pin a folder to preview a site.')
    return _root(session, 'folder')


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
             before_files=r.get('before_files', {}) if running else {},
             # What this turn's snapshot could not see (too large, too many): a file there is the chat's word alone.
             skipped=frozenset(islice(set(r.get('before_skipped') or ()) | set(r.get('after_skipped') or ()), MAX_SKIPPED)))
        for r in event['roots'][:8]
    ]
    outside = event.get('workspace_outside', [])[:MAX_OUTSIDE]
    changed = outside or any(r['changes'] or r['created_unprotected'] for r in roots)
    return dict(id=event['id'], source=event['source'], created=event['created'], finished=event.get('finished'),
                status='running' if running else 'changed' if changed else 'unchanged', roots=roots, outside=outside,
                primary=event.get('workspace_identity'))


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
            raw = confined_files.read_capped(stream, MAX_EVENT_BYTES)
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


def _events(session_id, statuses=('changed', 'running')):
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
            if meta and meta['source'] == source and meta['status'] in statuses:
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


def changes(session, root_id=None, only=None):
    """This chat's changes in a root. `only`: one turn's id, or "running": the whole answer's room goes to that turn, and
    the chat's own list of files is left out."""
    sid = session['id']
    with _root(session, root_id) as root:
        events, truncated = _events(sid)
        live, live_outside, checkpoint = _live(sid, root)
        running, base = _running(events, root, checkpoint)
        budget = DiffBudget()
        turns, files, outside = [], [], dict.fromkeys(live_outside)
        remaining, count, inspected = MAX_RESPONSE_BYTES, MAX_CHANGES, 0

        waiting = 0     # files of the one turn asked for that still need a row

        def append_row(target, row):
            nonlocal remaining, count, truncated
            ids = REVISION_BYTES if only else 0
            size = _size(row) + 1 + ids
            if only and row.get('patch') and size > remaining - ROW_BYTES * waiting:
                row = dict(row, patch='', hunks=[], patch_truncated=True)      # the file still counts, without its lines
                size = _size(row) + 1 + ids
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
        whole = _summary(sid, root, events) if not only else {}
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
        # Files this chat wrote here that no checkpoint holds (a folder outside the ones a turn snapshots): named, no lines.
        for name, status in ({} if only else _touched_in(session, root)).items():
            if name not in whole and len(files) < MAX_CHANGES:
                row = dict(path=name, status=status, added=None, removed=None, binary=False, too_large=False,
                           turns=0, last_changed=None, live=False)
                remaining -= _size(row) + 1
                files.append(row)
        # Every turn the answer covers, also one whose files no longer fit in it: a saved reply finds its own by its time.
        index = [dict(id=running['id'] if running else None, created=running['created'] if running else None, finished=None,
                      running=True)] if live else []
        index += [dict(id=event['id'], created=event['created'], finished=event['finished'], running=False)
                  for event, info in _history(events, root) if next(_changes_for(info), None)]
        if live and only in (None, 'running', running['id'] if running else None):
            rows = []
            for at, (name, observed) in enumerate(live.items(), 1):
                waiting = len(live) - at
                if _visible(root, name) and not append_row(rows, _live_diff(root, name, base, budget, observed)):
                    break
            if rows:
                turns.append(dict(id=running['id'] if running else None, created=running['created'] if running else None,
                                  finished=None, running=True, files=rows))
        for event, info in _history(events, root):
            if only and event['id'] != only:
                continue
            rows = []
            listed = list(_changes_for(info))
            for at, change in enumerate(listed, 1):
                waiting = len(listed) - at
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
        return dict(root=_public(root), turns=turns, index=index, files=files,
                    outside=outside_rows,
                    totals=dict(files=len(files), added=sum(r['added'] or 0 for r in files),
                                removed=sum(r['removed'] or 0 for r in files)),
                    running=_processing(sid),
                    truncated=truncated or len(events) > MAX_TURNS)


def _processing(sid):
    from services import chat_live
    return chat_live.is_processing(sid)


def _unseen(session, root):
    """None when no turn of this chat attributed changes in this root (only a turn's own folder is attributed,
    attribute()); else the names its snapshots could not see. Where a snapshot did look, the checkpoint decides what
    changed; elsewhere the chat's own record of its writes does."""
    events, _ = _events(session['id'], ('changed', 'running', 'unchanged'))
    infos = [info for info in (_root_event(event, root) for event in events if event.get('primary') == root.identity) if info]
    return frozenset().union(*(info['skipped'] for info in infos)) if infos else None


def _touched_in(session, root):
    """The files this chat touched (touched_files) that are in this root, as {relative path: 'added' or 'modified'}:
    those no checkpoint could see. A file no longer there is left out."""
    out = {}
    if not root.opened:
        return out
    unseen = _unseen(session, root)
    made = {os.path.normcase(str(Path(entry['root'], entry['path']))) for entry in session.get('chat_files') or []
            if entry.get('origin') == 'created' and entry.get('root') and entry.get('path')}
    top = len(root.path.parts)
    for file in touched_files(session):
        if not _under(file, root.path) or len(file.parts) <= top:
            continue
        try:
            name = '/'.join(file.parts[top:])
            confined_files.components(name)
            with root.opened.open(name, allow_missing=True, policy=root.policy) as (path, handle, is_dir):
                if handle is None or is_dir or (unseen is not None and _relative(root, path) not in unseen):
                    continue
                out[_relative(root, path)] = 'added' if os.path.normcase(str(file)) in made else 'modified'
        except (OSError, ValueError):
            continue
    return out


def _marks(session, root):
    events, _ = _events(session['id'])
    rows = _summary(session['id'], root, events)
    marks = _touched_in(session, root)
    marks.update({name: ('modified' if row['live'] or (row['before'] and row['after'])
                         else 'deleted' if row['before'] else 'added') for name, row in rows.items()})
    return marks


def reason(session):
    """Why this chat has a workspace to show, or that it has none: a pinned folder, files it made or changed (in its
    own folder or anywhere else), or a file being written now. Read from the chat's own record (no folder is listed, no
    checkpoint is read), so the family and rail routes can carry it for every chat that opens. A plain question-and-answer
    chat has no reason."""
    why = []
    if session.get('workspace_dir'):
        why.append('folder')
    made = sum(1 for entry in session.get('chat_files') or [] if entry.get('origin') == 'created')
    with _lock:
        note = _touched.get((accounts.effective_account(), session['id']), {})
        live = bool(note.get('paths') or note.get('outside'))
    if (made or session.get('workspace_touched') or session.get('workspace_files') or live
            or next(_edit_targets(session), None) or next(_download_names(session), None)):
        why.append('files')
    return dict(show=bool(why), why=why, made=made)


def root_state(session):
    """Whether this chat's pinned folder is still there (2.4.0 Workspace §2, host feature workspace_reconnect): `ok`,
    `missing` (it was deleted, renamed or its drive is gone; then `name` is its last folder name, never its path, and
    `can_reconnect` is true) or `none` (no pinned folder). Nothing is read inside the folder."""
    pinned = session.get('workspace_dir')
    if not pinned:
        return dict(state='none', name=None, can_reconnect=False)
    accounts.require_machine_access('Workspace')
    if os.path.isdir(pinned):
        return dict(state='ok', name=Path(pinned).name or None, can_reconnect=False)
    return dict(state='missing', name=Path(pinned).name or None, can_reconnect=True)


def reconnect(session, raw=None):
    """Point a chat whose folder is gone at a folder again: the one the person names, vetted as a chat's own folder is
    (a folder that comes back to its old place needs nothing: the pin never changed, root_state is `ok` again). The same pin the Workspace picker makes (session_manager.set_workspace), so the
    chat's running app record is forgotten with the old folder. Returns the new root_state. ValueError says why not."""
    from core.session_manager import session_manager
    state = root_state(session)
    if state['state'] != 'missing':
        raise ValueError('This chat\'s folder is still there.')
    target = str(raw).strip() if raw else session['workspace_dir']
    vetted = workspace_guard.vet_workspace(target)
    if not vetted:
        raise ValueError('That folder cannot be used.' if raw else 'The folder is still missing. Choose another one.')
    session_manager.set_workspace(session['id'], vetted)
    return root_state(session_manager.get_session(session['id']))


def describe(session):
    """Every root of this chat (roots_of), the one it worked in last first: its name, where its tree starts, its branch
    and how many files this chat changed there."""
    out, total, failed = [], 0, None
    for rid, _ in roots_of(session):
        try:
            with _root(session, rid) as root:
                changed = _marks(session, root)
                parent = []
                if root.kind == 'vault' and changed:
                    for parts in zip(*(name.split('/')[:-1] for name in changed)):
                        if any(part != parts[0] for part in parts):
                            break
                        parent.append(parts[0])
                # The checked-out branch of a folder, for the workspace header (the vault is not shown as a repo).
                branch = None
                if root.kind != 'vault':
                    from services import chat_rail
                    branch = chat_rail._branch(str(root.path))
                out.append(dict(_public(root), start='/'.join(parent), branch=branch, changed=len(changed)))
                total += len(changed)
        except (KeyError, OSError, ValueError) as error:
            failed = failed or error
    if not out:
        raise failed or KeyError('root not found')
    return dict(roots=out, changed=total, can_pin=not session.get('workspace_dir') and not session.get('forge'))


def locate(session, wanted):
    """A file as a reply's card or work strip names it (whole, relative, or clipped `head … tail`) to {root, path}.
    Only a file inside one of this chat's roots is found; a clipped name matches only files this chat touched."""
    text = str(wanted or '').strip()
    if not text or len(text) > 1024 or '\0' in text:
        raise ValueError('Name a file.')
    files = touched_files(session)
    target = None
    if CLIP in text:
        head, _, tail = text.partition(CLIP)
        hits = [file for file in files if os.path.normcase(str(file)).startswith(os.path.normcase(head))]
        best = [file for file in hits if str(file).endswith(tail)] or hits
        target = best[-1] if best else None
    elif os.path.isabs(text):
        target = Path(os.path.abspath(text))
    else:
        relative = re.sub(r'^(\./)+', '', text.replace('\\', '/'))
        tail = os.path.normcase(os.sep + relative.replace('/', os.sep))
        hits = [file for file in files if os.path.normcase(str(file)).endswith(tail)]
        if hits:
            target = hits[-1]
        else:
            with _root(session) as root:
                confined_files.components(relative)
                if _visible(root, relative, must_match=False):
                    return dict(root=root.id, path=relative)
    if target is not None:
        for rid, folder in roots_of(session):
            top = len(Path(os.path.abspath(folder)).parts)
            if not _under(target, folder) or len(target.parts) <= top:
                continue
            name = '/'.join(target.parts[top:])
            confined_files.components(name)
            with _root(session, rid) as root:
                if not root.opened:
                    continue
                try:
                    with root.opened.open(name, allow_missing=True, policy=root.policy) as (path, handle, is_dir):
                        if handle is not None and not is_dir:
                            return dict(root=root.id, path=_relative(root, path))
                except (OSError, ValueError):
                    continue
    raise FileNotFoundError('This file is not in this chat’s workspace.')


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
    """One text file. `folder` is the root's real path: an id like "folder" stays when the chat gets another one, so
    a save names the folder its text was read from (workspace_repo.save_file)."""
    with _root(session, root_id) as root:
        confined_files.components(name)
        if not root.opened:
            raise FileNotFoundError('File not found.')
        with root.opened.file(name, policy=root.policy) as (path, stream, info):
            body = stream.read(TEXT_CAP + 1) if info.st_size <= TEXT_CAP else None
        out = dict(root=root.id, folder=str(root.path), path=name, name=path.name, size=info.st_size, mtime=str(info.st_mtime_ns),
                   language=LANGUAGES.get(path.suffix.lower(), 'text'), content='', binary=False, too_large=False)
        if body is None or len(body) > TEXT_CAP:
            return dict(out, too_large=True)
        text = _decode(body)
        if text is None:
            return dict(out, binary=True)
        out.update(content=text, lines=len(text.splitlines()), base=file_checkpoints.blob_oid(body))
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


RANGE_LINES = 2000                    # lines in one read of a large file (2.4.0, Chat §2: bounded ranges)
RANGE_BYTES = 512 * 1024              # and at most this much text
RANGE_SCAN_BYTES = 64 * 1024 * 1024   # how far into a file a range may start


def _range_text(body):
    """Text for a byte range that may end inside a character: up to three bytes are given back. None for binary."""
    for cut in range(4):
        text = _decode(body[:len(body) - cut] if cut else body)
        if text is not None:
            return text
        if b'\0' in body:
            return None
    return None


def read_range(session, root_id, name, start):
    """Lines `start` onward of a file too large to read whole (2.4.0, Chat §2, host feature workspace_line_ranges): at
    most RANGE_LINES lines and RANGE_BYTES of text, read in order and never past RANGE_SCAN_BYTES. `range` says which
    lines came (`end` is the last one, `more` whether the file goes on, `total` the file's lines when the end is within
    RANGE_SCAN_BYTES), and `cut`
    when one line was longer than a whole range and only its start is shown. Read only: a range is never saved back."""
    if start < 1:
        raise ValueError('Lines start at 1.')
    with _root(session, root_id) as root:
        confined_files.components(name)
        if not root.opened:
            raise FileNotFoundError('File not found.')
        with root.opened.file(name, policy=root.policy) as (path, stream, info):
            line, kept, scanned, more, cut, binary = 1, bytearray(), 0, False, False, False
            # Every newline read, and the last byte: the file's line count, so the foot line can say "of N".
            newlines, last, counted = 0, b'', True
            while True:
                chunk = stream.read(64 * 1024)
                if not chunk:
                    break
                if not scanned and b'\0' in chunk[:8000]:   # binary, as git decides it: a NUL near the start
                    binary = True
                    break
                scanned += len(chunk)
                newlines += chunk.count(b'\n')
                last = chunk[-1:]
                at, full = 0, False
                while at < len(chunk):
                    newline = chunk.find(b'\n', at)
                    end = len(chunk) if newline < 0 else newline + 1
                    if line >= start:
                        kept += chunk[at:end]
                    at = end
                    if newline >= 0:
                        line += 1
                        if line - start >= RANGE_LINES:
                            full = True
                            break
                    if len(kept) > RANGE_BYTES:
                        full = True
                        break
                if full:
                    more = at < len(chunk)
                    # Only counted from here on, within the same scan limit; past it the total stays unknown.
                    while True:
                        tail = stream.read(64 * 1024)
                        if not tail:
                            break
                        more = True
                        if scanned >= RANGE_SCAN_BYTES:
                            counted = False
                            break
                        scanned += len(tail)
                        newlines += tail.count(b'\n')
                        last = tail[-1:]
                    break
                if line < start and scanned >= RANGE_SCAN_BYTES:
                    raise ValueError('These lines are too far into the file to read here.')
        if binary:
            return dict(root=root.id, path=name, name=path.name, size=info.st_size, mtime=str(info.st_mtime_ns),
                        language=LANGUAGES.get(path.suffix.lower(), 'text'), content='', binary=True, too_large=True)
        if line < start or (line == start and not kept):
            raise ValueError('The file has fewer lines than that.')
        if len(kept) > RANGE_BYTES:
            whole = kept.rfind(b'\n', 0, RANGE_BYTES)
            if whole >= 0:
                kept = kept[:whole + 1]
            else:
                kept, cut = kept[:RANGE_BYTES], True
            more = True
        text = _range_text(bytes(kept))
        out = dict(root=root.id, path=name, name=path.name, size=info.st_size, mtime=str(info.st_mtime_ns),
                   language=LANGUAGES.get(path.suffix.lower(), 'text'), content='', binary=False, too_large=True)
        if text is None:
            return dict(out, binary=True)
        if text.endswith('\n'):
            text = text[:-2] if text.endswith('\r\n') else text[:-1]
        count = text.count('\n') + 1
        end_line = start + count - 1
        total = (newlines + (1 if last and last != b'\n' else 0)) if counted else None
        return dict(out, content=text, range=dict(start=start, end=end_line, more=more,
                                                  total=end_line if not more else total), cut=cut)


def preview_image(session, root_id, name):
    """Read a website asset from the same confined roots as its HTML source."""
    with _root(session, root_id) as root:
        confined_files.components(name)
        if not root.opened:
            raise FileNotFoundError('Image not found.')
        with root.opened.file(name, policy=root.policy) as (path, stream, info):
            media_type = PREVIEW_IMAGE_TYPES.get(path.suffix.lower())
            if not media_type:
                raise ValueError('Choose a supported preview image.')
            body = confined_files.read_capped(stream, MAX_PREVIEW_IMAGE_BYTES) if info.st_size <= MAX_PREVIEW_IMAGE_BYTES else None
            if body is None or len(body) > MAX_PREVIEW_IMAGE_BYTES:
                raise ValueError('The preview image is too large.')
            return body, media_type


def turn_changes(session, root_id, turn_id):
    """One turn's files (2.4.0, Chat §2, host feature workspace_turn_changes): the turn as changes() shows it, each
    file with the blob ids it went from and to, so a viewer scoped to this turn can tell a later edit apart. turn_id is
    the turn's checkpoint id (the `checkpoint` of its workspace_changed packet, or a turn id from changes())."""
    whole = changes(session, root_id, turn_id)
    # "running" names the turn in progress, which has no id until its first checkpoint.
    turn = next((t for t in whole['turns'] if (t['running'] if turn_id == 'running' else t['id'] == turn_id)), None)
    if turn is None:
        return dict(root=whole['root'], found=False, turn=None, running=whole['running'])
    revisions = {}
    with _root(session, root_id) as root:
        if turn['running']:
            live, _, _ = _live(session['id'], root)
            revisions = {name: dict(after=seen) for name, seen in live.items()}
        else:
            events, _ = _events(session['id'])
            for event, info in _history(events, root):
                if event['id'] == turn_id:
                    revisions = {c['path']: dict(before=c['before'], after=c['after']) for c in _changes_for(info)}
                    break
        files = [{**row, **revisions.get(row['path'], {})} for row in turn['files']]
        # What did not fit in the answer is still counted, in its area: the card never says fewer files than changed.
        listed = {row['path'] for row in files}
        rest = [dict(path=name) for name in revisions if name not in listed and _visible(root, name)]
    # The turn's areas (at most six, as changes_since groups them): each file row gets its area's name. Additive.
    return dict(root=whole['root'], found=True, running=whole['running'],
                turn=dict(turn, files=files), areas=_areas(files + rest), truncated=bool(rest),
                totals=dict(files=len(files) + len(rest), added=sum(r.get('added') or 0 for r in files),
                            removed=sum(r.get('removed') or 0 for r in files)))


MAX_AREAS = 6
NO_TURNS = 'none'   # the cursor of a chat with no finished turn that changed a file here


def _areas(files):
    """At most MAX_AREAS areas for a list of changed files: the folders at the top of the root with the most changed
    files, then "other" for the rest. A file at the top of the root is in ".". Each file row gets its area's name."""
    groups = {}
    for row in files:
        head, _, rest = row['path'].partition('/')
        groups.setdefault(head if rest else '.', []).append(row)
    ranked = sorted(groups, key=lambda name: (-len(groups[name]), name))
    kept = ranked if len(ranked) <= MAX_AREAS else ranked[:MAX_AREAS - 1]
    areas = []
    for name in kept + (['other'] if len(kept) < len(ranked) else []):
        rows = groups[name] if name in kept else [row for other in ranked[len(kept):] for row in groups[other]]
        for row in rows:
            row['area'] = name
        areas.append(dict(area=name, files=len(rows), added=sum(r.get('added') or 0 for r in rows),
                          removed=sum(r.get('removed') or 0 for r in rows), live=any(r.get('live') for r in rows)))
    return areas


def changes_since(session, root_id, cursor):
    """What changed in this root since `cursor` (2.4.0, Token §3, host feature workspace_changes_cursor): the files of
    the turns that finished after it and of the turn now running, each once with its newest numbers and no patch, in at
    most six areas, and the cursor to ask with next time. A cursor is the id of the newest finished turn the asker has
    seen ("none" before any). One this chat's history no longer holds (trimmed, another root) answers reset=True with
    everything, so the asker drops what it had; nothing is guessed. An unchanged chat answers without reading a diff."""
    cursor = (cursor or '').strip() or NO_TURNS
    sid = session['id']
    with _root(session, root_id) as root:
        events, _ = _events(sid)
        newest = next((event['id'] for event, _ in _history(events, root)), NO_TURNS)
        live, _, _ = _live(sid, root)
        if newest == cursor and not live:
            return dict(root=_public(root), cursor=newest, since=cursor, reset=False, running=_processing(sid),
                        files=[], areas=[], totals=dict(files=0, added=0, removed=0), truncated=False)
    whole = changes(session, root_id)
    finished = [turn for turn in whole['turns'] if not turn['running']]
    newest = finished[0]['id'] if finished else NO_TURNS
    known = cursor == NO_TURNS or any(turn['id'] == cursor for turn in finished)
    files = {}
    for turn in whole['turns']:   # the running turn first, then newest to oldest
        if known and not turn['running'] and turn['id'] == cursor:
            break
        for row in turn['files']:
            files.setdefault(row['path'], dict(
                {key: row.get(key) for key in ('path', 'status', 'added', 'removed', 'binary', 'too_large')},
                turn=turn['id'], live=bool(turn['running']),
                **{flag: True for flag in ('via_shell', 'uncertain') if row.get(flag)}))
    rows = sorted(files.values(), key=lambda row: (not row['live'], row['path']))
    return dict(root=whole['root'], cursor=newest, since=cursor, reset=not known, running=whole['running'],
                files=rows, areas=_areas(rows),
                totals=dict(files=len(rows), added=sum(r['added'] or 0 for r in rows),
                            removed=sum(r['removed'] or 0 for r in rows)),
                truncated=whole['truncated'])


def note_write(session_id, turn_id, targets, *, checkpoint_id=None, checkpoint=None):
    """Record explicit successful file-tool targets. Packets carry only relative paths and basenames."""
    try:
        session = session_manager.get_session(session_id)
        if not session:
            return None
        with _root(session) as root:
            if not root.opened:
                return None
            inside, outside, whole = {}, {}, []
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
                            whole.append(os.path.abspath(candidate))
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
                whole.extend(str(root.path.joinpath(*name.split('/'))) for name in inside)
                if not note or note['turn'] != turn_id:
                    note = _touched[key] = dict(turn=turn_id, checkpoint=checkpoint_id, paths={}, outside={})
                paths = note['paths'].setdefault(root.identity, {})
                for name, seen in inside.items():
                    if name in paths or len(paths) < MAX_CHANGES:
                        paths[name] = seen
                for name in outside:
                    if len(note['outside']) < MAX_OUTSIDE:
                        note['outside'][name] = None
            # Kept on the chat: the workspace's roots follow the files it wrote, wherever they are (roots_of).
            session_manager.add_workspace_files(session_id, whole)
            packet = dict(type='workspace_changed', sessionId=session_id, turnId=turn_id,
                          paths=[dict(root=root.id, path=name) for name in inside], outside=list(outside))
            from core import host_features
            if host_features.enabled('workspace_turn_changes'):
                # Additive (2.4.0, Chat §2): the turn's checkpoint (turn_changes) and each file's blob id as written.
                packet['checkpoint'] = checkpoint_id
                for row in packet['paths']:
                    row['revision'] = inside[row['path']]
            return packet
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
