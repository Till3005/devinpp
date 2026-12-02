#!/bin/sh
set -eu
ROOT=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
cd "$ROOT"
if ! command -v node >/dev/null 2>&1; then
  echo "error: Node.js >= 24 is required" >&2
  exit 1
fi
node -e "const major=Number(process.versions.node.split('.')[0]); if (major < 24) { console.error('error: Node.js >= 24 is required'); process.exit(1) }"
if [ ! -d node_modules ]; then npm ci; fi
node src/cli.ts setup "$@"
node src/cli.ts doctor
