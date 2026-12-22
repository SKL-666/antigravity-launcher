# Antigravity 中文启动器（v2.3 · 微内核 + 一切皆插件）

专为 macOS 12+（需 Node.js ≥ 22）设计的 Google Antigravity 轻量一键启动器，采用 **“极简微内核 + 一切皆插件（Everything-as-a-Plugin）”** 架构，零外部 npm 依赖，全程不改动 `/Applications/Antigravity.app` 与官方代码签名；聚焦 **代理注入、版本更新、CDP 运行时汉化** 三大核心职责。

## 架构概览

### 1. 微内核（`kernel/`）

只负责底座治理与插件生命周期调度，不包含具体业务策略：

- **分层差量配置与自动迁移**：按 `config.default.json` → `~/.config/antigravity-launcher/config.json` → CLI `--patch` 顺序合并，用户文件仅保存覆盖默认值的差量字段，支持 `v1` 扁平配置无损迁移、`dump-config` 字段来源追踪与 `sanitize-config` 受损配置一键备份重置。
- **插件发现与依赖拓扑**：支持前置 `platforms` / `engines` 兼容门禁（在 `require()` 执行前拦截）、`provides` / `inject` / `optionalInject` 拓扑排序与循环依赖检测、以及 `required` 插件失败时的副作用回滚。
- **生命周期钩子管线**：依次调度 `onInit` / `beforeLaunch` / `onAlreadyRunning` / `onEnvBuild` / `onArgsBuild` / `afterLaunch` / `onCheck` / `onCommand`，单个非必需插件异常自动隔离降级。
- **macOS 运行态底座**：
  - 通过 `LaunchServices`（`open -a`）拉起客户端，实现 TCC 权限归属隔离；
  - 启动时捕获用户登录 Shell 环境，解决从 Finder / Dock 启动时 `PATH` 过窄问题，并剥离嵌套宿主变量（`ELECTRON_RUN_AS_NODE`、`ANTIGRAVITY_*`）防套娃污染；
  - 提供原子文件锁、有界滚动自愈 JSONL 日志（凭据 / 代理密码 / 邮箱自动脱敏）、图形化致命错误恢复弹窗（查看诊断报告 / 安全模式直启原版），以及测试模式隔离护栏（`kernel/test-guard.js`）。

### 2. 内置插件（`plugins/`，共 3 个）

1. **`proxy`**（`v2.1.0`，优先级 `10`，提供 `proxy` 服务）：支持 `auto` / `fixed` / `off` 模式；默认通过 macOS `scutil --proxy` 自动读取系统代理（HTTP/HTTPS/SOCKS5 及 `ExceptionsList` 绕过列表），未开启时回退配置默认值，自动注入大小写代理环境变量与 Chromium 代理参数（`--proxy-server`、`--proxy-bypass-list`）。
2. **`app-updater`**（`v1.1.0`，优先级 `15`，可选依赖 `proxy`，命令 `update-app`）：启动后后台节流（默认 6 小时）通过官方结构化 JSON 清单检查并自动升级 `agy` CLI（不可用时回退解析 `changelog.md`）；桌面端默认交由官方内置 `Squirrel.Mac` 完成签名增量自更新（`autoDownloadDesktop` 与 `autoInstallPendingDesktopOnLaunch` 默认关闭），手动执行 `update-app --apply` 时支持下载官方 DMG、严格校验 Google 代码签名（`codesign --verify --deep --strict`）并原子替换 `/Applications/Antigravity.app`。
3. **`i18n-cdp`**（`v2.1.0`，优先级 `30`，提供 `i18nCdp` 服务，可选依赖 `proxy`，命令 `update-dict`）：通过本机 CDP 调试端口（默认 `9222`，客户端已运行时按 `DevToolsActivePort` 与历史端口自动探测复用）热注入开源社区 [Antigravity-Chinese-Localization](https://github.com/antigravity-cn-community/Antigravity-Chinese-Localization)（MIT 协议）词库与防误翻 DOM 引擎；内置兜底词库（`vendor/antigravity-cn/`，`v2.35.2`）、后台定期追更（默认 4 小时，落盘 `~/.config/antigravity-launcher/vendor/antigravity-cn/`）与自定义词库覆盖（`custom-dict.json`）；支持基于内容哈希的运行中窗口免重启热更新、内置 `plugin://` iframe 白名单（避免误伤第三方 Marketplace 插件 / MCP App）、零 DOM 扫描 macOS 原生通知汉化、动态伴侣自动退让协议，以及 Squirrel `ShipIt` 更新等待与客户端内部自重启后的单次免弹窗无感重挂（`--relaunch-bare`，60 秒冷却）；正常关闭客户端后守护进程自动销毁。

## 仓库目录结构

```text
antigravity-launcher/
├── assets/
│   └── AppIcon.icns                 # 独立启动器图标（构建 .app 时优先使用）
├── bin/
│   ├── build-app.sh                 # 构建自包含 Antigravity 中文启动器.app
│   └── launcher.js                  # 启动器 CLI 与 .app 入口
├── kernel/                          # 10 个微内核模块（配置/锁/日志/Shell环境/macOS/插件加载/恢复/运行时/测试护栏/版本）
├── plugins/
│   ├── proxy/                       # 系统代理自动加载插件
│   ├── app-updater/                 # 反重力桌面端与 agy CLI 检查/更新插件
│   └── i18n-cdp/                    # 免改签名 CDP 汉化、通知汉化与伴侣退让插件
├── vendor/antigravity-cn/           # 内置兜底中文词库与 DOM 翻译引擎（MIT）
├── tests/
│   ├── run-gates.js                 # 静态架构门禁（manifest 一致性与零未注释空 catch）
│   └── run-tests.js                 # 全量单元测试
├── config.default.json              # 默认配置模板（schemaVersion: 2）
├── 打开配置文件.command               # 双击编辑用户差量配置
├── 更新汉化词库.command               # 双击立即更新汉化词库
├── 检查并更新反重力.command            # 双击检查并交互安装官方更新
├── README.md
└── REFERENCES.md
```

## 快速使用

- **运行要求**：macOS 12+、已安装 `/Applications/Antigravity.app`、Node.js ≥ 22（`.app` 入口会自动探测 Homebrew / fnm / nvm / volta / asdf / mise / `PATH` 中的 Node ≥ 22）。
- **构建应用包**：克隆仓库后运行 `bash bin/build-app.sh`，即会在项目根目录生成自包含的 `Antigravity 中文启动器.app`（已列入 `.gitignore`，优先嵌入 `assets/AppIcon.icns`，缺失时回退复制原版图标并执行 ad-hoc 签名）。
- **单副本部署建议**：建议本机**只保留一份** `Antigravity 中文启动器.app`——直接保留在项目目录中即可被聚焦搜索（Spotlight）索引，每次源码重建后原地生效；若习惯放入 `/Applications`，请移动而非同时保留两份，避免共用同一 `CFBundleIdentifier`（`local.antigravity.cn-launcher`）导致聚焦搜索出现重复条目或版本分裂。
- **日常启动**：双击或通过聚焦搜索启动 `Antigravity 中文启动器.app`。每次启动自动加载代理和中文汉化，并在后台检查词库与 `agy` CLI 更新。
- **手动检查/立即更新反重力**：双击 `检查并更新反重力.command`。
- **手动更新汉化词库**：双击 `更新汉化词库.command`。
- **编辑配置**：双击 `打开配置文件.command`（不存在时自动以 `config.default.json` 初始化 `~/.config/antigravity-launcher/config.json`）。

## 配置与生态共存说明

### 1. 分层配置与运行态目录

用户配置位于 `~/.config/antigravity-launcher/config.json`，只需填写需要覆盖 `config.default.json` 的差量字段。运行态文件均保存在 `~/.config/antigravity-launcher/` 下：

- `launcher.jsonl` / `launcher.previous.jsonl`：有界滚动运行日志（自动脱敏）
- `crash-reports/`：致命错误诊断报告
- `locks/`：更新与词库任务原子文件锁
- `vendor/antigravity-cn/`：在线追更后的最新词库（优先于内置兜底词库）
- `custom-dict.json`：用户自定义词条覆盖（可选 JSON 对象）
- `state/` & `downloads/`：更新节流状态、自重启冷却状态与预下载 DMG 缓存
- `plugins/`：用户自定义外部插件目录

#### 已安装的技能、插件与 MCP 工具

在「插件 → 已安装」中，启动器会翻译已收录的简介、示例提示，以及只读预览中的介绍和部分标题。展开 MCP 服务器后，工具原名旁会显示中文释义，悬停可查看说明。输入 `/` 时，候选列表保留调用名，只翻译说明文字。选择示例提示仍会使用插件提供的原始提示。

这些译文随启动器离线提供，不修改 `SKILL.md`、插件清单、MCP 配置或聊天内容。长篇说明书未逐段翻译。新增扩展或上游改写的介绍可能仍显示英文。

词条位于 `plugins/i18n-cdp/`。简介和示例放在 `installed-descriptions.json`，技能和插件预览分别使用 `skill-intros.json` 与 `plugin-intros.json`。原文键去掉首尾空白，并将连续空白合并为一个空格。`tool-descriptions.json` 按服务名、工具名两级匹配，值为 `中文短名｜详细说明`。修改源码词库后执行 `bash bin/build-app.sh` 更新应用包。

### 2. 与 Obsidian Prism 共存（汉化单源锁定指南）

`i18n-cdp` 默认启用 `companionAutoYield: true`，当检测到外部整页汉化（如 Obsidian Prism 的 `Ch4` / `Ch4.5`）激活时，会自动让出 DOM 翻译、仅保留 macOS 通知汉化。但在双端均保持自动语言探测时，可能因后台语言探测差异产生谁先挂载的竞态风险。

> **重要避坑**：**切勿**将 Obsidian Prism 的 `hostLocalization` 设为 `"off"`。在 Obsidian Prism 中 `"off"` 会主动把页面还原为英文并标记 `off-enforced`，同时触发 `i18n-cdp` 退让，导致界面变回纯英文。

如需确定性锁定单一汉化来源，可二选一：

- **路线 1（推荐，锁定由启动器 `i18n-cdp` 独占汉化）**：
  - 在 `~/.config/antigravity-launcher/config.json` 中设置 `"plugins": { "i18n-cdp": { "companionAutoYield": false } }`；
  - Obsidian Prism 保持 `hostLocalization: "auto"`。
  - 效果：保留上游词库高频追更、macOS 通知汉化与自重启无感重挂；Prism 在 `auto` 模式下检测到外部中文后会自动让位。
- **路线 2（彻底交给 Obsidian Prism 汉化）**：
  - 在 Obsidian Prism 设置 `language: "zh-CN"` 与 `hostLocalization: "on"`；
  - 在启动器 `config.json` 中设置 `"plugins": { "i18n-cdp": { "enabled": false } }`，并**务必在 `extraArgs` 中补充 `"--remote-debugging-port=0"`**（停用 `i18n-cdp` 后若不补充该参数，启动器不再开启 CDP 端口，Prism 将无法连接）。

### 3. 安全防护与职责边界

本启动器现已剔除早期的内置 `context-meter` 与 `native-guardrails`（`PreToolUse` Hook）插件，不向 `~/.gemini/config/hooks.json` 写入硬编码路径，使启动器纯粹聚焦于启动代理、更新与汉化。

安全防护建议直接使用 Antigravity 原生权限引擎（**设置 > 通用 > 全局权限 > 工具权限**，或 `agy` CLI `/permissions` → Shared；`Deny > Ask > Allow` 优先级在 `Turbo` 模式下同样生效）：

- **高隔离场景**：使用原生 `Auto` 或 `Request Review` 预设（启用 macOS `sandbox-exec` 终端沙箱）配合少量 `Deny` 规则；
- **低摩擦日常开发**：可信项目保持 `Turbo` 模式，配置原生 `Deny`（`mkfs`、`regex:mkfs\..*`、`dd`、`diskutil eraseDisk`、`diskutil eraseVolume`、`rm -rf /`、`rm -fr /`、`rm -rf ~` 等不可逆命令）+ 原生 `Ask`（`sudo`、`git reset --hard`、`git clean -f`、`git clean -fd`、`git branch -D`、`git push --force`、`git push -f` 及写入 `~/.ssh` 目录），配合全局规则约定优先使用 macOS `/usr/bin/trash` 软删除；涉及陌生外部仓库或网页时临时切回 `Auto` 沙箱。

## 命令行子命令与测试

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

# 检查/更新反重力桌面端与 agy CLI（--json 输出结构化结果，--apply 下载验签并替换）
node --no-warnings bin/launcher.js update-app
node --no-warnings bin/launcher.js update-app --json
node --no-warnings bin/launcher.js update-app --apply

# 在线更新汉化词库（--check-only 仅比对远端版本，有新版才下载）
node --no-warnings bin/launcher.js update-dict
node --no-warnings bin/launcher.js update-dict --check-only

# 运行静态架构门禁与全量单元测试（自动启用测试隔离护栏）
node --no-warnings tests/run-gates.js && node --no-warnings tests/run-tests.js
```

## 扩展自定义插件

把新插件文件夹放入 `~/.config/antigravity-launcher/plugins/<your-plugin>/`（包含 `manifest.json` 与 `index.js`，可在 `manifest.json` 中声明 `platforms`、`engines`、`provides`、`inject`、`optionalInject`、`hooks` 与 `commands`），下次启动自动发现加载，无需改动内核代码。

## 参考项目与开源致谢

本项目借鉴或复用的开源仓库、版本、协议边界与设计取舍统一存档在 [REFERENCES.md](./REFERENCES.md)。
