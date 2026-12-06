"""Forge App Preview contracts. Local Git and HTTP fixtures only, no network services."""
import asyncio
import json
import os
import socket
import subprocess
import sys
import tempfile
import time
import unittest
from pathlib import Path
from collections import deque
from unittest.mock import AsyncMock, Mock, patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
environment = tempfile.TemporaryDirectory(prefix='kairos-forge-apps-')
os.environ['JARVIS_DATA_DIR'] = str(Path(environment.name) / 'app-data')

import httpx
from fastapi import FastAPI
from core import accounts, middleware, permissions, session_manager_store, tool_registry
from core.auth import SINGLE_USER
from core.session_manager import session_manager
from services import forge_apps as apps_module, forge_projects as projects_module, forge_sessions as sessions_module
from routes import chat_workspace_routes, forge_routes

FIXTURE = '''import http.server, json, os, subprocess, sys
from pathlib import Path
port = int(sys.argv[1])
Path('child-env.json').write_text(json.dumps(dict(os.environ)))
if '--tree' in sys.argv:
    child = subprocess.Popen([sys.executable, '-c', 'import time; time.sleep(300)'])
    Path('child-pid.txt').write_text(str(child.pid))
if '--many' in sys.argv:
    for i in range(2200): print('line ' + str(i), flush=True)
if '--url' in sys.argv:
    port = int(sys.argv[sys.argv.index('--url') + 1])
print('Local: http://localhost:' + str(port) + '/', flush=True)
print('Rejected backend: http://127.0.0.1:' + sys.argv[2] + '/', flush=True)
http.server.ThreadingHTTPServer(('127.0.0.1', port), http.server.SimpleHTTPRequestHandler).serve_forever()
'''


def tearDownModule():
    session_manager_store.close()
    environment.cleanup()


class AppTests(unittest.TestCase):
    def _cleanup_temp(self):
        # Every app process is gone by now (the job waits for it), but Windows
        # can keep a freshly written folder locked for a moment from outside
        # Kairos (measured 2026-10-09: about 60 ms, WinError 32). Retry briefly.
        for _ in range(40):
            try:
                return self.temp.cleanup()
            except PermissionError:
                time.sleep(0.05)
        self.temp.cleanup()

    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix='forge-app-fixture-')
        self.addCleanup(self._cleanup_temp)
        self.root = Path(self.temp.name)
        self.repo = self.root / 'repo with spaces'; self.repo.mkdir()
        self.projects = projects_module.ForgeProjects(self.root / 'projects.json')
        self.sessions = sessions_module.ForgeSessions(self.projects)
        self.apps = apps_module.ForgeApps(self.sessions, backend_port=8420, timeout=4)
        self.addCleanup(self.apps.shutdown)
        self.setting = patch.object(projects_module, 'get_setting', return_value=str(self.root / 'forge'))
        self.setting.start(); self.addCleanup(self.setting.stop)
        self.global_apps = patch.object(apps_module, 'forge_apps', self.apps)
        self.global_apps.start(); self.addCleanup(self.global_apps.stop)
        self.route_apps = patch.object(forge_routes, 'forge_apps', self.apps)
        self.route_apps.start(); self.addCleanup(self.route_apps.stop)
        self.route_sessions = patch.object(forge_routes, 'forge_sessions', self.sessions)
        self.route_sessions.start(); self.addCleanup(self.route_sessions.stop)
        env = {**os.environ, 'GIT_AUTHOR_NAME': 'Fixture', 'GIT_AUTHOR_EMAIL': 'fixture@example.test',
               'GIT_COMMITTER_NAME': 'Fixture', 'GIT_COMMITTER_EMAIL': 'fixture@example.test'}
        for args in [('init', '-b', 'main'), ('add', '.'), ('commit', '-m', 'Fixture')]:
            if args[0] == 'add':
                (self.repo / 'serve.py').write_text(FIXTURE)
                (self.repo / 'package.json').write_text(json.dumps({'scripts': {'dev': 'vite', 'start': 'next start', 'preview': 'vite preview'}}))
            result = subprocess.run(['git', '-c', 'core.hooksPath=' + os.devnull, '-c', 'commit.gpgsign=false', *args],
                                    cwd=self.repo, env=env, capture_output=True, text=True, timeout=20)
            self.assertEqual(result.returncode, 0, result.stderr)
        self.project = self.projects.add(str(self.repo))
        self.session = self.sessions.create(self.project['id'], 'Preview fixture')
        self.sid = self.session['id']; self.worktree = Path(self.session['workspace_dir'])
        self.command = f'"{sys.executable}" -u serve.py {{port}} 8420'
        self.apps.set_command(self.project['id'], self.command)

    def start(self, command=None):
        if command:
            self.apps.set_command(self.project['id'], command)
        return asyncio.run(self.apps.start(self.sid, True))

    def approved(self):
        return patch.object(permissions, 'decide', new=AsyncMock(return_value=permissions.Decision('allow')))

    def wait(self, condition):
        for _ in range(100):
            if condition(): return
            time.sleep(.05)
        self.fail('Fixture did not settle')

    def test_suggestions_runners_and_frameworks_and_saved_command(self):
        result = self.apps.suggest(self.sid)
        self.assertEqual(result['command'], self.command)
        self.assertEqual(len(result['suggestions']), 3)
        self.assertTrue(result['suggestions'][0].startswith('npm run dev'))
        self.assertIn('--port {port}', result['suggestions'][0])
        for lock, runner in [('pnpm-lock.yaml', 'pnpm'), ('yarn.lock', 'yarn'), ('bun.lock', 'bun')]:
            (self.worktree / lock).write_text('fixture')
            self.assertTrue(self.apps.suggest(self.sid)['suggestions'][0].startswith(runner))
            (self.worktree / lock).unlink()
        (self.worktree / 'manage.py').write_text('fixture')
        (self.worktree / 'app.py').write_text('from flask import Flask')
        (self.worktree / 'bin').mkdir(); (self.worktree / 'bin' / 'rails').write_text('fixture')
        commands = '\n'.join(self.apps.suggest(self.sid)['suggestions'])
        for part in ['manage.py runserver', '-m flask', 'ruby bin/rails server']:
            self.assertIn(part, commands)
        (self.worktree / 'package.json').write_text('{"dependencies":{"vite":"fixture"}}')
        self.assertIn('node node_modules/vite/bin/vite.js', '\n'.join(self.apps.suggest(self.sid)['suggestions']))
        (self.worktree / 'package.json').write_text('{"dependencies":{"next":"fixture"}}')
        self.assertIn('node node_modules/next/dist/bin/next', '\n'.join(self.apps.suggest(self.sid)['suggestions']))

    def test_approval_once_changed_command_again_denied_never_spawns(self):
        with self.approved() as decide:
            self.start(); self.apps.stop(self.sid); self.start()
            self.assertEqual(decide.await_count, 1)
            kwargs = decide.call_args.kwargs
            self.assertTrue(kwargs['force_prompt']); self.assertEqual(kwargs['arguments']['folder'], str(self.worktree))
            self.assertNotIn('{port}', kwargs['arguments']['command'])
            self.apps.stop(self.sid); self.start(self.command + ' --many')
            self.assertEqual(decide.await_count, 2)
        self.apps.stop(self.sid); self.apps.set_command(self.project['id'], self.command + ' --tree')
        with patch.object(permissions, 'decide', new=AsyncMock(return_value=permissions.Decision('deny', 'Declined'))), \
             patch.object(subprocess, 'Popen', wraps=subprocess.Popen) as spawn:
            with self.assertRaisesRegex(ValueError, 'Declined'): self.start()
            # Popen is patched globally, so Forge's own git reads also appear here.
            # A declined start must never launch anything other than git.
            launched = [c.args[0] for c in spawn.call_args_list if Path(str(c.args[0][0])).stem.lower() != 'git']
            self.assertEqual(launched, [], 'a declined app command must not spawn')

    def test_port_readiness_worktree_and_minimal_child_environment(self):
        with self.approved(), patch.dict(os.environ, {'JARVIS_FAKE': 'secret', 'OPENAI_API_KEY': 'secret',
                                                   'SECRET_TOKEN': 'secret', 'NODE_ENV': 'production'}):
            status = self.start()
        self.assertTrue(status['ready']); self.assertNotEqual(status['port'], 8420)
        with socket.create_connection(('127.0.0.1', status['port']), timeout=1): pass
        child = json.loads((self.worktree / 'child-env.json').read_text())
        self.assertEqual(child['PORT'], str(status['port'])); self.assertEqual(child['BROWSER'], 'none')
        for key in child:
            self.assertFalse(key.upper().startswith('JARVIS_'))
            self.assertNotIn(key.upper(), {'OPENAI_API_KEY', 'SECRET_TOKEN', 'NODE_ENV'})
        self.assertFalse((self.repo / 'child-env.json').exists())
        passed = apps_module.child_env(status['port'])
        self.assertEqual(set(k.upper() for k in passed) - apps_module.ENV_KEYS, {'PORT', 'BROWSER'})

    def test_output_url_detection_backend_refusal_and_log_cap(self):
        with socket.socket() as sock:
            sock.bind(('127.0.0.1', 0)); alternate = sock.getsockname()[1]
        with self.approved(): status = self.start(self.command + f' --url {alternate} --many')
        self.assertEqual(status['port'], alternate); self.assertIn(alternate, status['ports'])
        self.assertNotIn(8420, status['ports'])
        self.wait(lambda: len(self.apps.logs(self.sid, 2000)['lines']) == 2000)
        lines = self.apps.logs(self.sid, 2000)['lines']; self.assertEqual(len(lines), 2000)
        self.assertTrue(lines[0].startswith('line ')); self.assertNotIn('line 0', lines)
        self.assertEqual(forge_routes.app_allowed_ports(self.sid)['ports'], status['ports'])

    def test_late_reader_after_stop_does_not_cancel_a_restart(self):
        # Found 2026-10-09: the stopped process's output reader finished later
        # and called _stop again, moving the epoch, so Restart's new start was
        # refused as "cancelled because the session stopped".
        with self.approved():
            self.start()
            record = self.apps.records[self.sid]
            self.apps.stop(self.sid)
            epoch = self.apps.epochs[self.sid]
            record['reader'].join(timeout=5)
            self.assertFalse(record['reader'].is_alive())
            self.assertEqual(self.apps.epochs[self.sid], epoch, 'a finished reader must not stop an already-stopped app again')
            self.assertTrue(self.start()['running'])

    def test_stop_restart_end_remove_and_shutdown_kill_tree(self):
        with self.approved():
            status = self.start(self.command + ' --tree')
            record = self.apps.records[self.sid]; pid = int((self.worktree / 'child-pid.txt').read_text())
            self.apps.stop(self.sid)
            self.assertIsNotNone(record['process'].poll())
            if os.name == 'nt':
                import ctypes
                from ctypes import wintypes
                kernel = ctypes.WinDLL('kernel32', use_last_error=True)
                kernel.OpenProcess.argtypes = [wintypes.DWORD, wintypes.BOOL, wintypes.DWORD]
                kernel.OpenProcess.restype = wintypes.HANDLE
                kernel.WaitForSingleObject.argtypes = [wintypes.HANDLE, wintypes.DWORD]
                kernel.CloseHandle.argtypes = [wintypes.HANDLE]
                handle = kernel.OpenProcess(0x100000, False, pid)
                if handle:
                    self.assertEqual(kernel.WaitForSingleObject(handle, 5000), 0); kernel.CloseHandle(handle)
            else:
                def dead():
                    try:
                        state = Path(f'/proc/{pid}/stat')
                        if state.exists() and state.read_text().split()[2] == 'Z': return True
                        os.kill(pid, 0); return False
                    except ProcessLookupError: return True
                self.wait(dead)
            self.assertEqual(self.apps.status(self.sid)['ports'], [])
            restarted = asyncio.run(self.apps.restart(self.sid, True)); self.assertTrue(restarted['ready'])
            asyncio.run(forge_routes.end_session(self.sid)); self.assertFalse(self.apps.status(self.sid)['running'])
            self.start(); self.sessions.remove(self.sid, discard=True, confirmed=True)
            self.assertFalse(self.worktree.exists()); self.assertFalse(self.apps.status(self.sid)['running'])
            other = self.sessions.create(self.project['id'], 'shutdown fixture', isolation='in_place')
            asyncio.run(self.apps.start(other['id'], True)); self.apps.shutdown()
            self.assertFalse(self.apps.status(other['id'])['running'])

    def test_readiness_timeout_and_shell_refusal(self):
        self.apps.timeout = .2
        with self.approved(), self.assertRaisesRegex(ValueError, 'ready'):
            self.start(f'"{sys.executable}" -c "import time; time.sleep(20)"')
        self.assertFalse(self.apps.status(self.sid)['running'])
        for command in ['npm run dev && echo done', 'cmd /c npm run dev', 'bash -c foo', 'echo hi > file', 'npm run dev; whoami']:
            with self.assertRaises(ValueError): apps_module.command_args(command)

    def test_windows_cmd_resolution_without_shell(self):
        folder = self.root / 'node install'; folder.mkdir()
        node = folder / 'node.exe'; node.write_text('fixture')
        for runner, entry in [('npm', 'npm/bin/npm-cli.js'), ('pnpm', 'pnpm/bin/pnpm.cjs'), ('yarn', 'yarn/bin/yarn.js')]:
            shim = folder / (runner + '.cmd'); shim.write_text('ignored batch syntax')
            script = folder / 'node_modules' / entry; script.parent.mkdir(parents=True, exist_ok=True); script.write_text('fixture')
            with patch.object(apps_module.shutil, 'which', return_value=str(shim)):
                argv = apps_module.resolve_command([runner, 'run', 'dev'], {'PATH': str(folder)}, windows=True)
            self.assertEqual(argv, [str(node), str(script), 'run', 'dev'])
        unknown = folder / 'custom.cmd'; unknown.write_text('fixture')
        with patch.object(apps_module.shutil, 'which', return_value=str(unknown)), self.assertRaisesRegex(ValueError, 'shell'):
            apps_module.resolve_command(['custom'], {}, windows=True)

    def test_admin_routes_and_own_session_log_tool(self):
        app = FastAPI(); app.include_router(forge_routes.router)
        async def requests():
            async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url='http://test') as client:
                with patch.object(middleware, 'require_user', return_value='member'), patch.object(middleware.auth_manager, 'is_admin', return_value=False):
                    for route in forge_routes.router.routes:
                        if '/app' not in route.path and not route.path.endswith('/end'): continue
                        url = route.path.replace('{session_id}', self.sid).replace('{project_id}', self.project['id'])
                        self.assertEqual((await client.request(next(iter(route.methods)), url, json={})).status_code, 403, url)
                app.dependency_overrides[middleware.require_admin] = lambda: 'admin'
                self.assertEqual((await client.get(f'/api/forge/sessions/{self.sid}/app/status')).status_code, 200)
        asyncio.run(requests())
        with self.assertRaisesRegex(ValueError, 'admin'): asyncio.run(self.apps.start(self.sid))
        other = session_manager.create_session('ordinary')['id']
        self.assertNotIn('forge_app_logs', [s.name for s in tool_registry.specs(tool_registry.CODEX, True, session_id=other)])
        self.assertIn('forge_app_logs', [s.name for s in tool_registry.specs(tool_registry.CODEX, True, session_id=self.sid)])
        for ctx in [tool_registry.ToolContext(other, True), tool_registry.ToolContext(self.sid, False)]:
            self.assertEqual(asyncio.run(tool_registry.call('forge_app_logs', {}, ctx, tool_registry.CODEX)), 'Unknown tool: forge_app_logs')
        with self.approved(): self.start()
        own = asyncio.run(tool_registry.call('forge_app_logs', {'session_id': other}, tool_registry.ToolContext(self.sid, True), tool_registry.CODEX))
        self.assertIn('Local:', own)
        second = self.sessions.create(self.project['id'], 'other Forge session')
        reply = asyncio.run(tool_registry.call('forge_app_logs', {'session_id': self.sid}, tool_registry.ToolContext(second['id'], True), tool_registry.CODEX))
        self.assertEqual(reply, 'No app logs for this session.')


class ApprovalTests(unittest.TestCase):
    def test_auto_and_standing_rules_do_not_bypass_first_run(self):
        sid = session_manager.create_session('Auto fixture')['id']
        session_manager.set_permission_mode(sid, 'auto')
        async def approval():
            surface = 'chat:' + sid
            queue = permissions.open_channel(surface)
            try:
                with patch.object(permissions, 'stored_decision', return_value=permissions.Decision('allow')):
                    pending = asyncio.create_task(permissions.decide(surface=surface, tool='forge_app_start',
                        arguments={'command': 'fixture', 'folder': 'fixture'}, force_prompt=True, is_admin=True, choices=apps_module.CHOICES))
                    request = await asyncio.wait_for(queue.get(), 1)
                    self.assertFalse(pending.done()); permissions.answer(request['id'], 'reject', 'owner')
                    self.assertEqual((await pending).behavior, 'deny')
            finally: permissions.close_channel(surface)
        asyncio.run(approval())


class ChatPreviewTests(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory(prefix='kairos-chat-preview-')
        self.addCleanup(folder.cleanup)
        self.folder = Path(folder.name)
        self.sid = session_manager.create_session('Chat preview fixture')['id']
        self.user = SINGLE_USER
        self.apps = apps_module.ForgeApps(backend_port=8420, timeout=4)
        for module in (apps_module, chat_workspace_routes):
            active = patch.object(module, 'forge_apps', self.apps)
            active.start()
            self.addCleanup(active.stop)
        self.addCleanup(self.apps.shutdown)
        self.addCleanup(session_manager.delete_session, self.sid)
        session_manager.set_workspace(self.sid, str(self.folder))
        self.base = f'/api/sessions/{self.sid}/workspace/app'
        self.command = f'"{sys.executable}" -u serve.py {{port}} 8420'
        self.app = FastAPI()
        self.app.include_router(chat_workspace_routes.router)
        self.app.dependency_overrides[middleware.require_user] = lambda: self.user

    def request(self, method, action, **kwargs):
        async def request():
            async with httpx.AsyncClient(transport=httpx.ASGITransport(app=self.app), base_url='http://test') as client:
                return await client.request(method, self.base + '/' + action, **kwargs)
        return asyncio.run(request())

    def test_start_stream_prompts_before_spawning(self):
        secret = 'fixture-private-command-argument'

        async def approve():
            response = await chat_workspace_routes.app_start(self.sid,
                chat_workspace_routes.StartPreviewRequest(command=f'{self.command} {secret}'), self.user)
            events = response.body_iterator
            with patch.object(apps_module.subprocess, 'Popen') as spawn:
                request = json.loads((await asyncio.wait_for(anext(events), 2)).removeprefix('data: '))['permission']
                spawn.assert_not_called()
                self.assertEqual(request['tool'], 'forge_app_start')
                self.assertIn(str(self.folder), request['description'])
                self.assertIn(secret, request['description'])
                self.assertRegex(request['target'], r'^sha256:[0-9a-f]{64}$')
                self.assertTrue(permissions.answer(request['id'], 'reject', self.user))
                async for event in events:
                    result = json.loads(event.removeprefix('data: '))
                self.assertIn('error', result)
                await events.aclose()
                spawn.assert_not_called()
                self.assertNotIn(secret, Path(permissions.permissions_file()).read_text(encoding='utf-8'))
        asyncio.run(approve())

    def test_member_refusal_and_other_admin_cannot_read_owner_ports(self):
        self.user = 'member'
        for method, action in [('GET', 'suggest'), ('GET', 'status'), ('GET', 'logs'),
                               ('GET', 'allowed-ports'), ('POST', 'start'), ('POST', 'restart'), ('POST', 'stop')]:
            response = self.request(method, action, json={'command': self.command})
            self.assertEqual(response.status_code, 403)
            self.assertEqual(response.json()['detail'], 'Only admins can preview a running app.')
        with patch.object(middleware.auth_manager, 'is_admin', return_value=True):
            self.assertEqual(self.request('GET', 'allowed-ports').status_code, 404)

    def test_suggestions_and_live_reload_detection(self):
        (self.folder / 'readme.html').write_text('<h1>Example</h1>')
        result = self.request('GET', 'suggest?path=readme.html').json()
        self.assertEqual(result, dict(command='', suggestions=[], static_only=True, static_path='readme.html'))
        self.assertEqual(self.request('GET', 'suggest?path=../readme.html').status_code, 400)
        (self.folder / 'dist').mkdir()
        (self.folder / 'dist' / 'index.html').write_text('<h1>Built site</h1>')
        self.assertIn('preview_static.py', self.request('GET', 'suggest').json()['command'])
        (self.folder / 'main.py').write_text('from fastapi import FastAPI\napp = FastAPI()')
        self.assertIn('uvicorn main:app', self.request('GET', 'suggest').json()['command'])
        (self.folder / 'package.json').write_text('{"scripts":{"dev":"vite","preview":"vite preview","start":"next dev"}}')
        result = self.request('GET', 'suggest?path=readme.html').json()
        self.assertFalse(result['static_only'])
        self.assertTrue(self.apps._auto_reload(self.folder, ['npm', 'run', 'dev']))
        self.assertTrue(self.apps._auto_reload(self.folder, ['npm', 'run', 'start']))
        self.assertFalse(self.apps._auto_reload(self.folder, ['npm', 'run', 'preview']))
        session_manager.set_workspace(self.sid, None)
        self.assertEqual(self.request('GET', 'suggest').json()['detail'], 'Pin a folder to preview a site.')

    def test_stop_and_delete_during_approval_cannot_launch(self):
        async def check(delete):
            async def decide(**_):
                if delete:
                    session_manager.delete_session(self.sid)
                else:
                    self.apps.stop(self.sid, user=self.user)
                return permissions.Decision('allow')
            with patch.object(permissions, 'decide', side_effect=decide), patch.object(self.apps, '_spawn') as spawn:
                with self.assertRaisesRegex(ValueError, 'cancelled'):
                    await self.apps.chat_start(self.sid, self.user, self.command, f'chat-app:{self.sid}')
                spawn.assert_not_called()
        asyncio.run(check(False))
        asyncio.run(check(True))

    def mock_record(self):
        process = Mock()
        process.poll.return_value = None
        with self.apps._chat_folder(self.sid, self.user) as folder:
            identity = folder.identity
        record = dict(session_id=self.sid, project_id=None, account_id=accounts.effective_account(),
                      process=process, job=Mock(), ready=False,
                      port=33101, ports={33101}, command=self.command, command_template=self.command,
                      lines=deque(), auto_reload=True, started_at=time.time(), folder_identity=identity)
        self.apps.records[self.sid] = record
        return record

    def test_chat_port_authority_ignores_untrusted_logs_and_stops_on_delete(self):
        record = self.mock_record()
        self.apps._line(record, 'Local: http://127.0.0.1:8420/ and http://127.0.0.1:33102/')
        self.assertEqual(self.request('GET', 'allowed-ports').json(), {'ports': []})
        record['ready'] = True
        self.assertEqual(self.request('GET', 'allowed-ports').json(), {'ports': [33101]})
        self.assertTrue(self.request('GET', 'status').json()['auto_reload'])
        self.assertEqual(self.apps.running(), [])
        self.assertIn('33102', self.request('GET', 'logs?limit=1').json()['lines'][0])
        session_manager.delete_session(self.sid)
        record['job'].terminate_and_wait.assert_called_once()
        record['process'].wait.assert_called_once()
        self.assertEqual(self.request('GET', 'allowed-ports').status_code, 404)

    def test_shared_repin_stops_preview_and_stop_works_without_the_folder(self):
        record = self.mock_record()
        session_manager.set_workspace(self.sid, None)
        record['job'].terminate_and_wait.assert_called_once()
        self.assertNotIn(self.sid, self.apps.records)
        session_manager.set_workspace(self.sid, str(self.folder / 'site'))
        (self.folder / 'site').mkdir()
        record = self.mock_record()
        (self.folder / 'site').rename(self.folder / 'renamed')
        self.assertFalse(self.request('POST', 'stop').json()['running'])
        record['job'].terminate_and_wait.assert_called_once()

    def start_chat(self, command):
        with patch.object(permissions, 'decide', new=AsyncMock(return_value=permissions.Decision('allow'))):
            return asyncio.run(self.apps.chat_start(self.sid, self.user, command, f'chat-app:{self.sid}'))

    def test_static_server_has_isolated_imports_and_confines_files(self):
        built = self.folder / 'dist'
        built.mkdir()
        (built / 'index.html').write_text('static preview', encoding='utf-8')
        (built / '.env.local').write_text('credential fixture')
        (built / 'auth.json').write_text('credential fixture')
        (built / 'client.pem').write_text('credential fixture')
        (self.folder / 'http.py').write_text('raise RuntimeError("shadowed stdlib")')
        (self.folder / 'sitecustomize.py').write_text('raise RuntimeError("loaded project startup")')
        outside = self.folder / 'outside'
        outside.mkdir()
        (outside / 'secret.txt').write_text('outside fixture')
        if os.name == 'nt':
            import _winapi
            _winapi.CreateJunction(str(outside), str(built / 'linked'))
        else:
            (built / 'linked').symlink_to(outside, target_is_directory=True)
        command = self.request('GET', 'suggest').json()['command']
        status = self.start_chat(command)
        with httpx.Client(base_url=status['url'], trust_env=False, timeout=2) as client:
            self.assertEqual(client.get('/').text, 'static preview')
            self.assertEqual(client.head('/').headers['Content-Length'], str(len('static preview')))
            for url in ('/linked/secret.txt', '/%2e%2e/outside/secret.txt', '/.env.local', '/auth.json', '/client.pem'):
                self.assertEqual(client.get(url).status_code, 404, url)

    def test_unrelated_listener_on_assigned_port_refuses_start_and_stops_tree(self):
        with socket.socket() as listener:
            listener.bind(('127.0.0.1', 0))
            listener.listen()
            with patch.object(self.apps, '_free_port', return_value=listener.getsockname()[1]):
                with self.assertRaisesRegex(ValueError, 'another process'):
                    self.start_chat(f'"{sys.executable}" -c "import time; time.sleep(20)"')
        self.assertFalse(self.apps.status(self.sid, user=self.user)['running'])
        self.assertIsNotNone(self.apps.records[self.sid]['process'].poll())

    def test_non_loopback_listener_refuses_start_and_stops_tree(self):
        for address in ('0.0.0.0', '::', '192.0.2.1'):
            with self.subTest(address=address), patch.object(apps_module, '_chat_listeners', return_value=[(address, 9999)]):
                with self.assertRaisesRegex(ValueError, 'Bind it to 127.0.0.1'):
                    self.start_chat(f'"{sys.executable}" -c "import time; time.sleep(20)"')
                self.assertFalse(self.apps.status(self.sid, user=self.user)['running'])
                self.assertIsNotNone(self.apps.records[self.sid]['process'].poll())

    def test_background_work_is_account_scoped_and_skips_stale_or_broken_records(self):
        from services import background_tasks
        record = self.mock_record()
        record['lines'].append('Preview ready')
        other = {'other-account': dict(record, account_id='other-account'),
                 'deleted-chat': dict(record), 'broken-record': {'account_id': accounts.effective_account()}}
        broken = session_manager_store.get_session_header
        def header(session_id):
            if session_id == 'broken-record':
                raise ValueError('bad record')
            return broken(session_id)
        with patch.dict(self.apps.records, other), patch.object(session_manager_store, 'get_session_header', side_effect=header), \
             self.assertLogs('services.forge_apps', level='WARNING'):
            groups = background_tasks._source_groups()
            self.assertEqual(set(groups), {self.sid})
            task = next(item for item in background_tasks.list_items(self.sid, groups[self.sid])
                        if item['kind'] == 'app_server')
            self.assertEqual(task['label'], 'App preview')
            self.assertEqual(background_tasks.detail(self.sid, task['id'])['lines'], ['Preview ready'])

    def test_chat_stand_in_server(self):
        (self.folder / 'serve.py').write_text(FIXTURE)
        with patch.object(permissions, 'decide', new=AsyncMock(return_value=permissions.Decision('allow'))) as decide:
            async def run():
                status = await self.apps.chat_start(self.sid, self.user, self.command, f'chat-app:{self.sid}')
                self.assertTrue(status['ready'])
                self.assertEqual(status['ports'], [status['port']])
                self.assertNotEqual(status['port'], 8420)
                self.assertEqual(await self.apps.chat_start(self.sid, self.user, self.command, f'chat-app:{self.sid}'), status)
                self.assertEqual(decide.await_count, 1)
                return status
            status = asyncio.run(run())
        with socket.create_connection(('127.0.0.1', status['port']), timeout=1):
            pass
        self.apps.shutdown()
        self.assertEqual(self.request('GET', 'allowed-ports').json(), {'ports': []})


if __name__ == '__main__':
    unittest.main()
