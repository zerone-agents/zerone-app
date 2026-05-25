# Yi-One 记忆系统：调研与实现计划

> 基于 Hermes Agent 原生记忆系统设计。SDK 提供 MemoryProvider 接口 + 内置工具，Client 通过全局副作用注入 SQLite 实现。
> 创建日期：2026-05-25 | 修订：2026-05-25（代码忠实度验证 + 最终方案确认）

---

## 一、Hermes Agent 记忆系统架构分析

> 参考：[NousResearch/hermes-agent](https://github.com/NousResearch/hermes-agent) v0.14.0

### 1.1 概述

Hermes Agent 是 Nous Research 出品的自进化 AI 编码 Agent（166k stars），核心特性是**闭环学习**。原生记忆系统采用**两层架构**。

### 1.2 第一层：有界工作记忆（MEMORY.md + USER.md）

两个文件存放在 `~/.hermes/memories/`，条目用 `§` 分隔：

| 文件 | 用途 | 容量 |
|------|------|------|
| MEMORY.md | Agent 笔记 — 环境事实、约定 | 2,200 字符（~800 tokens） |
| USER.md | 用户画像 — 偏好、沟通风格 | 1,375 字符（~500 tokens） |

格式示例：
```
══════════════════════════════════════════════
MEMORY (your personal notes) [67% — 1,474/2,200 chars]
══════════════════════════════════════════════
User's project is a Rust web service at ~/code/myapi using Axum + SQLx§
This machine runs Ubuntu 22.04, has Docker and Podman installed§
User prefers concise responses, dislikes verbose explanations
```

**注入机制**：会话启动时加载为**冻结快照**渲染到 system prompt，会话内不更新（保护 prefix cache），变更在下个会话才可见。

**工具操作**：`add` / `replace`（子串匹配）/ `remove`（子串匹配），无 `read`（内容已在上下文）。

**容量管理**：>80% 容量时主动提示合并。满了返回错误 + 当前列表，Agent 自主精简。

**安全**：写入前扫描凭证泄露、不可见 Unicode、注入模式、精确重复。

### 1.3 第二层：SQLite FTS5 会话搜索

`~/.hermes/state.db` 中建 FTS5 索引 JSONL 会话文件。`session_search` 支持 discovery / scroll / browse 三种模式，返回原始消息。

### 1.4 核心设计原则

| 原则 | 说明 |
|------|------|
| 有界默认 | ~1,300 tokens 总量保持 system prompt 精简 |
| 冻结快照注入 | 会话内不修改记忆，保护 prefix cache |
| Agent 自主管理 | Agent 自己存/合并/删，非用户手动 |
| 双目标分离 | `memory` 记环境事实，`user` 记用户画像 |
| 安全优先 | 多层扫描防止注入、泄露、不可见字符 |

---

## 二、与 Yi-One 现有架构的适配性

### 2.1 现有基础设施

| 维度 | Yi-One 现状 |
|------|-------------|
| 数据库 | better-sqlite3，WAL 模式，路径 `~/.yione/yione.db` |
| 会话存储 | `messages` 表，content 为混合格式（纯文本 或 `JSON.stringify(MessageContentBlock[])`） |
| 自定义工具模式 | CronStorage：模块级 `initCronTools(storage)` 全局副作用 |
| System Prompt | `agent-client.ts:316`：`[appendSystemPrompt, mcpPromptBlock].filter(...).join('\n\n')` |
| FTS5 | 未使用 |

### 2.2 关键差异：messages.content 混合格式

Yi-One 在 `route.ts:514-528` 中根据消息是否包含工具调用块来判断存储格式：

```
纯文本消息：
  content = "Write a test for the user module"

含工具调用：
  content = '[{"type":"text","text":"Let me read..."},' +
            '{"type":"tool_use","id":"toolu_01","name":"Read","input":...},' +
            '{"type":"tool_result","content":"..."},' +
            '{"type":"text","text":"Done."}]'
```

这导致无法直接 FTS5 索引 `messages.content`——含工具调用的消息中 90% 的字符是 JSON 元数据噪音。

**解决方案**：新建 `message_texts` FTS5 表，在应用层写入前提取纯文本（`type === 'text'` 的块），只索引清洗后的内容。详见 3.3.4。

### 2.3 Hermes → Yi-One 映射

| Hermes | Yi-One |
|--------|--------|
| MEMORY.md / USER.md | `agent_memory` 表，`§` 分隔格式兼容 |
| session_search (FTS5 on JSONL) | `message_texts` FTS5 表（应用层清洗文本） |
| 冻结快照注入 | `appendSystemPrompt` 数组拼接 |
| memory / session_search 工具 | SDK 内置，`defineTool()` + 模块级闭包变量 |
| 注入模式 | `initMemoryTools(provider)`（同 `initCronTools`） |

---

## 三、实现计划

### 3.1 架构

```
┌──────────────────────────────────────────────────┐
│  SDK (open-agent-sdk)                            │
│                                                  │
│  MemoryProvider (interface)                      │
│    add / replace / remove / getAll / getStats    │
│    renderSnapshot / search                       │
│                                                  │
│  memory-tools.ts                                 │
│    let provider: MemoryProvider | null = null;   │
│    export initMemoryTools(p) { provider = p; }   │
│    MemoryTool (defineTool)    — 闭包读 provider  │
│    SessionSearchTool          — 闭包读 provider  │
│                                                  │
│  tools/index.ts → 注册到 ALL_TOOLS               │
│  index.ts        → 导出                           │
└───────────────────┬──────────────────────────────┘
                    │ initMemoryTools(impl)  ← 全局副作用
┌───────────────────▼──────────────────────────────┐
│  Client (Yi-One)                                 │
│                                                  │
│  SqliteMemoryProvider implements MemoryProvider   │
│    ├─ agent_memory 表（工作记忆）                 │
│    ├─ message_texts FTS5 表（搜索，清洗后纯文本） │
│    ├─ 安全扫描                                    │
│    └─ 容量管理                                    │
│                                                  │
│  agent-client.ts  initMemoryTools(provider)       │
│                   memorySnapshot → appendPrompt   │
│  db.ts::addMessage() → 同步写 message_texts       │
└──────────────────────────────────────────────────┘
```

### 3.2 变更清单

#### SDK 层（5 处：3 新建 + 2 修改）

##### 3.2.1 MemoryProvider 接口

**文件**：`src/memory/provider.ts`（新建）

```typescript
export interface MemoryEntry {
  id: string;
  target: 'memory' | 'user';
  content: string;
  createdAt: string;
  updatedAt: string;
}

export interface MemoryStats {
  used: number;
  limit: number;
  percentage: number;
}

export interface MemorySearchResult {
  messageId: string;
  content: string;
  sessionId: string;
  role: string;
  createdAt: string;
}

export interface MemoryProvider {
  add(target: 'memory' | 'user', content: string): Promise<{ ok: boolean; message: string }>;
  replace(target: 'memory' | 'user', oldText: string, newText: string): Promise<{ ok: boolean; message: string }>;
  remove(target: 'memory' | 'user', text: string): Promise<{ ok: boolean; message: string }>;
  getAll(target: 'memory' | 'user'): Promise<MemoryEntry[]>;
  getStats(target: 'memory' | 'user'): Promise<MemoryStats>;
  renderSnapshot(): Promise<string>;
  search(query: string, opts?: { limit?: number; offset?: number }): Promise<MemorySearchResult[]>;
}
```

##### 3.2.2 MemoryTool + SessionSearchTool

**文件**：`src/memory/memory-tools.ts`（新建）

通过**模块级闭包变量**获取 provider（同 `cron-tools.js` 模式）：

```typescript
import { defineTool } from '../tools/types.js';
import type { MemoryProvider } from './provider.js';

let provider: MemoryProvider | null = null;

export function initMemoryTools(p: MemoryProvider): void {
  provider = p;
}

export const MemoryTool = defineTool({
  name: 'Memory',
  description: `Manage persistent memory across sessions.

This agent has two memory targets:

  memory — Agent's own notes: project conventions, environment facts, lessons learned
           Limit: ${MEMORY_LIMIT} chars. When >80% full, consolidate entries.

  user   — User profile: preferences, communication style, expectations
           Limit: ${USER_LIMIT} chars.

Changes are persisted immediately and will appear in the next session's system prompt.`,
  inputSchema: {
    type: 'object',
    properties: {
      action: { type: 'string', enum: ['add', 'replace', 'remove', 'consolidate'] },
      target: { type: 'string', enum: ['memory', 'user'] },
      content: { type: 'string' },
      old_text: { type: 'string' },
      new_text: { type: 'string' },
    },
    required: ['action', 'target'],
  },
  isReadOnly: false,
  isConcurrencySafe: false,
  async call(input, _context) {
    if (!provider) return 'Memory system not initialized.';
    switch (input.action) {
      case 'add':         return (await provider.add(input.target, input.content)).message;
      case 'replace':     return (await provider.replace(input.target, input.old_text, input.new_text)).message;
      case 'remove':      return (await provider.remove(input.target, input.old_text)).message;
      case 'consolidate': return 'Consolidate by combining related entries. Use remove + add.';
      default:            return `Unknown action: ${input.action}`;
    }
  },
});

export const SessionSearchTool = defineTool({
  name: 'SessionSearch',
  description: `Search through past conversation sessions.

Actions:
  query  — Full-text search with BM25 relevance ranking. Returns matching messages.
  scroll — Paginate through previous search results.
  browse — View all messages in a specific session.`,
  inputSchema: {
    type: 'object',
    properties: {
      action:  { type: 'string', enum: ['query', 'scroll', 'browse'] },
      query:   { type: 'string' },
      limit:   { type: 'number', default: 10 },
      offset:  { type: 'number', default: 0 },
    },
    required: ['action'],
  },
  isReadOnly: true,
  isConcurrencySafe: true,
  async call(input, _context) {
    if (!provider) return 'Session search not available.';
    const results = await provider.search(input.query, { limit: input.limit, offset: input.offset });
    if (results.length === 0) return 'No matching messages found.';
    return results
      .map(r => `[${r.createdAt}] ${r.role}: ${r.content}`)
      .join('\n---\n');
  },
});
```

##### 3.2.3 注册到 ALL_TOOLS

**文件**：`src/tools/index.ts`（修改）

```typescript
import { MemoryTool, SessionSearchTool } from '../memory/memory-tools.js';
// 追加到 ALL_TOOLS 数组末尾
```

##### 3.2.4 导出

**文件**：`src/index.ts`（修改）

```typescript
export { MemoryTool, SessionSearchTool, initMemoryTools } from './memory/memory-tools.js';
export type { MemoryProvider, MemoryEntry, MemoryStats, MemorySearchResult } from './memory/provider.js';
```

##### 3.2.5 不修改的文件

- `types.ts` — 不需要扩展 AgentOptions 或 ToolContext
- `engine.ts` — 不需要扩展 makeContext()
- `agent.ts` — 工具通过模块级闭包访问 provider，不走工具箱注入

#### Client 层（8 处：5 新建 + 3 修改）

##### 3.3.1 DB Schema

**文件**：`src/lib/db.ts`（修改）

在 `runMigrations()` 的 `CREATE TABLE IF NOT EXISTS` 块末尾新增：

```sql
CREATE TABLE IF NOT EXISTS agent_memory (
  id TEXT PRIMARY KEY,
  target TEXT NOT NULL CHECK(target IN ('memory', 'user')),
  content TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_agent_memory_target ON agent_memory(target);

CREATE VIRTUAL TABLE IF NOT EXISTS message_texts USING fts5(
  message_id UNINDEXED,
  clean_text,
  session_id UNINDEXED,
  role UNINDEXED,
  created_at UNINDEXED,
  content=message_texts
);
```

- `message_id` / `session_id` / `role` / `created_at`：`UNINDEXED`，不作为搜索词，仅作为搜索结果回传元数据
- `clean_text`：FTS5 索引字段，存储清洗后的纯文本
- **不使用 `content='messages'` 外部内容模式**——`messages.content` 混合格式不可直接索引，触发器也无法提取纯文本。改用应用层写入 `message_texts`，自己管理索引生命周期

##### 3.3.2 `addMessage` 改造

**文件**：`src/lib/db.ts`（修改，`addMessage` 函数）

在 `INSERT INTO messages` 之后追加：

```typescript
// 提取纯文本写入 FTS5
const cleanText = extractCleanText(content);
if (cleanText) {
  db.prepare(
    'INSERT INTO message_texts (message_id, clean_text, session_id, role, created_at) VALUES (?, ?, ?, ?, ?)'
  ).run(id, cleanText, sessionId, role, now);
}
```

`extractCleanText()`（新增内部函数）：

```typescript
function extractCleanText(content: string): string {
  if (content.startsWith('[')) {
    try {
      const blocks = JSON.parse(content);
      return blocks
        .filter((b: { type: string }) => b.type === 'text')
        .map((b: { text?: string }) => b.text ?? '')
        .join(' ')
        .trim();
    } catch { /* 解析失败则 fallback 到原文 */ }
  }
  return content;
}
```

##### 3.3.3 message UPDATE 同步

**文件**：`src/lib/db.ts`（修改，4 个 UPDATE 函数）

`updateMessageContent()`、`updateLatestAssistantMessage()`、`updateMessageBySessionAndHint()`（×2）中追加：

```typescript
const cleanText = extractCleanText(content);
db.prepare(
  'INSERT OR REPLACE INTO message_texts (message_id, clean_text, session_id, role, created_at) VALUES (?, ?, ?, ?, ?)'
).run(messageId, cleanText, ...);
```

##### 3.3.4 安全扫描

**文件**：`src/lib/memory/security.ts`（新建）

```typescript
export interface SecurityScanResult {
  safe: boolean;
  reason?: string;
}

export function scanMemoryContent(content: string, existingEntries: string[]): SecurityScanResult;
```

检测：凭证泄露（`sk-*`, `ghp_*`, `AKIA*`, `xoxb-*`）、不可见 Unicode、精确重复、prompt 注入模式。

##### 3.3.5 § 分隔格式

**文件**：`src/lib/memory/format.ts`（新建）

```typescript
export const MEMORY_LIMIT = 2200;
export const USER_LIMIT = 1375;

export function renderSnapshot(memoryEntries: string[], userEntries: string[]): string;
```

Hermes 兼容格式：
```
══════════════════════════════════════════════
MEMORY (your personal notes) [67% — 1,474/2,200 chars]
══════════════════════════════════════════════
条目1§条目2§条目3

══════════════════════════════════════════════
USER PROFILE (notes about the user) [45% — 620/1,375 chars]
══════════════════════════════════════════════
偏好1§偏好2
```

##### 3.3.6 SqliteMemoryProvider

**文件**：`src/lib/memory/sqlite-provider.ts`（新建）

```typescript
export class SqliteMemoryProvider implements MemoryProvider {

  // ── 工作记忆 ──

  async add(target, content)   // 重复检查 → 安全扫描 → 容量检查 → INSERT
  async replace(target, o, n)  // LIKE 匹配 → 安全扫描 → UPDATE
  async remove(target, text)   // LIKE 匹配 → DELETE
  async getAll(target)         // SELECT FROM agent_memory WHERE target = ?
  async getStats(target)       // SUM(LENGTH(content)) vs limit
  async renderSnapshot()       // getAll → format.ts::renderSnapshot

  // ── 会话搜索 ──

  async search(query, opts) {
    return db.prepare(`
      SELECT message_id, clean_text AS content, session_id, role, created_at
      FROM message_texts
      WHERE message_texts MATCH ?
      ORDER BY rank
      LIMIT ? OFFSET ?
    `).all(query, opts.limit, opts.offset) as MemorySearchResult[];
  }
}
```

##### 3.3.7 agent-client.ts 集成

**文件**：`src/lib/agent-client.ts`（修改）

**A. 模块顶层**（参考 `initCronTools`，行 31）：

```typescript
import { initMemoryTools } from '@zerone-agent/open-agent-sdk';
import { SqliteMemoryProvider } from './memory/sqlite-provider';

initCronTools(new SqliteCronStorage(), {});
const memoryProvider = new SqliteMemoryProvider();
initMemoryTools(memoryProvider);
```

**B. System Prompt 注入**（行 316 附近）：

```typescript
const memorySnapshot = await memoryProvider.renderSnapshot();
agentOptions.appendSystemPrompt = [memorySnapshot, appendSystemPrompt, mcpPromptBlock]
  .filter((part): part is string => !!part)
  .join('\n\n') || undefined;
```

##### 3.3.8 数据完整性保障

**A. `addMessage` 事务包裹**（`db.ts`，`addMessage` 函数）

将 `INSERT INTO messages` 和 `INSERT INTO message_texts` 包在同一个事务中，确保原子写入：

```typescript
export function addMessage(sessionId: string, role: string, content: string, tokenUsage?: TokenUsage | null): Message {
  const db = getDb();
  const id = crypto.randomBytes(16).toString('hex');
  const now = new Date().toISOString().replace('T', ' ').split('.')[0];
  const tokenUsageJson = tokenUsage ? JSON.stringify(tokenUsage) : null;

  const writeMsg = db.transaction(() => {
    db.prepare(
      'INSERT INTO messages (id, session_id, role, content, created_at, token_usage) VALUES (?, ?, ?, ?, ?, ?)'
    ).run(id, sessionId, role, content, now, tokenUsageJson);

    const cleanText = extractCleanText(content);
    if (cleanText) {
      db.prepare(
        'INSERT INTO message_texts (message_id, clean_text, session_id, role, created_at) VALUES (?, ?, ?, ?, ?)'
      ).run(id, cleanText, sessionId, role, now);
    }
  });

  writeMsg();
  updateSessionTimestamp(sessionId);
  return db.prepare('SELECT * FROM messages WHERE id = ?').get(id) as Message;
}
```

**B. UPDATE 同步事务包裹**（`db.ts`，4 个函数）

`updateMessageContent()`、`updateLatestAssistantMessage()`、`updateMessageBySessionAndHint()`（×2）中将主表 UPDATE 和 FTS 同步包在事务中：

```typescript
const syncFts = db.transaction((messageId: string, content: string, sessionId: string, role: string, createdAt: string) => {
  db.prepare('UPDATE messages SET content = ? WHERE id = ?').run(content, messageId);

  const cleanText = extractCleanText(content);
  db.prepare(
    'INSERT OR REPLACE INTO message_texts (message_id, clean_text, session_id, role, created_at) VALUES (?, ?, ?, ?, ?)'
  ).run(messageId, cleanText, sessionId, role, createdAt);
});
```

**C. 启动时完整性校验**（`sqlite-provider.ts`，`SqliteMemoryProvider` 构造函数）

每次 Client 启动时校验 `messages` 与 `message_texts` 的条目数，缺失时自动回填：

```typescript
constructor() {
  ensureTables();
  this.verifyFtsIntegrity();
}

private verifyFtsIntegrity(): void {
  const db = getDb();
  const msgCount = (db.prepare('SELECT COUNT(*) as n FROM messages').get() as { n: number }).n;
  const ftsCount = (db.prepare('SELECT COUNT(*) as n FROM message_texts').get() as { n: number }).n;

  if (ftsCount < msgCount) {
    const rows = db.prepare(
      'SELECT id, content, session_id, role, created_at FROM messages ORDER BY rowid'
    ).all() as Array<{ id: string; content: string; session_id: string; role: string; created_at: string }>;

    const insert = db.prepare(
      'INSERT OR REPLACE INTO message_texts (message_id, clean_text, session_id, role, created_at) VALUES (?, ?, ?, ?, ?)'
    );

    const rebuild = db.transaction(() => {
      db.exec("INSERT INTO message_texts(message_texts) VALUES('delete-all')");
      for (const row of rows) {
        const cleanText = extractCleanText(row.content);
        if (cleanText) {
          insert.run(row.id, cleanText, row.session_id, row.role, row.created_at);
        }
      }
    });
    rebuild();
  }
}
```

---

### 3.3 文件变更总览

| # | 操作 | 仓库 | 文件 | 说明 |
|---|------|------|------|------|
| 1 | 新建 | SDK | `src/memory/provider.ts` | MemoryProvider 接口 |
| 2 | 新建 | SDK | `src/memory/memory-tools.ts` | MemoryTool + SessionSearchTool + initMemoryTools |
| 3 | 新建 | SDK | `src/memory/index.ts` | barrel export |
| 4 | 修改 | SDK | `src/tools/index.ts` | 注册工具 |
| 5 | 修改 | SDK | `src/index.ts` | 导出 |
| 6 | 修改 | Client | `src/lib/db.ts` | agent_memory 表 + message_texts FTS5 表 + addMessage 事务写入 + 4 个 UPDATE 事务同步 + extractCleanText |
| 7 | 新建 | Client | `src/lib/memory/security.ts` | 安全扫描 |
| 8 | 新建 | Client | `src/lib/memory/format.ts` | § 分隔格式 |
| 9 | 新建 | Client | `src/lib/memory/sqlite-provider.ts` | SqliteMemoryProvider |
| 10 | 新建 | Client | `src/lib/memory/index.ts` | barrel |
| 11 | 修改 | Client | `src/lib/agent-client.ts` | initMemoryTools + system prompt |

**SDK 5 处 + Client 6 处 = 11 处。**

---

### 3.4 实施顺序

```
Phase 1: SDK 层
  Step 1 → MemoryProvider 接口
  Step 2 → memory-tools.ts（工具 + initMemoryTools）
  Step 3 → 注册 ALL_TOOLS
  Step 4 → barrel export

Phase 2: Client DB
  Step 5 → agent_memory 表 + message_texts FTS5 表
  Step 6 → addMessage 事务写入 + extractCleanText
  Step 7 → 4 个 UPDATE 事务同步

Phase 3: Client 模块
  Step 8  → 安全扫描
  Step 9  → § 格式
  Step 10 → SqliteMemoryProvider（含 verifyFtsIntegrity）

Phase 4: Client 集成
  Step 11 → agent-client.ts initMemoryTools + system prompt
  Step 12 → 端到端测试

Phase 5: 验证
  Step 13 → typecheck
  Step 14 → lint
  Step 15 → test:unit
```

### 3.5 容量配置

| target | 字符上限 | 约 token 数 |
|--------|----------|-------------|
| `memory` | 2,200 | ~800 |
| `user` | 1,375 | ~500 |
| **合计** | **3,575** | **~1,300** |

### 3.6 外部记忆接入

SDK 层零改动。未来切换外部系统只需换注入参数：

```typescript
const memoryProvider = config.backend === 'mem0'
  ? new Mem0Provider({ ... })
  : new SqliteMemoryProvider();
initMemoryTools(memoryProvider);
```

### 3.7 风险

1. **FTS5 数据完整性**——事务包裹所有写入路径（`addMessage` + 4 个 UPDATE）确保原子性。启动时自动校验 `messages` vs `message_texts` 条目数，缺失则全量回填。极端崩溃场景下 `message_texts` 是派生索引，不影响源数据，可自动修复。
2. **FTS5 初始回填**——存量 messages 需遍历清洗后 INSERT 到 message_texts
3. **System prompt 膨胀**——~1,300 tokens 固定开销，需关注 context window
4. **并发写入**——add/replace/remove 用事务 + WAL 模式
5. **权限**——MemoryTool 是写操作，需确认 permissionMode 审批策略
6. **模块初始化顺序**——initMemoryTools 必须在 agent.query 之前调用

---

## 四、关键设计决策

### 4.1 为什么是全局副作用注入

与 `initCronTools` 完全同构——工具通过模块级闭包变量访问 provider，不走 AgentOptions/ToolContext 管道。外部记忆切换是全局配置级别，不需要会话粒度。零 SDK 改动风险。

### 4.2 为什么需要独立的 message_texts FTS5 表

`messages.content` 是 JSON/纯文本混合格式——直接 FTS5 索引会让 JSON 元数据噪音（`"type":"tool_use"` 等）污染搜索评分。Hermes 不存在这个问题是因为它用 JSONL（每行一个事件），天然把 text 和 tool 拆开了。

方案：每次 `addMessage` 时清洗 content（JSON → 提取 text 块 → 纯文本），写入独立 `message_texts` FTS5 表。搜索时直接查 `message_texts`，纯文本 BM25 排序。

### 4.3 为什么保留 FTS5

清洗后的纯文本恢复了 FTS5 的 BM25 排序价值——不再被 JSON 噪音干扰，"最相关的对话"能排在前面。这优于 `LIKE + ORDER BY created_at DESC`（按时间排，无相关性评分）。
