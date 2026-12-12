#!/bin/sh
set -eu
ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
TARGET="$HOME/.config/devinpp/plugins"
BIN="${DEVIN_BIN:-/Applications/Devin.app/Contents/Resources/app/extensions/windsurf/devin/bin/devin}"
mkdir -p "$TARGET"
mkdir -p "$HOME/.config/devinpp"
cp "$ROOT/scripts/devinpp-hook.mjs" "$HOME/.config/devinpp/devinpp-hook.mjs"
chmod +x "$HOME/.config/devinpp/devinpp-hook.mjs"
rm -rf "$TARGET/devinpp-context-guard"
cp -R "$ROOT/plugins/devinpp-context-guard" "$TARGET/"
"$BIN" plugins remove devinpp-context-guard --local --yes >/dev/null 2>&1 || true
"$BIN" plugins install "$TARGET/devinpp-context-guard" --local --yes
"$BIN" rules show context-pressure >/dev/null
echo "installed devinpp-context-guard; official devin rules show context-pressure succeeds"
