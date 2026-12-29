#!/bin/sh
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
APP_NAME="GemHUD"
BUILD_DIR="$SCRIPT_DIR/build"
APP_BUNDLE="$BUILD_DIR/$APP_NAME.app"
CONTENTS="$APP_BUNDLE/Contents"
MACOS_DIR="$CONTENTS/MacOS"
RESOURCES_DIR="$CONTENTS/Resources"

echo "[gemhud] Building native macOS Floating HUD ($APP_NAME.app)..."
rm -rf "$APP_BUNDLE"
mkdir -p "$MACOS_DIR" "$RESOURCES_DIR"

SDK_PATH="$(xcrun --show-sdk-path)"
swiftc \
  -O \
  -target arm64-apple-macos13.0 \
  -sdk "$SDK_PATH" \
  -framework AppKit \
  -framework SwiftUI \
  -framework Carbon \
  -framework UserNotifications \
  -o "$MACOS_DIR/$APP_NAME" \
  "$SCRIPT_DIR"/Sources/*.swift

cat > "$CONTENTS/Info.plist" << 'EOF'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleName</key>
  <string>GemHUD</string>
  <key>CFBundleDisplayName</key>
  <string>GemHUD</string>
  <key>CFBundleIdentifier</key>
  <string>dev.gemhud.app</string>
  <key>CFBundleVersion</key>
  <string>0.2.0</string>
  <key>CFBundleShortVersionString</key>
  <string>0.2.0</string>
  <key>CFBundlePackageType</key>
  <string>APPL</string>
  <key>CFBundleExecutable</key>
  <string>GemHUD</string>
  <key>LSMinimumSystemVersion</key>
  <string>13.0</string>
  <key>LSUIElement</key>
  <true/>
  <key>NSHighResolutionCapable</key>
  <true/>
</dict>
</plist>
EOF

# Ad-hoc sign so macOS notifications & Gatekeeper local launch work cleanly
codesign --force --deep --sign - "$APP_BUNDLE" >/dev/null 2>&1 || true

APP_SIZE="$(du -sh "$APP_BUNDLE" | awk '{print $1}')"
echo "[gemhud] Built successfully: $APP_BUNDLE ($APP_SIZE)"
echo "[gemhud] Launch with: open \"$APP_BUNDLE\""
