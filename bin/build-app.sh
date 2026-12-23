#!/bin/bash
set -euo pipefail

PROJECT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
APP_NAME="Antigravity 中文启动器.app"
VERSION="$(node -p "require(process.argv[1]).LAUNCHER_VERSION" "$PROJECT_DIR/kernel/version.js")"
APP_DIR="$PROJECT_DIR/$APP_NAME"
CONTENTS_DIR="$APP_DIR/Contents"
MACOS_DIR="$CONTENTS_DIR/MacOS"
RESOURCES_DIR="$CONTENTS_DIR/Resources"

echo "正在构建 $APP_NAME (微内核 + 插件架构)..."
rm -rf "$APP_DIR"
mkdir -p "$MACOS_DIR" "$RESOURCES_DIR/bin"

# Copy self-contained microkernel + plugins + vendor into Contents/Resources
cp -R "$PROJECT_DIR/kernel" "$RESOURCES_DIR/kernel"
cp -R "$PROJECT_DIR/plugins" "$RESOURCES_DIR/plugins"
mkdir -p "$RESOURCES_DIR/vendor"
cp -R "$PROJECT_DIR/vendor/antigravity-cn" "$RESOURCES_DIR/vendor/"
cp "$PROJECT_DIR/bin/launcher.js" "$RESOURCES_DIR/bin/launcher.js"
cp "$PROJECT_DIR/config.default.json" "$RESOURCES_DIR/config.default.json"

# Prefer standalone launcher icon; fallback to Antigravity icon if absent
CUSTOM_ICON="$PROJECT_DIR/assets/AppIcon.icns"
SOURCE_ICON="/Applications/Antigravity.app/Contents/Resources/icon.icns"
if [ -f "$CUSTOM_ICON" ]; then
  cp "$CUSTOM_ICON" "$RESOURCES_DIR/AppIcon.icns"
elif [ -f "$SOURCE_ICON" ]; then
  cp "$SOURCE_ICON" "$RESOURCES_DIR/AppIcon.icns"
fi

cat > "$CONTENTS_DIR/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleName</key>
  <string>Antigravity 中文启动器</string>
  <key>CFBundleDisplayName</key>
  <string>Antigravity 中文启动器</string>
  <key>CFBundleIdentifier</key>
  <string>local.antigravity.cn-launcher</string>
  <key>CFBundleVersion</key>
  <string>${VERSION}</string>
  <key>CFBundleShortVersionString</key>
  <string>${VERSION}</string>
  <key>CFBundlePackageType</key>
  <string>APPL</string>
  <key>CFBundleExecutable</key>
  <string>AntigravityLauncher</string>
  <key>CFBundleIconFile</key>
  <string>AppIcon</string>
  <key>LSMinimumSystemVersion</key>
  <string>12.0</string>
  <key>LSUIElement</key>
  <true/>
  <key>NSHighResolutionCapable</key>
  <true/>
</dict>
</plist>
PLIST

cat > "$MACOS_DIR/AntigravityLauncher" <<'EXEC'
#!/bin/bash
set -euo pipefail

# Strip inherited Electron / nested Antigravity session env vars when invoked from an embedded terminal
unset ELECTRON_RUN_AS_NODE || true
unset ANTIGRAVITY_AGENT ANTIGRAVITY_CONVERSATION_ID ANTIGRAVITY_LS_ADDRESS ANTIGRAVITY_CSRF_TOKEN ANTIGRAVITY_PROJECT_ID ANTIGRAVITY_VSCODE_HOST ANTIGRAVITY_CLI_ALIAS || true

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
RESOURCES_DIR="$(cd "$SCRIPT_DIR/../Resources" && pwd)"

find_node() {
  local candidates=(
    "/opt/homebrew/bin/node"
    "/usr/local/bin/node"
    "$HOME/.local/share/fnm/aliases/default/bin/node"
    "$HOME/.volta/bin/node"
    "$HOME/.asdf/shims/node"
    "$HOME/.mise/shims/node"
  )

  if [ -d "$HOME/.local/share/fnm/node-versions" ]; then
    while IFS= read -r p; do
      candidates+=("$p")
    done < <(ls -1d "$HOME/.local/share/fnm/node-versions"/*/installation/bin/node 2>/dev/null | sort -Vr)
  fi
  if [ -d "$HOME/.nvm/versions/node" ]; then
    while IFS= read -r p; do
      candidates+=("$p")
    done < <(ls -1d "$HOME/.nvm/versions/node"/*/bin/node 2>/dev/null | sort -Vr)
  fi

  local path_node
  path_node="$(command -v node 2>/dev/null || true)"
  if [ -n "$path_node" ]; then
    candidates+=("$path_node")
  fi

  for bin in "${candidates[@]}"; do
    if [ -x "$bin" ]; then
      local ver major
      ver="$("$bin" -v 2>/dev/null || true)"
      major="${ver#v}"
      major="${major%%.*}"
      if [[ "$major" =~ ^[0-9]+$ ]] && [ "$major" -ge 22 ]; then
        echo "$bin"
        return 0
      fi
    fi
  done

  return 1
}

NODE_BIN="$(find_node || true)"
if [ -z "$NODE_BIN" ]; then
  /usr/bin/osascript -e 'display dialog "未检测到 Node.js (>= 22)。请通过 Homebrew (brew install node) 或 fnm 安装 Node.js 后重试。" with title "Antigravity 中文启动器" buttons {"好"} default button "好"' >/dev/null 2>&1 || true
  exit 1
fi

exec "$NODE_BIN" --no-warnings "$RESOURCES_DIR/bin/launcher.js" "$@"
EXEC

chmod +x "$MACOS_DIR/AntigravityLauncher"
if [ -x "/usr/bin/codesign" ]; then
  /usr/bin/codesign --force --deep --sign - --identifier "local.antigravity.cn-launcher" "$APP_DIR"
  /usr/bin/codesign --verify --deep --strict "$APP_DIR"
fi
touch "$APP_DIR"

echo "✅ 已构建: $APP_DIR"
