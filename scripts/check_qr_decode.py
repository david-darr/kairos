"""Decode QR matrices with OpenCV and compare them with the text they came from.

Run: python scripts/check_qr_decode.py <folder>
The folder holds name.pgm images (written by scripts/test_qr_code.cjs) and an
expected.json mapping each name to the exact text. Exit 0 when every image
decodes to its text, 1 on any mismatch, and 77 (skipped) when cv2 is missing.
"""
import json
import sys
from pathlib import Path


def read_pgm(path: Path):
    import numpy as np
    raw = path.read_bytes()
    head = raw.split(b"\n", 3)  # P5 / width height / 255 / data
    width, height = map(int, head[1].split())
    return np.frombuffer(head[3], dtype=np.uint8).reshape(height, width)


def main(folder: Path) -> int:
    try:
        import cv2  # noqa: F401
        import numpy  # noqa: F401
    except ImportError:
        print("SKIP: cv2 is not installed, QR decode check not run")
        return 77
    import cv2
    expected = json.loads((folder / "expected.json").read_text(encoding="utf-8"))
    detector = cv2.QRCodeDetector()
    bad = 0
    for name, text in sorted(expected.items()):
        image = read_pgm(folder / f"{name}.pgm")
        got, _, _ = detector.detectAndDecode(image)
        ok = got == text
        bad += not ok
        print(f"{'ok  ' if ok else 'FAIL'} {name} ({len(text)} chars)" + ("" if ok else f": got {got!r}"))
    print(f"{len(expected) - bad}/{len(expected)} round-tripped")
    return 1 if bad else 0


if __name__ == "__main__":
    sys.exit(main(Path(sys.argv[1])))
