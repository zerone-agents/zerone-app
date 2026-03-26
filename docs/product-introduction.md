# Yi-One 产品介绍

办公场景的通用 Agent，企业级类 OpenClaw 的办公助手。

---

## 产品定位

Yi-One 是企业办公场景的 AI Agent 助手，为团队提供统一、安全、可扩展的智能办公能力。通过多模型支持、MCP 扩展体系和跨平台集成，让 AI 真正融入日常工作流。

**核心价值：**
- **通用 Agent**：代码编写、文档处理、数据分析、流程自动化 —— 一个助手覆盖多种办公场景
- **企业级安全**：数据本地存储，支持私有化部署，敏感信息不外流
- **无界协作**：打通 Telegram、飞书、Discord、QQ，随时随地与 AI 协作

---

## 核心能力

### 一、多模型统一入口

支持 Anthropic、OpenRouter、Bedrock、Vertex 及自定义端点，一个界面管理所有 AI Provider：
- 对话中实时切换模型，上下文不丢失
- 统一的权限管理和用量追踪
- 支持 Code / Plan / Ask 三种交互模式

### 二、MCP + Skills 双扩展体系

**MCP (Model Context Protocol)：**
- 标准 MCP 服务器接入（stdio / sse / http）
- 运行时状态监控
- 企业内部知识库、工具无缝集成

**Skills 技能系统：**
- 定义可复用的提示词技能
- 全局 / 项目级 / 团队级三种范围
- skills.sh 技能市场获取社区最佳实践

### 三、智能助手工作区

让 AI 真正"懂"你的团队和项目：
- `soul.md` — 助手人设与角色定义
- `user.md` — 用户档案与偏好
- `claude.md` — 团队规则与编码规范
- `memory.md` — 长期记忆与知识沉淀

支持 Onboarding 流程和每日签到，持续积累团队知识。

### 四、Bridge 跨平台桥接

远程控制，随时随地办公：
- Telegram / 飞书 / Discord / QQ 多平台接入
- 桌面端处理，移动端收发
- 消息格式智能适配

### 五、专业办公功能

| 能力 | 说明 |
|------|------|
| 会话管理 | 暂停、恢复、回退到任意检查点 |
| 分屏协作 | 左右双会话并行工作 |
| 附件支持 | 文档、图片、代码多模态输入 |
| 用量分析 | Token 计数、费用估算、团队用量图表 |
| 批量任务 | 图片生成等批量操作队列 |
| 本地存储 | SQLite WAL 模式，数据全部在本地 |

---

## 企业部署

### 私有化部署

支持完全私有化部署，企业数据不出内网：
- 自建 API 端点对接
- 本地 SQLite 数据库
- 自定义 Provider 和模型选择策略

### 数据安全

- 所有会话数据本地存储（`~/.yione/`）
- 无云端同步，数据全在用户设备
- 支持 API Key 本地加密存储
- 审计日志可追溯（通过 runtime-log）

### 平台支持

| 平台 | 格式 | 架构 |
|------|------|------|
| macOS | DMG | arm64 (Apple Silicon) + x64 (Intel) |
| Windows | NSIS 安装包 | x64 + arm64 |
| Linux | AppImage / deb / rpm | x64 + arm64 |

---

## 技术架构

Yi-One 基于 Electron + Next.js 构建，采用 Claude Agent SDK 与 AI 模型交互：

```
前端（Next.js App Router）
    ↓ REST API
业务层（claude-client.ts + bridge）
    ↓ SSE 流
Claude Agent SDK
    ↓
AI Provider（Anthropic/OpenRouter/...）
```

**核心模块：**
- `lib/db.ts` — SQLite 数据持久化（12 张表）
- `lib/claude-client.ts` — SDK 封装与消息流管理
- `lib/bridge/` — IM Bridge 子系统（Telegram/飞书/...）
- `components/chat/` — 会话界面组件
- `components/ai-elements/` — AI 响应渲染（推理、工具调用、artifact）

完整架构见 [ARCHITECTURE.md](../ARCHITECTURE.md)。

---

## 与 OpenClaw 的关系

Yi-One 定位为"企业级类 OpenClaw 的办公助手"：

| 维度 | OpenClaw | Yi-One |
|------|----------|-------|
| 定位 | 企业办公 Agent 平台 | 企业办公 Agent 客户端 |
| 部署 | Web/SaaS | 桌面应用 |
| 数据 | 云端/私有化 | 本地优先 |
| 扩展 | 插件体系 | MCP + Skills |
| 目标 | 企业团队 | 团队 + 个人 |

Yi-One 可以作为 OpenClaw 的桌面客户端接入，也可以独立使用。

---

## 快速开始

### 安装

1. 安装依赖：`npm install -g @anthropic-ai/claude-code`
2. 认证：`claude login`
3. 下载：从 [Releases](https://github.com/yione/Yi-One/releases) 获取安装包
4. 启动 Yi-One

### 首次配置

1. **认证** — 完成Claude 认证（或配置自定义 Provider）
2. **工作区** — 设置工作目录，创建助手人设文件
3. **MCP / Skills** — 按需添加扩展能力
4. **Bridge** — 配置 IM 桥接通道（可选）

详细文档：[yione.sh/zh/docs](https://www.yione.sh/zh/docs)

---

## 许可证

Business Source License 1.1 (BSL-1.1)：
- 个人/学术/非盈利用途：免费
- 商业用途：需单独授权（联系 7418@openclaw.ai）
- Change Date：2029-03-16 — 之后转为 Apache 2.0

---

## 社区与支持

- 微信用户群：扫描二维码入群（见 README）
- GitHub Issues：Bug 反馈和功能建议
- GitHub Discussions：问题讨论和经验分享

---

**Yi-One — 让 AI 成为你的通用办公助手。**