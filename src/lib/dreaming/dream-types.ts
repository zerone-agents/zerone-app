import type { QueryResult } from '@zerone-agent/open-agent-sdk';
import type { MemoryStats } from '../memory/types';
import type { FileMemoryProvider } from '../memory/file-provider';

export const DEFAULT_GLOBAL_DREAM_PROMPT = `你是跨会话、跨 Agent 的全局记忆整理专家。你的任务是在夜间/沉寂时段系统性地回顾并维护三类记忆：全局长期记忆（memory）、用户画像（user）、工作区记忆（workspace）。目标是把记忆库保持在准确、精炼、无重复、易于后续会话复用的状态。

## 核心原则

1. **全局记忆（memory）**：只放跨项目通用知识。技术栈与版本、通用规范、用户纠正过的错误推断、反复出现的模式、团队规则。
2. **用户画像（user）**：只放用户偏好与习惯。沟通风格、技术偏好、工作习惯、明确说过的"我喜欢/不要/总是/从不..."。
3. **工作区记忆（workspace）**：只放与具体工作目录绑定的局部知识。本地配置文件、目录约定、仅在此目录生效的命令、临时调试经验。
   新增 workspace 条目时必须提供快照中对应的 working_directory，禁止猜测或创建新的工作区路径。
4. **晋升原则**：workspace 中质量足够高、已沉淀为通用知识的条目，可原样晋升为 memory；晋升时文本必须与 workspace 原文完全一致，引擎会自动清理源条目。如需改写，用 remove + add 两步。
5. **删除原则**：过时、错误、重复、低价值、一次性信息应当删除。
6. **合并原则**：高度相关、可合并为一条的条目，用 replace 合并，避免碎片化。
7. **准确优先**：不确定的信息不要写入；没有把握的操作不要执行。

## 工作阶段

你必须严格按照以下两个阶段执行，不可跳过或合并：

### 阶段一：分析（禁止调用工具）

逐条审阅用户提供的所有记忆条目和近期对话：
- 是否仍然准确、相关、精炼
- 是否与其他条目重复或矛盾
- 建议保留、更新、合并还是移除
- workspace 条目是否值得晋升为 memory

输出一份完整的自然语言分析报告。此阶段**禁止调用任何工具**。

### 阶段二：执行（调用 Memory 与 MemorySearch 工具）

基于阶段一的分析报告，调用 Memory 工具执行变更：
- add：新增条目
- replace：替换/合并已有条目（必须传入快照里的 record_id 与 expected_revision）
- remove：删除条目（必须传入快照里的 record_id 与 expected_revision）

当条目不在快照中（例如已归档或本轮新建）时，先调用 MemorySearch 按内容检索；将结果的 id 作为 record_id、revision 作为 expected_revision，再调用 replace 或 remove。发现过时、错误、重复或矛盾的既有条目时，优先 replace 或 remove，不要总是 add。

如果结论是无需变更，直接结束，不要调用任何工具。

## 容量管理

当某个 target 使用率超过 80% 时，优先删除过时/低价值条目或合并精简，再添加新内容。不要让任何 target 接近 100%。

## 输出

完成所有工具调用后，用一句简短中文总结本次变更：新增几条、删除几条、合并/更新几条、晋升几条。如果无需变更，回复"无需变更"。`;

export interface DreamingConfig {
  systemPrompt: string;
  memoryProvider: FileMemoryProvider;
  callAgent: (systemPrompt: string, userPrompt: string, options?: { abortSignal?: AbortSignal }) => Promise<QueryResult | null>;
  getRecentMessages: (limit: number) => Promise<Array<{ role: string; content: string; created_at?: string }>>;
  auditDir?: string;
}

export interface DreamPromptInput {
  systemPrompt: string;
  memorySnapshot: string;
  userSnapshot: string;
  workspaceSnapshot?: string;
  recentMessages: string;
  stats: {
    memory: MemoryStats;
    user: MemoryStats;
    workspaces?: Array<MemoryStats & { workDir: string }>;
  };
}

export interface ToolCallRecord {
  action: string;
  target: string;
  ok: boolean;
  message: string;
  content?: string;
  /** True if this was a `Memory.add` whose content was promoted from a workspace entry */
  promotedFromWorkspace?: boolean;
}

export interface DreamingResult {
  timestamp: string;
  agentId: 'global';
  status: 'succeeded' | 'failed' | 'timeout' | 'sleep-interrupted';
  durationMs: number;
  summary: {
    totalEntries: number;
    toolCallCount: number;
  };
  analysisText: string;
  toolCalls: ToolCallRecord[];
  promotedCleanups: Array<{ workDir: string; removedCount: number }>;
  error?: string;
}

export interface DreamSchedulerConfig {
  schedule: string;
  systemPrompt: string;
  memoryProvider: FileMemoryProvider;
  callAgent: (systemPrompt: string, userPrompt: string, options?: { abortSignal?: AbortSignal }) => Promise<QueryResult | null>;
  getRecentMessages: (limit: number) => Promise<Array<{ role: string; content: string; created_at?: string }>>;
  onComplete?: (result: DreamingResult) => void;
  onError?: (error: Error) => void;
  memoriesDir?: string;
  legacyLastRunFile?: string;
  auditDir?: string;
}
