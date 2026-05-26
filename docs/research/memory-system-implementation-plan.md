# Yi-One 记忆系统：调研与实现计划

> 基于 Hermes Agent 原生记忆系统设计。SDK 提供 MemoryProvider 接口 + 内置工具，Client 通过文件存储 + FTS5 实现。
> 创建日期：2026-05-25 | 修订：2026-05-25（Agent 隔离 + 文件存储 + 自动更新 设计确认）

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
| `~/.hermes/memories/MEMORY.md` | `~/.yione/memories/{agentName}/MEMORY.md` |
| `~/.hermes/memories/USER.md` | `~/.yione/memories/{agentName}/USER.md` |
| session_search (FTS5 on JSONL) | `message_texts` FTS5 表（应用层清洗文本） |
| 冻结快照注入 | `appendSystemPrompt` 数组拼接 + `renderSnapshot(agentName)` |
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
│  FileMemoryProvider implements MemoryProvider     │
│    ├─ ~/.yione/memories/{agent}/MEMORY.md        │
│    ├─ ~/.yione/memories/{agent}/USER.md          │
│    ├─ message_texts FTS5 表（搜索，清洗后纯文本） │
│    ├─ 安全扫描                                    │
│    └─ 容量管理                                    │
│                                                  │
│  agent-client.ts  initMemoryTools(provider)       │
│                   memorySnapshot(agent) → append  │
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
  agentName: string;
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
  add(agentName: string, target: 'memory' | 'user', content: string): Promise<{ ok: boolean; message: string }>;
  replace(agentName: string, target: 'memory' | 'user', oldText: string, newText: string): Promise<{ ok: boolean; message: string }>;
  remove(agentName: string, target: 'memory' | 'user', text: string): Promise<{ ok: boolean; message: string }>;
  getAll(agentName: string, target: 'memory' | 'user'): Promise<MemoryEntry[]>;
  getStats(agentName: string, target: 'memory' | 'user'): Promise<MemoryStats>;
  renderSnapshot(agentName: string): Promise<string>;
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

const MEMORY_LIMIT = 2200;
const USER_LIMIT = 1375;

export const MemoryTool = defineTool({
  name: 'Memory',
  description: `管理跨会话的持久记忆。

该 Agent 有两个记忆目标：

  memory — Agent 自身笔记：项目约定、环境事实、学到的经验教训
           上限：${MEMORY_LIMIT} 字符。超过 80% 时请合并条目。

  user   — 用户画像：偏好、沟通风格、期望
           上限：${USER_LIMIT} 字符。

变更立即持久化，将在下一次会话的 system prompt 中生效。`,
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
  async call(input, context) {
    if (!provider) return '记忆系统尚未初始化。';
    const agentName = context.agentName || 'default';
    switch (input.action) {
      case 'add':         return (await provider.add(agentName, input.target, input.content)).message;
      case 'replace':     return (await provider.replace(agentName, input.target, input.old_text, input.new_text)).message;
      case 'remove':      return (await provider.remove(agentName, input.target, input.old_text)).message;
      case 'consolidate': return '请通过 remove + add 的方式合并相关条目。';
      default:            return `未知操作：${input.action}`;
    }
  },
});

export const SessionSearchTool = defineTool({
  name: 'SessionSearch',
  description: `搜索历史会话记录。

操作类型：
  query  — 全文搜索，基于 BM25 相关性排序。返回匹配的消息。
  scroll — 分页浏览之前的搜索结果。
  browse — 查看指定会话的全部消息。`,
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
    if (!provider) return '会话搜索不可用。';
    const results = await provider.search(input.query, { limit: input.limit, offset: input.offset });
    if (results.length === 0) return '未找到匹配的消息。';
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

##### 3.2.5 需额外修改的 SDK 文件

**文件**：`src/types.ts`（修改）

`ToolContext` 加 `agentName` 字段，MemoryProvider 接口加 `agentName` 参数（见 3.2.1）：

```typescript
export interface ToolContext {
  cwd: string;
  abortSignal?: AbortSignal;
  provider?: LLMProvider;
  model?: string;
  apiType?: ApiType;
  maxTokens?: number;
  agentName?: string;               // ← 新增
  emitEvent?: (event: SDKMessage) => void;
  allowedSkills?: string[];
  settingSources?: SettingSource[];
}
```

**文件**：`src/engine.ts`（修改）

`makeContext()` 中将 `this.config.agentName` 传入 `ToolContext`。

**文件**：`src/agent.ts`（修改）

`Agent.query()` 中创建 `QueryEngine` 时传入 `agentName: opts.agent`。

**文件**：`src/tools/agent-tool.ts`（修改）

子 Agent 创建 `QueryEngine` 时传入 `agentName: agentType`。详见 §六。

#### Client 层（8 处：5 新建 + 3 修改）

##### 3.3.1 文件存储路径

工作记忆不存入 SQLite，而是以文件形式存储：

```
~/.yione/memories/
├── {agentName}/                # 主 Agent 及有记忆需求的子 Agent
│   ├── MEMORY.md               # 项目环境事实、约定（上限 2,200 字符）
│   └── USER.md                 # 用户偏好、沟通风格（上限 1,375 字符）
```

文件格式（只存 `§` 分隔的条目内容，表头由 `renderSnapshot()` 动态生成）：

```
项目使用 Next.js 14§本机运行 Ubuntu 22.04§用户偏好简洁回答
```

**`renderSnapshot(agentName)` 输出**（注入 system prompt 时的样子）：

```
══════════════════════════════════════════════
MEMORY (your personal notes) [67% — 1,474/2,200 chars]
══════════════════════════════════════════════
项目使用 Next.js 14§本机运行 Ubuntu 22.04§用户偏好简洁回答

══════════════════════════════════════════════
USER PROFILE (notes about the user) [45% — 620/1,375 chars]
══════════════════════════════════════════════
喜欢短回应
```

同时保留 `message_texts` FTS5 表用于会话搜索（在 `runMigrations()` 末尾新增）：

```sql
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

`extractCleanText()`（`db.ts` 内部函数）：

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

export function renderSnapshot(
  agentName: string,
  memoryContent: string,
  userContent: string,
): string;
```

`renderSnapshot` 按 Hermes 兼容格式渲染冻结快照（`§` 分隔条目 + 容量进度条），并注入 Agent 名称：

```
══════════════════════════════════════════════
MEMORY (agent: main) [67% — 1,474/2,200 chars]
══════════════════════════════════════════════
条目1§条目2§条目3

══════════════════════════════════════════════
USER PROFILE (agent: main) [45% — 620/1,375 chars]
══════════════════════════════════════════════
偏好1§偏好2
```

##### 3.3.6 FileMemoryProvider

**文件**：`src/lib/memory/file-provider.ts`（新建）

```typescript
export class FileMemoryProvider implements MemoryProvider {
  private baseDir: string;

  constructor(baseDir?: string) {
    this.baseDir = baseDir || path.join(os.homedir(), '.yione', 'memories');
  }

  private getFilePath(agentName: string, target: 'memory' | 'user'): string {
    return path.join(this.baseDir, agentName, target === 'memory' ? 'MEMORY.md' : 'USER.md');
  }

  private readFile(agentName: string, target: 'memory' | 'user'): string {
    const fp = this.getFilePath(agentName, target);
    if (!fs.existsSync(fp)) return '';
    return fs.readFileSync(fp, 'utf-8').trim();
  }

  private writeFile(agentName: string, target: 'memory' | 'user', content: string): void {
    const fp = this.getFilePath(agentName, target);
    const dir = path.dirname(fp);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(fp, content, 'utf-8');
  }

  // ── 工作记忆 ──

  async add(agentName: string, target: 'memory' | 'user', content: string) {
    // 安全扫描 → 重复检查 → 容量检查 → 追加到文件末尾（用 § 分隔）
    const current = this.readFile(agentName, target);
    const entries = current ? current.split('§').map(s => s.trim()).filter(Boolean) : [];
    if (entries.includes(content)) return { ok: false, message: '条目已存在。' };

    // 容量检查
    const totalChars = [...entries, content].join('§').length;
    const limit = target === 'memory' ? MEMORY_LIMIT : USER_LIMIT;
    if (totalChars > limit) return { ok: false, message: `已达容量上限 (${limit} 字符)。请先合并或删除条目。` };

    const next = entries.length === 0 ? content : current + '§' + content;
    this.writeFile(agentName, target, next);
    return { ok: true, message: `已添加到 ${target}。` };
  }

  async replace(agentName: string, target: 'memory' | 'user', oldText: string, newText: string) {
    const current = this.readFile(agentName, target);
    if (!current.includes(oldText)) return { ok: false, message: '未找到匹配的条目。' };
    const next = current.replace(oldText, newText);
    this.writeFile(agentName, target, next);
    return { ok: true, message: '已替换。' };
  }

  async remove(agentName: string, target: 'memory' | 'user', text: string) {
    const current = this.readFile(agentName, target);
    const entries = current.split('§').map(s => s.trim());
    const filtered = entries.filter(e => e && e !== text);
    if (filtered.length === entries.length) return { ok: false, message: '未找到匹配的条目。' };
    this.writeFile(agentName, target, filtered.join('§'));
    return { ok: true, message: '已删除。' };
  }

  async getAll(agentName: string, target: 'memory' | 'user') {
    const content = this.readFile(agentName, target);
    const entries = content ? content.split('§').map(s => s.trim()).filter(Boolean) : [];
    return entries.map((text, i) => ({
      id: `${agentName}-${target}-${i}`,
      target,
      agentName,
      content: text,
      createdAt: '',
      updatedAt: '',
    }));
  }

  async getStats(agentName: string, target: 'memory' | 'user') {
    const content = this.readFile(agentName, target);
    const used = content.length;
    const limit = target === 'memory' ? MEMORY_LIMIT : USER_LIMIT;
    return { used, limit, percentage: Math.round((used / limit) * 100) };
  }

  async renderSnapshot(agentName: string) {
    const memoryContent = this.readFile(agentName, 'memory');
    const userContent = this.readFile(agentName, 'user');
    return renderFormattedSnapshot(agentName, memoryContent, userContent);
  }

  // ── 会话搜索（不变） ──

  async search(query: string, opts?: { limit?: number; offset?: number }) {
    const db = getDb();
    return db.prepare(`
      SELECT message_id, clean_text AS content, session_id, role, created_at
      FROM message_texts
      WHERE message_texts MATCH ?
      ORDER BY rank
      LIMIT ? OFFSET ?
    `).all(query, opts?.limit ?? 10, opts?.offset ?? 0) as MemorySearchResult[];
  }
}
```

##### 3.3.7 agent-client.ts 集成

**文件**：`src/lib/agent-client.ts`（修改）

**A. 模块顶层**（参考 `initCronTools`，行 31）：

```typescript
import { initMemoryTools } from '@zerone-agent/open-agent-sdk';
import { FileMemoryProvider } from './memory/file-provider';

initCronTools(new SqliteCronStorage(), {});
const memoryProvider = new FileMemoryProvider();
initMemoryTools(memoryProvider);
```

**B. System Prompt 注入**（行 316 附近）：

```typescript
const agentName = options.agent || 'main';
const memorySnapshot = await memoryProvider.renderSnapshot(agentName);
agentOptions.appendSystemPrompt = [memorySnapshot, appendSystemPrompt, mcpPromptBlock]
  .filter((part): part is string => !!part)
  .join('\n\n') || undefined;
```

**C. AgentOptions 传入 agentName**（行 348 附近）：

```typescript
if (agent) {
  agentOptions.agent = agent;  // 已有，SDK 会传递到 ToolContext
}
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

**C. 启动时完整性校验**

每次 Client 启动时通过 `MessageTexts` 维护函数校验 `messages` 与 `message_texts` 的条目数，缺失时自动回填。

> 工作记忆（`MEMORY.md` / `USER.md`）为文件存储，不涉及 DB 事务，崩溃时最多丢失一次写入。FS 同步写入 + Node 单线程模型下，同进程内无并发问题。

---

### 3.3 文件变更总览

| # | 操作 | 仓库 | 文件 | 说明 |
|---|------|------|------|------|
| 1 | 新建 | SDK | `src/memory/provider.ts` | MemoryProvider 接口（含 `agentName`） |
| 2 | 新建 | SDK | `src/memory/memory-tools.ts` | MemoryTool + SessionSearchTool + initMemoryTools |
| 3 | 新建 | SDK | `src/memory/index.ts` | barrel export |
| 4 | 修改 | SDK | `src/tools/index.ts` | 注册工具 |
| 5 | 修改 | SDK | `src/index.ts` | 导出 |
| 6 | 修改 | SDK | `src/types.ts` | ToolContext 加 `agentName` |
| 7 | 修改 | SDK | `src/engine.ts` | makeContext 传递 `agentName` |
| 8 | 修改 | SDK | `src/agent.ts` | QueryEngine 传入 `agentName` |
| 9 | 修改 | SDK | `src/tools/agent-tool.ts` | 子 Agent 传入 `agentName` |
| 10 | 修改 | Client | `src/lib/db.ts` | message_texts FTS5 表 + addMessage 事务写入 + 4 个 UPDATE 事务同步 + extractCleanText |
| 11 | 新建 | Client | `src/lib/memory/file-provider.ts` | FileMemoryProvider（文件读写 + FTS 搜索） |
| 12 | 新建 | Client | `src/lib/memory/format.ts` | § 分隔格式 + renderSnapshot |
| 13 | 新建 | Client | `src/lib/memory/security.ts` | 安全扫描 |
| 14 | 新建 | Client | `src/lib/memory/index.ts` | barrel |
| 15 | 新建 | Client | `src/lib/memory/auto-updater.ts` | MemoryAutoUpdater |
| 16 | 修改 | Client | `src/lib/agent-client.ts` | initMemoryTools + memorySnapshot + autoUpdater |

**SDK 9 处 + Client 7 处 = 16 处。**

---

### 3.4 实施顺序

```
Phase 1: SDK 层（接口 + 工具）
  Step 1  → MemoryProvider 接口（含 agentName）
  Step 2  → memory-tools.ts（工具 + initMemoryTools）
  Step 3  → types.ts（ToolContext 加 agentName）
  Step 4  → engine.ts / agent.ts（传递 agentName）
  Step 5  → agent-tool.ts（子 Agent 传入 agentName）
  Step 6  → 注册 ALL_TOOLS + barrel export

Phase 2: Client DB
  Step 7  → message_texts FTS5 表
  Step 8  → addMessage 事务写入 + extractCleanText
  Step 9  → 4 个 UPDATE 事务同步

Phase 3: Client 模块
  Step 10 → 安全扫描
  Step 11 → § 格式 + renderSnapshot
  Step 12 → FileMemoryProvider（文件读写 + FTS 搜索）

Phase 4: Client 集成
  Step 13 → agent-client.ts initMemoryTools + memorySnapshot
  Step 14 → MemoryAutoUpdater 集成
  Step 15 → 端到端测试

Phase 5: 验证
  Step 16 → typecheck
  Step 17 → lint
  Step 18 → test:unit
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
  : new FileMemoryProvider();
initMemoryTools(memoryProvider);
```

### 3.7 风险

1. **FTS5 数据完整性**——事务包裹所有写入路径（`addMessage` + 4 个 UPDATE）确保原子性。启动时自动校验 `messages` vs `message_texts` 条目数，缺失则全量回填。极端崩溃场景下 `message_texts` 是派生索引，不影响源数据，可自动修复。
2. **FTS5 初始回填**——存量 messages 需遍历清洗后 INSERT 到 message_texts
3. **System prompt 膨胀**——~1,300 tokens 固定开销，需关注 context window
4. **文件并发写入**——Node 单线程模型下同进程内无并发问题；多进程场景（暂不存在）需文件锁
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

### 4.4 为什么使用文件存储而非 SQLite

工作记忆使用 `~/.yione/memories/{agentName}/{MEMORY|USER}.md` 文件存储，而非 SQLite 表：

| 维度 | SQLite | 文件 |
|------|--------|------|
| 可读性 | 需查 DB | 可直接用编辑器查看修改 |
| Hermes 兼容 | 不匹配 | 几乎一致的文件格式 |
| 备份 | 导出 yione.db | 直接复制文件 |
| 条目操作 | SQL INSERT/UPDATE/DELETE | 文件读 → 字符串操作 → 写回 |
| 容量检查 | `SUM(LENGTH(content))` | `content.length` |
| 并发安全 | WAL 模式 | Node 单线程 + sync I/O，同进程安全 |
| § 分隔 | 拼接字符串 | 本地分割操作 |

---

## 五、双机制记忆更新

### 5.1 概述

Yi-One 的记忆系统拥有**两套并行的更新机制**，互相补充而非互斥：

| 机制 | 触发者 | 触发时机 | 操作权限 | 来源 |
|------|--------|----------|----------|------|
| MemoryTool | Agent 自主 | Agent 认为重要时主动调用 | add/replace/remove | Hermes 原生设计 |
| AutoUpdater | 系统后台 | 每 X 轮用户消息自动触发 | add/replace/remove 全权限 | Yi-One 扩展 |

### 5.2 冲突解决：交给模型

两套机制**不通过代码去重**，而是利用模型对上下文的完整理解自然消解冲突：

```
Agent 手动 add("项目使用 React")  → MEMORY.md 已包含该条目
                                    →
AutoUpdater 第 X 轮触发            → renderSnapshot() 看到条目已存在
                                   → 模型判断"已在记忆中，无需重复添加"
```

关键设计点：
- **AutoUpdater 在每次检查前先获取当前完整记忆快照**（`renderSnapshot()`）——Agent 刚刚做的任何手动修改都已经被包含
- **AutoUpdater 能看到最近的所有对话记录**——包括 Agent 做 add/replace/remove 的过程
- 模型在同一个上下文中同时看到"当前记忆"和"最近对话"，自然能做出合理判断，不会重复添加

### 5.3 AutoUpdater 实现

**文件**：`src/lib/memory/auto-updater.ts`（新建）

```typescript
export interface AutoUpdaterConfig {
  interval: number;                               // 每 X 轮用户消息触发
  memoryProvider: MemoryProvider;
  agentName: string;                               // 要更新的目标 Agent
  callModel: (prompt: string) => Promise<string>;  // 非流式模型调用
  getRecentMessages: (sessionId: string, limit: number) => Promise<Message[]>;
}

export class MemoryAutoUpdater {
  private sessionCounters: Map<string, number> = new Map();

  constructor(private config: AutoUpdaterConfig) {}

  // 每次用户消息时调用 → 递增计数器
  onUserMessage(sessionId: string): void { ... }

  // Assistant 回复完成后调用 → 检查计数器 → 触发更新
  async checkAndUpdate(
    sessionId: string,
    emitStatus: (event: SSEEvent) => void,
  ): Promise<void> {
    const counter = this.sessionCounters.get(sessionId) ?? 0;
    if (counter < this.config.interval) return;
    this.sessionCounters.set(sessionId, 0);

    // 1. 获取当前记忆快照（含 Agent 刚才手动修改的内容）
    const snapshot = await this.config.memoryProvider.renderSnapshot(this.config.agentName);
    // 2. 获取最近对话
    const recent = await this.config.getRecentMessages(sessionId, this.config.interval * 2 + 2);
    // 3. 调用当前模型分析
    const response = await this.config.callModel(buildPrompt(snapshot, recent));
    // 4. 解析 JSON → 逐条执行操作
    const { operations, reasoning } = JSON.parse(response);
    for (const op of operations) {
      await this.config.memoryProvider[op.action](this.config.agentName, op.target, op.content);
    }
    // 5. 通知用户
    emitStatus({ type: 'status', data: JSON.stringify({ notification: true, title: 'Memory', message }) });
  }
}
```

### 5.4 模型调用 Prompt

```
你是一个记忆管家。请回顾最近的对话和当前记忆，判断是否需要更新。

当前记忆：
<memory target="memory">
{memory 条目，§ 分隔}
</memory>
<memory target="user">
{user 条目，§ 分隔}
</memory>

最近对话：
{transcript}

请分析：
1. 是否有新的重要信息需要 add？
2. 是否有过时的信息需要 replace？
3. 是否有不再相关的信息需要 remove？

返回 JSON（无变更时 operations 为空数组）：
{
  "operations": [
    {"action": "add", "target": "memory", "content": "项目使用 Next.js 14"},
    {"action": "replace", "target": "user", "old_text": "喜欢简短回答", "new_text": "偏好详细解释"},
    {"action": "remove", "target": "memory", "text": "旧的废弃条目"}
  ],
  "reasoning": "用户本周切换了技术栈，新增了框架记录"
}
```

### 5.5 集成：agent-client.ts

两个注入点：

**A. 模块顶层初始化**（与 `initCronTools` 同级）：

```typescript
const autoUpdater = new MemoryAutoUpdater({
  interval: 5,  // 每 5 轮用户消息触发
  agentName: 'main',
  memoryProvider,
  callModel: async (prompt) => {
    // 复用已解析的 provider + model 做非流式单次调用
    const result = await createAgent({ ... }).query(prompt);
    return result.content;
  },
  getRecentMessages: (sessionId, limit) => loadMessages(sessionId, limit),
});
```

**B. Stream 循环结束后**（done 事件前）：

```typescript
// for-await 循环结束后、controller.close() 前
await autoUpdater.checkAndUpdate(sessionId, (event) => {
  controller.enqueue(formatSSE(event));
});
```

### 5.6 变更清单

| # | 操作 | 文件 | 说明 |
|---|------|------|------|
| 15 | 新建 | `src/lib/memory/auto-updater.ts` | MemoryAutoUpdater 类（含 agentName 参数） |
| 13 | 修改 | `src/lib/memory/index.ts` | 导出 auto-updater |
| 16 | 修改 | `src/lib/agent-client.ts` | 初始化（传入 agentName）+ stream 循环后触发 |

### 5.7 风险

| 风险 | 缓解 |
|------|------|
| 额外 API 调用增加延迟 | 仅在 X 轮后触发，非流式单次调用 |
| 模型可能误判 | 可见过程（用户能看到变更说明） |
| 并发会话冲突 | `sessionCounters` 按 sessionId 隔离 |
| Stream 关闭后无法通知 | 在 done 事件前注入 |
| AutoUpdater 只作用于主 Agent | `agentName` 硬编码为 `'main'`，子 Agent 不做自动更新 |

---

## 六、多 Agent 记忆隔离

### 6.1 隔离策略

**记忆完全隔离**——每个 Agent 只能访问自己的记忆文件：

```
~/.yione/memories/
├── main/            MEMORY.md + USER.md  ← 主 Agent
├── explore/         MEMORY.md + USER.md  ← 子 Agent（可选写入）
└── plan/            MEMORY.md + USER.md  ← 子 Agent（可选写入）
```

`renderSnapshot("main")` 只看 `main/` 目录下的文件，完全不感知其他 Agent 的存在。

### 6.2 agentName 传递链路

```
AgentStreamOptions.agent = 'main'
  ↓
AgentOptions.agent = 'main'
  ↓
Agent.query() → QueryEngineConfig.agentName = 'main'
  ↓
engine.ts makeContext() → ToolContext.agentName = 'main'
  ↓
MemoryTool.call(input, context) → provider.add(context.agentName, ...)
  ↓
FileMemoryProvider → 读写 ~/.yione/memories/main/MEMORY.md
```

### 6.3 子 Agent 规则

| 规则 | 说明 |
|------|------|
| ❌ **不注入记忆** | 子 Agent 的 system prompt 不包含 `renderSnapshot()` 输出 |
| ❌ **不写入记忆** | `agent-tool.ts` 中 MemoryTool 对所有子 Agent 不可用 |
| ✅ **可搜索会话** | `SessionSearchTool` 全局可用（不受隔离影响） |

**实现方式**：在 `agent-tool.ts` 中构建子 Agent 的工具池时，过滤掉 `MemoryTool`：

```typescript
// agent-tool.ts 第 91-96 行附近
let tools = getAllBaseTools()
if (agentDef?.tools) {
  tools = filterTools(tools, agentDef.tools)
}
tools = tools.filter(t => t.name !== 'Agent')
tools = tools.filter(t => t.name !== 'Memory')  // ← 子 Agent 不可写入记忆
```

**为什么**：
- 子 Agent（Explore/Plan）是**无状态的任务执行者**，做完即结束
- 只有**主 Agent** 维护项目知识和用户画像
- 避免了子 Agent 之间的记忆污染（Explore 记的东西对 Plan 毫无意义）
- 如果未来需要子 Agent 拥有记忆，可通过 `AgentDefinition` 显式开启
