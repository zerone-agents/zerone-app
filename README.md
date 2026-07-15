<img src="docs/icon-readme.png" width="32" height="32" alt="Zerone" style="vertical-align: middle; margin-right: 8px;" /> Zerone
===

A native desktop AI agent client. Multi-provider support, MCP extensions, custom skills, cross-platform bridge, and an assistant workspace that adapts to your projects.

Built on [open-agent-sdk](https://www.npmjs.com/package/@zerone-agent/open-agent-sdk) — Electron 40 + Next.js 16 (App Router) + React 19 + better-sqlite3.

[![Platform](https://img.shields.io/badge/platform-macOS%20%7C%20Windows%20%7C%20Linux-lightgrey)](https://github.com/zerone-agent/zerone-app/releases)
[![License](https://img.shields.io/badge/license-BSL--1.1-orange)](LICENSE)

[中文文档](./README_CN.md) | [日本語](./README_JA.md)

![Zerone](docs/screenshot.png)

---

## Features

**Multi-provider, one interface.** Anthropic, Bedrock, Vertex, or any OpenAI-compatible endpoint. Switch providers and models mid-conversation.

**MCP + Skills.** Add MCP servers (stdio / sse / http) with runtime status monitoring. Define reusable prompt-based skills — global or per-project. Browse and install community skills.

**Bridge.** Connect Zerone to Telegram, Feishu, Discord, and QQ. Send a message from your phone, get the AI response wherever you are.

**Assistant Workspace.** Set a workspace directory with persona files (soul.md, user.md), rules (claude.md), and persistent memory (memory.md). Onboarding flows and daily check-ins keep the assistant aligned with your project.

**Session control.** Pause, resume, rewind to any checkpoint. Split-screen dual sessions. Token usage tracking. Import CLI session history. Dark / Light themes.

---

## Quick Start

### Download a release

1. Install the Claude Code CLI: `npm install -g @anthropic-ai/claude-code`
2. Authenticate: `claude login`
3. Download the installer from [Releases](https://github.com/zerone-agent/zerone-app/releases)
4. Launch Zerone

### Build from source

| Prerequisite | Version |
|---|---|
| Node.js | 18+ |
| Claude Code CLI | Installed and authenticated |

```bash
git clone https://github.com/zerone-agent/zerone-app.git
cd Zerone
npm install
npm run dev              # browser at http://localhost:3000
npm run electron:dev     # full desktop app
```

---

## First Launch

1. **Authenticate Claude** — `claude login` in your terminal
2. **Configure a Provider** — Settings > Providers, add API credentials
3. **Create a conversation** — Pick a working directory, select a mode (Code / Plan / Ask), choose a model
4. **Set up Assistant Workspace** (optional) — Settings > Assistant, choose a workspace directory, enable Onboarding
5. **Add MCP servers** (optional) — MCP page in the sidebar

---

## Architecture

```
src/
├── app/              Next.js App Router — pages + API routes
│   ├── api/chat/       Chat streaming endpoint + collectors
│   ├── chat/           Chat UI
│   └── settings/       App settings
├── components/       React components
│   ├── ui/             Radix primitives (Button, Dialog, Tabs…)
│   ├── chat/           Chat interface (MessageList, CodeBlock…)
│   ├── ai-elements/    AI response rendering (artifact, reasoning, tool…)
│   └── layout/         App shell, header, nav
├── lib/              Core business logic
│   ├── agent-client/     SDK orchestration (config, prompt, stream handlers)
│   ├── db/               SQLite schema + migrations (MigrationStep pipeline)
│   ├── stream-session-manager/  SSE stream lifecycle
│   ├── bridge/           IM Bridge subsystem
│   │   ├── conversation-engine/   Message processing
│   │   ├── bridge-manager/        Lifecycle + command dispatch
│   │   ├── markdown/              IR + platform renderers
│   │   └── adapters/              Telegram, Discord, Feishu, QQ
│   └── error-classifier.ts   16-category structured errors
├── hooks/            React hooks (useSSEStream, useTranslation…)
├── types/            TypeScript types
└── i18n/             English + Chinese

electron/
├── main.ts           Electron main process (window, IPC)
└── preload.ts        contextBridge API
```

**Data flow:**

```
User input → POST /api/chat
  → agent-client (resolve config, build prompt, create SDK agent)
  → SDK SSE stream
  → stream-session-manager (lifecycle, streaming blocks)
  → useSSEStream hook (parse, dispatch events)
  → MessageList render
  → db persist to SQLite
```

**Bridge data flow:**

```
IM message → Adapter (long-poll / WebSocket)
  → bridge-manager (dispatch)
  → conversation-engine (process via SDK)
  → delivery-layer (format + chunk)
  → Adapter send back to IM
```

Full architecture details: [ARCHITECTURE.md](./ARCHITECTURE.md)

---

## Platform & Installation

| Platform | Format | Architecture |
|---|---|---|
| macOS | .dmg | arm64 (Apple Silicon) + x64 |
| Windows | .exe (NSIS) | x64 + arm64 |
| Linux | .AppImage / .deb / .rpm | x64 + arm64 |

Download from [Releases](https://github.com/zerone-agent/zerone-app/releases).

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

📖 [English](https://agent-use.zerone.life/docs) | [中文](https://agent-use.zerone.life/zh/docs)

**User guides:**
- [Providers](https://agent-use.zerone.life/docs/providers) — Anthropic, Bedrock, Vertex, custom endpoints
- [MCP Servers](https://agent-use.zerone.life/docs/mcp) — Adding and managing MCP servers
- [Skills](https://agent-use.zerone.life/docs/skills) — Custom skills and marketplace
- [Bridge](https://agent-use.zerone.life/docs/bridge) — Remote control via Telegram, Feishu, Discord, QQ
- [Assistant Workspace](https://agent-use.zerone.life/docs/assistant-workspace) — Persona, memory, check-ins
- [FAQ](https://agent-use.zerone.life/docs/faq)

**Developer docs:**
- [ARCHITECTURE.md](./ARCHITECTURE.md) — Architecture, tech stack, data flow
- [AGENTS.md](./AGENTS.md) — Code style, build commands, conventions
- [docs/handover/](./docs/handover/) — Design decisions and handover documents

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

Data stored in `~/.zerone/` (SQLite, WAL mode). All data stays on your machine.

---

## License

[Business Source License 1.1 (BSL-1.1)](LICENSE)

- **Personal / academic / non-profit**: free and unrestricted
- **Commercial use**: requires a license — contact 7418@openclaw.ai
- **Change date**: 2029-03-16 — converts to Apache 2.0
