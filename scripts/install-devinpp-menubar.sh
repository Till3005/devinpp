#!/bin/sh
set -eu
ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
APP_DIR="${DEVINPP_MENUBAR_APP:-/Applications/Devin++ Menu.app}"
APP_NAME="Devin++ Menu"
BINARY="$APP_DIR/Contents/MacOS/$APP_NAME"
VERSION=$(sed -n 's/.*"version":[[:space:]]*"\([^"]*\)".*/\1/p' "$ROOT/package.json" | head -1)
osascript -e 'tell application id "ai.devinpp.menubar" to quit' >/dev/null 2>&1 || true
for _pid in $(pgrep -f "/Contents/MacOS/Devin\+\+ Menu$" 2>/dev/null || true); do
  kill "$_pid" 2>/dev/null || true
done
sleep 0.3
mkdir -p "$APP_DIR/Contents/MacOS" "$APP_DIR/Contents/Resources"
swiftc -O -framework AppKit -framework WebKit "$ROOT/scripts/devinpp-menubar.swift" -o "$BINARY"
if [ -f "$ROOT/design/Devinpp.icns" ]; then
  cp "$ROOT/design/Devinpp.icns" "$APP_DIR/Contents/Resources/Devinpp.icns"
elif [ -f "$ROOT/design/devinpp-app-icon.icns" ]; then
  cp "$ROOT/design/devinpp-app-icon.icns" "$APP_DIR/Contents/Resources/Devinpp.icns"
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
  <key>CFBundleIdentifier</key><string>ai.devinpp.menubar</string>
  <key>CFBundleName</key><string>$APP_NAME</string>
  <key>CFBundlePackageType</key><string>APPL</string>
$ICON_LINE
  <key>CFBundleShortVersionString</key><string>$VERSION</string>
  <key>CFBundleURLTypes</key>
  <array>
    <dict>
      <key>CFBundleURLName</key><string>ai.devinpp.menubar</string>
      <key>CFBundleURLSchemes</key>
      <array><string>devinpp</string></array>
    </dict>
  </array>
  <key>LSUIElement</key><true/>
</dict>
</plist>
PLIST
codesign --force --sign - "$APP_DIR" >/dev/null 2>&1 || true
printf '%s\n' "$APP_DIR"
