<div align="center">

<img src="./assets/logo.png" alt="Antigravity 中文启动器" width="128" height="128" />

# Antigravity 中文启动器

*轻到失重，一切皆插件。*

专为 macOS 打造的 Google Antigravity 轻量启动器 · 借鉴 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) 一切皆插件理念

<p>
  <img src="https://img.shields.io/badge/macOS-13%2B-000000?style=flat-square&logo=apple&logoColor=white" alt="macOS 13+" />
  <img src="https://img.shields.io/badge/Node.js-%E2%89%A522-339933?style=flat-square&logo=nodedotjs&logoColor=white" alt="Node.js >= 22" />
  <img src="https://img.shields.io/badge/Dependencies-0-0ea5e9?style=flat-square" alt="Zero Dependencies" />
  <img src="https://img.shields.io/badge/Version-v2.4.0-6366f1?style=flat-square" alt="Version v2.4.0" />
  <img src="https://img.shields.io/badge/Maintenance-Archived-lightgrey?style=flat-square" alt="已归档，停止维护" />
  <a href="./LICENSE"><img src="https://img.shields.io/badge/License-MIT-f59e0b?style=flat-square" alt="MIT License" /></a>
</p>

<p>
  <strong>简体中文</strong> · <a href="./README.en.md">English</a>
</p>

</div>

> [!IMPORTANT]
> **项目已归档，v2.4.0 为最终版本。** 本项目已停止维护，今后不再发布功能更新、修复问题或适配新版 Antigravity。
>
> Google Antigravity 已原生支持简体中文，并改进了开发环境加载和应用更新机制。启动器最初要解决的主要问题已有官方解决方案，建议新用户直接使用 [Google Antigravity 官方客户端](https://antigravity.google/)。
>
> 历史版本仍可下载，但无法保证与未来版本的 Antigravity 兼容。源码保留供学习和参考，欢迎遵循 [MIT 许可证](./LICENSE) 复刻和继续开发。感谢大家的使用与支持！

<div align="center">

<p>
  <a href="https://github.com/SKL-666/antigravity-launcher/releases/download/v2.4.0/Antigravity-Launcher-v2.4.0-macOS.zip"><strong>下载 macOS 版 v2.4.0（ZIP）</strong></a> · <a href="https://github.com/SKL-666/antigravity-launcher/releases/tag/v2.4.0">最终发行版</a>
</p>

<p>
  <a href="#核心特性">核心特性</a> ·
  <a href="#内置插件">内置插件</a> ·
  <a href="#快速开始">快速开始</a> ·
  <a href="#配置说明">配置说明</a> ·
  <a href="#进阶文档">进阶文档</a> ·
  <a href="#开源协议与致谢">协议与致谢</a>
</p>

</div>

---

## 核心特性

- **极简轻量化，一切皆插件**：借鉴 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) 的微内核设计，纯 Node.js 原生实现、零外部 npm 依赖；内核只负责生命周期与插件调度，代理、更新、汉化全部以插件解耦，按需启停、易于扩展。
- **自动读取并注入环境变量**：启动时自动捕获用户登录 Shell 环境（解决 Finder / Dock 启动缺失 `PATH` 与自定义变量的问题）并读取 macOS 系统代理自动注入，同时清理嵌套宿主变量防污染。
- **无侵入、保签名**：全程不修改 `/Applications/Antigravity.app` 本体与官方代码签名，避免更新冲突与签名校验异常。
- **按需运行、内置兜底**：通过 `LaunchServices` 拉起客户端，正常退出后守护进程自动销毁不常驻后台；内置原子文件锁、自动脱敏滚动日志，以及致命错误时的图形化恢复弹窗（支持查看诊断报告或安全模式直启原版）。

---

## 内置插件

启动器采用“极简微内核 + 插件管线”架构，内置以下 3 个核心插件，均可在配置中独立开关或覆写参数：

| 插件 | 版本 | 优先级 | 核心能力 |
| :--- | :---: | :---: | :--- |
| **`proxy`** | `v2.1.0` | `10` | 支持 `auto` / `fixed` / `off` 模式。默认通过 `scutil --proxy` 读取 macOS 系统代理（HTTP/HTTPS/SOCKS5 及绕过列表），未开启时回退默认值，自动注入环境变量与 Chromium 代理参数。 |
| **`app-updater`** | `v1.2.0` | `15` | 后台节流（默认 6 小时）通过官方清单检查并自动升级 `agy` CLI；桌面端默认交由官方 `Squirrel.Mac` 增量更新，手动执行 `update-app --apply` 时支持下载官方 DMG、先校验 Google 签名身份、应用标识和目标版本，再请求退出并替换，替换失败时尝试回滚。 |
| **`i18n-cdp`** | `v2.4.0` | `30` | 通过本机 CDP 端口热注入 [Antigravity-Chinese-Localization](https://github.com/antigravity-cn-community/Antigravity-Chinese-Localization) 词库与防误翻 DOM 引擎，支持内置兜底词库（`v2.42.0`）、后台追更、自定义词库覆盖、免重启热更新、macOS 原生通知汉化、自重启后无感重挂与外部汉化伴侣自动退让。 |

**v2.4.0 适配 Antigravity 2.43.0**。检测到原生简中已生效时，仅补译扩展简介、MCP 工具、斜杠候选、只读预览和通知。其他情况下继续使用完整汉化。CSV 与 TSV 的表格数据、内置浏览器的普通网页以及嵌入式文件预览均排除在外。守护进程会在当前文档中复核挂载结果。

词库更新会比对同版本下的文件修订，仅导入校验通过的词条。引擎代码随启动器发布。升级后请完整退出 Antigravity，再用新版启动器打开一次以切换守护进程。

> [!NOTE]
> **已安装的技能、插件与 MCP 工具汉化**：`i18n-cdp` 随启动器离线提供「插件 → 已安装」中的简介、示例提示、只读预览介绍，以及 MCP 工具中文释义与 `/` 候选说明翻译；不改动任何 `SKILL.md`、插件清单、MCP 配置或聊天内容，且保留原始命令名与提示词。

---

## 工作流程

```mermaid
flowchart LR
    A["双击启动 .app"] --> B["微内核初始化<br/>配置合并 · Shell 环境 · 锁与日志"]
    B --> C["proxy<br/>读取系统代理并注入参数"]
    C --> D["LaunchServices 拉起<br/>Antigravity.app（原版未修改）"]
    D --> E["app-updater<br/>后台节流更新 agy CLI"]
    D --> F["i18n-cdp<br/>CDP 热注入词库 · 通知汉化"]
    F --> G["客户端关闭<br/>守护进程自动退出"]
```

---

## 快速开始

### 环境要求

- **操作系统**：Antigravity 2.43.0 要求 macOS 13+，启动器自身最低版本为 macOS 12。
- **客户端**：已安装官方 `/Applications/Antigravity.app`
- **运行时**：Node.js ≥ 22（`.app` 入口会自动探测 Homebrew / fnm / nvm / volta / asdf / mise / `PATH` 中的可用版本）

### 从 GitHub Release 安装

1. [直接下载 v2.4.0 压缩包](https://github.com/SKL-666/antigravity-launcher/releases/download/v2.4.0/Antigravity-Launcher-v2.4.0-macOS.zip)。如需校验，在终端运行 `shasum -a 256 ~/Downloads/Antigravity-Launcher-v2.4.0-macOS.zip`，将结果与 [v2.4.0 更新说明](https://github.com/SKL-666/antigravity-launcher/releases/tag/v2.4.0)中的 SHA-256 比对。若文件保存在其他位置，请替换命令中的路径。
2. 保存工作，按 **⌘Q** 完全退出 Antigravity。解压后，将 `Antigravity 中文启动器.app` 拖入「应用程序」。升级时只替换旧启动器，保留官方 `Antigravity.app` 和现有配置。
3. 双击 `Antigravity 中文启动器.app`，由启动器打开 Antigravity。

### 首次打开时提示「无法验证开发者」

启动器采用临时签名（ad hoc），未经 Apple 公证。请先确认下载来源可信，且压缩包校验值一致，再按以下步骤操作。

1. 关闭提示窗口，打开 **苹果菜单 → 系统设置 → 隐私与安全性**（部分系统显示为「隐私与安全」）。
2. 向下滚动到「安全性」，找到 **Antigravity 中文启动器** 的拦截提示，点按 **「仍要打开」**。按系统提示完成身份验证，再点按「打开」确认。
3. 如果看不到按钮，请重新双击启动器，再回到系统设置。该按钮通常只在尝试打开后约一小时内显示，详见 [Apple 使用手册](https://support.apple.com/zh-cn/guide/mac-help/mh40616/mac)。

> [!WARNING]
> 如果校验值不一致，或 macOS 提示应用「已损坏」或「将损坏你的电脑」，**请停止操作，不要强行打开**。参阅 [Apple 安全提醒说明](https://support.apple.com/zh-cn/102445)。

### 从源码构建（可选）

```bash
# 1. 克隆仓库
git clone https://github.com/SKL-666/antigravity-launcher.git
cd antigravity-launcher

# 2. 构建自包含的 macOS 应用包
bash bin/build-app.sh
```

构建完成后，项目根目录会生成 `Antigravity 中文启动器.app`（已列入 `.gitignore`）。直接双击或通过 **聚焦搜索（Spotlight）** 启动即可，日常使用无需打开终端。

> [!TIP]
> **单副本部署建议**：建议本机只保留一份 `Antigravity 中文启动器.app`。保留在项目目录中即可被 Spotlight 正常索引，源码更新后重新运行 `bash bin/build-app.sh` 即可原地生效；若习惯放入 `/Applications`，请直接移动而非保留两份副本，避免共用同一 `CFBundleIdentifier`（`local.antigravity.cn-launcher`）造成 Spotlight 重复条目。

### 源码仓库中的快捷脚本

| 脚本文件 | 作用 |
| :--- | :--- |
| `打开配置文件.command` | 双击编辑用户差量配置（首次运行时自动从 `config.default.json` 初始化） |
| `更新汉化词库.command` | 双击立即检查并拉取最新上游汉化词库 |
| `检查并更新反重力.command` | 双击检查反重力桌面端与 `agy` CLI 更新并交互安装 |

---

## 配置说明

配置按 `config.default.json` → `~/.config/antigravity-launcher/config.json` → CLI `--patch` 三层顺序合并。用户配置文件**只需写入需要覆盖默认值的差量字段**，完整默认项可参考 [config.default.json](./config.default.json)。

例如，仅修改自定义固定代理与关闭后台词库自动检查：

```json
{
  "schemaVersion": 2,
  "plugins": {
    "proxy": {
      "mode": "fixed",
      "fallbackHttp": "http://127.0.0.1:7890",
      "fallbackHttps": "http://127.0.0.1:7890",
      "fallbackAll": "socks5://127.0.0.1:7890"
    },
    "i18n-cdp": {
      "autoUpdateDictOnLaunch": false
    }
  }
}
```

<details>
<summary><strong>运行态数据目录说明（<code>~/.config/antigravity-launcher/</code>）</strong></summary>

| 路径 | 用途 |
| :--- | :--- |
| `config.json` | 用户差量配置文件（支持 `v1` 扁平配置自动迁移） |
| `launcher.jsonl` / `launcher.previous.jsonl` | 有界滚动运行日志（自动脱敏凭据、代理密码与邮箱） |
| `crash-reports/` | 致命错误诊断报告 |
| `locks/` | 更新与词库任务原子文件锁 |
| `vendor/antigravity-cn/dictionary-v24.json` | 仅采用比内置版本更新且格式有效的数据快照。忽略旧版 JS 缓存。 |
| `custom-dict.json` | 用户自定义词条覆盖（可选 JSON 对象） |
| `state/` & `downloads/` | 更新节流状态、自重启冷却状态与预下载 DMG 缓存 |
| `plugins/` | 用户自定义外部插件目录 |

</details>

<details>
<summary><strong>自定义已安装技能、插件与 MCP 离线词库</strong></summary>

相关离线词库位于 `plugins/i18n-cdp/`：

- `installed-descriptions.json`：「插件 → 已安装」中的简介与示例提示词条
- `skill-intros.json` / `plugin-intros.json`：技能与插件只读预览介绍词条
- `tool-descriptions.json`：MCP 工具说明，按「服务名 → 工具名」两级匹配，值格式为 `中文短名｜详细说明`

键名匹配会自动去除首尾空白并将连续空白折叠为单个空格。修改源码词库后执行 `bash bin/build-app.sh` 重新打包即可生效。

</details>

---

## 进阶文档

<details>
<summary><strong>与 Obsidian Prism 共存（汉化单源锁定指南）</strong></summary>

`i18n-cdp` 默认启用 `companionAutoYield: true`。当检测到外部整页汉化（如 Obsidian Prism 的 `Ch4` / `Ch4.5`）激活时，会自动让出 DOM 翻译，仅保留 macOS 系统通知汉化。

> [!WARNING]
> **切勿**将 Obsidian Prism 的 `hostLocalization` 设为 `"off"`。在 Obsidian Prism 中 `"off"` 会主动把页面还原为英文并标记 `off-enforced`，同时触发 `i18n-cdp` 退让，导致界面变回纯英文。

如需确定性锁定单一汉化来源，可按需二选一：

1. **路线 1（推荐，锁定由启动器 `i18n-cdp` 独占汉化）**
   - 在 `~/.config/antigravity-launcher/config.json` 中设置：
     ```json
     { "plugins": { "i18n-cdp": { "companionAutoYield": false } } }
     ```
   - Obsidian Prism 保持 `hostLocalization: "auto"`。
   - 效果：保留上游词库高频追更、macOS 通知汉化与自重启无感重挂；Prism 检测到外部中文后会自动让位。

2. **路线 2（彻底交给 Obsidian Prism 汉化）**
   - 在 Obsidian Prism 中设置 `language: "zh-CN"` 与 `hostLocalization: "on"`；
   - 在启动器 `config.json` 中停用 `i18n-cdp`，并**务必在 `extraArgs` 中补充 `"--remote-debugging-port=0"`**（停用 `i18n-cdp` 后若不补充该参数，启动器将不再开启 CDP 端口，Prism 无法连接）：
     ```json
     {
       "extraArgs": ["--remote-debugging-port=0"],
       "plugins": { "i18n-cdp": { "enabled": false } }
     }
     ```

</details>

<details>
<summary><strong>命令行子命令与自动化测试</strong></summary>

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

# 检查/更新反重力桌面端与 agy CLI（--json 结构化输出，--apply 下载验签并替换）
node --no-warnings bin/launcher.js update-app
node --no-warnings bin/launcher.js update-app --json
node --no-warnings bin/launcher.js update-app --apply

# 在线更新汉化词库（--check-only 仅比较修订，不安装）
node --no-warnings bin/launcher.js update-dict
node --no-warnings bin/launcher.js update-dict --check-only

# 运行静态架构门禁与全量单元测试（自动启用测试隔离护栏）
node --no-warnings tests/run-gates.js && node --no-warnings tests/run-tests.js
```

</details>

<details>
<summary><strong>微内核架构、目录结构与自定义插件开发</strong></summary>

### 微内核职责（`kernel/`）

- **分层配置治理**：支持差量合并、`v1` 配置无损迁移、`dump-config` 字段溯源与 `sanitize-config` 受损重置。
- **插件发现与依赖拓扑**：在 `require()` 前执行 `platforms` / `engines` 门禁检查，支持 `provides` / `inject` / `optionalInject` 拓扑排序、循环依赖检测与 `required` 插件失败回滚。
- **生命周期钩子管线**：依次调度 `onInit` → `beforeLaunch` → `onAlreadyRunning` → `onEnvBuild` → `onArgsBuild` → `afterLaunch` → `onCheck` / `onCommand`，单个非必需插件异常自动隔离降级。
- **macOS 运行态底座**：`LaunchServices` 启动隔离、登录 Shell 环境捕获、嵌套宿主环境变量清理、原子文件锁、脱敏滚动日志、恢复弹窗及测试隔离护栏（`kernel/test-guard.js`）。

### 仓库目录结构

```text
antigravity-launcher/
├── assets/
│   ├── AppIcon.icns                 # 独立启动器应用图标
│   └── logo.png                     # README 展示图标
├── bin/
│   ├── build-app.sh                 # 构建自包含 Antigravity 中文启动器.app
│   └── launcher.js                  # 启动器 CLI 与 .app 入口
├── kernel/                          # 10 个微内核模块
├── plugins/
│   ├── proxy/                       # 系统代理自动加载插件
│   ├── app-updater/                 # 桌面端与 agy CLI 检查/更新插件
│   └── i18n-cdp/                    # 免改签名 CDP 汉化与通知汉化插件
├── vendor/antigravity-cn/           # 内置兜底中文词库与 DOM 翻译引擎（MIT）
├── tests/
│   ├── *-v24.js                     # v2.4 兼容性和更新回归测试
│   ├── customizations.js            # 已安装扩展离线词库测试
│   ├── run-gates.js                 # 静态架构门禁（manifest 一致性与零未注释空 catch）
│   └── run-tests.js                 # 全量单元测试
├── config.default.json              # 默认配置模板（schemaVersion: 2）
├── 打开配置文件.command
├── 更新汉化词库.command
├── 检查并更新反重力.command
├── LICENSE
├── README.md
├── README.en.md
└── REFERENCES.md
```

### 扩展自定义插件

将新插件目录放入 `~/.config/antigravity-launcher/plugins/<your-plugin>/`，包含 `manifest.json` 与 `index.js`（可在 `manifest.json` 中声明 `platforms`、`engines`、`provides`、`inject`、`optionalInject`、`hooks` 与 `commands`），下次启动即自动发现加载，无需改动内核代码。

</details>

---

## 开源协议与致谢

- 本项目基于 [MIT License](./LICENSE) 开源。
- 汉化词库与防误翻 DOM 翻译引擎复用自开源社区项目 [Antigravity-Chinese-Localization](https://github.com/antigravity-cn-community/Antigravity-Chinese-Localization)（MIT License）。
- 完整参考项目、版本、协议边界与架构取舍记录请见 [REFERENCES.md](./REFERENCES.md)。
