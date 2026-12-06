# Antigravity 中文启动器（v2 · 微内核 + 一切皆插件）

专为 macOS 设计的 Google Antigravity 轻量一键启动器，采用 **“极简微内核 + 一切皆插件（Everything-as-a-Plugin）”** 架构，零外部 npm 依赖，全程不改动 `/Applications/Antigravity.app` 与官方代码签名。

## 架构概览

- **微内核 (`kernel/`)**：只负责配置加载与自动迁移、插件发现与启停、生命周期钩子管线（`onInit` / `beforeLaunch` / `onAlreadyRunning` / `onEnvBuild` / `onArgsBuild` / `afterLaunch` / `onCheck` / `onCommand`）以及单插件异常隔离降级。
- **一切皆插件 (`plugins/`)**：
  1. **`proxy`**（优先级 `10`）：通过 macOS `scutil --proxy` 自动读取系统代理（HTTP/HTTPS/SOCKS5 及绕过列表），未开启时回退配置文件默认值，自动注入大小写代理环境变量与 Chromium 代理参数。
  2. **`app-updater`**（优先级 `15`）：启动时通过官方结构化 JSON 清单后台自动检查并升级 `agy` CLI；桌面端默认交由官方内置 `Squirrel.Mac` 完成签名增量自更新（手动执行 `update-app --apply` 时仍支持下载官方 DMG 验签替换）。
  3. **`i18n-cdp`**（优先级 `30`）：通过本机 CDP 调试端口热注入开源社区 [Antigravity-Chinese-Localization](https://github.com/antigravity-cn-community/Antigravity-Chinese-Localization)（MIT 协议）词库与防误翻 DOM 引擎，支持词库热更新、零 DOM 扫描 macOS 原生通知汉化、伴侣自动退让协议，以及客户端内部更新/自重启后的单次免弹窗自动重挂，正常关闭客户端后守护进程自动销毁。
  4. **`context-meter`**（优先级 `40`）：复用 `i18n-cdp` 调试端口与系统代理，免改盘挂载精简版上下文查看器、模型 5H/7D 剩余配额圆环、Token 热力图与多账号 OAuth 切换池（已物理移除其自带宿主汉化、通知汉化、常驻自启与旧护栏，客户端退出后本地桥接进程自动销毁）。
  5. **`native-guardrails`**（优先级 `50`）：基于 Antigravity 官方 `~/.gemini/config/hooks.json` 提供 `PreToolUse` 智能审批安全护栏（隔离写入 `antigravity-launcher-autoguard` 分组，不改动已有其他 Hook 分组）。

## 快速使用

- **从源码构建应用包**：克隆仓库后运行 `bash bin/build-app.sh`，即会在项目根目录生成自包含的 `Antigravity 中文启动器.app`（可拖入 `/Applications` 或 Dock）。
- **日常启动**：双击 `Antigravity 中文启动器.app`。每次启动自动加载代理和中文汉化，并在后台检查词库与 Antigravity 更新。
- **手动检查/立即更新反重力**：双击 `检查并更新反重力.command`。
- **手动更新汉化词库**：双击 `更新汉化词库.command`。
- **编辑配置**：双击 `打开配置文件.command`（配置文件位于 `~/.config/antigravity-launcher/config.json`）。

## 命令行子命令（微内核 + 插件注册）

```bash
# 查看微内核、已注册服务与全部插件健康状态（不启动客户端）
node --no-warnings bin/launcher.js check

# 预览分层合并后的最终配置及每个字段的来源层（default / user-patch / cli-patch）
node --no-warnings bin/launcher.js dump-config

# 临时叠加一个测试配置层
node --no-warnings bin/launcher.js --patch /path/to/overlay.json check

# 安全模式启动原版 Antigravity（跳过全部插件）
node --no-warnings bin/launcher.js --safe-mode

# 损坏配置一键备份并重置为纯净差量模板
node --no-warnings bin/launcher.js sanitize-config

# 列出已发现的全部插件、服务依赖图与兼容状态
node --no-warnings bin/launcher.js plugins

# 检查/更新反重力桌面端与 agy CLI
node --no-warnings bin/launcher.js update-app
node --no-warnings bin/launcher.js update-app --apply

# 在线更新汉化词库
node --no-warnings bin/launcher.js update-dict

# 查看/手动挂载/停止上下文用量看板与多账号池伴侣
node --no-warnings bin/launcher.js meter status
node --no-warnings bin/launcher.js meter attach
node --no-warnings bin/launcher.js meter stop

# Antigravity 官方 PreToolUse 智能审批护栏（隔离写入 hooks.json）
node --no-warnings bin/launcher.js autoguard status
node --no-warnings bin/launcher.js autoguard enable
node --no-warnings bin/launcher.js autoguard disable

# 运行静态架构门禁与全量单元测试（自动启用测试隔离护栏）
node --no-warnings tests/run-gates.js && node --no-warnings tests/run-tests.js
```

## 扩展自定义插件

把新插件文件夹放入 `~/.config/antigravity-launcher/plugins/<your-plugin>/`（包含 `manifest.json` 和 `index.js`），下次启动自动发现加载，无需改动内核代码。

## 参考项目与开源致谢

本项目借鉴或复用的开源仓库、版本与设计取舍统一存档在 [REFERENCES.md](./REFERENCES.md)。
