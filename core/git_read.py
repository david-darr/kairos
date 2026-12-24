"""Git asked about a folder without using what the folder's own Git settings ask for: no program they name is started
and nothing is fetched. For every read Kairos does by itself (a list, a status, a diff, the snapshot around a turn). What a
person presses (commit, switch, pull, discard) keeps the project's own settings; services/forge_git.py says which is which.

The person's own settings (their account's and the computer's) still count, git-lfs among them.
cli/kairos_cli/model.py carries the same for the terminal client, which does not import core."""
import os
import re
import subprocess
from pathlib import Path

# Said on the command line, so it wins over every settings file.
FLAGS = ("--no-pager", "-c", "core.fsmonitor=false", "-c", "core.hooksPath=" + os.devnull, "-c", "log.showSignature=false",
         "-c", "diff.submodule=short", "-c", "protocol.ext.allow=never")
# A repository inside this one has settings of its own, which none of this reaches: git does not go and look in it.
COMPARING = {"status", "diff"}
SHALLOW = "--ignore-submodules=dirty"
# git-lfs, as `git lfs install --local` writes it: the one filter of the folder's own that a read still uses.
LFS = {"git-lfs clean -- %f", "git-lfs smudge -- %f", "git-lfs smudge --skip -- %f",
       "git-lfs filter-process", "git-lfs filter-process --skip"}
_ASK = r"^(filter\..*\.(clean|smudge|process)|lfs\..*)$"
_CONFIG_LIMIT = 1024 * 1024
_HEAD = re.compile(r"ref: refs/\S+|[0-9a-f]{40}|[0-9a-f]{64}")


class Unreadable(ValueError):
    pass


def environment(env=None) -> dict:
    """`env` (this process's when None) for one read: an object that is missing here stays missing."""
    env = dict(os.environ if env is None else env)
    env.update(GIT_NO_LAZY_FETCH="1", GIT_ALLOW_PROTOCOL="none", GIT_OPTIONAL_LOCKS="0", GIT_TERMINAL_PROMPT="0")
    return env


def _pointer(file: Path, prefix: str) -> str:
    with open(file, "rb") as handle:
        text = handle.read(4097)
    if len(text) > 4096 or not text.startswith(prefix.encode()):
        raise ValueError("not a plain pointer")
    return text[len(prefix):].decode("utf-8").rstrip("\r\n")   # as git reads it


def _plain(folder) -> bool:
    """Whether the folder's own settings name no filter: what nearly every project has, told without starting git. A
    worktree's .git is a file that says where its settings are. Anything unusual counts as no, and git is asked."""
    git = Path(folder) / ".git"
    try:
        if git.is_symlink() or git.is_junction():
            return False
        if git.is_file():
            git = Path(folder) / _pointer(git, "gitdir: ")
        homes = [git]
        if (git / "commondir").exists():
            homes.append(git / _pointer(git / "commondir", ""))
        # A .git that is no repository is passed over by git, which then uses the folder above: ask git about that one.
        if not (_HEAD.fullmatch(_pointer(git / "HEAD", "")) and all((homes[-1] / part).is_dir() for part in ("objects", "refs"))):
            return False
        for home in homes:
            for name in ("config", "config.worktree"):
                file = home / name
                if not file.exists():
                    continue
                with open(file, "rb") as handle:
                    text = handle.read(_CONFIG_LIMIT + 1).lower()
                if len(text) > _CONFIG_LIMIT or any(word in text for word in (b"filter", b"lfs", b"include")):
                    return False
        return (homes[-1] / "config").exists()
    except (OSError, ValueError):
        return False


def without_filters(folder, env: dict, timeout: float = 20) -> dict:
    """`env` with every filter that the folder's own settings name turned off, for one command that compares files."""
    above = os.path.dirname(os.path.realpath(folder))
    if os.pathsep not in above and _plain(folder):
        # Git has the last word on whether this .git is a repository. If it is none, git stops here and does not use the
        # settings of a project further up, which nothing above has looked at.
        return {**env, "GIT_CEILING_DIRECTORIES": above}
    try:
        asked = subprocess.run(["git", *FLAGS, "config", "--show-scope", "--includes", "-z", "--get-regexp", _ASK], cwd=folder,
                               env=env, stdin=subprocess.DEVNULL, capture_output=True, timeout=timeout,
                               creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
        if asked.returncode not in (0, 1):   # 1: none is set
            raise Unreadable("The project's Git settings could not be read.")
        fields = asked.stdout.decode("utf-8").split("\0")
    except (OSError, subprocess.TimeoutExpired, UnicodeDecodeError):
        raise Unreadable("The project's Git settings could not be read.") from None
    rows = [(scope, *entry.partition("\n")[::2]) for scope, entry in zip(fields[::2], fields[1::2])]
    own = [(key, value) for scope, key, value in rows if scope in ("local", "worktree")]
    # git-lfs runs the programs its own `lfs.extension` settings name, so with one of those here it is off as well.
    extended = any(key.startswith("lfs.extension.") for key, _ in own)
    off = {}
    for scope, key, value in rows:
        if key.startswith("filter.") and ((scope in ("local", "worktree") and value not in LFS)
                                          or (extended and "lfs" in value.lower())):
            off[key] = ""
            off[key.rpartition(".")[0] + ".required"] = "false"
    if not off:
        return env
    start = int(env.get("GIT_CONFIG_COUNT") or 0)
    env = {**env, "GIT_CONFIG_COUNT": str(start + len(off))}
    for at, (key, value) in enumerate(off.items(), start):
        env[f"GIT_CONFIG_KEY_{at}"], env[f"GIT_CONFIG_VALUE_{at}"] = key, value
    return env
