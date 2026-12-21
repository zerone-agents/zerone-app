Zerone
===

[![CI](https://github.com/zerone-agents/zerone-app/actions/workflows/ci.yml/badge.svg)](https://github.com/zerone-agents/zerone-app/actions/workflows/ci.yml)
[![License: AGPL-3.0-only](https://img.shields.io/badge/license-AGPL--3.0--only-blue.svg)](LICENSE)
[![Latest release](https://img.shields.io/github/v/release/zerone-agents/zerone-app)](https://github.com/zerone-agents/zerone-app/releases)

An open-source, self-contained, local-first desktop AI agent platform. Zerone runs its Agent Loop through open-agent-sdk, with multi-provider support, MCP extensions, custom skills, cross-platform bridge, and persistent global and workspace memory.

[中文文档](./README_CN.md)

---

## Features

**Multi-provider, one interface.** Anthropic, Bedrock, Vertex, or any OpenAI-compatible endpoint. Switch providers and models mid-conversation.

**MCP + Skills.** Add MCP servers (stdio / sse / http) with runtime status monitoring. Define reusable prompt-based skills — global or per-project. Browse and install community skills.

**Bridge.** Connect Zerone to Telegram, Feishu, Discord, and QQ. Send a message from your phone, get the AI response wherever you are.

**Persistent memory.** Zerone stores global memory and user preferences locally, plus isolated memory for each working directory. The Agent receives the relevant memory snapshot with a conversation.

**Session control.** Pause, resume, rewind to any checkpoint. Split-screen dual sessions. Token usage tracking. Import CLI session history. Dark / Light themes.

---

## Quick Start

### Download a release

1. Download the installer from [Releases](https://github.com/zerone-agents/zerone-app/releases)
2. Launch Zerone
3. Add a provider and its API credentials in **Settings > Providers**

### Build from source

| Prerequisite | Version |
|---|---|
| Node.js | 24 (matches CI) |
| npm | 10+ |

> **Windows native builds:** `npm run electron:dev` / `electron:build` compile the scoped file preview module (`native/preview-win32.c`) via node-gyp. This requires Visual Studio 2022 (Community is fine) or the standalone Build Tools with the **Desktop development with C++** workload (MSVC v143 + Windows SDK). The build fails fast with this guidance when the workload is missing.

```bash
git clone https://github.com/zerone-agents/zerone-app.git
cd zerone-app
npm install
npm run dev              # browser at http://localhost:3000
npm run electron:dev     # full desktop app
```

---

## First Launch

1. **Configure a Provider** — Settings > Providers, add API credentials
2. **Create a conversation** — Pick a working directory, select a mode (Code / Plan / Ask), choose a model
3. **Manage memory** (optional) — Review global, user, and workspace memory in the Memory page
4. **Add MCP servers** (optional) — MCP page in the sidebar

---

## Core Capabilities

### Conversation & Coding

| Capability | Description |
|---|---|
| Interaction modes | Code / Plan / Ask |
| Reasoning effort | Low / Medium / High / Max with Thinking mode |
| Permissions | Default / Full Access with per-action approval |
| Session control | Pause, resume, rewind to a checkpoint, and archive |
| Model switching | Switch models during a conversation |
| Split view | Run two sessions side by side |
| Attachments | Files and images with multimodal vision support |
| Slash commands | `/help`, `/clear`, `/cost`, `/compact`, `/doctor`, `/review`, and more |

### Extensions & Integrations

| Capability | Description |
|---|---|
| Providers | Anthropic / Bedrock / Vertex / custom endpoints |
| MCP servers | stdio / sse / http with runtime status monitoring |
| Skills | Custom, project, and global skills plus the skills.sh marketplace |
| Bridge | Remote control through Telegram, Feishu, Discord, and QQ |
| Image generation | Gemini / Anthropic image generation, batch jobs, and gallery |

### Data & Workspace

| Capability | Description |
|---|---|
| Persistent memory | Global memory, user preferences, and workspace-isolated memory |
| File browser | Project tree and syntax-highlighted previews |
| Usage analysis | Token counts, cost estimates, and daily usage charts |
| Local storage | SQLite in WAL mode; data remains local |
| Internationalization | English and Chinese |
| Themes | Light and dark themes |

---

## Platform & Installation

| Platform | Format | Architecture |
|---|---|---|
| macOS 13+ | .dmg | arm64 (Apple Silicon) + x64 |
| Windows | .exe (NSIS) | x64 + arm64 |
| Linux (not currently supported) | .AppImage / .deb / .rpm | x64 + arm64 |

Download from [Releases](https://github.com/zerone-agents/zerone-app/releases). Electron 45 requires macOS 13 (Ventura) or newer; macOS 12 is no longer supported. Linux packages are not currently a committed support target, and Linux auto-start is unavailable.

<details>
<summary>macOS: Gatekeeper warning</summary>

Right-click `Zerone.app` > Open > confirm. Or run:
```bash
xattr -cr /Applications/Zerone.app
```
</details>

<details>
<summary>Windows: SmartScreen warning</summary>

Click "More info" > "Run anyway".
</details>

---

## Documentation

- [Architecture](./ARCHITECTURE.md) — project structure, data flow, and technical stack
- [中文文档](./README_CN.md)

---

## FAQ

<details>
<summary>I cannot start a model request</summary>

Check the API key, endpoint, model, and network connection in **Settings > Providers**. Bedrock and Vertex may also require environment variables or IAM configuration.
</details>

<details>
<summary>A provider is configured but no models appear</summary>

Confirm that the API key is valid and the endpoint is reachable. Some providers, including Bedrock and Vertex, require environment variables or IAM configuration in addition to an API key.
</details>

<details>
<summary>What is the difference between <code>npm run dev</code> and <code>npm run electron:dev</code>?</summary>

`npm run dev` starts only the Next.js development server and runs Zerone in a browser at `http://localhost:3000`. `npm run electron:dev` starts both Next.js and the Electron shell, including native desktop features.
</details>

<details>
<summary>Where are memory files stored?</summary>

Zerone stores authoritative memory records in its local SQLite database. `~/.zerone/memories/MEMORY.md`, `USER.md`, and workspace files are read-only Markdown projections for inspection; edit memory through the structured Memory page.
</details>

<details>
<summary>Does Bridge require additional configuration?</summary>

Each Bridge channel (Telegram, Feishu, Discord, or QQ) requires its own bot token or application credentials. Configure the channel from the **Bridge** page after creating a bot on the target platform.
</details>

---

## Community

- [GitHub Issues](https://github.com/zerone-agents/zerone-app/issues) — bug reports and feature requests
- [GitHub Discussions](https://github.com/zerone-agents/zerone-app/discussions) — questions and discussion

---

## Contributing

1. Fork and create a feature branch
2. `npm install && npm run electron:dev`
3. `npm run test` before opening a PR
4. PR against `main`, one feature or fix per PR

```bash
npm run dev                    # Next.js dev server (browser)
npm run electron:dev           # Full Electron app
npm run build                  # Production build
npm run test                   # typecheck + unit tests
npm run lint                   # ESLint
npm run electron:pack:mac      # macOS DMG
npm run electron:pack:win      # Windows NSIS
npm run electron:pack:linux    # Linux AppImage/deb/rpm
```

Each package uses one `config/deployments/<id>.yaml` deployment. Omitting `--deployment` uses the repository's default deployment. To build with a specific deployment config:

```bash
npm run electron:pack:mac -- --deployment <id>
```

Data stored in `~/.zerone/` (SQLite, WAL mode). All data stays on your machine.

---

## Security

Please report security vulnerabilities privately through [GitHub Security Advisories](https://github.com/zerone-agents/zerone-app/security/advisories/new). Do not open a public issue for an exploitable vulnerability.

---

## License

[GNU Affero General Public License v3.0 only (AGPL-3.0-only)](LICENSE)
