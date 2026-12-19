#!/bin/sh
# unified into install-devinpp-app.sh (single /Applications/Devin++.app); kept as delegating alias
set -eu
DEVINPP_APP="${DEVINPP_MENUBAR_APP:-${DEVINPP_APP:-/Applications/Devin++.app}}" exec sh "$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)/install-devinpp-app.sh"
