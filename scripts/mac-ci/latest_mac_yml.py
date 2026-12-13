"""latest-mac.yml, the feed electron-updater reads on a Mac (mac-plan-v2 H1, 2026-12-09). Used by
.github/workflows/build-macos.yml; tested on Windows by scripts/test_mac_host.py.

    python3 latest_mac_yml.py refresh <latest-mac.yml> <file>   set that file's sha512 and size (after stapling the DMG)
    python3 latest_mac_yml.py check <latest-mac.yml> <folder>    the feed names the zip, and every file it names is in
                                                                 <folder> with the same sha512 and size

electron-builder writes the feed before the workflow signs, notarizes and staples the DMG, which changes the DMG's
bytes; refresh keeps its entry true. A Mac install updates from the zip, never the DMG: check fails unless `path:`
names the zip. Plain text edits on electron-builder's own simple layout; no YAML library on the runner is needed.
"""
import base64
import hashlib
import os
import re
import sys


def sha512(path: str) -> str:
    digest = hashlib.sha512()
    with open(path, "rb") as handle:
        for block in iter(lambda: handle.read(1 << 20), b""):
            digest.update(block)
    return base64.b64encode(digest.digest()).decode("ascii")


def entries(text: str) -> list[dict]:
    """The `files:` list as [{"url", "sha512", "size"}]."""
    found, current = [], None
    for line in text.splitlines():
        start = re.match(r"^\s*-\s+url:\s*(.+?)\s*$", line)
        if start:
            current = {"url": start.group(1).strip("'\"")}
            found.append(current)
            continue
        field = re.match(r"^\s{4,}(sha512|size):\s*(.+?)\s*$", line)
        if field and current is not None:
            current[field.group(1)] = field.group(2).strip("'\"")
        elif not line.startswith(" "):
            current = None
    return found


def top(text: str, key: str) -> str | None:
    match = re.search(rf"^{key}:\s*(.+?)\s*$", text, re.M)
    return match.group(1).strip("'\"") if match else None


def refresh(text: str, name: str, digest: str, size: int) -> str:
    """The feed with `name`'s sha512 and size replaced, in the files list and, if `path:` names it, at the top."""
    lines, inside, changed = text.splitlines(keepends=True), False, False
    for i, line in enumerate(lines):
        start = re.match(r"^\s*-\s+url:\s*(.+?)\s*$", line)
        if start:
            inside = start.group(1).strip("'\"") == name
            continue
        if not line.startswith(" "):
            inside = False
        if inside and re.match(r"^\s{4,}sha512:", line):
            lines[i] = re.sub(r"sha512:.*", f"sha512: {digest}", line.rstrip("\r\n")) + "\n"
            changed = True
        elif inside and re.match(r"^\s{4,}size:", line):
            lines[i] = re.sub(r"size:.*", f"size: {size}", line.rstrip("\r\n")) + "\n"
    if not changed:
        raise ValueError(f"{name} is not in the feed")
    out = "".join(lines)
    if top(out, "path") == name:
        out = re.sub(r"^sha512:.*$", f"sha512: {digest}", out, count=1, flags=re.M)
    return out


def problems(text: str, folder: str) -> list[str]:
    found = []
    path = top(text, "path")
    listed = entries(text)
    if not path or not path.endswith(".zip"):
        found.append(f"path: names {path!r}, not the zip (a Mac updates from the zip)")
    if not any(e["url"].endswith(".zip") for e in listed):
        found.append("the files list has no zip")
    for entry in listed:
        file = os.path.join(folder, os.path.basename(entry["url"]))
        if not os.path.isfile(file):
            found.append(f"{entry['url']} is named but not built")
            continue
        if entry.get("sha512") != sha512(file):
            found.append(f"{entry['url']}: sha512 does not match the file")
        if str(entry.get("size")) != str(os.path.getsize(file)):
            found.append(f"{entry['url']}: size does not match the file")
    by_url = {e["url"]: e for e in listed}
    if path in by_url and top(text, "sha512") != by_url[path].get("sha512"):
        found.append("the top sha512 is not the zip's")
    return found


def main(argv: list[str]) -> int:
    if len(argv) == 4 and argv[1] == "refresh":
        yml, file = argv[2], argv[3]
        with open(yml, encoding="utf-8") as handle:
            text = handle.read()
        text = refresh(text, os.path.basename(file), sha512(file), os.path.getsize(file))
        with open(yml, "w", encoding="utf-8", newline="\n") as handle:
            handle.write(text)
        print(f"latest-mac.yml: {os.path.basename(file)} refreshed")
        return 0
    if len(argv) == 4 and argv[1] == "check":
        with open(argv[2], encoding="utf-8") as handle:
            text = handle.read()
        found = problems(text, argv[3])
        for problem in found:
            print(f"::error::latest-mac.yml: {problem}")
        if not found:
            print(f"latest-mac.yml: version {top(text, 'version')}, updates from {top(text, 'path')}, "
                  f"{len(entries(text))} files match what was built")
        return 1 if found else 0
    print(__doc__)
    return 2


if __name__ == "__main__":
    sys.exit(main(sys.argv))
