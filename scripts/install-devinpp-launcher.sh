#!/bin/sh
set -eu
ROOT=$(CDPATH= cd -- "$(dirname "$0")/.." && pwd)
ICON="$ROOT/design/devinpp-app-icon.icns"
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
  <key>CFBundleShortVersionString</key><string>0.1</string>
  <key>CFBundleVersion</key><string>1</string>
  <key>LSMinimumSystemVersion</key><string>12.0</string>
</dict>
</plist>
PLIST
cat > "$APP/Contents/MacOS/Devin++" <<'LAUNCHER'
#!/bin/sh
PORT="${DEVINPP_CDP_PORT:-9222}"
exec /Applications/Devin.app/Contents/MacOS/Devin "--remote-debugging-port=$PORT" "$@"
LAUNCHER
chmod +x "$APP/Contents/MacOS/Devin++"
touch "$APP"
printf '%s\n' "$APP"
