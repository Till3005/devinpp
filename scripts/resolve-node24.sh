#!/bin/sh
# Prints the highest-priority Node >= 24 binary path, or nothing.
# shellcheck disable=SC2086
resolve_node24() {
  if command -v node >/dev/null 2>&1; then
    major=$(node -e 'process.stdout.write(process.versions.node.split(".")[0])' 2>/dev/null || echo 0)
    if [ "$major" -ge 24 ] 2>/dev/null; then
      command -v node
      return 0
    fi
  fi
  best=""
  bestkey=0
  for candidate in \
    "$HOME"/.nvm/versions/node/v3*/bin/node \
    "$HOME"/.nvm/versions/node/v2[4-9]*/bin/node \
    /opt/homebrew/bin/node \
    /usr/local/bin/node \
    "$HOME/.volta/bin/node" \
    "$HOME"/.fnm/node-versions/v3*/installation/bin/node \
    "$HOME"/.fnm/node-versions/v2[4-9]*/installation/bin/node; do
    if [ -x "$candidate" ]; then
      verkey=$("$candidate" -e 'const p=process.versions.node.split(".").map(Number);process.stdout.write(String(p[0]*100000+p[1]*1000+p[2]))' 2>/dev/null || echo 0)
      major=$((verkey / 100000))
      if [ "$major" -ge 24 ] 2>/dev/null; then
        if [ -z "$best" ] || [ "$verkey" -gt "$bestkey" ]; then
          best="$candidate"
          bestkey="$verkey"
        fi
      fi
    fi
  done
  if [ -n "$best" ]; then
    printf '%s\n' "$best"
    return 0
  fi
  return 1
}
if [ "${1:-}" = "--print" ]; then
  resolve_node24
fi
