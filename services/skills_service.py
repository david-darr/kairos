"""Skills: disk-backed SKILL.md files (frontmatter + body), managed in Tool Store.
Matches the pattern researched from Odysseus (specs/memory-skills.md)
— portable, user-editable procedure files, not a bespoke DB table.

Public GitHub SKILL.md imports use this service's community scan and
provenance path. Auto-extraction from conversations remains out of scope.

A skill that cannot be read (not UTF-8, an unreadable file) fails closed
(roadmap phase 6, 2026-10-06): list_skills() gives it an `error` and no
content, and get_skill() refuses it, so no model is offered it, and the rest
still work. Before this, one such file made list_skills() raise, which took
every skill away from every model and emptied Tool Store's list.
"""
import hashlib
import logging
import os
import re
import shutil
from pathlib import Path
from typing import Optional

from core import accounts, atomic_io
from core.constants import BASE_DIR

logger = logging.getLogger(__name__)

SKILLS_DIR = None  # test override; normally the current account's skills folder


def skills_dir() -> str:
    return SKILLS_DIR or accounts.path("skills")

# Skills that ship with the app (David's ask 2026-09-03). They live here
# rather than in data/skills because data/ is deliberately excluded from
# packaged builds (it holds credentials and chat history), so anything
# seeded there in development would never reach a real download.
SKILL_TEMPLATES_DIR = os.path.join(BASE_DIR, "skill_templates")

# Before seed hashes were tracked, this exact bundled text was shipped.
# Normalize line endings only: even a small user edit must prevent refresh.
_LEGACY_SEED_HASHES = {
    # Every shipped version (git log of skill_templates/build-custom-tab), plus
    # the pre-bundling 2026-09-07 draft that early installs already had under
    # this slug, which seeding then refused to overwrite.
    "build-custom-tab": {"612116a1f3ca6a1bf6760249e93ef2a161dd5daa3437b35d10bfc60139e4f7f5",  # before the hooks look, changes and change (2026-12-28)
                         "dd57db64550b8ddee3dba0cd981361b8ae21c360ea4278170f33a28327056f08",  # before a change said its kind (2026-12-28)
                         "ec771febe1422125b0af03dc9d66d6a7bd0b3791c2662fd4608390726ddf90d9",  # before studio_style_over (2026-12-25)
                         "03c1257f57a539273364ad8446d96435750ea1aa6e41517c79d99a97ef5e9dd7",  # before the drawn shots and a film's own direction (2026-12-25)
                         "2e459cbbd108357049d07012394179879f859b286de0844a181d4b30852dda10", "6f526b0412d6f8bc24ea4fae31d0c081590fa2cd78a250348364b4aedc2b876b",  # before current_account (2026-12-24)
                         "9d04a12ce94b0ffe548fcb34b781fc2adf93a598239f277fda6668858716d81a",  # before the phone preview and starter
                         "d1d13eec9c36c3d719ae3356daf1b732d8e06ad54bef89ca32ea566b947db4c1",  # before model_efforts, chat_set_effort, chat_attach_files (2.4.0)
                         "5f44bec885b403612b8ac26b33691520963a96d4a032ac8c6d7e20df65a742a4",  # before the Home card moved to build-home-card (2026-11-17)
                         "d8b2798ebd65997fa039e6c9682ba2f711cccdd529739ffc8a335672b2bc1471",  # before video_narration_peaks (2026-11-10)
                         "5c25edf522860b764fe9287895aea9508da5a2332a3097a5a3aa39b1513bd3af",  # before per-account tab data (2026-11-06)
                         "cb601557a8d3156a08a2a10d5f6a753ca075e16c36259925250ffccfb77fd125",  # before the video tab_api (2026-11-04)
                         "9208f6c1ecd88727c39e4da118b643adda15ab4d6b9fcff5be2ffe91c678ac50",
                         "b3099ef75916ad7fcb0ad94ede4e39f268db52d6bb6ea261172dc60c38940a60",
                         "3a9fe0fa1ecda46b4c6a9ef85249d97656896d04148959b52adb7578af88d1d9",
                         "e60c90b88115d35ce33364de4bc943dfdd2adf83ad80556a5fcd3a7065513319",
                         "c12313f03035060c100ceac976653c6c1ccbe8f759285a44925b700009141cb2",
                         "ce52b531d9813c5fa122cc2b35ae511d4c2525ec4d5639d97411a072eea9946d",
                         "0cc72be9661ec969572f1798c43b4d5e2b23d0bcd8f2de90a19dea18f5f034d4",
                         "8b1bddc0bc7b11179d6924554256729111040bdd557681cc7433ced0adeac5f1",
                         "fd9fec6a9f627cd3122677e93cadb37546ff61415c196cc8b3279a6b06af1d0a",
                         "6184fef0a857854cc41a80000b40e99d7acad2b954925c7d385c12c07e58722e",
                         "871bc7888ee8971db04e5b4531d6a37059d795f9ccf2fde58257f6aae0d0bd29",
                         "2efef0b84946f9e46ce967951471a970d398db897615e0d2947bd57016f93fc6",
                         "fe77475737f2078cd9ec0d050caf53540d12291421e444dfc7b5ea9d29330478",
                         "ba3448f160f4069ec4c931c7332fc4a5e7f578bee94dddacd51230798cb4378a",  # before the 2.4.0 feature, model task and style pin reads
                         "6296df109093c7530eb3edc6338ba5819e60dc6e613916b0349377e408a1e79a",  # before the 2.4.0 storyboard reads
                         "75c810ab347277b1b9a9db69f5cd20e23e42c6b4d88d182af5228b62071713f1",  # before the Studio reads (references, jobs, capability probe)
                         "cc72726c61b91205362661f1eb92abaaf2fd3c309efc77216a43d5020792bc48"},  # before Studio's cancel, retry and starting style
}


def _seed_hash(path: str) -> str:
    return hashlib.sha256(_read(path).encode("utf-8")).hexdigest()

_FRONTMATTER_RE = re.compile(r"^---\n(.*?)\n---\n(.*)$", re.DOTALL)

_SLUG_RE = re.compile(r"[^a-z0-9_-]+")
# Hermes's skill-name rule. A slug becomes a directory name, so it must never
# carry a separator or a dot: "..\\..\\x" used to reach a SKILL.md outside the
# skills folder through the API and the model's read_skill tool.
_VALID_SLUG_RE = re.compile(r"[a-z0-9][a-z0-9_-]*")


def _slugify(name: str) -> str:
    slug = name.strip().lower().replace(" ", "-")
    slug = _SLUG_RE.sub("", slug).lstrip("-")
    if not slug:
        raise ValueError("skill name produces an empty slug")
    return slug


def _skill_path(slug: str) -> str:
    """The one place a slug becomes a path, so the one place it is checked."""
    if not isinstance(slug, str) or not _VALID_SLUG_RE.fullmatch(slug):
        raise ValueError(f"invalid skill name: {slug!r}")
    return os.path.join(skills_dir(), slug, "SKILL.md")


class SkillUnreadable(ValueError):
    """A SKILL.md that cannot be read as text."""


class SkillRefused(SkillUnreadable):
    """A SKILL.md that is there, but could not be opened now."""


def _read(path: str) -> str:
    try:
        return atomic_io.read_text(path)
    except UnicodeDecodeError:
        raise SkillUnreadable("its SKILL.md is not UTF-8 text")
    except OSError as e:
        raise SkillRefused(f"its SKILL.md could not be opened ({e.strerror or e})")


def _frontmatter_value(frontmatter: str, key: str) -> str:
    for line in (frontmatter or "").splitlines():
        if line.startswith(f"{key}:"):
            return line.split(":", 1)[1].strip().strip("'\"")
    return ""


def _parse(raw: str) -> dict:
    match = _FRONTMATTER_RE.match(raw)
    if not match:
        return {"description": "", "body": raw.strip()}
    frontmatter_text, body = match.groups()
    description = ""
    lines = frontmatter_text.splitlines()
    for i, line in enumerate(lines):
        if not line.startswith("description:"):
            continue
        value = line.split(":", 1)[1].strip()
        # YAML block scalar ("description: |" / ">") — the real text is the
        # indented lines that follow, not the marker. The bundled humanizer
        # skill uses this form, and without handling it the skill manager
        # showed its description as a literal "|".
        if value in ("|", ">", "|-", ">-"):
            collected = []
            for follow in lines[i + 1:]:
                if follow.strip() and not follow.startswith((" ", "\t")):
                    break  # dedented — next frontmatter key
                collected.append(follow.strip())
            value = " ".join(p for p in collected if p)
        description = value
        break
    return {"description": description, "body": body.strip(), "frontmatter": frontmatter_text}


def _render(description: str, body: str, frontmatter: str = "") -> str:
    """Rebuild a SKILL.md, keeping any frontmatter keys the app doesn't model.

    This used to emit only `description`, which silently destroyed everything
    else the moment a skill was saved or re-imported — `name`, `license`,
    `version`, `allowed-tools` and anything else. Found live on the bundled
    humanizer skill, whose MIT `license:` line disappeared after an edit.
    The app understands one key; it has no business deleting the rest.
    """
    other = []
    if frontmatter:
        skipping_block = False
        for line in frontmatter.splitlines():
            is_continuation = line.startswith((" ", "\t")) or not line.strip()
            if skipping_block and is_continuation:
                continue  # a block-scalar description's indented lines
            skipping_block = False
            if line.startswith("description:"):
                # Dropped here and re-emitted below with the new value.
                if line.split(":", 1)[1].strip() in ("|", ">", "|-", ">-"):
                    skipping_block = True
                continue
            other.append(line)

    lines = [f"description: {description}"] + other
    return "---\n" + "\n".join(lines) + "\n---\n\n" + body.strip() + "\n"


def seed_default_skills() -> list[str]:
    """Copy the bundled skills into the user's skills folder on first run.

    Tracked per-slug in settings rather than "copy if the folder is missing":
    a user who deletes a bundled skill means it, and resurrecting it on every
    launch would be the app arguing with them. Each slug is therefore only
    ever seeded once. Refresh SKILL.md only while it still matches the last
    seed (or a known old bundled copy); never replace edits or resurrect deletions.

    Seeds every account (each has its own skills folder); the first admin's
    account keeps its tracking in the install settings, every other account
    in its own settings. Returns the slugs actually seeded this call.
    """
    seeded = []
    for account_id in accounts.all_accounts():
        with accounts.as_account(account_id):
            for slug in _seed_account(account_id):
                if slug not in seeded:
                    seeded.append(slug)
    return seeded


def _seed_account(account_id: str) -> list[str]:
    from core import settings as settings_store

    if not os.path.isdir(SKILL_TEMPLATES_DIR):
        return []

    is_first = account_id == accounts.local_account()

    def read(key):
        return (settings_store.get_setting(key) if is_first
                else settings_store.get_account_setting(key, account_id))

    already = set(read("seeded_skills") or [])
    hashes = dict(read("seeded_skill_hashes") or {})
    old_hashes = hashes.copy()
    seeded = []
    for slug in sorted(os.listdir(SKILL_TEMPLATES_DIR)):
        template_dir = os.path.join(SKILL_TEMPLATES_DIR, slug)
        if not os.path.isdir(template_dir):
            continue
        target_dir = os.path.join(skills_dir(), slug)
        try:
            src_skill = os.path.join(template_dir, "SKILL.md")
            dst_skill = os.path.join(target_dir, "SKILL.md")
            template_hash = _seed_hash(src_skill)
            if slug in already:
                if not os.path.isfile(dst_skill):
                    continue  # A deletion is deliberate.
                current_hash = _seed_hash(dst_skill)
                known = _LEGACY_SEED_HASHES.get(slug, set()) | {hashes.get(slug), template_hash}
                if current_hash in known:
                    if current_hash != template_hash:
                        shutil.copy2(src_skill, dst_skill)
                        logger.info("skills_service: refreshed bundled skill '%s'", slug)
                    hashes[slug] = template_hash
                continue
            os.makedirs(target_dir, exist_ok=True)
            for source_dir, dirs, filenames in os.walk(template_dir, followlinks=False):
                dirs[:] = [name for name in dirs if name != "__pycache__"
                           and not _linked(Path(source_dir) / name)]
                for filename in filenames:
                    src = Path(source_dir) / filename
                    relative = src.relative_to(template_dir)
                    dst = Path(target_dir) / relative
                    # Never follow links or clobber user files, including guides.
                    if _linked(src) or _link_within(skills_dir(), dst):
                        continue
                    if not dst.exists():
                        dst.parent.mkdir(parents=True, exist_ok=True)
                        shutil.copy2(src, dst)
            seeded.append(slug)
            if _seed_hash(dst_skill) == template_hash:
                hashes[slug] = template_hash
            from services import skill_curator
            skill_curator.record(slug, skill_curator.BUNDLED)
        except (OSError, SkillUnreadable):
            logger.exception("skills_service: couldn't seed bundled skill '%s'", slug)

    if seeded or hashes != old_hashes:
        fields = {"seeded_skills": sorted(already | set(seeded)), "seeded_skill_hashes": hashes}
        if is_first:
            settings_store.update_settings(**fields)
        else:
            settings_store.update_account_settings(account_id, **fields)
    if seeded:
        logger.info("skills_service: seeded bundled skills %s", ", ".join(seeded))
    return seeded


def _linked(path):
    return path.is_symlink() or getattr(path, "is_junction", lambda: False)()


def _link_within(root, path) -> bool:
    """A link at root or anywhere below it on the way to path. Links above root are the system's (macOS's /var ->
    /private/var) and are not refused (core/links.py link_within)."""
    from core.links import link_within
    return link_within(root, path, lambda part: _linked(Path(part)))


def read_supporting_file(slug: str, relative: str) -> str:
    """Read one text reference inside an approved skill, without link escapes."""
    skill_root = Path(_skill_path(slug)).parent
    if (not isinstance(relative, str) or not relative or "\\" in relative
            or relative.startswith("/") or ":" in relative
            or any(part in {"", ".", ".."} for part in relative.split("/"))):
        raise ValueError("Use a relative path inside the skill")
    target = skill_root / relative
    if target.suffix.lower() not in {".md", ".txt", ".json"}:
        raise ValueError("Only text reference files can be read with read_skill")
    if _link_within(skills_dir(), target) or not target.resolve().is_relative_to(skill_root.resolve()):
        raise ValueError("Skill references cannot contain links or escape their folder")
    if not target.is_file() or target.stat().st_size > 400000:
        raise ValueError("Skill reference is missing or exceeds the text limit")
    return _read(str(target))


def list_skills() -> list[dict]:
    from core import addons
    if not os.path.isdir(skills_dir()):
        return []
    skills = []
    for slug in sorted(os.listdir(skills_dir())):
        # A folder the app could not have created (dotfiles, hand-made names)
        # is skipped rather than failing the whole listing.
        if not _VALID_SLUG_RE.fullmatch(slug) or not addons.skill_available(slug):
            continue
        path = _skill_path(slug)
        if os.path.exists(path):
            try:
                parsed = _parse(_read(path))
            except SkillUnreadable as e:
                skills.append({"slug": slug, "description": "", "error": f"Can't be read: {e}."})
                continue
            skills.append({"slug": slug, "description": parsed["description"],
                           "version": _frontmatter_value(parsed.get("frontmatter", ""), "version") or None})
    return skills


def get_skill(slug: str) -> Optional[dict]:
    path = _skill_path(slug)
    if not os.path.exists(path):
        return None
    return {"slug": slug, **_parse(_read(path))}


def create_skill(name: str, description: str, body: str) -> dict:
    slug = _slugify(name)
    path = _skill_path(slug)
    if os.path.exists(path):
        raise FileExistsError(f"skill '{slug}' already exists")
    os.makedirs(os.path.dirname(path), exist_ok=True)
    atomic_io.write_text_atomic(path, _render(description, body))
    from services import skill_curator
    skill_curator.record(slug, skill_curator.USER)
    return {"slug": slug, "description": description, "body": body}


def update_skill(slug: str, description: str, body: str) -> dict:
    path = _skill_path(slug)
    if not os.path.exists(path):
        raise FileNotFoundError(f"no such skill: {slug}")
    # Read the existing frontmatter first so keys the app doesn't model
    # (name, license, version, ...) survive the write. A file that is no text
    # has none worth keeping: saving over it is how it gets fixed. One that
    # is only held by another program has: the save is refused.
    try:
        existing = _parse(_read(path))
    except SkillRefused:
        raise
    except SkillUnreadable:
        existing = {}
    atomic_io.write_text_atomic(path, _render(description, body, existing.get("frontmatter", "")))
    return {"slug": slug, "description": description, "body": body}


def import_skill(filename: str, raw_content: str, confirmed: bool = False, *,
                 name: str | None = None, origin: str | None = None,
                 replace: bool = True, source: str = "imported", supporting_files=None) -> dict:
    """Import local file text or a fetched community SKILL.md.

    Local imports may replace an existing skill; URL installs set replace=False
    so an online source cannot silently overwrite a user's skill.
    If the file already has SKILL.md-shaped frontmatter, its description is
    used; otherwise the whole file becomes the body with no description.

    An imported file is untrusted: it is scanned before anything is written
    (services/skill_curator.py), and skill_curator.SkillImportRefused is
    raised if the scan does not allow it. ``confirmed`` is the user's
    explicit "import anyway" after seeing a caution report; it never
    overrides a dangerous verdict.
    """
    from services import skill_curator
    if source not in (skill_curator.IMPORTED, skill_curator.RECORDED):
        raise ValueError("imports must have an untrusted source")
    name = name or os.path.splitext(os.path.basename(filename))[0]
    parsed = _parse(raw_content)
    slug = _slugify(name)
    path = _skill_path(slug)
    rendered = _render(parsed["description"], parsed["body"], parsed.get("frontmatter", ""))
    scan = skill_curator.check_import(slug, rendered, confirmed=confirmed, supporting_files=supporting_files)
    if supporting_files is not None:
        import uuid
        from pathlib import Path
        from core import tab_folders
        from core.store_schema import safe_path
        destination = Path(path).parent
        if tab_folders.is_link(skills_dir()) or tab_folders.is_link(str(destination)):
            raise ValueError("Skill destination cannot be a link")
        if destination.exists():
            tab_folders.code_files(str(destination), user=False)
            if not replace:
                raise FileExistsError(f"skill '{slug}' already exists")
        os.makedirs(skills_dir(), exist_ok=True)
        staged = Path(skills_dir()) / (".install-" + uuid.uuid4().hex)
        backup = Path(skills_dir()) / (".previous-" + uuid.uuid4().hex)
        staged.mkdir()
        try:
            (staged / "SKILL.md").write_text(rendered, encoding="utf-8")
            for relative, content in supporting_files.items():
                safe_path(relative)
                target = staged.joinpath(*relative.split("/"))
                target.parent.mkdir(parents=True, exist_ok=True)
                target.write_bytes(content)
            if destination.exists():
                os.rename(destination, backup)
            try:
                os.rename(staged, destination)
            except OSError:
                if backup.exists():
                    os.rename(backup, destination)
                raise
        finally:
            for folder in (staged, backup):
                if folder.exists():
                    shutil.rmtree(folder)
    else:
        os.makedirs(os.path.dirname(path), exist_ok=True)
        with open(path, "w" if replace else "x", encoding="utf-8") as f:
            f.write(rendered)
    skill_curator.record(slug, source, origin=origin or os.path.basename(filename))
    return {"slug": slug, "description": parsed["description"], "body": parsed["body"],
            "scan": scan["verdict"]}


def delete_skill(slug: str) -> bool:
    """Remove a skill from this account; False when it does not exist here."""
    path = _skill_path(slug)
    if not os.path.exists(path):
        return False
    from core import tab_folders
    # Bundle files share the same checked folder as SKILL.md.
    tab_folders.code_files(os.path.dirname(path), user=False)
    skill_dir = os.path.dirname(path)
    shutil.rmtree(skill_dir)
    from services import skill_curator
    skill_curator.forget(slug)
    return True
