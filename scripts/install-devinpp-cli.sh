#!/bin/sh
set -eu
ROOT=$(CDPATH= cd -- "$(dirname "$0")/.." && pwd)
for dir in /opt/homebrew/bin /usr/local/bin "$HOME/.local/bin"; do
  if [ -d "$dir" ] && [ -w "$dir" ]; then
    ln -sf "$ROOT/src/cli.ts" "$dir/devinpp"
    printf '%s\n' "$dir/devinpp"
    exit 0
  fi
  if [ "$dir" = "$HOME/.local/bin" ]; then
    mkdir -p "$dir"
    ln -sf "$ROOT/src/cli.ts" "$dir/devinpp"
    printf '%s\n' "$dir/devinpp"
    exit 0
  fi
done
echo 'error: no writable PATH bin directory found' >&2
exit 1
