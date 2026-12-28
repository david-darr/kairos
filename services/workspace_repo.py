"""Person-only actions on the git repository a chat's workspace root sits in (2.4.0, host feature
workspace_repo_actions): list every uncommitted change in the root, show one file's changes, save and create files,
commit, discard one file or everything.

The repository is the one containing the chosen root. Every listing and action is limited to that root folder:
git runs with the root as its working directory and the pathspec `.`, so nothing outside the root is listed or
touched. Paths from a request pass through confined_files.components and the workspace's own path policy, and reach
git only after `--` (forge_git._run adds --literal-pathspecs). No option comes from input. A file is saved or created
through the confined handles of confined_files, so a link cannot lead out of the root and .git is never written."""
import os
import re
import stat

from core import file_checkpoints
from services import chat_workspace, confined_files, forge_git
from services.confined_files import TEXT_CAP

MAX_FILES = 500
MAX_DIFF_LINES = 2000
MAX_LINE = 2000
DIFF_OUTPUT = 4 * 1024 * 1024
MAX_MESSAGE = 4000
MAX_LISTED_RESULT = 200


class Conflict(ValueError):
    """The file changed on disk since the editor loaded it, or it already exists (answered with 409)."""


def _git(path, *args, **options):
    return forge_git._run(path, list(args), **options)


def _name(path):
    """A path from a request as a root-relative name that cannot leave the root (components) and may be shown."""
    parts = confined_files.components(path)
    for part in parts:
        chat_workspace._allowed_name(part)
    return '/'.join(parts)


def _repo(root):
    """(top folder, has HEAD) of the repository the root is in, or None when it is in none."""
    if not root.opened:
        return None
    code, top = _git(root.path, 'rev-parse', '--show-toplevel', check=False)
    top = top.strip()
    if code or not top or '\n' in top:
        return None
    has_head = _git(root.path, 'rev-parse', '--verify', '-q', 'HEAD', check=False)[0] == 0
    return top, has_head


def _need_repo(root):
    found = _repo(root)
    if found is None:
        raise ValueError('This folder is not in a git repository.')
    return found


def _count_lines(root, name):
    """Lines of an untracked text file (its first TEXT_CAP bytes); 0 for a binary, a link or an unreadable one."""
    try:
        with root.opened.file(name, policy=root.policy) as (_, stream, _):
            body = confined_files.read_capped(stream, TEXT_CAP)[:TEXT_CAP]
    except (ValueError, OSError):
        return 0
    if b'\0' in body:
        return 0
    return body.count(b'\n') + (1 if body and not body.endswith(b'\n') else 0)


def _tokens(text):
    return text.split('\0')


def _listing(root, has_head, pressed=False):
    """Every uncommitted change within the root as an ordered {path: {status, added, removed}}, and whether it was cut.
    `pressed`: for a commit or a discard, so the project's own Git filters decide what is a change (forge_git._run)."""
    rows, untracked = {}, set()
    others = [t for t in _tokens(_git(root.path, 'ls-files', '--others', '--exclude-standard', '-z', '--', '.')[1]) if t]
    untracked.update(others)
    if has_head:
        common = ('--no-ext-diff', '--no-textconv', '--no-renames', '--relative', '-z')
        names = _tokens(_git(root.path, 'diff', '--name-status', *common, 'HEAD', '--', '.', pressed=pressed)[1])
        for status, path in zip(names[0::2], names[1::2]):
            if status:
                rows[path] = dict(status={'A': 'A', 'D': 'D'}.get(status[0], 'M'), added=0, removed=0)
        for record in _tokens(_git(root.path, 'diff', '--numstat', *common, 'HEAD', '--', '.', pressed=pressed)[1]):
            parts = record.split('\t', 2)
            if len(parts) == 3 and parts[2] in rows and parts[0].isdigit() and parts[1].isdigit():
                rows[parts[2]].update(added=int(parts[0]), removed=int(parts[1]))
    else:
        tracked = [t for t in _tokens(_git(root.path, 'ls-files', '--cached', '-z', '--', '.')[1]) if t]
        for path in tracked:
            rows[path] = dict(status='A', added=None, removed=0)
    for path in others:
        rows[path] = dict(status='A', added=None, removed=0)
    truncated = len(rows) > MAX_FILES
    result = {}
    for path in sorted(rows)[:MAX_FILES]:
        row = rows[path]
        if row['added'] is None:
            if not os.path.lexists(os.path.join(root.path, *path.split('/'))):
                continue  # in the index of a repository with no commits, but gone from disk
            row['added'] = _count_lines(root, path)
        result[path] = row
    return result, truncated, untracked


def status(session, root_id=None):
    with chat_workspace._root(session, root_id) as root:
        found = _repo(root)
        if found is None:
            return dict(repo=None, root=root.id, folder=str(root.path))
        top, has_head = found
        files, truncated, _ = _listing(root, has_head)
        branch = _git(root.path, 'symbolic-ref', '--short', '-q', 'HEAD', check=False)[1].strip()
        rows = [dict(path=path, **row) for path, row in files.items()]
        return dict(repo=dict(name=os.path.basename(top.rstrip('/\\')) or top, top=top, branch=branch or 'Detached HEAD'),
                    root=root.id, folder=str(root.path), files=rows, truncated=truncated,
                    totals=dict(files=len(rows), added=sum(r['added'] for r in rows),
                                removed=sum(r['removed'] for r in rows)))


def _parse_diff(text):
    lines, old, new, truncated, started = [], 0, 0, False, False
    for raw in text.split('\n'):
        match = re.match(r'@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@', raw)
        if match:
            old, new, started = int(match[1]), int(match[2]), True
            continue
        if not started or raw.startswith('\\') or not raw:
            continue
        kind, body = raw[0], raw[1:MAX_LINE + 1].rstrip('\r')
        if kind not in '+- ':
            continue
        if len(lines) >= MAX_DIFF_LINES:
            truncated = True
            break
        if kind == '+':
            lines.append(dict(kind='+', old=None, new=new, text=body))
            new += 1
        elif kind == '-':
            lines.append(dict(kind='-', old=old, new=None, text=body))
            old += 1
        else:
            lines.append(dict(kind=' ', old=old, new=new, text=body))
            old += 1
            new += 1
    return lines, truncated


def _added_lines(root, name):
    with root.opened.file(name, policy=root.policy) as (_, stream, info):
        body = confined_files.read_capped(stream, TEXT_CAP)
    if len(body) > TEXT_CAP:
        raise ValueError('File exceeds the text size limit.')
    if b'\0' in body:
        return [], False, True
    text = body.decode('utf-8', errors='replace')
    rows = text.split('\n')
    if rows and rows[-1] == '':
        rows.pop()
    lines = [dict(kind='+', old=None, new=n, text=row.rstrip('\r')[:MAX_LINE]) for n, row in enumerate(rows, 1)]
    return lines[:MAX_DIFF_LINES], len(lines) > MAX_DIFF_LINES, False


def diff(session, root_id, path):
    name = _name(path)
    with chat_workspace._root(session, root_id) as root:
        _, has_head = _need_repo(root)
        files, _, untracked = _listing(root, has_head)
        row = files.get(name)
        if row is None:
            return dict(path=name, folder=str(root.path), status=None, lines=[], truncated=False, binary=False)
        if name in untracked or not has_head:
            lines, truncated, binary = _added_lines(root, name)
        else:
            out = _git(root.path, 'diff', '--no-ext-diff', '--no-textconv', '--no-renames', '--relative', '-U3', 'HEAD',
                       '--', name, output_cap=DIFF_OUTPUT)[1]
            binary = bool(re.search(r'^Binary files .* differ$|^GIT binary patch', out, re.M)) and '\n@@ ' not in out
            lines, truncated = ([], False) if binary else _parse_diff(out)
        return dict(path=name, folder=str(root.path), status=row['status'], lines=lines, truncated=truncated, binary=binary)


def blob_id(body):
    return file_checkpoints.blob_oid(body)


def _decode(body):
    if b'\0' in body:
        raise ValueError('Binary files cannot be saved as text.')
    try:
        return body.decode('utf-8')
    except UnicodeDecodeError as error:
        raise ValueError('Binary or non-UTF-8 file cannot be saved as text.') from error


def _encode(text):
    if not isinstance(text, str) or '\0' in text:
        raise ValueError('Only text can be saved.')
    body = text.encode('utf-8')
    if len(body) > TEXT_CAP:
        raise ValueError('File exceeds the text size limit.')
    return body


def _put(stream, body):
    """Write over an open file. It is cut to its new length only after the new text is in it, so it is never empty."""
    stream.seek(0)
    stream.write(body)
    stream.truncate()
    stream.flush()
    os.fsync(stream.fileno())


def save_file(session, root_id, path, text, base, folder=None):
    """Save one file over the version `base` it was read at. `folder` here and below: chat_workspace.same_folder; for a
    save it is where the text was read from (read_file's `folder`)."""
    name = _name(path)
    body = _encode(text)
    with chat_workspace._root(session, root_id) as root:
        chat_workspace.same_folder(root, folder)
        if not root.opened:
            raise FileNotFoundError('File not found.')
        with root.opened.file(name, policy=root.policy, write=True) as (_, stream, info):
            if info.st_size > TEXT_CAP:
                raise ValueError('File exceeds the text size limit.')
            current = stream.read(TEXT_CAP + 1)
            _decode(current)
            if blob_id(current) != base:
                raise Conflict('This file changed on disk since you opened it. Reload it before saving.')
            try:
                _put(stream, body)
            except OSError:
                _put(stream, current)      # no room, say: the file keeps what it held
                raise
        return dict(path=name, size=len(body), base=blob_id(body))


def _make_dirs(root, parts):
    """Create the missing folders of `parts` one at a time, each below a parent just opened without following links."""
    for index in range(1, len(parts) + 1):
        prefix = '/'.join(parts[:index])
        with root.opened.open(prefix, True, allow_missing=True, policy=root.policy) as (path, handle, _):
            if handle is None:
                os.mkdir(path)


def create_file(session, root_id, path, text='', folder=None):
    name = _name(path)
    body = _encode(text or '')
    with chat_workspace._root(session, root_id) as root:
        chat_workspace.same_folder(root, folder)
        if not root.opened:
            raise FileNotFoundError('Folder not found.')
        parts = name.split('/')
        _make_dirs(root, parts[:-1])
        with root.opened.open(name, False, allow_missing=True, policy=root.policy) as (target, handle, _):
            if handle is not None:
                raise Conflict('A file with this name already exists.')
            flags = os.O_WRONLY | os.O_CREAT | os.O_EXCL | getattr(os, 'O_NOFOLLOW', 0) | getattr(os, 'O_BINARY', 0)
            try:
                descriptor = os.open(target, flags, 0o666)
            except FileExistsError as error:
                raise Conflict('A file with this name already exists.') from error
            with os.fdopen(descriptor, 'wb') as stream:
                stream.write(body)
        try:
            with root.opened.file(name, policy=root.policy) as (_, _, info):
                if not stat.S_ISREG(info.st_mode):
                    raise ValueError('Choose a regular file.')
        except (ValueError, OSError):
            try:
                os.unlink(os.path.join(root.path, *parts))
            except OSError:
                pass
            raise ValueError('The new file could not be created safely.')
        return dict(path=name, size=len(body), base=blob_id(body))


def _need_identity(path):
    """A commit carries the person's own git name and email; Kairos never signs one with a name of its own."""
    for key, env in (('user.name', 'GIT_AUTHOR_NAME'), ('user.email', 'GIT_AUTHOR_EMAIL')):
        if os.environ.get(env, '').strip():
            continue  # forge_git.git_env passes the person's own GIT_AUTHOR_* through
        code, value = _git(path, 'config', '--get', key, check=False)
        if code or not value.strip():
            raise ValueError('Git does not know your name and email yet. Set them (git config user.name and user.email), then commit.')


def commit(session, root_id, message, folder=None):
    if not isinstance(message, str) or not message.strip() or len(message) > MAX_MESSAGE or '\0' in message:
        raise ValueError('Enter a commit message, up to 4,000 characters.')
    with chat_workspace._root(session, root_id) as root:
        chat_workspace.same_folder(root, folder)
        _, has_head = _need_repo(root)
        files, _, _ = _listing(root, has_head, pressed=True)
        if not files:
            raise ValueError('There are no changes to commit.')
        _need_identity(root.path)
        _git(root.path, 'add', '-A', '--', '.')
        # Only the root's paths are committed, even when something outside it was already staged.
        _git(root.path, '-c', 'commit.gpgsign=false', 'commit', '-m', message.strip(), '--', '.',
             timeout=120, hooks=True)
        short = _git(root.path, 'rev-parse', '--short', 'HEAD')[1].strip()
        return dict(commit=short, files=len(files))


def discard(session, root_id, path, folder=None):
    name = _name(path)
    with chat_workspace._root(session, root_id) as root:
        chat_workspace.same_folder(root, folder, required=True)
        _, has_head = _need_repo(root)
        files, _, untracked = _listing(root, has_head, pressed=True)
        row = files.get(name)
        if row is None:
            raise ValueError('This file has no uncommitted changes.')
        if name in untracked:
            _git(root.path, 'clean', '-f', '--', name)
        elif row['status'] == 'A':
            _git(root.path, 'rm', '-f', '-q', '--', name)
        else:
            _git(root.path, 'restore', '--source=HEAD', '--staged', '--worktree', '--', name)
        return dict(path=name, status=row['status'])


def discard_all(session, root_id, folder=None):
    with chat_workspace._root(session, root_id) as root:
        chat_workspace.same_folder(root, folder, required=True)
        _, has_head = _need_repo(root)
        files, truncated, untracked = _listing(root, has_head, pressed=True)
        if has_head and truncated:
            _git(root.path, 'restore', '--source=HEAD', '--staged', '--worktree', '--', '.')
        elif has_head:
            # By name: restoring '.' also writes over files that only look changed, and with them what a filter hides.
            def put_back(listed, new):
                names = [path for path in listed if path not in new]
                if names:
                    _git(root.path, 'restore', '--source=HEAD', '--staged', '--worktree', '--pathspec-from-file=-', '--pathspec-file-nul',
                         input_data='\0'.join(names).encode('utf-8'))

            put_back(files, untracked)
            # What is only staged, or was only taken out of git: then the file on disk is compared once more.
            _git(root.path, 'restore', '--source=HEAD', '--staged', '--', '.')
            again, _, new = _listing(root, has_head, pressed=True)
            put_back(again, new)
        else:
            _git(root.path, 'rm', '-r', '-f', '-q', '--cached', '--ignore-unmatch', '--', '.')
        # Untracked, not ignored: never -x, so ignored files stay.
        _git(root.path, 'clean', '-f', '-d', '--', '.')
        rows = [dict(path=path, status=row['status']) for path, row in files.items()]
        return dict(discarded=len(rows), files=rows[:MAX_LISTED_RESULT], truncated=truncated or len(rows) > MAX_LISTED_RESULT)
