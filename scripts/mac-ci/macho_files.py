"""Every Mach-O program inside a Mac app, one path per line (mac-plan-v2 H1, 2026-12-09).

    python3 macho_files.py <Kairos.app>

Used by .github/workflows/build-macos.yml to check that each one carries the hardened runtime and a secure
timestamp, which notarization needs; tested on Windows by scripts/test_mac_host.py. Read by magic number, not by
name, since Python's native modules (.so) and the Claude Code binary have no common extension. Symbolic links are
skipped (the target is listed where it lives).
"""
import os
import struct
import sys

THIN = {0xFEEDFACE, 0xFEEDFACF, 0xCEFAEDFE, 0xCFFAEDFE}
FAT = {0xCAFEBABE, 0xCAFEBABF}


def is_macho(path: str) -> bool:
    try:
        with open(path, "rb") as handle:
            head = handle.read(8)
    except OSError:
        return False
    if len(head) < 4:
        return False
    magic = struct.unpack(">I", head[:4])[0]
    if magic in THIN:
        return True
    if magic in FAT and len(head) >= 8:
        # 0xCAFEBABE also opens a Java class file, where the next word is a version number (45 or more); a universal
        # binary holds only a few architectures.
        return 0 < struct.unpack(">I", head[4:8])[0] < 20
    return False


def macho_files(root: str) -> list[str]:
    found = []
    for folder, _dirs, files in os.walk(root):
        for name in files:
            path = os.path.join(folder, name)
            if not os.path.islink(path) and is_macho(path):
                found.append(path)
    return sorted(found)


if __name__ == "__main__":
    if len(sys.argv) != 2:
        print(__doc__)
        sys.exit(2)
    for item in macho_files(sys.argv[1]):
        print(item)
