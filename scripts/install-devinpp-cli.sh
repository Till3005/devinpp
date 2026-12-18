#!/bin/sh
set -eu
ROOT=$(CDPATH= cd -- "$(dirname "$0")/.." && pwd)
. "$(dirname "$0")/resolve-node24.sh"
NODE24=$(resolve_node24) || { echo 'error: Node.js >= 24 binary not found' >&2; exit 1; }
write_wrapper() {
  target="$1/devinpp"
  rm -f "$target"
  cat > "$target" <<WRAP
#!/bin/sh
exec "$NODE24" "$ROOT/src/cli.ts" "\$@"
WRAP
  chmod +x "$target"
  printf '%s\n' "$target"
}
for dir in /opt/homebrew/bin /usr/local/bin "$HOME/.local/bin"; do
  if [ -d "$dir" ] && [ -w "$dir" ]; then
    write_wrapper "$dir"
    exit 0
  fi
  if [ "$dir" = "$HOME/.local/bin" ]; then
    mkdir -p "$dir"
    write_wrapper "$dir"
    exit 0
  fi
done
echo 'error: no writable PATH bin directory found' >&2
exit 1
