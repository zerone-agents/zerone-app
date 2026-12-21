Zerone
===

[![CI](https://github.com/zerone-agents/zerone-app/actions/workflows/ci.yml/badge.svg)](https://github.com/zerone-agents/zerone-app/actions/workflows/ci.yml)
[![License: AGPL-3.0-only](https://img.shields.io/badge/license-AGPL--3.0--only-blue.svg)](LICENSE)
[![Latest release](https://img.shields.io/github/v/release/zerone-agents/zerone-app)](https://github.com/zerone-agents/zerone-app/releases)

**开源、自闭环、本地优先的桌面 Agent 平台** -- 基于 open-agent-sdk 在应用内运行 Agent Loop，提供多 Provider、MCP 扩展、自定义技能、跨平台 Bridge，以及持久化记忆。

[English](./README.md)

---

[下载](#平台与安装) | [快速开始](#快速开始) | [贡献](#贡献) | [社区](#社区)

---

## 为什么选择 Zerone

**多 Provider，统一界面。** 连接 Anthropic、Bedrock、Vertex 或任何自定义端点。对话中随时切换 Provider 和模型，不丢失上下文。

**MCP + Skills 扩展体系。** 添加 MCP 服务器（stdio / sse / http），支持运行时状态监控。定义可复用的提示词技能 -- 全局或项目级 -- 作为斜杠命令调用。从 skills.sh 浏览和安装社区技能。

**随时随地控制。** Bridge 连接 Zerone 到 Telegram、飞书、Discord 和 QQ。在手机上发消息，在桌面上收回复。

**持久记忆。** Zerone 在本地保存全局记忆、用户偏好，以及按工作目录隔离的工作区记忆；每次对话时，Agent 会获得对应的记忆快照。

**为日常使用而建。** 暂停、恢复和回退会话到任意检查点。分屏并排运行两个对话。追踪 Token 用量和费用。导入 CLI 会话历史。深浅主题一键切换。

---

## 快速开始

### 路径 A：下载发布版（大多数用户）

1. 从 [Releases](https://github.com/zerone-agents/zerone-app/releases) 页面下载对应平台的安装包
2. 启动 Zerone
3. 前往 **设置 > Providers** 添加 Provider 与 API 凭证

### 路径 B：源码构建（开发者）

| 前置条件 | 版本 |
|---|---|
| Node.js | 24（与 CI 一致） |
| npm | 10+ |

> **Windows 原生构建说明：** `npm run electron:dev` / `electron:build` 会通过 node-gyp 编译受限文件预览原生模块（`native/preview-win32.c`），需要 Visual Studio 2022（Community 即可）或独立的 Build Tools，并勾选 **“使用 C++ 的桌面开发”** 工作负载（MSVC v143 + Windows SDK）。缺少该工作负载时构建会快速失败并给出此提示。

```bash
git clone https://github.com/zerone-agents/zerone-app.git
cd zerone-app
npm install
npm run dev              # 浏览器模式，访问 http://localhost:3000
# -- 或者 --
npm run electron:dev     # 完整桌面应用
```

---

## 首次使用

1. **配置 Provider** -- 前往 **设置 > Providers** 添加 API 凭证，支持 Anthropic、Bedrock、Vertex 或自定义端点。
2. **创建对话** -- 选择工作目录、交互模式（Code / Plan / Ask）和模型。
3. **管理记忆**（可选）-- 在 Memory 页面查看和管理全局、用户与工作区记忆。
4. **添加 MCP 服务器**（可选）-- 在侧边栏的 **MCP** 页面添加和管理 MCP 服务器。自定义技能在单独的 **Skills** 页面管理。

---

## 核心能力

### 对话与编码

| 能力 | 说明 |
|---|---|
| 交互模式 | Code / Plan / Ask |
| 推理力度 | Low / Medium / High / Max + Thinking 模式 |
| 权限控制 | Default / Full Access，逐项审批 |
| 会话控制 | 暂停、恢复、回退到检查点、归档 |
| 模型切换 | 对话中随时切换模型 |
| 分屏 | 并排双会话 |
| 附件 | 文件和图片，支持多模态视觉 |
| 斜杠命令 | /help /clear /cost /compact /doctor /review 等 |

### 扩展与集成

| 能力 | 说明 |
|---|---|
| Provider | Anthropic / Bedrock / Vertex / 自定义端点 |
| MCP 服务器 | stdio / sse / http，运行时状态监控 |
| Skills | 自定义 / 项目 / 全局技能，skills.sh 市场 |
| Bridge | Telegram / 飞书 / Discord / QQ 远程控制 |
| 图片生成 | Gemini / Anthropic 生图、批量任务、画廊 |

### 数据与工作区

| 能力 | 说明 |
|---|---|
| 持久记忆 | 全局记忆、用户偏好与按工作目录隔离的工作区记忆 |
| 文件浏览 | 项目文件树、语法高亮预览 |
| 用量分析 | Token 计数、费用估算、日用量图表 |
| 本地存储 | SQLite（WAL 模式），数据全部在本地 |
| 国际化 | 英文 + 中文 |
| 主题 | 深色 / 浅色，一键切换 |

---

## 平台与安装

| 平台 | 格式 | 架构 |
|---|---|---|
| macOS 13+ | .dmg | arm64 (Apple Silicon) + x64 (Intel) |
| Windows | .exe (NSIS) | x64 + arm64 |
| Linux（暂不支持） | .AppImage / .deb / .rpm | x64 + arm64 |

从 [Releases](https://github.com/zerone-agents/zerone-app/releases) 页面下载。Electron 45 要求 macOS 13（Ventura）或更高版本，不再支持 macOS 12。Linux 目前不在承诺支持范围内，且 Linux 自启动不可用。

macOS 构建已使用 Developer ID 证书签名，但未进行公证（notarize），因此 Gatekeeper 在首次启动时仍可能弹出提示。Windows 和 Linux 构建未签名。

<details>
<summary>macOS：Gatekeeper 首次启动提示</summary>

**方案一** -- 在访达中右键 `Zerone.app` > 打开 > 确认。

**方案二** -- 系统设置 > 隐私与安全性 > 滚动到安全性 > 点击「仍要打开」。

**方案三** -- 在终端运行：
```bash
xattr -cr /Applications/Zerone.app
```
</details>

<details>
<summary>Windows：SmartScreen 阻止安装</summary>

**方案一** -- 在 SmartScreen 对话框中点击「更多信息」，然后点击「仍要运行」。

**方案二** -- 设置 > 应用 > 高级应用设置 > 将应用安装控制设为允许任何来源。
</details>

---

## 文档

- [架构说明](./ARCHITECTURE.md) -- 项目结构、数据流和技术栈
- [English README](./README.md)

---

## 常见问题

<details>
<summary>启动后无法发起模型调用</summary>

请在 **设置 > Providers** 检查 API Key、端点、模型和网络连通性；Bedrock、Vertex 等 Provider 可能还需要对应的环境变量或 IAM 配置。
</details>

<details>
<summary>配置了 Provider 但没有模型出现</summary>

确认 API Key 有效且端点可访问。部分 Provider（Bedrock、Vertex）除 API Key 外还需要额外的环境变量或 IAM 配置。请查阅对应 Provider 的文档了解所需配置。
</details>

<details>
<summary><code>npm run dev</code> 和 <code>npm run electron:dev</code> 的区别</summary>

`npm run dev` 只启动 Next.js 开发服务器，在浏览器中访问 `http://localhost:3000` 使用 Zerone。`npm run electron:dev` 同时启动 Next.js 和 Electron 外壳，提供完整的桌面应用体验，包含原生窗口控件。
</details>

<details>
<summary>记忆文件保存在哪里</summary>

Zerone 将权威记忆记录保存在本地 SQLite 数据库中。`~/.zerone/memories/` 下的 `MEMORY.md`、`USER.md` 与工作区文件是只读 Markdown 投影，供查看使用；请通过结构化的 Memory 页面编辑记忆。
</details>

<details>
<summary>Bridge 需要额外的平台配置</summary>

每个 Bridge 通道（Telegram、飞书、Discord、QQ）都需要各自的 Bot Token 或应用凭证。在侧边栏的 **Bridge** 页面配置通道。你需要先在目标平台创建 Bot 并获取 Token，然后提供给 Zerone。
</details>

---

## 社区

- [GitHub Issues](https://github.com/zerone-agents/zerone-app/issues) -- Bug 反馈和功能建议
- [GitHub Discussions](https://github.com/zerone-agents/zerone-app/discussions) -- 提问和讨论

---

## 贡献

1. Fork 本仓库并创建功能分支
2. `npm install` 然后 `npm run electron:dev` 本地开发
3. 提交 PR 前运行 `npm run test`
4. 向 `main` 提交 PR，附上清晰的变更说明

请保持 PR 聚焦 -- 每个 PR 只包含一个功能或修复。

<details>
<summary>开发命令</summary>

```bash
npm run dev                    # Next.js 开发服务器（浏览器）
npm run electron:dev           # 完整 Electron 应用（开发模式）
npm run build                  # 生产构建
npm run electron:build         # 构建 Electron 可分发包
npm run electron:pack:mac      # macOS DMG（arm64 + x64）
npm run electron:pack:win      # Windows NSIS 安装包
npm run electron:pack:linux    # Linux AppImage、deb、rpm
```

每个安装包使用 `config/deployments/<id>.yaml` 中的一套部署配置；未指定 `--deployment` 时使用仓库默认配置。若要使用指定的部署配置：

```bash
npm run electron:pack:mac -- --deployment <id>
```

**说明：**
- Electron 在 `127.0.0.1` 上 fork Next.js standalone 服务器，使用随机可用端口
- 聊天数据存储在 `~/.zerone/zerone.db`（开发模式：`./data/`）
- SQLite 使用 WAL 模式，并发读取性能优秀
</details>

---

## 安全

请通过 [GitHub Security Advisories](https://github.com/zerone-agents/zerone-app/security/advisories/new) 私下报告安全漏洞。请勿为可利用的漏洞创建公开 Issue。

---

## 许可证

[GNU Affero General Public License v3.0 only（AGPL-3.0-only）](LICENSE)
