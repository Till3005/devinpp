#!/bin/sh
set -eu
ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
APP_DIR="${DEVINPP_APP:-/Applications/Devin++.app}"
APP_NAME="Devin++"
BINARY="$APP_DIR/Contents/MacOS/$APP_NAME"
VERSION=$(sed -n 's/.*"version":[[:space:]]*"\([^"]*\)".*/\1/p' "$ROOT/package.json" | head -1)

# gracefully quit any running unified app AND legacy duplicate menubar app
osascript -e 'tell application id "ai.devinpp.app" to quit' >/dev/null 2>&1 || true
osascript -e 'tell application id "ai.devinpp.menubar" to quit' >/dev/null 2>&1 || true
for _pid in $(pgrep -f "/Contents/MacOS/Devin..$" 2>/dev/null || true); do
  kill "$_pid" 2>/dev/null || true
done
for _pid in $(pgrep -f "/Contents/MacOS/Devin.. Menu$" 2>/dev/null || true); do
  kill "$_pid" 2>/dev/null || true
done
sleep 0.3

mkdir -p "$APP_DIR/Contents/MacOS" "$APP_DIR/Contents/Resources"
swiftc -O -framework AppKit -framework WebKit "$ROOT/scripts/devinpp-app.swift" -o "$BINARY"

if [ -f "$ROOT/design/devinpp-app-icon.icns" ]; then
  cp "$ROOT/design/devinpp-app-icon.icns" "$APP_DIR/Contents/Resources/Devinpp.icns"
elif [ -f "$ROOT/design/Devinpp.icns" ]; then
  cp "$ROOT/design/Devinpp.icns" "$APP_DIR/Contents/Resources/Devinpp.icns"
elif [ -f "$ROOT/scripts/make-devinpp-icon.mjs" ]; then
  node "$ROOT/scripts/make-devinpp-icon.mjs" >/dev/null 2>&1 || true
  [ -f "$ROOT/design/Devinpp.icns" ] && cp "$ROOT/design/Devinpp.icns" "$APP_DIR/Contents/Resources/Devinpp.icns" || true
fi
ICON_LINE=""
if [ -f "$APP_DIR/Contents/Resources/Devinpp.icns" ]; then
  ICON_LINE="  <key>CFBundleIconFile</key><string>Devinpp</string>"
fi
cat > "$APP_DIR/Contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleExecutable</key><string>$APP_NAME</string>
  <key>CFBundleIdentifier</key><string>ai.devinpp.app</string>
  <key>CFBundleName</key><string>$APP_NAME</string>
  <key>CFBundleDisplayName</key><string>Devin++</string>
  <key>CFBundlePackageType</key><string>APPL</string>
$ICON_LINE
  <key>CFBundleShortVersionString</key><string>$VERSION</string>
  <key>CFBundleURLTypes</key>
  <array>
    <dict>
      <key>CFBundleURLName</key><string>ai.devinpp.app</string>
      <key>CFBundleURLSchemes</key>
      <array><string>devinpp</string></array>
    </dict>
  </array>
  <key>LSUIElement</key><true/>
  <key>LSMinimumSystemVersion</key><string>12.0</string>
  <key>NSHighResolutionCapable</key><true/>
</dict>
</plist>
PLIST
codesign --force --sign - "$APP_DIR" >/dev/null 2>&1 || true
touch "$APP_DIR" 2>/dev/null || true

# installing to the real /Applications path: remove the obsolete duplicate menu app
if [ "$APP_DIR" = "/Applications/Devin++.app" ] && [ -d "/Applications/Devin++ Menu.app" ]; then
  rm -rf "/Applications/Devin++ Menu.app" 2>/dev/null || mv "/Applications/Devin++ Menu.app" "$HOME/.Trash/Devin++ Menu.app" 2>/dev/null || true
fi
printf '%s\n' "$APP_DIR"
