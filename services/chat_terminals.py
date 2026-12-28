"""A chat's own terminals (2.4.0 Workspace card, Terminal section, host feature workspace_terminal).

The person's shells, started in the folder the Workspace card shows. The engine is the Forge one
(services/forge_terminals.py: the PTY, the bounded replay, the process job); only where a terminal starts and
who it belongs to differ. Agents have no terminal tool here either. The route decides who may reach it
(routes/chat_workspace_routes.py): the chat's owner, an admin, on this computer.
"""
import threading
from pathlib import PurePath

from core import accounts
from core.session_manager import session_manager
from services import chat_workspace
from services.forge_apps import child_env
from services.forge_terminals import ForgeTerminals, shell_args


class _Chats:
    """What the engine asks of its sessions: a lock, and that the session is still there."""
    lock = threading.RLock()

    @staticmethod
    def get(session_id):
        if not session_manager.get_session(session_id):
            raise KeyError('Terminal not found for this chat.')


def shell_name():
    """The shell a new terminal runs, as the foot line names it."""
    name = PurePath(shell_args(child_env())[0]).stem.lower()
    return {'powershell': 'PowerShell', 'pwsh': 'PowerShell', 'cmd': 'Command Prompt'}.get(name, name)


class ChatTerminals(ForgeTerminals):
    LIMIT = 'You can open up to four terminals in a chat. Close one first.'
    NAME_CHARS = 40

    def open(self, session, root_id=None, rows=24, cols=80, shown=None):
        """Start a terminal in one of this chat's own roots (the folder the card shows; `shown` is its real path there)."""
        accounts.require_machine_access('Workspace')
        self.dimensions(rows, cols)
        with chat_workspace._root(session, root_id) as root:
            chat_workspace.same_folder(root, shown)
            if root.opened is None:
                raise FileNotFoundError('This folder does not exist yet.')
            rid, folder, label = root.id, str(root.path), root.label
        with self.lock:
            made = self._open(session['id'], folder, rows, cols, False)
            record = self.records[made['id']]
            taken = {r.get('number') for r in self.records.values() if r['session_id'] == session['id']}
            record.update(root=rid, folder=folder, label=label, shell=shell_name(), name='',
                          number=next(n for n in range(1, len(taken) + 2) if n not in taken))
            return self._public(record)

    @staticmethod
    def _public(record):
        # `name` is the person's own (rename) or "Terminal N"; it never follows the running command. `label` is the
        # folder's name as the card shows it (the foot line).
        return dict(id=record['id'], name=record['name'] or f"Terminal {record['number']}", renamed=bool(record['name']),
                    root=record['root'], folder=record['folder'], label=record['label'], shell=record['shell'])

    def rename(self, session_id, terminal_id, name):
        """The person's own name for a tab, kept for as long as the terminal lives. An empty one restores "Terminal N"."""
        if not isinstance(name, str):
            raise ValueError('A terminal name is text.')
        clean = ' '.join(''.join(ch if ch.isprintable() else ' ' for ch in name).split())[:self.NAME_CHARS].strip()
        with self.lock:
            record = self.get(session_id, terminal_id)
            if record['ended'] or record['closing']:
                raise ValueError('This terminal has closed.')
            record['name'] = clean
            return self._public(record)

    def list(self, session):
        """This chat's running terminals, in the order they were numbered."""
        with self.lock:
            mine = [r for r in self.records.values()
                    if r['session_id'] == session['id'] and not (r['ended'] or r['closing'])]
            return dict(terminals=[self._public(r) for r in sorted(mine, key=lambda r: r['number'])], shell=shell_name())


chat_terminals = ChatTerminals(_Chats())


def forget(session_id):
    """A chat that is deleted or moved to the trash takes its shells with it."""
    chat_terminals.stop_session(session_id)
