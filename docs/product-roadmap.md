# Zerone 产品后续规划

> 当前版本：v0.7.7 | 规划日期：2026-06-30 | 规划周期：2026 Q3 — 2027 Q1

---

## 一、规划总览

| 阶段 | 时间 | 主题 | 核心交付 |
|------|------|------|---------|
| Phase 1 | 2026 Q3 前半 | 稳基座 | Cron 重构、CI/CD 搭建、第三方图片 MCP 接入 |
| Phase 2 | 2026 Q3 后半 | 强体验 | 记忆系统优化（分层 + 质量提升） |
| Phase 3 | 2026 Q4 | 拓终端 | 移动端 Web + PWA |
| Phase 4 | 2027 Q1 | 商业化 | 收费体系建立 |

---

## 二、详细规划

---

### 1. 重构 Cron 定时任务

#### 1.1 问题诊断

当前 Cron 系统存在架构级缺陷：

| 问题 | 严重度 | 根因 |
|------|--------|------|
| 窗口关闭后事件丢失 | P0 | 调度在渲染进程，窗口关闭 → `mainWindow` 为 null → `cron:fire` IPC 静默丢失 |
| 缺少 `/api/cron/notify` 端点 | P1 | Agent cron 工具调用返回 404 |
| 非法 cron 表达式静默失败 | P2 | `cron-parser` 返回 `Infinity` 无错误处理 |
| day-of-month / day-of-week OR 语义 | P3 | 不符合标准 cron AND 语义 |

核心矛盾：**Cron 调度的执行权放在了渲染进程，但 headless Agent 执行也在渲染进程，两者形成单点依赖。**

#### 1.2 方案：主进程原生调度

将 Cron 调度器从渲染进程迁移到 Electron 主进程，调度与执行解耦。

```
┌─────────────────────────────────────────────────┐
│                   主进程 (Main)                   │
│                                                   │
│  ┌─────────────┐    ┌──────────────────────────┐ │
│  │ CronScheduler│    │ HeadlessAgentExecutor     │ │
│  │ (cron-parser) │───→│ createHeadlessAgent()    │ │
│  │              │    │ query() → result          │ │
│  └──────┬──────┘    └──────────────────────────┘ │
│         │                                         │
│    SQLite CRUD                                    │
│    (任务存储 + 执行日志)                            │
└─────────┼─────────────────────────────────────────┘
          │ IPC (状态同步，非必须)
          ▼
┌─────────────────────┐
│    渲染进程 (UI)      │
│                      │
│  Cron 管理面板        │
│  执行日志查看         │
└──────────────────────┘
```

#### 1.3 实施要点

**数据存储：**
- 任务定义存 SQLite（`cron_tasks` 表），主进程直接读写
- 执行日志存 SQLite（`cron_task_logs` 表），含 status / output / error / durationMs

**执行流程：**
1. 主进程启动时初始化 `CronScheduler`，从 SQLite 加载所有 active 任务
2. 每分钟 tick → 检查到期任务 → 创建 headless agent → 执行 prompt
3. 执行完毕写日志，更新 `lastRunAt` / `nextRunAt`
4. 窗口关闭不影响调度（主进程常驻）

**表达式处理：**
- 严格校验 5-field cron 表达式，拒绝非法输入并返回错误信息
- 统一 day-of-month / day-of-week 为标准 AND 语义
- 支持 `@daily` / `@hourly` 等快捷语法

**IPC 接口（主进程 → 渲染进程）：**
- `cron:list` — 返回任务列表 + 下次执行时间
- `cron:create` / `cron:update` / `cron:delete` — 管理任务
- `cron:logs` — 查询执行日志（cursor 分页）
- `cron:status-changed` — 主进程主动推送状态变更

**用户退出处理：**
- 用户完全退出应用（Cmd+Q）→ 停止调度器，已在执行的任务取消
- 用户关闭窗口（Cmd+W）→ 主进程常驻，调度器继续运行
- 系统托盘模式下调度器正常运行

#### 1.4 验收标准

- [ ] 窗口关闭状态下，定时任务正常触发并执行
- [ ] 执行结果持久化，可在 UI 中查看历史日志
- [ ] 非法表达式返回明确错误，不静默失败
- [ ] 系统托盘常驻时调度不中断
- [ ] 完全退出应用时优雅停止

---

### 2. 搭建自动化测试流程

#### 2.1 CI/CD 平台：GitLab CI

项目托管在 GitLab（`gitlab/client`），使用 GitLab CI 作为 CI/CD 平台。

#### 2.2 Pipeline 设计

```
┌──────────┐    ┌──────────┐    ┌──────────┐    ┌──────────┐
│  Stage 1  │    │  Stage 2  │    │  Stage 3  │    │  Stage 4  │
│  Check    │───→│  Test     │───→│  Build    │───→│  Release  │
│           │    │           │    │           │    │  (tag)    │
│ lint      │    │ unit      │    │ next build│    │ electron  │
│ typecheck │    │ smoke     │    │ esbuild   │    │ builder   │
│           │    │ e2e       │    │           │    │           │
└──────────┘    └──────────┘    └──────────┘    └──────────┘
```

**Stage 1 — Check（每次 MR / push 触发）：**
- `npm run lint` — ESLint 全量检查
- `npm run lint:colors` — 颜色规范检查
- `npm run typecheck` — TypeScript 类型检查

**Stage 2 — Test（Check 通过后）：**
- `npm run test:unit` — 单元测试（node:test）
- `npm run test:smoke` — 核心路径冒烟测试（~15s）
- `npm run test:e2e` — 完整 E2E 测试（~60s+，仅 main 分支 / MR）

**Stage 3 — Build（Test 通过后，仅 main / tag）：**
- `npm run build` — Next.js production build
- `npm run electron:pack` — Electron 打包（macOS + Windows + Linux）

**Stage 4 — Release（仅 tag 触发，手动确认）：**
- 上传构建产物到 GitLab Release
- 生成 changelog

#### 2.3 测试金字塔 & 优先级

**现有覆盖：**

| 层级 | 现状 | 目标 |
|------|------|------|
| Type Check | ✅ 已有 | 保持 |
| Unit Tests | 4 个文件，覆盖极薄 | 20+ 文件，核心模块覆盖 |
| Smoke Tests | ✅ 已有 | 保持并扩展关键路径 |
| E2E Tests | 36 个 | 保持，按需补充 |

**需要补的高价值单元测试（按优先级）：**

| 优先级 | 模块 | 文件 | 测试重点 |
|--------|------|------|---------|
| P0 | Stream Pipeline | `src/lib/final-content.ts` | content blocks 构建、截断逻辑 |
| P0 | Error Classifier | `src/lib/error-classifier.ts` | 16 种错误分类准确性 |
| P0 | Provider Resolver | `src/lib/provider-resolver.ts` | 多 provider 解析、fallback |
| P1 | Memory System | `src/lib/memory/file-provider.ts` | 读写、容量管理、migration |
| P1 | Dreaming Engine | `src/lib/dreaming/dream-engine.ts` | 分析→执行两阶段、工具调用记录 |
| P1 | DB Migrations | `src/lib/db/migrations.ts` | 幂等性、顺序执行、回滚安全 |
| P2 | Bridge Adapters | `src/lib/bridge/*.ts` | 消息解析、Markdown 转换 |
| P2 | Cron (重构后) | `electron/cron/` | 调度器 tick、表达式校验 |
| P2 | Workspace Memory | `src/lib/memory/workspace-provider.ts` | 路径 hash、晋升逻辑 |

#### 2.4 Runner 配置

```yaml
# .gitlab-ci.yml 结构
stages:
  - check
  - test
  - build
  - release

variables:
  npm_config_cache: .npm

# 缓存 node_modules 加速
.node_cache: &node_cache
  cache:
    key: ${CI_COMMIT_REF_SLUG}
    paths:
      - .npm/
      - node_modules/

check:
  stage: check
  <<: *node_cache
  script:
    - npm ci
    - npm run lint
    - npm run lint:colors
    - npm run typecheck

test:unit:
  stage: test
  <<: *node_cache
  script:
    - npm run test:unit

test:e2e:
  stage: test
  <<: *node_cache
  script:
    - npm run build
    - npm run test:smoke
    - npm run test:e2e
  only:
    - main
    - merge_requests

build:
  stage: build
  <<: *node_cache
  script:
    - npm run electron:pack
  artifacts:
    paths:
      - release/
  only:
    - main
    - tags

release:
  stage: release
  script:
    - echo "Upload to GitLab Release"
  only:
    - tags
  when: manual
```

#### 2.5 验收标准

- [ ] 每次 push / MR 自动触发 Check + Unit Test
- [ ] main 分支 MR 额外触发 E2E 测试
- [ ] Tag 触发构建 + 手动发布
- [ ] Pipeline 平均耗时 < 10 分钟（Check + Test 阶段）
- [ ] 新增 P0 模块 100% 有单元测试

---

### 3. 接入第三方图片生成 MCP

#### 3.1 方案概述

通过 MCP 协议接入第三方图片生成服务，用户在 `settings.json` 中配置 MCP Server，Zerone 自动发现并注册工具。

#### 3.2 支持的 MCP 服务（按优先级）

| 优先级 | MCP Server | 底层模型 | 说明 |
|--------|-----------|---------|------|
| P0 | `@anthropic/mcp-dalle` | DALL-E 3 | OpenAI 官方，稳定可靠 |
| P0 | `@anthropic/mcp-midjourney` | Midjourney | 高质量艺术风格 |
| P1 | `@anthropic/mcp-replicate` | Flux / SDXL 等 | 开源模型，灵活选择 |
| P1 | `@anthropic/mcp-stability` | Stable Diffusion 3 | 本地部署友好 |
| P2 | 自定义 stdio MCP | 任意 | 用户自行开发对接 |

#### 3.3 配置方式

用户在 `~/.zerone/settings.json` 中添加：

```json
{
  "mcpServers": {
    "image-gen": {
      "type": "stdio",
      "command": "npx",
      "args": ["-y", "@anthropic/mcp-dalle"],
      "env": {
        "OPENAI_API_KEY": "sk-..."
      }
    }
  }
}
```

Zerone 启动时自动发现 `image-gen` 服务，注册其提供的工具（如 `mcp__image-gen__generate_image`）。

#### 3.4 图片结果展示

Agent 调用图片生成工具后，结果需要渲染到对话中：

**数据流：**
```
Agent 调用 mcp__image-gen__generate_image
  → MCP Server 返回 { url: "https://..." } 或 { base64: "..." }
  → SDK 将结果作为 tool_result 返回
  → 渲染进程识别图片类型 → 展示图片预览卡片
```

**UI 设计：**
- 对话中展示图片预览卡片（缩略图 + 全屏查看 + 下载按钮）
- 支持多张图片批量生成时的网格布局
- 图片生成中显示 loading 状态 + 预估时间

**本地存储：**
- 生成的图片自动保存到 `~/.zerone/generated-images/` 目录
- 文件名格式：`{timestamp}-{prompt-hash}.png`
- 在文件预览中可查看历史生成记录

#### 3.5 MCP 工具发现优化

当前 MCP 工具对 Agent 透明，但用户不知道有哪些工具可用：

- 设置页面新增「已连接工具」列表，展示每个 MCP 服务提供的工具名称和描述
- Agent 在对话中首次使用某工具时，在 UI 中标注"MCP 工具"标签
- MCP 连接失败时在设置页面显示错误状态

#### 3.6 验收标准

- [ ] 配置第三方图片 MCP 后，Agent 可调用生成图片
- [ ] 图片结果在对话中正确渲染（URL / base64 两种格式）
- [ ] 生成的图片自动保存到本地
- [ ] 设置页面可查看已连接的 MCP 工具列表
- [ ] MCP 连接失败有明确错误提示

---

### 4. 收费体系建立

#### 4.1 分层设计

| 层级 | 目标用户 | 核心能力 | 定价 |
|------|---------|---------|------|
| **Free** | 个人尝鲜 | 基础 Agent 对话、有限 Skill 数量、本地记忆、单设备 | — |
| **Pro** | 个人 / 小团队 | 无限 Agent / Skill、云端记忆同步、多设备、高级模型接入 | — |
| **Team** | 中小企业 | Pro 全部 + 团队协作、共享 Agent 配置、管理后台、IM Bridge | — |
| **Enterprise** | 中大型企业 | 私有化部署、定制开发、SLA、专属支持 | 按需报价 |

> 注：具体价格根据市场定位和成本核算后确定，不在规划阶段锁定。

#### 4.2 付费能力矩阵

| 能力 | Free | Pro | Team | Enterprise |
|------|------|-----|------|-----------|
| Agent 对话 | ✅ 基础次数 | ✅ 无限 | ✅ 无限 | ✅ 无限 |
| Skill 数量 | 3 个 | 无限 | 无限 | 无限 |
| 模型接入 | 基础模型 | 高级模型 | 高级模型 | 自定义部署 |
| 本地记忆 | ✅ | ✅ | ✅ | ✅ |
| 云端记忆同步 | — | ✅ | ✅ | ✅ |
| 多设备同步 | — | ✅ | ✅ | ✅ |
| MCP Server | 1 个 | 无限 | 无限 | 无限 |
| IM Bridge | — | 1 通道 | 无限 | 无限 + 定制 |
| 团队协作 | — | — | ✅ | ✅ |
| 共享 Agent 配置 | — | — | ✅ | ✅ |
| 管理后台 | — | — | ✅ | ✅ |
| 私有化部署 | — | — | — | ✅ |
| SLA / 专属支持 | — | — | — | ✅ |

#### 4.3 技术实现

**账户系统：**
- 基于现有 OAuth 设计（`zerone://` protocol handler）扩展
- 账户信息存本地 SQLite，云端做 License 校验
- 支持邮箱 + 密码注册 / 第三方 OAuth 登录

**License 验证：**
```
┌──────────┐     验证请求      ┌──────────────┐
│  客户端   │ ───────────────→ │ License Server│
│           │ ←─────────────── │              │
│ 本地缓存  │     License Info  │  有效期/功能  │
│ (离线可用)│                   │  配额/团队    │
└──────────┘                   └──────────────┘
```
- 在线时实时校验，离线时本地缓存兜底（7 天宽限期）
- License 信息包含：tier、有效期、功能白名单、用量配额

**用量计量：**
- 本地记录每次模型调用的 token 消耗
- 定期同步到云端（后台静默，不影响使用体验）
- 超出配额时降级提示（非硬性截断）

**付费引导 UI：**
- 功能被锁定时展示升级提示（说明解锁后能获得什么）
- 设置页面展示当前 tier + 用量统计
- 到期前 7 天 / 3 天 / 当天分级提醒

#### 4.4 验收标准

- [ ] 用户可注册/登录，获取 License
- [ ] 不同 tier 的功能限制正确生效
- [ ] 离线宽限期正常降级
- [ ] 用量统计准确，超配额有引导提示
- [ ] 付费引导 UI 不干扰正常使用流程

---

### 5. 移动端 Web + PWA

#### 5.1 定位

移动端 Web 版作为"随身对话终端"，覆盖用户在移动场景下的核心需求：
- 查看和继续已有 Session
- 发起新对话
- 接收通知（Session 完成、Cron 任务结果）
- 基础设置（切换 Agent、查看记忆）

**不是**桌面版的完整替代 — 文件预览、Git 操作、MCP 管理等重型功能保留在桌面端。

#### 5.2 技术方案

```
┌─────────────────────────────────────────────┐
│              Next.js 16 (App Router)         │
│                                              │
│  桌面端独占              共享                 │
│  ├─ electron/           ├─ src/app/chat/     │
│  ├─ src/components/     ├─ src/components/   │
│  │  git-panel/          │  chat/             │
│  │  file-preview/       ├─ src/hooks/        │
│  │  mcp-manager/        ├─ src/lib/          │
│  │                      ├─ src/types/        │
│  桌面端独占              │                    │
│  └─ src/components/     │                    │
│     settings-mcp/       │                    │
│     bridge-manager/     │                    │
└─────────────────────────────────────────────┘
```

**代码复用策略：**
- 对话相关组件（`src/components/chat/`）直接复用
- Hooks 和 lib 层 100% 共享
- 桌面端独占功能通过条件渲染隔离（`isDesktop` flag）
- 移动端新增响应式布局组件

**后端复用：**
- 桌面端：Next.js API Routes 直接调用本地 SQLite
- 移动端：同样的 Next.js API Routes，但通过远程服务端部署

#### 5.3 PWA 能力

| 能力 | 实现方式 |
|------|---------|
| 离线缓存 | Service Worker 缓存 App Shell + 最近 Session 数据 |
| 推送通知 | Web Push API（Session 完成、Cron 结果、权限请求） |
| 添加到主屏 | manifest.json + 自定义图标 |
| 全屏体验 | `"display": "standalone"`，隐藏浏览器 UI |
| 快速启动 | 预缓存关键资源，首屏 < 2s |

#### 5.4 架构演进

```
阶段 1（当前）：               阶段 2（目标）：
┌──────────┐                  ┌──────────┐    ┌──────────┐
│ Electron │                  │  Mobile  │    │ Electron │
│   App    │                  │  Browser │    │   App    │
│          │                  │  (PWA)   │    │          │
└────┬─────┘                  └────┬─────┘    └────┬─────┘
     │                              │               │
     │ 本地 API Routes              │    云端 API    │ 本地 API
     ▼                              ▼               ▼
┌──────────┐                  ┌──────────────────────┐
│  SQLite  │                  │    Cloud Backend     │
│ (本地)   │                  │  ┌──────┐ ┌──────┐  │
└──────────┘                  │  │ Sync │ │ Auth │  │
                              │  └──┬───┘ └──────┘  │
                              │     │               │
                              │  ┌──▼───────────┐   │
                              │  │   SQLite /    │   │
                              │  │   PostgreSQL  │   │
                              │  └──────────────┘   │
                              └──────────────────────┘
```

**关键：移动端需要云端后端。** 桌面端 SQLite 无法直接被移动端访问，需要引入同步层或独立的云端数据库。这与收费体系中的"云端同步"能力复用同一基础设施。

#### 5.5 IM 桥接的定位调整

| 策略 | 说明 |
|------|------|
| 保留轻量通知 | Telegram / 飞书仍可作为通知渠道（"你的 Session 完成了"） |
| 移除完整对话能力 | 不再在 IM 中支持完整 Agent 对话（引导用户到 App / PWA） |
| 逐步缩减 adapter 维护 | 优先维护 Telegram（用户量最大），其余按需 |

#### 5.6 验收标准

- [ ] 移动端浏览器可访问、登录、发起对话
- [ ] 添加到主屏后体验接近原生 App
- [ ] 推送通知正常到达（Session 完成、Cron 结果）
- [ ] 离线状态下可查看最近缓存的 Session
- [ ] 桌面端独占功能在移动端正确隐藏

---

### 6. 记忆系统优化

#### 6.1 现状

```
当前架构：
┌─────────────────────────────────────────────┐
│             System Prompt 注入               │
│  ┌─────────┐ ┌──────┐ ┌───────────┐        │
│  │ memory  │ │ user │ │ workspace │  全量   │
│  │(22000c) │ │(1375c)│ │(10000c)  │  注入   │
│  └────┬────┘ └──┬───┘ └─────┬─────┘        │
│       │         │           │               │
│       ▼         ▼           ▼               │
│  ~/.openagent/memory/<agent>/memories.md    │
│                                              │
│  Dreaming Engine（夜间整理）                   │
│  ├─ 分析：审阅所有记忆条目                     │
│  └─ 执行：add / replace / remove / 晋升      │
└─────────────────────────────────────────────┘
```

**已知问题：**
- 全量注入：记忆条目越多，system prompt 越大，token 消耗越高
- 无检索能力：只能全量载入或靠 Session Search 工具间接搜索
- 质量参差：Dreaming 整理后仍有冗余、过时条目残留
- 无来源追踪：不知道哪条记忆来自哪次对话

#### 6.2 优化方向 A：智能分层（按需加载）

**设计：**

```
┌─────────────────────────────────────────────┐
│                 热记忆层                      │
│  最近 7 天 + 被引用 ≥ 2 次的条目              │
│  → 注入 System Prompt（≤ 8000 chars）        │
├─────────────────────────────────────────────┤
│                 温记忆层                      │
│  近期（30 天）但低频引用的条目                 │
│  → 通过 Memory Recall 工具按需检索            │
├─────────────────────────────────────────────┤
│                 冷记忆层                      │
│  超过 30 天未引用 / Dreaming 标记为低价值      │
│  → Dreaming 自动归档或删除                    │
└─────────────────────────────────────────────┘
```

**实现要点：**

| 要素 | 方案 |
|------|------|
| 热度追踪 | 每条记忆增加 `lastAccessedAt` 和 `accessCount` 字段 |
| 分层判定 | Dreaming 引擎在夜间整理时重新计算分层，更新 `tier` 字段 |
| 按需检索 | 新增 `Memory.recall` 工具，Agent 按关键词/语义检索温记忆 |
| 注入策略 | System Prompt 只注入热记忆 + 各层统计摘要 |

**数据模型变更：**
```typescript
interface MemoryEntry {
  id: string;
  target: MemoryTarget;
  agentName: string;
  content: string;
  createdAt: string;
  updatedAt: string;
  // 新增字段
  tier: 'hot' | 'warm' | 'cold';     // 分层
  lastAccessedAt: string;             // 最近访问时间
  accessCount: number;                // 访问次数
  sourceSessionId?: string;           // 来源 Session（方向 B）
}
```

#### 6.3 优化方向 B：记忆质量提升

**6.3.1 Dreaming 引擎增强：**

| 改进项 | 描述 |
|--------|------|
| 冲突检测 | 新写入记忆与已有记忆语义矛盾时，标记冲突并提示用户确认 |
| 来源追踪 | 每条记忆记录 `sourceSessionId` + `sourceMessageId`，可追溯到原始对话 |
| 质量评分 | Dreaming 为每条记忆打质量分（0-100），低于阈值的自动归档 |
| 合并增强 | 多条相关记忆合并时保留所有来源引用 |

**6.3.2 记忆可视化 UI：**

```
┌─────────────────────────────────────────────────┐
│  记忆管理面板                                     │
│                                                   │
│  ┌─────────────────────────────────────────────┐ │
│  │ 🟢 热记忆 (12 条)        8,240 / 22,000 chars │ │
│  │ ├ 用户偏好使用 TypeScript          6/15 引用  │ │
│  │ ├ 项目使用 GitLab CI               3/10 引用  │ │
│  │ └ ...                            [展开]      │ │
│  ├─────────────────────────────────────────────┤ │
│  │ 🟡 温记忆 (28 条)                            │ │
│  │ ├ npm 安装问题经验 (来源: Session #42)        │ │
│  │ └ ...                            [展开]      │ │
│  ├─────────────────────────────────────────────┤ │
│  │ ⚪ 冷记忆 (5 条)         待 Dreaming 清理     │ │
│  └─────────────────────────────────────────────┘ │
│                                                   │
│  [手动编辑] [触发 Dreaming] [查看来源]             │
└─────────────────────────────────────────────────┘
```

**6.3.3 记忆冲突处理流程：**

```
Agent 检测到用户偏好变更
  │
  ▼
与已有记忆比对，发现矛盾
  │
  ▼
┌──────────────────────────────┐
│ 记忆冲突提示（UI inline）     │
│                              │
│ 已有记忆：「用户偏好 pnpm」   │
│ 新信息：「以后用 npm 吧」     │
│                              │
│ [更新为 npm] [保留原记忆]     │
└──────────────────────────────┘
  │
  ▼
用户选择 → 执行对应操作 → 记录变更日志
```

#### 6.4 实施优先级

| 阶段 | 内容 | 预估周期 |
|------|------|---------|
| 第一步 | 数据模型扩展（tier + accessCount + sourceSessionId）+ DB 迁移 | 0.5 周 |
| 第二步 | Dreaming 引擎增强（分层判定 + 质量评分 + 冲突检测） | 1.5 周 |
| 第三步 | Memory Recall 工具（按需检索温记忆） | 1 周 |
| 第四步 | 记忆管理面板 UI（分层展示 + 来源追踪 + 手动编辑） | 1 周 |
| 第五步 | 冲突处理 UI + 手动触发 Dreaming | 0.5 周 |

#### 6.5 验收标准

- [ ] System Prompt 仅注入热记忆，token 消耗降低 ≥ 30%
- [ ] Agent 可通过 `Memory.recall` 工具按需检索温记忆
- [ ] 每条记忆可追溯到来源 Session
- [ ] 记忆管理面板可查看分层状态、来源、引用次数
- [ ] Dreaming 自动识别并标记冲突记忆

---

## 三、风险与依赖

| 风险 | 影响范围 | 应对策略 |
|------|---------|---------|
| Cron 重构影响现有任务 | Cron 用户 | 迁移脚本自动转换旧任务格式，保留兼容期 |
| 移动端 Web 需要云端后端 | Phase 3 | 与收费体系的账户系统共用基础设施，合并开发 |
| 第三方图片 MCP 服务不稳定 | 图片生成 | 支持配置多个 MCP，fallback 机制 |
| 记忆分层引入复杂度 | 记忆系统 | 渐进式迁移，旧数据自动标记为 hot |
| 收费体系需要法务合规 | 商业化 | 提前咨询法律顾问，确保条款合规 |

---

## 四、里程碑

| 时间 | 里程碑 | 交付物 |
|------|--------|--------|
| 2026-07 | Cron 重构完成 | 主进程调度 + 执行日志 + UI 面板 |
| 2026-07 | CI/CD 上线 | GitLab Pipeline 覆盖 check → test → build |
| 2026-08 | 图片 MCP 可用 | 第三方图片 MCP 接入 + 图片渲染 + 工具发现 UI |
| 2026-09 | 记忆系统优化 | 分层注入 + 按需检索 + 管理面板 |
| 2026-10 | 移动端 Web 上线 | PWA + 响应式对话 + 推送通知 |
| 2026-11 | 收费体系 MVP | 账户系统 + License 校验 + 分级功能限制 |
| 2026-12 | 收费体系正式上线 | 用量计量 + 付费引导 + 完整计费流程 |
