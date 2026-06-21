# Edit Tool Diff Viewer 设计

## 背景

`@zerone-agent/open-agent-sdk` 的 `Edit`（`FileEditTool`）工具在成功执行后返回：

```ts
{
  data: 'Edit applied successfully.',
  metadata: {
    filePath: string;
    diff: string;           // 标准 unified diff
    additions: number;
    deletions: number;
  }
}
```

当前 `ToolCallBlock` 仅展示工具输入和 `output`（即 `data` 字符串），并未消费 `metadata`，导致用户看不到实际修改内容。本设计在保持现有 `ToolCallBlock` 不变的前提下，新增一个始终展开的 Diff 展示块。

## 目标

- 将 SDK `tool_result.metadata` 透传至 UI。
- 为 `Edit` 工具调用结果增加 Diff 展示。
- 容器宽度足够时显示 side-by-side（左右对照），宽度不足时回退为原始 unified diff 代码块。
- 左右面板都要有行号；新增/删除行使用语义化状态色高亮。

## 非目标

- 不修改 `ToolCallBlock` 自身的折叠/展开行为。
- 不将 diff 展示复用到 `Write`/`Bash` 等其它工具。
- 不对历史消息中的旧 Edit 调用做回填。

## 数据流

```
SDK tool_result.metadata
  ↓
agent-client/stream-handlers.ts  toolResultHandler
  ↓  SSE event type='tool_result' 增加 metadata 字段
useSSEStream/event-handlers.ts  onToolResult
  ↓  ToolResultInfo 增加 metadata 字段
stream-session-manager          insertToolResultBlock / StreamingBlock
  ↓  StreamingBlock 增加 metadata 字段
ToolCallBlock                   仅当 toolName==='Edit' 渲染 EditDiffViewer
  ↓
EditDiffViewer                  side-by-side 或 unified diff 代码块
```

## 类型变更

### `src/types/index.ts`

```ts
export interface ToolResultInfo {
  tool_use_id: string;
  content: string;
  is_error?: boolean;
  metadata?: unknown;
}

export interface StreamingBlock {
  // ... existing fields
  metadata?: unknown;
}
```

### `src/hooks/useSSEStream/event-handlers.ts`

```ts
export interface ToolResultInfo {
  tool_use_id: string;
  content: string;
  parent_tool_use_id?: string;
  metadata?: unknown;
}
```

## 后端透传

### `src/lib/agent-client/stream-handlers.ts`

`toolResultHandler` 中把 `metadata` 一并放入 `tool_result` SSE 事件：

```ts
ctx.enqueue({
  type: 'tool_result',
  data: JSON.stringify({
    tool_use_id,
    content: output,
    is_error: false,
    metadata,
  }),
});
```

Subagent 中的 tool_result 透传同理。

### `src/hooks/useSSEStream/event-handlers.ts`

`case 'tool_result'` 将 `metadata` 传给 `onToolResult`。

### `src/lib/stream-session-manager/event-handlers.ts`

`onToolResult` 将 `metadata` 传给 `insertToolResultBlock`。

### `src/lib/stream-session-manager/stream-blocks.ts`

`insertToolResultBlock` 与 `insertChildToolResultBlock` 创建 `tool_result` block 时携带 `metadata`。

## UI 组件

### `src/components/chat/EditDiffViewer.tsx`

Props：

```ts
interface EditDiffViewerProps {
  metadata?: unknown;
}
```

行为：

1. 校验 `metadata` 为对象且 `typeof metadata.diff === 'string'`。
2. 解析 `metadata.diff` 为 `ParsedDiffHunk[]`。
3. 使用 `useResizeObserver` / CSS container query 检测宽度：
   - 容器宽度 ≥ 640px：渲染 `SideBySideDiff`。
   - 宽度 < 640px：渲染 `UnifiedDiffCodeBlock`。

### `src/components/chat/SideBySideDiff.tsx`

Props：

```ts
interface SideBySideDiffProps {
  hunks: ParsedDiffHunk[];
}
```

布局：

- 左右两个 `overflow-x-auto` 区域，各占 50%。
- 左侧标题 "Original"，右侧标题 "Modified"。
- 每侧包含：行号 gutter + 内容区。
- 行类型：
  - `context`：默认背景。
  - `add`：右侧 `bg-status-success-muted text-status-success-foreground`。
  - `remove`：左侧 `bg-status-error-muted text-status-error-foreground`。
  - `empty`：占位空行（用于对齐）。

### `src/components/chat/UnifiedDiffCodeBlock.tsx`

Props：

```ts
interface UnifiedDiffCodeBlockProps {
  diff: string;
}
```

行为：

- 用 `<pre>` + 行号 gutter 渲染原始 diff 字符串。
- 使用语义化状态色对 `+` / `-` 行做行级高亮。

## Diff 解析器

### `src/lib/diff-parser.ts`

```ts
export type DiffLineType = 'context' | 'add' | 'remove' | 'header' | 'hunk';

export interface ParsedDiffLine {
  type: DiffLineType;
  content: string;
  oldLine?: number;
  newLine?: number;
}

export interface ParsedDiffHunk {
  header: string;
  oldStart: number;
  oldCount: number;
  newStart: number;
  newCount: number;
  lines: ParsedDiffLine[];
}

export interface ParsedDiff {
  hunks: ParsedDiffHunk[];
  additions: number;
  deletions: number;
}

export function parseUnifiedDiff(diff: string): ParsedDiff;
```

解析逻辑要点：

- 忽略文件头 `---` / `+++`。
- 识别 hunk header：`@@ -oldStart,oldCount +newStart,newCount @@`。
- 根据 `+` / `-` / ` ` 前缀维护 `oldLine` / `newLine` 行号。
- `+` 行只增加 newLine；`-` 行只增加 oldLine；上下文行两边都增加。
- 返回 hunks 数组与新增/删除行数统计。

### Side-by-side 对齐算法

对于每个 hunk，生成对齐后的行序列：

```ts
interface AlignedRow {
  oldLine?: number | null;   // null 表示本行在旧侧不存在（add 对应空行）
  oldContent?: string;
  newLine?: number | null;   // null 表示本行在新侧不存在（remove 对应空行）
  newContent?: string;
  type: 'context' | 'add' | 'remove';
}
```

算法：

1. 将 hunk 中的连续 `remove` 行与连续 `add` 行按索引一一对齐。
2. 如果 remove 数量 > add 数量，多余的 remove 行右侧补空行。
3. 如果 add 数量 > remove 数量，多余的 add 行左侧补空行。
4. 上下文行保持两侧都有内容。

## 错误处理

- `metadata` 不是对象、缺少 `diff`、或 `diff` 为空字符串：不渲染 `EditDiffViewer`。
- `parseUnifiedDiff` 解析失败：回退到原始 unified diff 代码块。
- Side-by-side 对齐数据异常：回退到原始 unified diff 代码块。

## 样式规范

- 使用 Tailwind CSS + `cn()` 工具。
- 语义化状态色：
  - 新增：`bg-status-success-muted text-status-success-foreground`。
  - 删除：`bg-status-error-muted text-status-error-foreground`。
- 字体：`font-mono text-xs`。
- 行号 gutter：固定宽度，右对齐，低对比度文本。

## 国际化

新增 i18n key：

- `tool.diff.original`
- `tool.diff.modified`
- `tool.diff.unified`

在 `src/i18n/en.ts` 与 `src/i18n/zh.ts` 中同步添加。

## 测试

### `src/__tests__/unit/diff-parser.test.ts`

覆盖：

- 单 hunk 解析。
- 多 hunk 解析。
- 只有新增行。
- 只有删除行。
- 空 diff。
- 无效 diff 字符串（回退行为不在这里测，交给组件测试）。

## 文件变更清单

| 文件 | 变更 |
|------|------|
| `src/types/index.ts` | `ToolResultInfo` / `StreamingBlock` 增加 `metadata?: unknown` |
| `src/hooks/useSSEStream/event-handlers.ts` | `ToolResultInfo` 增加 `metadata?: unknown`；`onToolResult` 透传 |
| `src/lib/agent-client/stream-handlers.ts` | `toolResultHandler` / subagent 透传 `metadata` |
| `src/lib/stream-session-manager/event-handlers.ts` | `onToolResult` 透传 `metadata` |
| `src/lib/stream-session-manager/stream-blocks.ts` | `insertToolResultBlock` / `insertChildToolResultBlock` 携带 `metadata` |
| `src/lib/diff-parser.ts` | 新增 unified diff 解析器 |
| `src/components/chat/EditDiffViewer.tsx` | 新增 Diff 视图根组件 |
| `src/components/chat/SideBySideDiff.tsx` | 新增 side-by-side 面板 |
| `src/components/chat/UnifiedDiffCodeBlock.tsx` | 新增 unified diff 代码块 |
| `src/components/chat/ToolCallBlock.tsx` | 在头部行下方渲染 `EditDiffViewer` |
| `src/i18n/en.ts` | 新增 diff 相关 key |
| `src/i18n/zh.ts` | 新增 diff 相关 key |
| `src/__tests__/unit/diff-parser.test.ts` | 新增解析器单元测试 |

## 验证步骤

1. 跑 `npm run typecheck` 无错误。
2. 跑 `npm run lint` 无新增错误。
3. 跑 `npm run test:unit` 通过。
4. 启动 dev server，触发一次 Edit 工具调用，确认：
   - 宽度 ≥ 640px 时左右面板正常显示行号与新增/删除高亮。
   - 缩小窗口后自动切换为原始 unified diff 代码块。
   - 非 Edit 工具不显示 Diff 块。
