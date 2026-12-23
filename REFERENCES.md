# 参考项目与开源致谢存档

本文档记录 `antigravity-launcher` 迭代过程中直接复用、参考设计思路或考虑运行态共存兼容的开源项目，对应版本与许可证、在本项目中的落地点，以及未采纳/已剔除部分的取舍原因，方便后续维护与溯源。

---

## 1. Antigravity-Chinese-Localization（上游复用）

- **仓库**：https://github.com/antigravity-cn-community/Antigravity-Chinese-Localization
- **许可证**：MIT License（完整许可证副本已随上游文件保留于 `vendor/antigravity-cn/LICENSE`）
- **使用方式**：随包保留上游 [v2.42.0 的修订 ba43abe](https://github.com/antigravity-cn-community/Antigravity-Chinese-Localization/commit/ba43abe3275b036cd9de41e9e698771e0e1da38a)。`plugins/i18n-cdp/vendor.js` 校验内置引擎并解析词库数据。在线仅接收词条，更新内置引擎时须同步核对许可证、修订信息、哈希和页面保护规则。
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
  - 基于内容哈希的词库热更新（免重启窗口）与伴侣自动退让协议（检测到外部整页汉化插件时让出 DOM 翻译仅保留通知汉化）：`plugins/i18n-cdp/payload.js`、`plugins/i18n-cdp/cdp-watcher.js`
  - 测试模式隔离护栏（禁止写入非临时路径与探测真实用户 CDP）：`kernel/test-guard.js`
- **已评估后物理剔除的部分**：
  - **内置宿主界面汉化与 macOS 通知汉化（`i18n/`、`live-i18n.js`、`macos-notification-i18n.js`）**：版本滞后于 `i18n-cdp` 自动追更的最新词库且存在双重包裹风险，已物理删除，统一由 `plugins/i18n-cdp/` 负责。
  - **macOS `launchd` 开机常驻自启（`autostart.js`、`host-guard.js`）**：日常直接通过 `Antigravity 中文启动器.app` 随开随启、退出即销毁，常驻后台收益低且多占进程，已移除。
  - **三档托管防幻觉全局规则（`global-rules.js`）**：与个人已有全局规则重叠，已移除。
  - **内置 Context Meter 插件及运行时（`vendor/context-meter/`、`plugins/context-meter/`）**：已于 `2026-12-08` 评估后整体物理移除，上下文与配额遥测交由 Antigravity 原生插件独立承担，启动器聚焦代理、更新与汉化（历史状态目录 `~/Library/Application Support/AntigravityContextMeter/` 与独立原生插件 `antigravity-context-monitor` 相互独立，不自动清理用户数据目录）。
  - **`PreToolUse` AutoGuard 与 `native-guardrails` 插件（`meter-autoguard.js`、`autoguard/`、`plugins/native-guardrails/`）**：已于 `2026-12-10` 评估后整体物理移除。实测正则是命令层校验，对工作区内含链式符号或通配符的正常清理产生高摩擦、其 `force_ask` 会覆盖原生 `Allow` 白名单、难以拦截脚本/重命名绕过且用户级 Hook 为 fail-open，同时在启动器内向 `~/.gemini/config/hooks.json` 写入硬编码路径属于职责越层；现改由 Antigravity 原生 Permissions（`Auto` 终端沙箱或 `Turbo` + `Deny / Ask`）配合全局 `/usr/bin/trash` 软删除规则替代。

---

## 4. obsidian-prism（生态共存与协议边界存档）

- **仓库**：https://github.com/RMvdesi/obsidian-prism
- **许可证**：`GPL-3.0-only` + 强制 `NOTICE`
- **参考与边界说明**：
  - **零代码复用**：由于该仓库采用强传染性 `GPL-3.0-only` 协议，本项目未复制或搬运其任何源码（若未来确有单项前端能力需求，应直接追溯对应的 MIT 协议独立上游而非复用 GPL 代码）。
  - **运行态共存互操作**：仅在 `plugins/i18n-cdp/payload.js` 与 `plugins/i18n-cdp/cdp-watcher.js` 中依据公开运行态标记（`__agPrismHostI18n`、`data-ag-prism-host-i18n`、`__agPrismSwarmI18n`、`data-ag-prism-swarm-i18n`）实现了动态伴侣自动退让与恢复探测，确保两个工具同开时不会产生双向 `MutationObserver` 冲突；具体单源锁定配置与 `hostLocalization: "off"` 避坑见 [README.md](./README.md)。
