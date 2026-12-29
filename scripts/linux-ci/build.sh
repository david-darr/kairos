#!/bin/bash
# Build Kairos for Linux, on Linux, for the processor it runs on: scripts/linux-ci/build.sh [AppImage] [deb] [rpm]
# Run it in a clean git checkout. Files land in dist/. Nothing is published.
set -euo pipefail
cd "$(dirname "$0")/../.."
[ "$(uname -s)" = Linux ] || { echo "this builds on Linux only" >&2; exit 1; }
[ $# -gt 0 ] || set -- AppImage deb rpm
case "$(uname -m)" in x86_64) cpu=--x64 ;; aarch64) cpu=--arm64 ;; *) echo "no Linux build for $(uname -m)" >&2; exit 1 ;; esac
# Asked for here: the packager itself notices only after minutes of packing.
need="git node npm python3"
case " $* " in *" deb "*) need="$need xz ar" ;; esac
case " $* " in *" rpm "*) need="$need rpmbuild" ;; esac
for tool in $need; do command -v "$tool" >/dev/null || { echo "missing: $tool (xz-utils, binutils and rpm hold xz, ar and rpmbuild)" >&2; exit 1; }; done
python3 scripts/build_runtime.py
cd electron
[ -d node_modules/electron-builder ] || npm ci --no-audit --no-fund
npx --no-install electron-builder --linux "$@" "$cpu" --publish never
ls -l ../dist | grep -E 'AppImage|\.deb|\.rpm|latest' 
