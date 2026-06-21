# Edit Tool Diff Viewer Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 为 Edit 工具调用的 `tool_result.metadata.diff` 增加始终展开的 Diff 展示：宽度足够时 side-by-side，宽度不足时回退为原始 unified diff 代码块。

**Architecture:** 后端 SSE 透传 `metadata`，stream-session-manager 把 `metadata` 写入 `tool_result` block，UI 层在 `ToolCallBlock` 标题行下方新增 `EditDiffViewer` 组件。Diff 解析器独立成 `src/lib/diff-parser.ts`，side-by-side 与 unified 两种视图各自独立组件。

**Tech Stack:** React 19, TypeScript, Tailwind CSS, `cn()`, node:test, `@zerone-agent/open-agent-sdk` metadata API。

---

## 文件结构

| 文件 | 职责 |
|------|------|
| `src/types/index.ts` | `ToolResultInfo` / `StreamingBlock` 增加 `metadata?: unknown` |
| `src/hooks/useSSEStream/event-handlers.ts` | `ToolResultInfo` 增加 `metadata?: unknown`；`case 'tool_result'` 透传 |
| `src/lib/agent-client/stream-handlers.ts` | SDK `tool_result.metadata` 透传到 SSE event |
| `src/lib/stream-session-manager/event-handlers.ts` | `onToolResult` 透传 `metadata` |
| `src/lib/stream-session-manager/stream-blocks.ts` | `tool_result` block 创建时携带 `metadata` |
| `src/lib/diff-parser.ts` | 解析 unified diff 为结构化 hunks + 行号 |
| `src/components/chat/EditDiffViewer.tsx` | 根组件：校验 metadata、选择视图、检测容器宽度 |
| `src/components/chat/SideBySideDiff.tsx` | 左右对照视图，带行号与高亮 |
| `src/components/chat/UnifiedDiffCodeBlock.tsx` | 原始 unified diff 代码块，带行号 |
| `src/components/chat/ToolCallBlock.tsx` | 在头部行下方渲染 `EditDiffViewer` |
| `src/i18n/en.ts` | 新增 diff 相关 key |
| `src/i18n/zh.ts` | 新增 diff 相关 key |
| `src/__tests__/unit/diff-parser.test.ts` | `diff-parser.ts` 单元测试 |

---

## Task 1: 类型层透传 metadata

**Files:**
- Modify: `src/types/index.ts:862-866`
- Modify: `src/types/index.ts:868-884`
- Modify: `src/hooks/useSSEStream/event-handlers.ts:33-37`
- Modify: `src/hooks/useSSEStream/event-handlers.ts:138-146`

- [ ] **Step 1: 更新 `ToolResultInfo` 类型**

```ts
export interface ToolResultInfo {
  tool_use_id: string;
  content: string;
  is_error?: boolean;
  metadata?: unknown;
}
```

- [ ] **Step 2: 更新 `StreamingBlock` 类型**

在 `StreamingBlock` 接口中新增：

```ts
metadata?: unknown;
```

- [ ] **Step 3: 更新 `useSSEStream` 的 `ToolResultInfo` 类型并透传**

```ts
export interface ToolResultInfo {
  tool_use_id: string;
  content: string;
  parent_tool_use_id?: string;
  metadata?: unknown;
}
```

`case 'tool_result':` 改为：

```ts
case 'tool_result': {
  try {
    const resultData = JSON.parse(event.data);
    callbacks.onToolResult({
      tool_use_id: resultData.tool_use_id,
      content: resultData.content,
      parent_tool_use_id: ptuid,
      metadata: resultData.metadata,
    });
  } catch {
    // skip malformed tool_result data
  }
  return accumulated;
}
```

- [ ] **Step 4: 运行 typecheck**

Run: `npm run typecheck`
Expected: PASS（仅类型声明变更，不应产生新错误）。

- [ ] **Step 5: 提交**

```bash
git add src/types/index.ts src/hooks/useSSEStream/event-handlers.ts
git commit -m "feat(types): add metadata field to tool result types and SSE handler"
```

---

## Task 2: 后端与流管理层透传 metadata

**Files:**
- Modify: `src/lib/agent-client/stream-handlers.ts:63-98`
- Modify: `src/lib/agent-client/stream-handlers.ts:146-153`
- Modify: `src/lib/stream-session-manager/event-handlers.ts:68-85`
- Modify: `src/lib/stream-session-manager/stream-blocks.ts:260-283`
- Modify: `src/lib/stream-session-manager/stream-blocks.ts:386-409`

- [ ] **Step 1: `toolResultHandler` 透传 metadata**

将 `ctx.enqueue({ type: 'tool_result', ... })` 改为：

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

- [ ] **Step 2: `subagentHandler` 中的 tool_result 透传 metadata**

```ts
} else if (inner.type === 'tool_result') {
  const trMsg = inner as {
    type: 'tool_result';
    result: { tool_use_id: string; tool_name: string; output: string; metadata?: unknown };
  };
  ctx.enqueue({
    type: 'tool_result',
    data: JSON.stringify({
      tool_use_id: trMsg.result.tool_use_id,
      content: trMsg.result.output,
      is_error: false,
      metadata: trMsg.result.metadata,
    }),
    parent_tool_use_id: ptuid,
  });
}
```

- [ ] **Step 3: `stream-session-manager` 的 `onToolResult` 透传 metadata**

```ts
onToolResult: (res) => {
  markActive();
  if (res.parent_tool_use_id) {
    insertChildToolResultBlock(stream, res.parent_tool_use_id, res);
  } else {
    // ... existing update logic
    insertToolResultBlock(stream, res);
  }
  emit(stream, 'snapshot-updated');
},
```

确保 `res` 类型已包含 `metadata?: unknown`。

- [ ] **Step 4: `insertToolResultBlock` 携带 metadata**

```ts
newBlocks.splice(toolUseIdx + 1, 0, {
  type: 'tool_result',
  id: `tr-${result.tool_use_id}-${toolUseIdx}`,
  toolId: result.tool_use_id,
  content: result.content,
  isError: result.is_error,
  isStreaming: false,
  metadata: result.metadata,
});
```

- [ ] **Step 5: `insertChildToolResultBlock` 携带 metadata**

```ts
updated.splice(toolUseIdx + 1, 0, {
  type: 'tool_result',
  id: `tr-sub-${result.tool_use_id}-${Date.now()}`,
  toolId: result.tool_use_id,
  content: result.content,
  isError: result.is_error,
  isStreaming: false,
  parentToolUseId,
  metadata: result.metadata,
});
```

- [ ] **Step 6: 运行 typecheck**

Run: `npm run typecheck`
Expected: PASS。

- [ ] **Step 7: 提交**

```bash
git add src/lib/agent-client/stream-handlers.ts \
  src/lib/stream-session-manager/event-handlers.ts \
  src/lib/stream-session-manager/stream-blocks.ts
git commit -m "feat(stream): propagate tool_result metadata through SSE and session manager"
```

---

## Task 3: 编写 Diff 解析器与单元测试

**Files:**
- Create: `src/lib/diff-parser.ts`
- Create: `src/__tests__/unit/diff-parser.test.ts`

- [ ] **Step 1: 编写 `parseUnifiedDiff` 实现**

```ts
export type DiffLineType = 'context' | 'add' | 'remove' | 'hunk';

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

const HUNK_HEADER_RE = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/;

export function parseUnifiedDiff(diff: string): ParsedDiff {
  const lines = diff.split('\n');
  const hunks: ParsedDiffHunk[] = [];
  let currentHunk: ParsedDiffHunk | null = null;
  let additions = 0;
  let deletions = 0;

  for (const rawLine of lines) {
    if (rawLine.startsWith('@@')) {
      const match = HUNK_HEADER_RE.exec(rawLine);
      if (match) {
        if (currentHunk) hunks.push(currentHunk);
        const oldStart = parseInt(match[1], 10);
        const oldCount = parseInt(match[2] || '1', 10);
        const newStart = parseInt(match[3], 10);
        const newCount = parseInt(match[4] || '1', 10);
        currentHunk = {
          header: rawLine,
          oldStart,
          oldCount,
          newStart,
          newCount,
          lines: [{ type: 'hunk', content: rawLine }],
        };
      }
      continue;
    }

    if (!currentHunk) continue;

    const marker = rawLine.charAt(0);
    const content = rawLine.slice(1);

    if (marker === ' ') {
      currentHunk.lines.push({
        type: 'context',
        content: rawLine.length === 0 ? '' : content,
        oldLine: currentHunk.oldStart + currentHunk.lines.filter(l => l.type === 'context' || l.type === 'remove').length,
        newLine: currentHunk.newStart + currentHunk.lines.filter(l => l.type === 'context' || l.type === 'add').length,
      });
    } else if (marker === '+') {
      additions++;
      currentHunk.lines.push({
        type: 'add',
        content,
        newLine: currentHunk.newStart + currentHunk.lines.filter(l => l.type === 'context' || l.type === 'add').length,
      });
    } else if (marker === '-') {
      deletions++;
      currentHunk.lines.push({
        type: 'remove',
        content,
        oldLine: currentHunk.oldStart + currentHunk.lines.filter(l => l.type === 'context' || l.type === 'remove').length,
      });
    }
  }

  if (currentHunk) hunks.push(currentHunk);

  return { hunks, additions, deletions };
}
```

- [ ] **Step 2: 编写对齐辅助函数 `alignHunkRows`**

```ts
export interface AlignedDiffRow {
  type: 'context' | 'add' | 'remove';
  oldLine?: number | null;
  oldContent?: string;
  newLine?: number | null;
  newContent?: string;
}

export function alignHunkRows(hunk: ParsedDiffHunk): AlignedDiffRow[] {
  const rows: AlignedDiffRow[] = [];
  const buffer: ParsedDiffLine[] = [];

  const flushBuffer = () => {
    if (buffer.length === 0) return;

    const removes = buffer.filter(l => l.type === 'remove');
    const adds = buffer.filter(l => l.type === 'add');
    const max = Math.max(removes.length, adds.length);

    for (let i = 0; i < max; i++) {
      rows.push({
        type: removes[i] && adds[i] ? 'context' : (removes[i] ? 'remove' : 'add'),
        oldLine: removes[i]?.oldLine ?? null,
        oldContent: removes[i]?.content,
        newLine: adds[i]?.newLine ?? null,
        newContent: adds[i]?.content,
      });
    }

    buffer.length = 0;
  };

  for (const line of hunk.lines) {
    if (line.type === 'hunk') continue;

    if (line.type === 'context') {
      flushBuffer();
      rows.push({
        type: 'context',
        oldLine: line.oldLine,
        oldContent: line.content,
        newLine: line.newLine,
        newContent: line.content,
      });
    } else {
      buffer.push(line);
    }
  }

  flushBuffer();
  return rows;
}
```

- [ ] **Step 3: 编写测试**

```ts
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { parseUnifiedDiff, alignHunkRows } from '../../lib/diff-parser';

describe('diff-parser', () => {
  it('parses a single hunk', () => {
    const diff = `--- a/src/lib/foo.ts
+++ b/src/lib/foo.ts
@@ -10,5 +10,5 @@
 export function foo() {
-  return 1;
+  return 2;
 }
`;
    const parsed = parseUnifiedDiff(diff);
    assert.equal(parsed.hunks.length, 1);
    assert.equal(parsed.additions, 1);
    assert.equal(parsed.deletions, 1);
    assert.equal(parsed.hunks[0].lines.length, 4);
  });

  it('parses multiple hunks', () => {
    const diff = `--- a/file
+++ b/file
@@ -1,3 +1,3 @@
 a
-b
+c
 d
@@ -10,3 +10,3 @@
 x
-y
+z
`;
    const parsed = parseUnifiedDiff(diff);
    assert.equal(parsed.hunks.length, 2);
  });

  it('aligns adds and removes', () => {
    const diff = `@@ -1,3 +1,3 @@
 a
-b
+c
`;
    const parsed = parseUnifiedDiff(diff);
    const rows = alignHunkRows(parsed.hunks[0]);
    assert.equal(rows.length, 2);
    assert.equal(rows[1].type, 'context');
    assert.equal(rows[1].oldContent, 'b');
    assert.equal(rows[1].newContent, 'c');
  });

  it('pads unbalanced add/remove groups', () => {
    const diff = `@@ -1,4 +1,2 @@
 a
-b
-c
+d
`;
    const parsed = parseUnifiedDiff(diff);
    const rows = alignHunkRows(parsed.hunks[0]);
    assert.equal(rows.length, 3);
    assert.equal(rows[1].oldContent, 'b');
    assert.equal(rows[1].newContent, 'd');
    assert.equal(rows[2].oldContent, 'c');
    assert.equal(rows[2].newContent, undefined);
  });

  it('returns empty result for empty diff', () => {
    const parsed = parseUnifiedDiff('');
    assert.equal(parsed.hunks.length, 0);
    assert.equal(parsed.additions, 0);
    assert.equal(parsed.deletions, 0);
  });
});
```

- [ ] **Step 4: 运行测试**

Run: `ELECTRON_RUN_AS_NODE=1 ./node_modules/.bin/electron node_modules/tsx/dist/loader.mjs src/__tests__/unit/diff-parser.test.ts`
或项目实际单测命令：`npx tsx --test src/__tests__/unit/diff-parser.test.ts`
Expected: PASS。

- [ ] **Step 5: 提交**

```bash
git add src/lib/diff-parser.ts src/__tests__/unit/diff-parser.test.ts
git commit -m "feat(diff): add unified diff parser and alignment helper with tests"
```

---

## Task 4: 新增 UI 组件

**Files:**
- Create: `src/components/chat/UnifiedDiffCodeBlock.tsx`
- Create: `src/components/chat/SideBySideDiff.tsx`
- Create: `src/components/chat/EditDiffViewer.tsx`
- Modify: `src/i18n/en.ts`
- Modify: `src/i18n/zh.ts`

- [ ] **Step 1: 创建 `UnifiedDiffCodeBlock.tsx`**

```tsx
'use client';

import { cn } from '@/lib/utils';

interface UnifiedDiffCodeBlockProps {
  diff: string;
}

export function UnifiedDiffCodeBlock({ diff }: UnifiedDiffCodeBlockProps) {
  const lines = diff.split('\n');

  return (
    <div className="overflow-x-auto rounded border border-border/60 bg-muted/30 text-xs">
      <table className="w-full border-collapse">
        <tbody>
          {lines.map((line, idx) => {
            const marker = line.charAt(0);
            const isAdd = marker === '+';
            const isRemove = marker === '-';
            return (
              <tr key={idx} className={cn(
                isAdd && "bg-status-success-muted",
                isRemove && "bg-status-error-muted"
              )}>
                <td className="select-none w-10 pr-2 pl-1 text-right text-muted-foreground/60 font-mono">
                  {idx + 1}
                </td>
                <td className="px-2 font-mono whitespace-pre">{line}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
```

- [ ] **Step 2: 创建 `SideBySideDiff.tsx`**

```tsx
'use client';

import { cn } from '@/lib/utils';
import { useTranslation } from '@/hooks/useTranslation';
import type { ParsedDiffHunk } from '@/lib/diff-parser';
import { alignHunkRows } from '@/lib/diff-parser';

interface SideBySideDiffProps {
  hunks: ParsedDiffHunk[];
}

function LineGutter({ line }: { line?: number | null }) {
  return (
    <div className="select-none w-10 shrink-0 pr-2 pl-1 text-right text-muted-foreground/60 font-mono">
      {line ?? ''}
    </div>
  );
}

function CodeCell({
  content,
  type,
  side,
}: {
  content?: string;
  type: 'context' | 'add' | 'remove';
  side: 'old' | 'new';
}) {
  const isHighlight =
    (side === 'old' && type === 'remove') || (side === 'new' && type === 'add');
  return (
    <div
      className={cn(
        'flex-1 px-2 font-mono whitespace-pre overflow-hidden',
        isHighlight && side === 'new' && 'bg-status-success-muted text-status-success-foreground',
        isHighlight && side === 'old' && 'bg-status-error-muted text-status-error-foreground'
      )}
    >
      {content ?? ''}
    </div>
  );
}

export function SideBySideDiff({ hunks }: SideBySideDiffProps) {
  const { t } = useTranslation();

  return (
    <div className="overflow-x-auto rounded border border-border/60 bg-muted/30 text-xs">
      {hunks.map((hunk, hIdx) => {
        const rows = alignHunkRows(hunk);
        return (
          <div key={hIdx} className="min-w-[32rem]">
            <div className="px-2 py-0.5 text-muted-foreground font-mono border-b border-border/40 bg-muted/50">
              {hunk.header}
            </div>
            <div className="flex border-b border-border/40">
              <div className="flex-1 border-r border-border/40">
                <div className="px-2 py-0.5 text-muted-foreground border-b border-border/40">
                  {t('tool.diff.original')}
                </div>
                {rows.map((row, rIdx) => (
                  <div key={`old-${rIdx}`} className="flex min-h-[1.25rem]">
                    <LineGutter line={row.oldLine} />
                    <CodeCell content={row.oldContent} type={row.type} side="old" />
                  </div>
                ))}
              </div>
              <div className="flex-1">
                <div className="px-2 py-0.5 text-muted-foreground border-b border-border/40">
                  {t('tool.diff.modified')}
                </div>
                {rows.map((row, rIdx) => (
                  <div key={`new-${rIdx}`} className="flex min-h-[1.25rem]">
                    <LineGutter line={row.newLine} />
                    <CodeCell content={row.newContent} type={row.type} side="new" />
                  </div>
                ))}
              </div>
            </div>
          </div>
        );
      })}
    </div>
  );
}
```

- [ ] **Step 3: 创建 `EditDiffViewer.tsx`**

```tsx
'use client';

import { useRef, useState, useEffect } from 'react';
import { SideBySideDiff } from './SideBySideDiff';
import { UnifiedDiffCodeBlock } from './UnifiedDiffCodeBlock';
import { parseUnifiedDiff } from '@/lib/diff-parser';

interface EditDiffViewerProps {
  metadata?: unknown;
}

const BREAKPOINT_PX = 640;

export function EditDiffViewer({ metadata }: EditDiffViewerProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [wide, setWide] = useState(false);

  useEffect(() => {
    if (!containerRef.current) return;
    const el = containerRef.current;
    const observer = new ResizeObserver((entries) => {
      for (const entry of entries) {
        setWide(entry.contentRect.width >= BREAKPOINT_PX);
      }
    });
    observer.observe(el);
    setWide(el.clientWidth >= BREAKPOINT_PX);
    return () => observer.disconnect();
  }, []);

  if (!metadata || typeof metadata !== 'object') return null;
  const diff = (metadata as Record<string, unknown>).diff;
  if (typeof diff !== 'string' || !diff.trim()) return null;

  if (!wide) {
    return (
      <div ref={containerRef} className="mt-1">
        <UnifiedDiffCodeBlock diff={diff} />
      </div>
    );
  }

  const parsed = parseUnifiedDiff(diff);
  if (parsed.hunks.length === 0) {
    return (
      <div ref={containerRef} className="mt-1">
        <UnifiedDiffCodeBlock diff={diff} />
      </div>
    );
  }

  return (
    <div ref={containerRef} className="mt-1">
      <SideBySideDiff hunks={parsed.hunks} />
    </div>
  );
}
```

- [ ] **Step 4: 添加 i18n key**

`src/i18n/en.ts` 在 `'tool.result'` 附近添加：

```ts
'tool.diff.original': 'Original',
'tool.diff.modified': 'Modified',
```

`src/i18n/zh.ts` 对应位置添加：

```ts
'tool.diff.original': '修改前',
'tool.diff.modified': '修改后',
```

- [ ] **Step 5: 运行 typecheck**

Run: `npm run typecheck`
Expected: PASS。

- [ ] **Step 6: 提交**

```bash
git add src/components/chat/UnifiedDiffCodeBlock.tsx \
  src/components/chat/SideBySideDiff.tsx \
  src/components/chat/EditDiffViewer.tsx \
  src/i18n/en.ts src/i18n/zh.ts
git commit -m "feat(ui): add EditDiffViewer with side-by-side and unified diff views"
```

---

## Task 5: 在 ToolCallBlock 中集成 EditDiffViewer

**Files:**
- Modify: `src/components/chat/ToolCallBlock.tsx:19-26`
- Modify: `src/components/chat/ToolCallBlock.tsx:131-135`
- Modify: `src/components/chat/ToolCallBlock.tsx:175-177`

- [ ] **Step 1: 更新 props 类型**

```ts
interface ToolCallBlockProps {
  toolName: string;
  input: unknown;
  status: ToolStatus;
  result?: string;
  metadata?: unknown;
  subagentChildren?: StreamingBlock[];
  defaultExpanded?: boolean;
}
```

- [ ] **Step 2: 导入 `EditDiffViewer`**

```ts
import { EditDiffViewer } from './EditDiffViewer';
```

- [ ] **Step 3: 在头部行下方渲染 `EditDiffViewer`**

在标题 `Button` 组件之后、`AnimatePresence` 之前插入：

```tsx
{category === 'write' && <EditDiffViewer metadata={metadata} />}
```

说明：使用 `category === 'write'` 是因为 `getToolCategory` 会把 `edit` 归为 `write`；这样即使工具名不严格等于 `Edit` 也能覆盖 `Edit`/`edit` 等大小写变体。如果只想精确匹配 `Edit`，可改为 `toolName.toLowerCase() === 'edit'`。

- [ ] **Step 4: 更新调用点传递 metadata**

搜索 `ToolCallBlock` 的所有调用点：

```bash
grep -n "<ToolCallBlock" src/components/chat/ToolCallBlock.tsx src/components/chat/StreamingMessage.tsx
```

- 在 `ToolCallBlock.tsx` 内部递归调用处（约 line 215）添加：

```tsx
<ToolCallBlock
  key={block.id}
  toolName={block.toolName!}
  input={JSON.parse(block.content)}
  status={getChildToolStatus(block.toolId!)}
  result={childResult?.content}
  metadata={childResult?.metadata}
/>
```

- 在 `StreamingMessage.tsx` 调用处添加 `metadata`：需要找到对应 `tool_result` block 的 `metadata` 并传入。例如：

```tsx
const resultBlock = blocks.find(b => b.type === 'tool_result' && b.toolId === block.toolId);
<ToolCallBlock
  ...
  result={resultBlock?.content}
  metadata={resultBlock?.metadata}
/>
```

- [ ] **Step 5: 运行 typecheck 与 lint**

Run: `npm run typecheck`
Run: `npm run lint`
Expected: PASS。

- [ ] **Step 6: 提交**

```bash
git add src/components/chat/ToolCallBlock.tsx src/components/chat/StreamingMessage.tsx
git commit -m "feat(chat): wire EditDiffViewer into ToolCallBlock for Edit tool results"
```

---

## Task 6: 端到端验证

**Files:** 无新增文件

- [ ] **Step 1: 启动 dev server**

Run: `npm run dev`

- [ ] **Step 2: 触发 Edit 工具调用**

向助手发送请求，例如：

```
请把 src/lib/foo.ts 里的 console.log 改成 logger.debug
```

确保助手实际调用 `Edit` 工具并返回成功。

- [ ] **Step 3: 验证宽屏 side-by-side**

窗口宽度 ≥ 640px 时：
- 看到 "Original" / "Modified" 两个标题。
- 左右都有行号。
- 删除行左侧高亮为红色语义色，新增行右侧高亮为绿色语义色。
- 上下文行无高亮。

- [ ] **Step 4: 验证窄屏 unified diff**

缩小窗口到 < 640px：
- 自动切换为原始 unified diff 代码块。
- 带左侧行号。
- `+` / `-` 行有对应高亮。

- [ ] **Step 5: 验证非 Edit 工具无 Diff 块**

调用 `Read` / `Bash` / `Glob` 等工具，确认不出现 Diff 块。

- [ ] **Step 6: 跑完整测试**

Run: `npm run test`
Expected: PASS。

- [ ] **Step 7: 提交验证结果**

如果验证过程中有任何调整，单独提交：

```bash
git commit -m "fix(diff): address visual edge cases in EditDiffViewer"
```

---

## 自评

### Spec 覆盖检查

| Spec 要求 | 对应任务 |
|-----------|----------|
| 透传 SDK metadata | Task 1 + Task 2 |
| 类型声明 | Task 1 |
| unified diff 解析 | Task 3 |
| side-by-side 视图 | Task 4 |
| unified diff 回退 | Task 4 |
| 行号 gutter | Task 4 |
| 语义化状态色高亮 | Task 4 |
| 始终展开、在 ToolCallBlock 标题下方 | Task 5 |
| 仅 Edit 工具显示 | Task 5 |
| i18n | Task 4 |
| 单元测试 | Task 3 |

### Placeholder 检查

- 无 TBD / TODO。
- 所有步骤包含具体代码或命令。
- 测试代码完整。

### 类型一致性检查

- `metadata?: unknown` 在 `ToolResultInfo`（types/index.ts 与 useSSEStream/event-handlers.ts）、`StreamingBlock`、SSE payload 中一致。
- `parseUnifiedDiff` / `alignHunkRows` 类型在解析器与组件中一致。
- `EditDiffViewerProps.metadata` 与 `ToolCallBlockProps.metadata` 一致。

---

## 执行选项

**Plan complete and saved to `docs/superpowers/plans/2026-06-21-edit-tool-diff-viewer.md`.**

Two execution options:

1. **Subagent-Driven (recommended)** - I dispatch a fresh subagent per task, review between tasks, fast iteration.
2. **Inline Execution** - Execute tasks in this session using executing-plans, batch execution with checkpoints.

Which approach?
