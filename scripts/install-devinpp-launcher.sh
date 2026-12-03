#!/bin/sh
set -eu
ROOT=$(CDPATH= cd -- "$(dirname "$0")/.." && pwd)
ICON="$ROOT/design/devinpp-app-icon.icns"
VERSION=$(ROOT="$ROOT" node -p "JSON.parse(require('fs').readFileSync(process.env.ROOT + '/package.json','utf8')).version")
APP="/Applications/Devin++.app"
if [ ! -f "$ICON" ]; then
  node "$ROOT/scripts/make-devinpp-icon.mjs" >/dev/null
fi
mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources"
cp "$ICON" "$APP/Contents/Resources/Devinpp.icns"
cat > "$APP/Contents/Info.plist" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleExecutable</key><string>Devin++</string>
  <key>CFBundleIconFile</key><string>Devinpp.icns</string>
  <key>CFBundleIdentifier</key><string>ai.devinpp.launcher</string>
  <key>CFBundleName</key><string>Devin++</string>
  <key>CFBundleDisplayName</key><string>Devin++</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>__VERSION__</string>
  <key>CFBundleVersion</key><string>__VERSION__</string>
  <key>LSMinimumSystemVersion</key><string>12.0</string>
</dict>
</plist>
PLIST
sed -i '' "s/__VERSION__/$VERSION/g" "$APP/Contents/Info.plist"
clang -O2 -Wall -Wextra -o "$APP/Contents/MacOS/Devin++" "$ROOT/scripts/devinpp-launcher.c"
chmod +x "$APP/Contents/MacOS/Devin++"
codesign --force --sign - "$APP" >/dev/null 2>&1 || true
touch "$APP"
printf '%s\n' "$APP"
