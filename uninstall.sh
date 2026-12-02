#!/bin/sh
set -eu
ROOT=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
cd "$ROOT"
node src/cli.ts service uninstall || true
printf '%s\n' 'daemon service removed; config, ledgers and /Applications/Devin++.app were left in place'
printf '%s\n' 'remove /Applications/Devin++.app manually if you also want to remove the launcher'
