#!/usr/bin/env bash
# Regenerates screenshots/*.png from the UI's demo mode (the pages opened outside the extension) with
# headless Firefox. Usage: tools/screenshots.sh
set -euo pipefail
root="$(cd "$(dirname "$0")/.." && pwd)"
work="$(mktemp -d "${TMPDIR:-$HOME/tmp}/aishell-shots.XXXXXX")"
trap 'kill "$server" 2>/dev/null; rm -rf "$work"' EXIT
(cd "$root/extension" && exec python3 -m http.server 8797 --bind 127.0.0.1 >/dev/null 2>&1) & server=$!
sleep 1
shoot() { # name width height
  rm -rf "$work/profile"; mkdir -p "$work/profile"
  firefox --headless -no-remote -profile "$work/profile" --window-size="$2,$3" \
    --screenshot "$root/screenshots/$1.png" "http://127.0.0.1:8797/src/ui/$1.html" >/dev/null 2>&1
}
mkdir -p "$root/screenshots"
shoot popup 300 480
shoot ask 440 460
shoot export 460 650
shoot talk 820 560
