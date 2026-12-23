<div align="center">

<img src="./assets/logo.png" alt="Antigravity CN Launcher" width="128" height="128" />

# Antigravity CN Launcher

*Weightless by design. Everything as a plugin.*

A lightweight macOS launcher for Google Antigravity · Inspired by [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)'s Everything-as-a-Plugin philosophy

<p>
  <img src="https://img.shields.io/badge/macOS-13%2B-000000?style=flat-square&logo=apple&logoColor=white" alt="macOS 13+" />
  <img src="https://img.shields.io/badge/Node.js-%E2%89%A522-339933?style=flat-square&logo=nodedotjs&logoColor=white" alt="Node.js >= 22" />
  <img src="https://img.shields.io/badge/Dependencies-0-0ea5e9?style=flat-square" alt="Zero Dependencies" />
  <img src="https://img.shields.io/badge/Version-v2.4.0-6366f1?style=flat-square" alt="Version v2.4.0" />
  <img src="https://img.shields.io/badge/Maintenance-Archived-lightgrey?style=flat-square" alt="Maintenance archived" />
  <a href="./LICENSE"><img src="https://img.shields.io/badge/License-MIT-f59e0b?style=flat-square" alt="MIT License" /></a>
</p>

<p>
  <a href="./README.md">简体中文</a> · <strong>English</strong>
</p>

</div>

> [!IMPORTANT]
> **This project is archived. v2.4.0 is the final release.** Maintenance has ended. There will be no further features, bug fixes, or compatibility updates for new versions of Antigravity.
>
> Google Antigravity now supports Simplified Chinese natively and has improved how it loads the development environment and handles app updates. These changes address the main reasons we built the launcher. We recommend that new users install the [official Google Antigravity app](https://antigravity.google/) directly.
>
> Past releases remain available for download and may be incompatible with future versions of Antigravity. The source code remains available for reference. You’re welcome to fork the project and continue development under the [MIT License](./LICENSE). Thank you for using and supporting the launcher!

<div align="center">

<p>
  <a href="https://github.com/SKL-666/antigravity-launcher/releases/download/v2.4.0/Antigravity-Launcher-v2.4.0-macOS.zip"><strong>Download v2.4.0 for macOS (ZIP)</strong></a> · <a href="https://github.com/SKL-666/antigravity-launcher/releases/tag/v2.4.0">Final release</a>
</p>

<p>
  <a href="#features">Features</a> ·
  <a href="#built-in-plugins">Built-in Plugins</a> ·
  <a href="#quick-start">Quick Start</a> ·
  <a href="#configuration">Configuration</a> ·
  <a href="#advanced">Advanced</a> ·
  <a href="#license--acknowledgments">License</a>
</p>

</div>

---

## Features

- **Lightweight & Everything-as-a-Plugin**: Modeled after [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)'s microkernel architecture in pure native Node.js with zero npm dependencies. The kernel handles lifecycle and plugin orchestration only; proxy, updates, and localization all live as decoupled, toggleable plugins.
- **Automatic Environment & Proxy Injection**: Captures your macOS login shell environment on launch (fixing missing `PATH` and user variables when launched from Finder/Dock), reads system proxy settings automatically, and strips nested host variables to prevent pollution.
- **Non-invasive & Signature-safe**: Never modifies `/Applications/Antigravity.app` or its official Apple code signature, preventing update conflicts and signature verification failures.
- **On-demand & Fault-tolerant**: Launches the client via `LaunchServices` and exits its watcher daemon cleanly once Antigravity closes. Ships with atomic file locks, bounded auto-redacted JSONL logs, and a native GUI recovery dialog (view crash report or launch vanilla Antigravity in safe mode).

---

## Built-in Plugins

Built on an "Everything-as-a-Plugin" microkernel, the launcher ships with 3 built-in plugins that can each be toggled or configured independently:

| Plugin | Version | Priority | Capabilities |
| :--- | :---: | :---: | :--- |
| **`proxy`** | `v2.1.0` | `10` | Supports `auto` / `fixed` / `off` modes. Reads macOS system proxies (HTTP/HTTPS/SOCKS5 & bypass list) via `scutil --proxy` by default, falls back to configured defaults, and injects both proxy env vars and Chromium proxy flags. |
| **`app-updater`** | `v1.2.0` | `15` | Throttled background checks (default 6h) against the official manifest to keep `agy` CLI up to date. Desktop updates stay on official `Squirrel.Mac` by default; manual `update-app --apply` downloads the official DMG, checks the Google signing identity, app identifier and target version before requesting quit, then stages a replacement with rollback support. |
| **`i18n-cdp`** | `v2.4.0` | `30` | Injects [Antigravity-Chinese-Localization](https://github.com/antigravity-cn-community/Antigravity-Chinese-Localization) dictionaries and DOM engine over local CDP. Includes bundled fallback dictionary (`v2.42.0`), background dictionary updates, `custom-dict.json` overrides, hot-reload without restarting windows, macOS native notification translation, seamless re-attach after self-restarts, and automatic yield to companion localization tools. |

**v2.4.0 on Antigravity 2.43.0** — When the app reports an active Simplified Chinese catalogue, the launcher limits translation to extension descriptions, MCP tools, slash suggestions, read-only previews and notifications. Other clients keep the full translator. CSV and TSV data, local web pages and embedded file previews are excluded. The watcher confirms each injection in the current document.

Dictionary updates compare file revisions even if the version is unchanged. Only validated text entries are imported. Engine code ships with the launcher. Quit Antigravity and reopen it through the launcher once after upgrading to replace the old watcher.

> [!NOTE]
> **Installed Skills, Plugins & MCP Localization**: `i18n-cdp` ships offline translations for installed plugin/skill summaries, sample prompts, read-only previews, MCP tool descriptions, and `/` slash-command descriptions. It never modifies `SKILL.md`, manifests, MCP configs, or chat messages, and preserves original command names and prompts.

---

## How It Works

```mermaid
flowchart LR
    A["Launch .app"] --> B["Microkernel Init<br/>Config Merge · Login Shell · Lock & Log"]
    B --> C["proxy<br/>Read System Proxy & Inject Flags"]
    C --> D["LaunchServices<br/>Antigravity.app (Untouched)"]
    D --> E["app-updater<br/>Background agy CLI Check"]
    D --> F["i18n-cdp<br/>CDP Hot-Inject · Notification i18n"]
    F --> G["Client Exits<br/>Daemon Terminates Cleanly"]
```

---

## Quick Start

### Prerequisites

- **OS**: macOS 13+ for Antigravity 2.43.0 (the launcher itself declares macOS 12+)
- **Client**: Official `/Applications/Antigravity.app` installed
- **Runtime**: Node.js ≥ 22 (the `.app` wrapper automatically discovers Node ≥ 22 from Homebrew, fnm, nvm, volta, asdf, mise, or `PATH`)

### Install from GitHub Releases

1. [Download the v2.4.0 ZIP](https://github.com/SKL-666/antigravity-launcher/releases/download/v2.4.0/Antigravity-Launcher-v2.4.0-macOS.zip). To verify it, run `shasum -a 256 ~/Downloads/Antigravity-Launcher-v2.4.0-macOS.zip` in Terminal and compare the result with the SHA-256 in the [v2.4.0 release notes](https://github.com/SKL-666/antigravity-launcher/releases/tag/v2.4.0). Adjust the path if you saved the ZIP elsewhere.
2. Save your work and quit Antigravity with **⌘Q**. Unzip the download and drag `Antigravity 中文启动器.app` into **Applications**. If upgrading, replace only the old launcher. Keep the official `Antigravity.app` and your existing configuration.
3. Double-click `Antigravity 中文启动器.app` to start Antigravity with the launcher.

### If macOS can’t verify the developer

The launcher uses an ad hoc signature and hasn’t been notarized by Apple. Only proceed if you trust the source and the ZIP checksum matches.

1. Dismiss the alert, then open **Apple menu → System Settings → Privacy & Security**.
2. Scroll down to **Security**, find the message for **Antigravity 中文启动器**, and click **Open Anyway**. Authenticate if prompted, then click **Open** to confirm.
3. If the button is missing, try opening the launcher again and return to Settings. The button is available for about an hour after an attempt. See [Apple’s guide](https://support.apple.com/guide/mac-help/mh40616/mac).

> [!WARNING]
> If the checksum differs or macOS says the app is damaged or will harm your Mac, **stop and do not open it**. See [Apple’s guidance on security alerts](https://support.apple.com/en-us/102445).

### Build from source (optional)

```bash
# 1. Clone the repository
git clone https://github.com/SKL-666/antigravity-launcher.git
cd antigravity-launcher

# 2. Build the self-contained macOS .app bundle
bash bin/build-app.sh
```

This creates `Antigravity 中文启动器.app` in the repository root (gitignored). Double-click it or launch it via **Spotlight** for daily use without opening a terminal.

> [!TIP]
> **Single-copy deployment**: Keep only **one** copy of `Antigravity 中文启动器.app` on your Mac. Keeping it inside the project folder allows Spotlight indexing and in-place rebuilds via `bash bin/build-app.sh`. If you prefer `/Applications`, move it there rather than keeping duplicates to avoid duplicate Spotlight entries sharing the same `CFBundleIdentifier` (`local.antigravity.cn-launcher`).

### Shortcut `.command` Scripts in the Source Repository

| Script | Action |
| :--- | :--- |
| `打开配置文件.command` | Open user diff config in default editor (auto-initializes from `config.default.json` if missing) |
| `更新汉化词库.command` | Check and pull the latest upstream Chinese localization dictionary |
| `检查并更新反重力.command` | Check for Antigravity desktop & `agy` CLI updates and install interactively |

---

## Configuration

Configuration merges in three layers: `config.default.json` → `~/.config/antigravity-launcher/config.json` → CLI `--patch`. Your user config **only needs differential overrides**. See [config.default.json](./config.default.json) for all defaults.

Example (fixed proxy + disable dictionary auto-check on launch):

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
<summary><strong>Runtime Directory Layout (<code>~/.config/antigravity-launcher/</code>)</strong></summary>

| Path | Purpose |
| :--- | :--- |
| `config.json` | User differential config (auto-migrates legacy `v1` flat configs) |
| `launcher.jsonl` / `launcher.previous.jsonl` | Bounded rotating logs with automatic redaction (tokens, proxy passwords, emails) |
| `crash-reports/` | Fatal error diagnostic reports |
| `locks/` | Atomic file locks for update and dictionary jobs |
| `vendor/antigravity-cn/dictionary-v24.json` | The newer valid data snapshot takes precedence over bundled entries. Legacy JS caches are ignored. |
| `custom-dict.json` | Optional user custom translation overrides (JSON object) |
| `state/` & `downloads/` | Throttle timestamps, self-restart cooldown state, and DMG download cache |
| `plugins/` | Directory for user-supplied custom plugins |

</details>

<details>
<summary><strong>Offline Dictionaries for Installed Skills, Plugins & MCP Tools</strong></summary>

Offline localization files live under `plugins/i18n-cdp/`:

- `installed-descriptions.json`: Summaries and sample prompts in Installed Extensions
- `skill-intros.json` / `plugin-intros.json`: Read-only preview introductions for skills and plugins
- `tool-descriptions.json`: Two-level map (`serverName -> toolName`) with values formatted as `Short Chinese Label｜Detailed description`

Keys are matched after trimming leading/trailing whitespace and collapsing internal whitespace into single spaces. Run `bash bin/build-app.sh` after editing source dictionaries to refresh the `.app` bundle.

</details>

---

## Advanced

<details>
<summary><strong>Coexistence with Obsidian Prism (Single-Source Localization Guide)</strong></summary>

`i18n-cdp` enables `companionAutoYield: true` by default. When an external full-page localizer (such as Obsidian Prism `Ch4` / `Ch4.5`) is detected, `i18n-cdp` yields DOM translation and keeps only macOS notification translation active.

> [!WARNING]
> **Do NOT** set Obsidian Prism's `hostLocalization` to `"off"`. Setting `"off"` actively reverts the UI to English (`off-enforced`) while also causing `i18n-cdp` to yield, leaving the entire interface in English.

To deterministically lock a single localization source, choose one of the two routes:

1. **Route 1 (Recommended — let `i18n-cdp` own localization)**
   - In `~/.config/antigravity-launcher/config.json`:
     ```json
     { "plugins": { "i18n-cdp": { "companionAutoYield": false } } }
     ```
   - Keep Obsidian Prism on `hostLocalization: "auto"`.
   - Result: Keeps frequent upstream dictionary updates, macOS notification translation, and self-restart re-attach while Prism yields cleanly in `auto` mode.

2. **Route 2 (Let Obsidian Prism own localization)**
   - In Obsidian Prism, set `language: "zh-CN"` and `hostLocalization: "on"`.
   - Disable `i18n-cdp` in `config.json` and **make sure to add `"--remote-debugging-port=0"` to `extraArgs`** (otherwise no CDP port is opened for Prism to attach):
     ```json
     {
       "extraArgs": ["--remote-debugging-port=0"],
       "plugins": { "i18n-cdp": { "enabled": false } }
     }
     ```

</details>

<details>
<summary><strong>CLI Subcommands & Tests</strong></summary>

```bash
# Inspect microkernel, registered services, and plugin health (without launching client)
node --no-warnings bin/launcher.js check

# Preview merged effective config and per-field provenance (default / user-patch / cli-patch)
node --no-warnings bin/launcher.js dump-config

# Temporarily overlay a test config file
node --no-warnings bin/launcher.js --patch /path/to/overlay.json check

# Launch vanilla Antigravity in safe mode (skip all plugins)
node --no-warnings bin/launcher.js --safe-mode

# Back up a broken config and reset to a clean diff template
node --no-warnings bin/launcher.js sanitize-config

# List discovered plugins, dependency graph, and compatibility status
node --no-warnings bin/launcher.js plugins

# Check/update Antigravity desktop and agy CLI (--json for structured output, --apply to download, verify & swap)
node --no-warnings bin/launcher.js update-app
node --no-warnings bin/launcher.js update-app --json
node --no-warnings bin/launcher.js update-app --apply

# Update localization dictionary online (--check-only compares revisions without installing)
node --no-warnings bin/launcher.js update-dict
node --no-warnings bin/launcher.js update-dict --check-only

# Run static architecture gates and full unit tests (with test isolation guard enabled)
node --no-warnings tests/run-gates.js && node --no-warnings tests/run-tests.js
```

</details>

<details>
<summary><strong>Microkernel Architecture, Repository Layout & Custom Plugins</strong></summary>

### Microkernel (`kernel/`)

- **Layered Config Governance**: Differential merge, lossless `v1` migration, `dump-config` provenance tracking, and `sanitize-config` recovery.
- **Plugin Discovery & Topology**: Pre-load `platforms` / `engines` compatibility gates before `require()`, topological dependency resolution (`provides` / `inject` / `optionalInject`), cycle detection, and rollback on `required` plugin failures.
- **Lifecycle Hook Pipeline**: Dispatches `onInit` → `beforeLaunch` → `onAlreadyRunning` → `onEnvBuild` → `onArgsBuild` → `afterLaunch` → `onCheck` / `onCommand` with automatic fault isolation for optional plugins.
- **macOS Runtime Foundation**: `LaunchServices` isolation, login shell env capture, nested host env stripping, atomic locks, redacted rotating logs, GUI recovery prompts, and test isolation guardrails (`kernel/test-guard.js`).

### Repository Layout

```text
antigravity-launcher/
├── assets/
│   ├── AppIcon.icns                 # Standalone launcher app icon
│   └── logo.png                     # README header logo
├── bin/
│   ├── build-app.sh                 # Builds self-contained Antigravity 中文启动器.app
│   └── launcher.js                  # CLI and .app entry point
├── kernel/                          # 10 microkernel modules
├── plugins/
│   ├── proxy/                       # System proxy auto-detection & injection
│   ├── app-updater/                 # Desktop & agy CLI updater
│   └── i18n-cdp/                    # Signature-safe CDP localization & notification i18n
├── vendor/antigravity-cn/           # Bundled fallback dictionary & DOM translator (MIT)
├── tests/
│   ├── *-v24.js                     # v2.4 compatibility and update tests
│   ├── customizations.js            # Installed extension dictionary tests
│   ├── run-gates.js                 # Static architecture gates
│   └── run-tests.js                 # Unit test suite
├── config.default.json              # Default config template (schemaVersion: 2)
├── 打开配置文件.command
├── 更新汉化词库.command
├── 检查并更新反重力.command
├── LICENSE
├── README.md
├── README.en.md
└── REFERENCES.md
```

### Writing Custom Plugins

Drop a plugin folder into `~/.config/antigravity-launcher/plugins/<your-plugin>/` containing `manifest.json` and `index.js` (declaring `platforms`, `engines`, `provides`, `inject`, `optionalInject`, `hooks`, and `commands`). It will be discovered and loaded automatically on the next launch without touching kernel code.

</details>

---

## License & Acknowledgments

- Licensed under the [MIT License](./LICENSE).
- Chinese localization dictionary and DOM translator are reused from [Antigravity-Chinese-Localization](https://github.com/antigravity-cn-community/Antigravity-Chinese-Localization) (MIT License).
- Full open-source references, versions, license boundaries, and design notes are documented in [REFERENCES.md](./REFERENCES.md).
