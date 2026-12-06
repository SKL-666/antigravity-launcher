# 参考项目与开源致谢存档

本文档记录 `antigravity-launcher` 迭代过程中直接复用或参考设计思路的开源项目、对应版本与许可证、在本项目中的落地点，以及未采纳/已裁剪部分的取舍原因，方便后续维护与溯源。

---

## 1. Antigravity-Chinese-Localization（上游复用）

- **仓库**：https://github.com/antigravity-cn-community/Antigravity-Chinese-Localization
- **许可证**：MIT License（完整许可证副本已随上游文件保留于 `vendor/antigravity-cn/LICENSE`）
- **使用方式**：直接复用核心词库与防误翻 DOM 翻译构建器，并支持在线拉取更新至 `~/.config/antigravity-launcher/vendor/antigravity-cn`。
- **落地点**：
  - `vendor/antigravity-cn/`（内置兜底词库与 `dom-translator.js` / `build-injection.js`）
  - `plugins/i18n-cdp/payload.js`、`plugins/i18n-cdp/update-dict.js`、`plugins/i18n-cdp/auto-update-worker.js`

---

## 2. deepseek-harness（v2.1 工程底座与架构治理参考）

- **仓库**：https://github.com/deepseek-ai/deepseek-harness
- **许可证**：MIT License
- **参考版本**：`4b399c39`（2026-11-22）
- **借鉴并落地的设计**：
  - 原子文件锁与死进程残留锁接管：`kernel/lock.js`
  - 有界滚动日志、半行自愈与崩溃诊断：`kernel/journal.js`、`kernel/recovery.js`
  - macOS 登录 Shell 环境捕获与杂讯剥离：`kernel/login-shell-env.js`
  - 分层差量配置、CLI `--patch` 叠加、字段来源追踪（`dump-config`）与受损配置修复（`sanitize-config`）：`kernel/config.js`
  - 插件前置 `engines`/`platforms` 门禁、`provides`/`inject`/`optionalInject` 拓扑依赖注入与 `required` 插件失败回滚：`kernel/plugin-loader.js`、`kernel/runtime.js`、`kernel/version.js`
  - 自动化静态架构门禁（manifest 导出一致性 + 零未注释空 `catch` 块）：`tests/run-gates.js`

---

## 3. antigravity-context-viewer（v2.2 / v2.3 运行态细节与安全护栏参考）

- **仓库**：https://github.com/PolarBearJo/antigravity-context-viewer
- **许可证**：MIT License
- **参考版本**：`4b2026d`（2026-12-03，`v0.9.5`）
- **借鉴并落地的设计**：
  - 日志与崩溃报告中的凭据/Token/邮箱自动脱敏：`kernel/journal.js`
  - 嵌套宿主环境变量清理（防套娃剥离 `ELECTRON_RUN_AS_NODE` 与 `ANTIGRAVITY_*`）：`kernel/runtime.js`、`bin/build-app.sh`
  - `DevToolsActivePort` 自动发现与候选端口回退：`plugins/i18n-cdp/cdp-watcher.js`
  - 内置 `plugin://` iframe 白名单与零 DOM 扫描 macOS 系统通知汉化：`plugins/i18n-cdp/cdp-watcher.js`、`plugins/i18n-cdp/notification-i18n.js`
  - 基于内容哈希的词库热更新（免重启窗口）与伴侣自动退让协议（检测到外部整页汉化插件时让出 DOM 翻译仅保留通知汉化）：`plugins/i18n-cdp/payload.js`
  - 测试模式隔离护栏（禁止写入非临时路径与探测真实用户 CDP）：`kernel/test-guard.js`
  - 官方 `~/.gemini/config/hooks.json` `PreToolUse` 安全审批护栏思路（并已按 Antigravity 官方 `hooks.md` 协议重写，严格使用 `"allow" | "deny" | "force_ask"` 与空 stdout 放行）：`plugins/native-guardrails/`
  - 上下文查看器、模型配额圆环、Token 热力图与多账号 OAuth 切换池核心运行时（MIT，已剔除宿主/通知汉化并作为内置插件统一托管）：`vendor/context-meter/`、`plugins/context-meter/`
- **已评估后物理剔除的部分**：
  - **内置宿主界面汉化与 macOS 通知汉化（`i18n/`、`live-i18n.js`、`macos-notification-i18n.js`）**：版本滞后于 `i18n-cdp` 自动追更的最新词库且存在双重包裹风险，已物理删除，统一由 `plugins/i18n-cdp/` 负责。
  - **macOS `launchd` 开机常驻自启（`autostart.js`、`host-guard.js`）**：日常直接通过 `Antigravity 中文启动器.app` 随开随启、退出即销毁，常驻后台收益低且多占进程，已移除。
  - **三档托管防幻觉全局规则（`global-rules.js`）**：与个人已有全局规则重叠，已移除。
  - **旧版非标 `PreToolUse` AutoGuard（`meter-autoguard.js`、`autoguard/`）**：统一由符合官方协议的 `plugins/native-guardrails/` 接管，已移除。
