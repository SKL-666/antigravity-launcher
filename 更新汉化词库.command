#!/bin/bash
set -euo pipefail

PROJECT_DIR="$(cd "$(dirname "$0")" && pwd)"
NODE_BIN=""

for cand in \
  "/opt/homebrew/bin/node" \
  "/usr/local/bin/node" \
  "$HOME/.local/share/fnm/aliases/default/bin/node" \
  "$(command -v node 2>/dev/null || true)"; do
  if [ -n "$cand" ] && [ -x "$cand" ]; then
    NODE_BIN="$cand"
    break
  fi
done

if [ -z "$NODE_BIN" ]; then
  echo "未找到 Node.js，请确认已安装 Node.js >= 22。"
  read -r -p "按回车键退出..."
  exit 1
fi

"$NODE_BIN" --no-warnings "$PROJECT_DIR/bin/launcher.js" update-dict
echo ""
read -r -p "按回车键关闭窗口..."
