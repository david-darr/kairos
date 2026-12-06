"""Session-owned development servers. No shell and no inherited app credentials."""
import asyncio
import hashlib
import ipaddress
import json
import logging
import os
import re
import shlex
import shutil
import signal
import socket
import subprocess
import sys
import threading
import time
from collections import deque
from pathlib import Path
from urllib.parse import urlsplit

import psutil

from core import accounts, permissions, session_manager_store
from services import chat_workspace, confined_files
from services.forge_sessions import forge_sessions, confined

ENV_KEYS = frozenset({'PATH', 'SYSTEMROOT', 'WINDIR', 'HOME', 'USERPROFILE',
                      'HOMEDRIVE', 'HOMEPATH', 'TEMP', 'TMP', 'TMPDIR', 'LANG'})
URL_PATTERN = re.compile(r'http://(?:localhost|127\.0\.0\.1):(\d{1,5})(?=[/\s\x1b]|$)', re.I)
CHOICES = [{'id': 'once', 'label': 'Approve command', 'behavior': 'allow', 'scope': 'once'},
           {'id': 'reject', 'label': 'Cancel', 'behavior': 'deny', 'scope': 'once'}]
STATIC_SERVER = Path(__file__).with_name('preview_static.py').resolve()
STATIC_BUILD_DIRS = ('dist', 'build', 'public')
log = logging.getLogger(__name__)


def _chat_listeners(pid):
    """Inspect the launcher and its descendants, including package-manager children."""
    try:
        launcher = psutil.Process(pid)
        processes = [launcher, *launcher.children(recursive=True)]
        for process in processes:
            try:
                for connection in process.net_connections(kind='tcp'):
                    if connection.status == psutil.CONN_LISTEN and connection.laddr:
                        yield connection.laddr
            except psutil.NoSuchProcess:
                continue
    except psutil.NoSuchProcess:
        return
    except (psutil.Error, OSError) as error:
        raise ValueError("Could not verify the app's listening ports.") from error


def _chat_port_owned(pid, port):
    assigned = False
    for address, listening_port in _chat_listeners(pid):
        ip = ipaddress.ip_address(address)
        if isinstance(ip, ipaddress.IPv6Address) and ip.ipv4_mapped:
            ip = ip.ipv4_mapped
        if not ip.is_loopback:
            raise ValueError('The app is listening outside this computer. Bind it to 127.0.0.1 and try again.')
        assigned |= ip == ipaddress.IPv4Address('127.0.0.1') and listening_port == port
    return assigned


def child_env(port=None):
    result = {k: v for k, v in os.environ.items() if k.upper() in ENV_KEYS}
    result.update(LANG=os.environ.get('LANG', 'en_US.UTF-8'))
    if port is not None:
        result.update(PORT=str(port), BROWSER='none')
    return result


def command_args(command):
    if not isinstance(command, str) or not command.strip() or len(command) > 4000:
        raise ValueError('Enter an app command, up to 4,000 characters.')
    # Commands are portable argument lists. Quoted paths may contain backslashes.
    quote = None
    requires_shell = False
    for char in command:
        if quote:
            if char == quote:
                quote = None
        elif char in "\"'":
            quote = char
        elif char in '|&;<>`$':
            requires_shell = True
    if any(ord(c) < 32 for c in command) or requires_shell:
        raise ValueError('Shell syntax is not supported. Use a single executable and its arguments.')
    lexer = shlex.shlex(command, posix=True)
    lexer.whitespace_split = True
    lexer.commenters = ''
    lexer.escape = ''
    args = list(lexer)
    if not args or '=' in args[0] or Path(args[0]).stem.casefold() in {'cmd', 'powershell', 'pwsh', 'sh', 'bash', 'zsh', 'fish'}:
        raise ValueError('Commands requiring a shell cannot run in App Preview.')
    return args


def resolve_command(args, env, windows=None, cwd=None):
    """Resolve .cmd package shims to Node + their installed JS, never cmd.exe."""
    windows = os.name == 'nt' if windows is None else windows
    requested = args[0]
    if cwd and ('/' in requested or '\\' in requested) and not Path(requested).is_absolute():
        requested = str(Path(cwd) / requested)
    executable = shutil.which(requested, path=env.get('PATH', ''))
    if not executable:
        raise ValueError(f'Executable not found: {args[0]}')
    path = Path(executable).resolve()
    if windows and path.suffix.lower() in {'.cmd', '.bat', '.ps1'}:
        # Known package layouts only. Do not interpret a batch file's contents.
        entries = {'npm': 'npm/bin/npm-cli.js', 'npx': 'npm/bin/npx-cli.js',
                   'pnpm': 'pnpm/bin/pnpm.cjs', 'yarn': 'yarn/bin/yarn.js'}
        name = path.stem.lower()
        relative = entries.get(name)
        candidates = ([path.parent / 'node_modules' / relative,
                       path.parent / 'node_modules' / 'corepack' / 'dist' / (name + '.js')]
                      if relative else [])
        entry = next((p for p in candidates if p.is_file()), None)
        node = path.parent / 'node.exe'
        node = str(node) if node.is_file() else shutil.which('node.exe', path=env.get('PATH', ''))
        if not entry or not entry.is_file() or not node:
            raise ValueError('This command shim needs a shell. Use the executable or Node entry point directly.')
        return [str(Path(node).resolve()), str(entry.resolve()), *args[1:]]
    return [str(path), *args[1:]]


class WindowsJob:
    """Kill-on-close job owns descendants, even after the launcher exits."""
    def __init__(self):
        import ctypes
        from ctypes import wintypes as w
        class Basic(ctypes.Structure):
            _fields_ = [('ProcessTime', ctypes.c_int64), ('JobTime', ctypes.c_int64),
                        ('Flags', w.DWORD), ('Min', ctypes.c_size_t), ('Max', ctypes.c_size_t),
                        ('Limit', w.DWORD), ('Affinity', ctypes.c_size_t), ('Priority', w.DWORD), ('Scheduling', w.DWORD)]
        class IO(ctypes.Structure):
            _fields_ = [(name, ctypes.c_uint64) for name in ('ReadOps', 'WriteOps', 'OtherOps', 'ReadBytes', 'WriteBytes', 'OtherBytes')]
        class Extended(ctypes.Structure):
            _fields_ = [('Basic', Basic), ('IO', IO), ('ProcessMemory', ctypes.c_size_t),
                        ('JobMemory', ctypes.c_size_t), ('PeakProcess', ctypes.c_size_t), ('PeakJob', ctypes.c_size_t)]
        self.kernel = ctypes.WinDLL('kernel32', use_last_error=True)
        self.kernel.CreateJobObjectW.argtypes = [ctypes.c_void_p, w.LPCWSTR]
        self.kernel.CreateJobObjectW.restype = w.HANDLE
        self.kernel.SetInformationJobObject.argtypes = [w.HANDLE, ctypes.c_int, ctypes.c_void_p, w.DWORD]
        self.kernel.AssignProcessToJobObject.argtypes = [w.HANDLE, w.HANDLE]
        self.kernel.CloseHandle.argtypes = [w.HANDLE]
        self.handle = self.kernel.CreateJobObjectW(None, None)
        limits = Extended(); limits.Basic.Flags = 0x2000  # JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
        if not self.handle or not self.kernel.SetInformationJobObject(self.handle, 9, ctypes.byref(limits), ctypes.sizeof(limits)):
            self.close()
            raise ctypes.WinError(ctypes.get_last_error())

    def assign_and_resume(self, process):
        import ctypes
        from ctypes import wintypes as w
        if not self.kernel.AssignProcessToJobObject(self.handle, w.HANDLE(int(process._handle))):
            raise ctypes.WinError(ctypes.get_last_error())
        resume = ctypes.WinDLL('ntdll').NtResumeProcess
        resume.argtypes = [w.HANDLE]
        resume.restype = ctypes.c_long
        if resume(w.HANDLE(int(process._handle))) < 0:
            raise OSError('Could not resume the app process.')

    def assign_pid(self, pid):
        """Attach a PTY shell to the same kill-on-close ownership used by apps."""
        import ctypes
        from ctypes import wintypes as w
        self.kernel.OpenProcess.argtypes = [w.DWORD, w.BOOL, w.DWORD]
        self.kernel.OpenProcess.restype = w.HANDLE
        handle = self.kernel.OpenProcess(0x0101, False, pid)  # SET_QUOTA | TERMINATE
        try:
            if not handle or not self.kernel.AssignProcessToJobObject(self.handle, handle):
                raise ctypes.WinError(ctypes.get_last_error())
        finally:
            if handle:
                self.kernel.CloseHandle(handle)

    def terminate_and_wait(self, timeout=5.0):
        """Kill every process in the job and wait until none is left.

        Closing a kill-on-close job ends its processes asynchronously, so a
        descendant could still hold the worktree folder after the launcher
        exited (found 2026-10-09: a venv python.exe is a launcher whose real
        interpreter is a child). Returns True when the job emptied in time.
        """
        import ctypes
        import time
        from ctypes import wintypes as w
        if not getattr(self, 'handle', None):
            return True
        class Accounting(ctypes.Structure):
            _fields_ = [('TotalUserTime', ctypes.c_int64), ('TotalKernelTime', ctypes.c_int64),
                        ('ThisPeriodTotalUserTime', ctypes.c_int64), ('ThisPeriodTotalKernelTime', ctypes.c_int64),
                        ('TotalPageFaultCount', w.DWORD), ('TotalProcesses', w.DWORD),
                        ('ActiveProcesses', w.DWORD), ('TotalTerminatedProcesses', w.DWORD)]
        self.kernel.TerminateJobObject.argtypes = [w.HANDLE, w.UINT]
        self.kernel.QueryInformationJobObject.argtypes = [w.HANDLE, ctypes.c_int, ctypes.c_void_p, w.DWORD, ctypes.c_void_p]
        self.kernel.TerminateJobObject(self.handle, 1)
        info = Accounting()
        deadline = time.monotonic() + timeout
        while True:
            # 1 = JobObjectBasicAccountingInformation
            if not self.kernel.QueryInformationJobObject(self.handle, 1, ctypes.byref(info), ctypes.sizeof(info), None):
                return False
            if info.ActiveProcesses == 0:
                return True
            if time.monotonic() >= deadline:
                return False
            time.sleep(0.02)

    def close(self):
        if getattr(self, 'handle', None):
            self.kernel.CloseHandle(self.handle)
            self.handle = None


class ForgeApps:
    def __init__(self, sessions=None, backend_port=None, timeout=30):
        self.sessions = sessions or forge_sessions
        self.projects = self.sessions.projects
        self.backend_port = backend_port
        self.timeout = timeout
        self.lock = threading.RLock()
        self.records = {}
        self.epochs = {}
        self.start_locks = {}
        self.pending_ports = set()
        self.closed = False

    def forbidden_port(self):
        from core.middleware import local_api_base
        return self.backend_port or urlsplit(local_api_base()).port

    def suggest(self, session_id):
        root = self.sessions.workspace(session_id)
        project = self.projects.get(self.sessions.get(session_id)['forge']['project_id'])
        suggestions = self._suggestions(root)
        return dict(command=project.get('app_command', ''), suggestions=suggestions)

    def _suggestions(self, root, *, chat=False):
        suggestions = []
        def exists(name):
            return confined(root, name).is_file()
        runner = next((name for name, locks in [('bun', ('bun.lock', 'bun.lockb')), ('pnpm', ('pnpm-lock.yaml',)),
                      ('yarn', ('yarn.lock',)), ('npm', ('package-lock.json', 'npm-shrinkwrap.json'))]
                       if any(exists(lock) for lock in locks)), 'npm')
        package = {}
        if exists('package.json'):
            package = json.loads(self.sessions._text(root, 'package.json'))
            if not isinstance(package, dict) or not isinstance(package.get('scripts', {}), dict):
                raise ValueError('package.json must contain an object with a scripts object.')
            scripts = package.get('scripts') or {}
            for name in ('dev', 'start', 'preview'):
                if isinstance(scripts.get(name), str):
                    command = f'{runner} run {name}'
                    if re.search(r'\bvite\b', scripts[name]):
                        command += (' --' if runner == 'npm' else '') + ' --host 127.0.0.1 --port {port}'
                    elif re.search(r'\bnext\b', scripts[name]):
                        command += (' --' if runner == 'npm' else '') + ' --hostname 127.0.0.1 --port {port}'
                    suggestions.append(command)
            deps = {}
            for section in ('dependencies', 'devDependencies'):
                if isinstance(package.get(section), dict):
                    deps.update(package[section])
            if not suggestions:
                for name, flags in [('vite', '--host 127.0.0.1 --port {port}'), ('next', 'dev --hostname 127.0.0.1 --port {port}')]:
                    if name in deps:
                        # Execute the installed entry point, without npx downloading anything.
                        suggestions.append(f'node node_modules/{name}/' + ('bin/vite.js ' if name == 'vite' else 'dist/bin/next ') + flags)
        if exists('manage.py'):
            suggestions.append('python manage.py runserver 127.0.0.1:{port} --noreload')
        if exists('app.py') or exists('wsgi.py'):
            text = self.sessions._text(root, 'app.py' if exists('app.py') else 'wsgi.py')
            if re.search(r'\bflask\b', text, re.I):
                suggestions.append('python -m flask --app ' + ('app' if exists('app.py') else 'wsgi') + ' run --host 127.0.0.1 --port {port}')
        if exists('bin/rails'):
            suggestions.append('ruby bin/rails server -b 127.0.0.1 -p {port}')
        if chat:
            for module in ('app', 'main'):
                if exists(f'{module}.py') and re.search(r'(?m)^\s*app\s*=\s*(?:fastapi\.)?FastAPI\(', self.sessions._text(root, f'{module}.py')):
                    suggestions.append(f'python -m uvicorn {module}:app --host 127.0.0.1 --port {{port}}')
        return suggestions

    def _chat_session(self, session_id, user):
        from core.auth import auth_manager
        if not auth_manager.is_admin(user):
            raise ValueError('App Preview requires an admin.')
        session = chat_workspace.owned(session_id, user)
        if session.get('forge'):
            raise ValueError('Use Forge to preview this session.')
        return session

    def _chat_folder(self, session_id, user):
        return chat_workspace.preview_folder(self._chat_session(session_id, user))

    def chat_suggest(self, session_id, user, path=None):
        with self._chat_folder(session_id, user) as folder:
            suggestions = self._suggestions(folder.path, chat=True)
            static_path = None
            if not suggestions:
                candidates = [path] if path else ['index.html', 'index.htm']
                for name in candidates:
                    if Path(name).suffix.lower() in {'.html', '.htm'}:
                        with folder.opened.open(name, False, allow_missing=True, policy=folder.policy) as (_, handle, _):
                            if handle is not None:
                                static_path = name
                                break
                if not static_path and not path:
                    for directory in STATIC_BUILD_DIRS:
                        # Build output can be hidden in the file tree. These fixed paths still use the anchored, no-link read.
                        with folder.opened.open(f'{directory}/index.html', False, allow_missing=True) as (_, handle, _):
                            if handle is not None:
                                suggestions.append(f'"{sys.executable}" -I -S "{STATIC_SERVER}" {{port}} --directory {directory}')
                                break
            return dict(command=suggestions[0] if suggestions else '', suggestions=suggestions,
                        static_only=static_path is not None, static_path=static_path)

    def _auto_reload(self, root, parsed):
        """Recognize dev commands with built-in live reload."""
        executable = Path(parsed[0]).stem.lower()
        args = parsed[1:]
        if executable in {'npm', 'pnpm', 'yarn', 'bun'} and args[:1] == ['run'] and len(args) > 1:
            try:
                scripts = json.loads(confined_files.read_text(root, 'package.json')).get('scripts', {})
                args = shlex.split(scripts.get(args[1], ''))
                executable, args = (args[0], args[1:]) if args else ('', [])
            except (AttributeError, OSError, ValueError):
                return False
        elif executable == 'node' and args:
            entry = args[0].replace('\\', '/')
            executable = {'vite/bin/vite.js': 'vite', 'next/dist/bin/next': 'next'}.get(entry.split('node_modules/')[-1], '')
            args = args[1:]
        if executable == 'vite':
            return not {'build', 'preview', 'optimize'}.intersection(args)
        return executable == 'next' and args[:1] == ['dev']

    def set_command(self, project_id, command):
        command_args(command)
        return self.projects.set_app_command(project_id, command.strip())

    def _free_port(self):
        for _ in range(20):
            with socket.socket() as sock:
                sock.bind(('127.0.0.1', 0)); port = sock.getsockname()[1]
            if (port != self.forbidden_port() and port not in self.pending_ports
                    and all(port not in r['ports'] for r in self.records.values())):
                return port
        raise ValueError('Could not reserve an app port.')

    async def start(self, session_id, is_admin=False, surface=None):
        accounts.require_machine_access('Forge')
        if not is_admin:
            raise ValueError('App Preview requires an admin.')
        return await self._start(session_id, surface or f'forge-app:{session_id}')

    async def chat_start(self, session_id, user, command, surface, *, restart=False):
        return await self._start(session_id, surface, user=user, command=command, restart=restart)

    async def _start(self, session_id, surface, *, user=None, command=None, restart=False):
        chat = user is not None
        async with self.start_locks.setdefault(session_id, asyncio.Lock()):
            with self.lock:
                if self.closed:
                    raise ValueError('Kairos is shutting down.')
                running = self.records.get(session_id)
                if chat:
                    with self._chat_folder(session_id, user) as folder:
                        root, identity = folder.path, folder.identity
                    if running and running['folder_identity'] != identity:
                        self.forget(session_id)
                        running = None
                    project_id, project = None, {}
                    if restart:
                        command = running['command_template'] if running else ''
                else:
                    root = self.sessions.workspace(session_id)
                    project_id = self.sessions.get(session_id)['forge']['project_id']
                    project = self.projects.get(project_id)
                    command = project.get('app_command', '')
                parsed = command_args(command)
                if not restart and running and running['process'].poll() is None:
                    return self._status(session_id, chat=chat)
                if not restart:
                    self._stop(session_id)
                epoch = self.epochs.get(session_id, 0)
                port = self._free_port()
                env = child_env(port)
                args = resolve_command([a.replace('{port}', str(port)) for a in parsed], env, cwd=root)
                cwd = root
                if chat and parsed[:4] == [sys.executable, '-I', '-S', str(STATIC_SERVER)]:
                    if len(parsed) != 7 or parsed[5] != '--directory' or parsed[6] not in STATIC_BUILD_DIRS:
                        raise ValueError('Choose a static build directory: dist, build or public.')
                    args[-1] = str(root / parsed[-1])
                    cwd = STATIC_SERVER.parent
                exact = command.replace('{port}', str(port))
                digest = hashlib.sha256(command.encode()).hexdigest()
                self.pending_ports.add(port)
            try:
                if project.get('app_command_hash') != digest:
                    decision = await permissions.decide(surface=surface, tool='forge_app_start',
                        arguments={'command': exact, 'folder': str(root), 'argv': args},
                        title='Run app?', description=f'Command: {exact}\nFolder: {root}', target=f'sha256:{digest}',
                        is_admin=True, force_prompt=True, choices=CHOICES)
                    if decision.behavior != 'allow':
                        raise ValueError(decision.reason or 'App command was not approved.')
                with self.lock:
                    if self.closed or self.epochs.get(session_id, 0) != epoch:
                        raise ValueError('App start was cancelled because the session stopped.')
                    if chat:
                        with self._chat_folder(session_id, user) as folder:
                            if (folder.path, folder.identity) != (root, identity):
                                raise ValueError('The pinned folder changed during approval. Try again.')
                            if restart:
                                self._stop(session_id)
                            record = self._spawn(session_id, args, env, cwd, port, project_id, exact,
                                                 command, self._auto_reload(root, parsed))
                            record['folder_identity'] = identity
                    else:
                        with self.sessions.lock:
                            if self.sessions.workspace(session_id) != root or self.projects.get(project_id).get('app_command') != command:
                                raise ValueError('The command or folder changed during approval. Try again.')
                            self.projects.approve_app_command(project_id, command, digest)
                            record = self._spawn(session_id, args, env, root, port, project_id, exact, command)
            finally:
                with self.lock:
                    self.pending_ports.discard(port)
            try:
                await asyncio.to_thread(self._wait_ready, record)
            except BaseException:
                with self.lock:
                    if self.records.get(session_id) is record:
                        self._stop(session_id)
                raise
            return self.status(session_id, user=user)

    def _spawn(self, session_id, args, env, root, port, project_id, exact, command, auto_reload=False):
        account_id = accounts.effective_account()
        job = WindowsJob() if os.name == 'nt' else None
        process = None
        try:
            process = subprocess.Popen(args, cwd=str(root), env=env, shell=False,
                stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                bufsize=0, start_new_session=os.name != 'nt',
                creationflags=(getattr(subprocess, 'CREATE_NO_WINDOW', 0) | 4) if job else 0)
            if job:
                job.assign_and_resume(process)
        except BaseException:
            if job:
                job.close()
            if process:
                process.kill(); process.wait(); process.stdout.close()
            raise
        record = dict(session_id=session_id, project_id=project_id, account_id=account_id,
                      command=exact, command_template=command,
                      process=process, job=job, port=port, ports={port}, ready=False, auto_reload=auto_reload,
                      lines=deque(maxlen=2000), started_at=time.time())
        self.records[session_id] = record
        reader = threading.Thread(target=self._read, args=(record,), daemon=True)
        record['reader'] = reader; reader.start()
        return record

    def _line(self, record, line):
        with self.lock:
            record['lines'].append(line[:8192])
            # Chat commands get one assigned port. Their output cannot grant access to another local service.
            if record['project_id'] is None:
                if re.search(r'\[vite\]\s+(?:hmr update|page reload)', line, re.I):
                    record['auto_reload'] = True
                return
            if record.get('terminated'):
                return
            for found in URL_PATTERN.finditer(line):
                port = int(found[1])
                if 0 < port < 65536 and port != self.forbidden_port():
                    record['ports'].add(port)

    def _read(self, record):
        pipe = record['process'].stdout
        pending = b''
        try:
            while chunk := pipe.read(4096):
                pending += chunk
                while b'\n' in pending or len(pending) >= 8192:
                    at = pending.find(b'\n')
                    size = min(at + 1 if at >= 0 else 8192, 8192)
                    self._line(record, pending[:size].decode('utf-8', errors='replace').rstrip('\r\n'))
                    pending = pending[size:]
            if pending:
                self._line(record, pending.decode('utf-8', errors='replace'))
        finally:
            pipe.close()
            # A failed launcher must not leave its children serving indefinitely.
            # Only for a record not already stopped: _stop moves the epoch, and a
            # late reader on a stopped app would cancel a Restart's new start.
            with self.lock:
                if self.records.get(record['session_id']) is record and not record.get('terminated'):
                    self._stop(record['session_id'])

    def _wait_ready(self, record):
        deadline = time.monotonic() + self.timeout
        chat = record['project_id'] is None
        while time.monotonic() < deadline:
            with self.lock:
                if self.records.get(record['session_id']) is not record or record['process'].poll() is not None:
                    raise ValueError('App exited before it was ready. Check its logs.')
                ports = sorted(record['ports'])
            for port in ports:
                if port == self.forbidden_port():
                    continue
                try:
                    with socket.create_connection(('127.0.0.1', port), timeout=.2):
                        if chat and not _chat_port_owned(record['process'].pid, port):
                            raise ValueError('The assigned port is listening in another process. Try starting the app again.')
                        with self.lock:
                            if record.get('terminated') or self.records.get(record['session_id']) is not record:
                                raise ValueError('App start was cancelled.')
                            record['port'] = port; record['ready'] = True
                        return
                except OSError:
                    if chat:
                        # Check even when IPv4 loopback cannot connect (for example, a LAN-only bind).
                        _chat_port_owned(record['process'].pid, port)
            time.sleep(.05)
        raise ValueError('App did not become ready in time. Check its logs and port settings.')

    def _stop(self, session_id):
        self.epochs[session_id] = self.epochs.get(session_id, 0) + 1
        record = self.records.get(session_id)
        if not record:
            return
        process = record['process']
        record['ready'] = False; record['ports'].clear()
        if record.get('terminated'):
            return
        record['terminated'] = True
        if record.get('job'):
            # Wait for descendants too, so the worktree is free when stop returns.
            record['job'].terminate_and_wait()
            record['job'].close()
        else:
            try:
                os.killpg(process.pid, signal.SIGTERM)
            except ProcessLookupError:
                pass
            # Kill descendants even when the parent exited on SIGTERM.
            try:
                process.wait(timeout=2)
            except subprocess.TimeoutExpired:
                pass
            try:
                os.killpg(process.pid, signal.SIGKILL)
            except ProcessLookupError:
                pass
        process.wait(timeout=5)

    def _check_session(self, session_id, user):
        if user is None:
            self.sessions.get(session_id)
        else:
            with self._chat_folder(session_id, user) as folder:
                record = self.records.get(session_id)
                if record and record['folder_identity'] != folder.identity:
                    self.forget(session_id)

    def forget(self, session_id):
        with self.lock:
            self._stop(session_id)
            self.records.pop(session_id, None)

    def stop(self, session_id, *, user=None):
        with self.lock:
            if user is None:
                self.sessions.get(session_id)
            else:
                self._chat_session(session_id, user)
            self._stop(session_id)
            return self._status(session_id, chat=user is not None)

    async def restart(self, session_id, is_admin=False, surface=None):
        if not is_admin:
            raise ValueError('App Preview requires an admin.')
        self.stop(session_id)
        return await self.start(session_id, is_admin, surface)

    def status(self, session_id, *, user=None):
        with self.lock:
            self._check_session(session_id, user)
            return self._status(session_id, chat=user is not None)

    def _status(self, session_id, *, chat=False):
        record = self.records.get(session_id)
        if not record:
            status = dict(session_id=session_id, running=False, ready=False, ports=[])
            if chat:
                status['auto_reload'] = False
            return status
        running = record['process'].poll() is None and bool(record['ports'])
        ready = running and record['ready']
        status = dict(session_id=session_id, command=record['command'], running=running, ready=ready,
                      port=record['port'], ports=sorted(record['ports']) if (ready if chat else running) else [],
                      url=f"http://127.0.0.1:{record['port']}/" if running else None,
                      exit_code=record['process'].poll(), started_at=record['started_at'])
        if chat:
            status.update(command=record['command_template'], auto_reload=ready and record['auto_reload'])
        else:
            status['project_id'] = record['project_id']
        return status

    def logs(self, session_id, limit=200, *, user=None):
        with self.lock:
            self._check_session(session_id, user)
            record = self.records.get(session_id)
            return dict(session_id=session_id, lines=list(record['lines'])[-max(1, min(2000, limit)):] if record else [])

    def _background_record(self, session_id, account):
        record = self.records.get(session_id)
        if record and record['account_id'] == account and session_manager_store.get_session_header(session_id):
            return record
        return None

    def background_apps(self):
        account = accounts.effective_account()
        with self.lock:
            statuses = []
            for session_id in self.records:
                try:
                    record = self._background_record(session_id, account)
                    if record:
                        chat = record['project_id'] is None
                        status = self._status(session_id, chat=True) if chat else self.status(session_id)
                        statuses.append(dict(status, chat_preview=chat))
                except Exception:
                    log.warning('Could not read background app %s', session_id, exc_info=True)
            return statuses

    def background_logs(self, session_id, started, *, chat_preview):
        with self.lock:
            record = self._background_record(session_id, accounts.effective_account())
            if (record and (record['project_id'] is None) == chat_preview
                    and int(record['started_at']) == started):
                return list(record['lines'])[-200:]
            return []

    def running(self):
        with self.lock:
            return [status for sid, record in self.records.items()
                    if record['project_id'] is not None and (status := self.status(sid))['running']]

    def shutdown(self):
        with self.lock:
            self.closed = True
            for sid in list(self.records):
                self._stop(sid)


forge_apps = ForgeApps()
