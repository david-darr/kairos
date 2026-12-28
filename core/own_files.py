"""Which files belong to the app itself, for a model's own file tools (Write, Edit, MultiEdit, NotebookEdit).

The data folder holds what the app decides by: permission rules, sign-ins, keys, accounts, bots, chats, settings. Each has
a tool or a page of its own that checks a change, so a file tool never writes there, in any chat, at any level. What is
work stays work: generated files, the person's own tabs, the vault, a bot's own two folders. A skill is changed only
with the question save_skill asks (core/tool_registry.py). Anything new in the data folder is a store until it is named here.

A path is judged by the place it reaches, not by its spelling: links, "..", short names, letter case, another drive
letter or a share of the same disk. A path whose place cannot be told is not written to. Test: scripts/test_own_files.py.
"""
import asyncio
import os
import re
from dataclasses import dataclass
from typing import Optional

from core.constants import DATA_DIR

# The file tools that write, and where each names its path.
WRITES = {"Write": "file_path", "Edit": "file_path", "MultiEdit": "file_path", "NotebookEdit": "notebook_path"}
OUTSIDE, WORK, TAB, SKILL, STORE = "outside", "work", "tab", "skill", "store"
_STRICT = (OUTSIDE, WORK, TAB, SKILL, STORE)
# A tab's own server files, edited by hand and from chats: nothing the app decides by.
_WORK_FOLDERS = ("minecraft_servers",)

REFUSED = ("Not allowed: {path} is in Kairos's own data folder, or in the app's folder around it. File tools write nothing there "
           "except generated files, the person's own tabs, the vault and a bot's own folders. Use the Kairos tool for it, ask the "
           "person to change it in Kairos, or work in a folder outside.")
UNCLEAR = "Not allowed: Kairos cannot tell where {path} leads. Use the file's ordinary full path."
# How long the disk may take to say where a path leads: less than Claude Code waits for its hook (60 seconds).
ANSWER_SECONDS = 20


@dataclass(frozen=True)
class Place:
    kind: str
    path: str = ""
    slug: str = ""
    relative: str = ""      # a skill's file, from the skill's folder, with "/"
    unclear: bool = False   # a STORE because nobody can tell where the path leads


# -- where a path leads ------------------------------------------------------------------------------------------------

def _tidy(path: str) -> str:
    """The name Windows itself would use: no \\\\?\\ prefix, no dots or spaces at the end of a part, no stream after a colon.
    ValueError for a device's name: only a drive letter or a share after such a prefix is a place that can be compared."""
    if os.name != "nt":
        return path
    path = path.replace("/", "\\")
    if path[:4] in ("\\\\?\\", "\\\\.\\"):
        path = "\\\\" + path[8:] if path[4:8].upper() == "UNC\\" else path[4:]
        if not re.match(r"[A-Za-z]:\\|\\\\[^\\]+\\[^\\]", path):
            raise ValueError("a device's name in a path")
    if re.match(r"\\+\?+(\\|$)|\\\\+\.(\\|$)", path):
        raise ValueError("a device's name in a path")
    drive, rest = os.path.splitdrive(path)
    parts = [part if part in (".", "..") else part.split(":", 1)[0].rstrip(". ") for part in rest.split("\\")]
    return drive + "\\".join(parts)


def _other_door(path: str) -> bool:
    """A way to this computer's disk that asking the disk does not show: the drives as WSL sees them (/mnt/c), and a Mac's
    /.vol, which names a file by its number."""
    return bool(re.match(r"(?i)\\\\wsl(\$|\.localhost)[. ]*\\(.*\\)?mnt\\(host\\)?[a-z](\\|$)", path) or re.match(r"(?i)/+\.vol(/|$)", path))


def _readings(path: str, cwd: str) -> list[str]:
    """What a file tool may take this text for: as written and, on Windows, a shell's /c/Users for C:\\Users."""
    path = path.strip()
    if "\0" in path:
        raise ValueError("a null character in a path")
    found = [path]
    if os.name == "nt":
        shell = re.match(r"^[\\/](?:(?:cygdrive|mnt)[\\/])?([A-Za-z])(?=[\\/]|$)", path)
        if shell:
            found.append(shell.group(1) + ":\\" + path[shell.end():].lstrip("\\/"))
    for one in found:       # as given: joined to a folder, a device's name looks like any other
        _tidy(one)
    found = [_tidy(os.path.join(cwd or os.getcwd(), os.path.expanduser(one))) for one in found]
    if any(_other_door(os.path.normpath(one)) for one in found):        # before the disk is asked: that would start WSL
        raise ValueError("another door to the disk")
    return found


def _under(path: str, root: str) -> Optional[list[str]]:
    """The parts of `path` below `root` ([] for the root itself), or None. By name, then by asking the disk whether a
    folder above it is that very folder: that settles letter case, a share and a second drive letter."""
    parts = []
    here = os.path.abspath(path)
    top = os.path.abspath(root)
    wanted = os.path.normcase(top)
    try:
        there = os.stat(top)
    except OSError:
        there = None
    while True:
        if os.path.normcase(here) == wanted:
            return parts[::-1]
        if there is not None:
            try:
                if os.path.samestat(os.stat(here), there):
                    return parts[::-1]
            except (OSError, ValueError):
                pass
        above, name = os.path.split(here)
        if above == here:
            return None
        parts.append(name)
        here = above


def _work_roots(vault: str, agent_id: Optional[str]) -> list[str]:
    """The folders inside the data folder where work is done. One that would hold the app's stores as well is not one."""
    from core import accounts, image_gen
    from services import bot_memory_store, skills_service
    from services.agent_service import agents_dir
    roots = [os.path.join(DATA_DIR, name) for name in _WORK_FOLDERS]
    try:
        roots += [image_gen.generated_files_dir(), *([vault] if vault else [])]
        if agent_id:
            roots += [os.path.join(agents_dir(), agent_id), str(bot_memory_store.workspace(agent_id))]
        stores = [skills_service.skills_dir(), accounts.path("permissions.json")]
    except (accounts.NoAccount, ValueError):
        return []
    return [root for root in roots if all(_under(os.path.realpath(store), os.path.realpath(root)) is None for store in stores)]


def _judge(path: str, vault: str, agent_id: Optional[str]) -> Place:
    from core import accounts, custom_tabs
    from services import skills_service
    if _other_door(path):
        return Place(STORE, path, unclear=True)
    try:
        parts = _under(path, skills_service.skills_dir())
    except accounts.NoAccount:
        parts = None
    if parts is not None:
        slug = parts[0].lower() if parts else ""
        if len(parts) > 1 and skills_service._VALID_SLUG_RE.fullmatch(slug):
            return Place(SKILL, path, slug, "/".join(parts[1:]))
        return Place(STORE, path)
    if _under(path, custom_tabs.USER_TABS_DIR):
        return Place(TAB, path)
    if _under(path, DATA_DIR) is None:
        # The desktop app keeps the window's sign-ins and settings beside its data folder.
        browse = os.environ.get("JARVIS_BROWSE_DIR")
        shell = os.path.dirname(os.path.abspath(browse)) if browse else None
        if shell and os.path.normcase(shell) == os.path.normcase(os.path.dirname(os.path.abspath(DATA_DIR))) \
                and _under(path, shell) is not None:
            return Place(STORE, path)
        return Place(OUTSIDE, path)
    if any(_under(path, root) for root in _work_roots(vault, agent_id)):
        return Place(WORK, path)
    return Place(STORE, path)


def place(tool: str, args: dict, *, cwd: str, vault: str = "", agent_id: Optional[str] = None) -> Place:
    """What this call of a file tool would write to. OUTSIDE for a tool that writes no file, and for every other folder."""
    if tool not in WRITES or not isinstance(args, dict):
        return Place(OUTSIDE)
    try:
        return _reached(tool, args, cwd, vault, agent_id)
    except (OSError, ValueError):       # a path nobody can follow (a null character, a loop of links) is not written to
        return Place(STORE, str(args.get(WRITES[tool]))[:300], unclear=True)


async def find(tool: str, args: dict, **where) -> Place:
    """`place` for a running server: the disk is asked in a thread, since a share that is away can take minutes to say so.
    The call waits for the answer, and one that does not come in time is a no."""
    if tool not in WRITES:
        return Place(OUTSIDE)
    try:
        return await asyncio.wait_for(asyncio.to_thread(place, tool, args, **where), ANSWER_SECONDS)
    except asyncio.TimeoutError:
        return Place(STORE, str(args.get(WRITES[tool]))[:300], unclear=True)


def _reached(tool: str, args: dict, cwd: str, vault: str, agent_id: Optional[str]) -> Place:
    found = Place(OUTSIDE)
    for path in {value for value in (args.get(WRITES[tool]), args.get("file_path"), args.get("path"))
                 if isinstance(value, str) and value.strip()}:
        for text in _readings(path, cwd):
            # A tool may take ".." off before it follows a link, or after: both ends count, and the stricter one decides.
            ends = [_judge(os.path.realpath(one), vault, agent_id) for one in {text, os.path.normpath(text)}]
            named = _judge(os.path.normpath(text), vault, agent_id)
            # The name alone counts where it leads out of the data folder (a store or a skill that is a link itself).
            if named.kind == SKILL or named.kind == STORE and all(end.kind == OUTSIDE for end in ends):
                ends.append(named)
            found = max([found, *ends], key=lambda one: _STRICT.index(one.kind))
    return found


def refusal(found: Place) -> Optional[str]:
    return (UNCLEAR if found.unclear else REFUSED).format(path=found.path) if found.kind == STORE else None


# -- a skill -----------------------------------------------------------------------------------------------------------

def _after(tool: str, args: dict, path: str) -> str:
    """The whole text the file has once this call has run. ValueError when that cannot be said."""
    if tool == "Write":
        text = args.get("content")
        if not isinstance(text, str):
            raise ValueError("content must be text")
        return text
    if tool not in ("Edit", "MultiEdit"):
        raise ValueError("a notebook in a skill is saved with save_skill")
    text = ""
    if os.path.lexists(path):
        with open(path, encoding="utf-8", newline="") as handle:
            text = handle.read().replace("\r\n", "\n")
    edits = [args] if tool == "Edit" else args.get("edits")
    if not isinstance(edits, list) or not edits:
        raise ValueError("there is nothing to change")
    for edit in edits:
        old, new = (edit.get("old_string"), edit.get("new_string")) if isinstance(edit, dict) else (None, None)
        if not isinstance(old, str) or not isinstance(new, str):
            raise ValueError("old_string and new_string must be text")
        old, new = old.replace("\r\n", "\n"), new.replace("\r\n", "\n")
        if not old:
            if text:
                raise ValueError("old_string is empty, but the file is not")
            text = new
        elif old not in text:
            raise ValueError("old_string is not in the file; read it again and use its exact text")
        elif edit.get("replace_all") is True:
            text = text.replace(old, new)
        elif text.count(old) > 1:
            raise ValueError("old_string is in the file more than once")
        else:
            text = text.replace(old, new, 1)
    return text


async def review_skill(found: Place, tool: str, args: dict, *, surface: str, is_admin: bool, taint=None,
                       agent_id: Optional[str] = None, bot_context: Optional[dict] = None):
    """save_skill's own question for a file tool's change of a skill: the gate's Decision, or None when save_skill would
    not ask either (a new skill, a clean scan, a turn that read nothing from outside) and the ordinary gate goes on."""
    from core import permissions, tab_folders
    from core.store_schema import safe_path
    from core.tool_registry import _BUILDER_CHOICES
    from services import skill_curator, skills_service
    deny = lambda why: permissions.Decision("deny", f"Not saved: {why}")  # noqa: E731
    if not is_admin:
        return deny("skills are changed in an admin's chat.")
    try:
        folder = os.path.dirname(skills_service._skill_path(found.slug))
        relative = "SKILL.md" if found.relative.lower() == "skill.md" else safe_path(found.relative)
        exists = os.path.lexists(folder)
        before = tab_folders.fingerprint(folder, user=False)[0] if exists else None
        text = _after(tool, args, os.path.join(folder, *relative.split("/")))
        refused = None
        try:
            scan = (skill_curator.check_import(found.slug, text) if relative == "SKILL.md" else
                    skill_curator.check_import(found.slug, "", supporting_files={relative: text.encode("utf-8")}))
            report = scan["report"]
        except skill_curator.SkillImportRefused as problem:
            refused, report = problem, problem.report
        if refused and not refused.needs_confirmation:
            return deny("dangerous skills are blocked by the import policy.\n" + report)
        tainted = bool(taint and taint.tainted)
        review = bool(refused or exists or tainted)
        if not review and not agent_id:
            return None
        hold = "\n".join(filter(None, ("The safety scan marked this skill caution." if refused else "",
                                      "It replaces a skill, and the old version is not kept." if exists else "")))
        changes = [args] if tool == "Edit" else args.get("edits") if tool == "MultiEdit" else []
        decision = await permissions.decide(
            surface=surface, tool="save_skill",
            arguments={"name": found.slug, "file": relative, "replace": exists,
                       **({"changes": [{key: one.get(key) for key in ("old_string", "new_string")} for one in changes]} if changes else {}),
                       "content": text},
            title=("Change" if exists else "Save") + f" skill {found.slug}",
            description=(f"This turn read {taint.reason}.\n" if tainted else "") + f"{tool} {relative}\n" + report,
            is_admin=is_admin, agent_id=agent_id, force_prompt=review, choices=_BUILDER_CHOICES if review else None,
            bot_context={**(bot_context or {}), "hold": hold, "tainted": tainted})
        # The yes belongs to the skill that was shown, not to one that changed while the question waited.
        now = tab_folders.fingerprint(folder, user=False)[0] if os.path.lexists(folder) else None
        if decision.behavior == "allow" and now != before:
            permissions.finish_bot_call(decision, agent_id, "Not saved: the skill changed during review.")
            permissions.hand_back(decision)
            return deny("the skill changed during review. Try again.")
        return decision
    except (ValueError, OSError) as problem:
        return deny(f"{problem}.")
