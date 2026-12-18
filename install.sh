#!/bin/sh
set -eu
ROOT=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
cd "$ROOT"
. "$ROOT/scripts/resolve-node24.sh"
NODE24=$(resolve_node24) || { echo "error: Node.js >= 24 is required" >&2; exit 1; }
if [ ! -d node_modules ]; then
  PATH="$(dirname "$NODE24"):$PATH" npm ci
fi
"$NODE24" src/cli.ts setup "$@"
"$NODE24" src/cli.ts doctor
