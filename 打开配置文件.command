#!/bin/bash
set -euo pipefail

PROJECT_DIR="$(cd "$(dirname "$0")" && pwd)"
CONFIG_DIR="$HOME/.config/antigravity-launcher"
CONFIG_FILE="$CONFIG_DIR/config.json"

mkdir -p "$CONFIG_DIR"
if [ ! -f "$CONFIG_FILE" ]; then
  cp "$PROJECT_DIR/config.default.json" "$CONFIG_FILE"
fi

echo "配置文件路径: $CONFIG_FILE"
open -t "$CONFIG_FILE"
