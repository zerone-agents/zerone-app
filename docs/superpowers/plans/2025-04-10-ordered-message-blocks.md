# Ordered Message Blocks Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Refactor streaming assistant message rendering to display content blocks (thinking/tool/text) in their actual temporal sequence, preserving the natural AI reasoning flow.

**Architecture:** Introduce `StreamingBlock` type and `streamingBlocks` array in stream-session-manager. SSE events build ordered blocks in real-time. StreamingMessage iterates blocks array for rendering instead of fixed three-part order. New ToolCallBlock/ToolResultBlock components render tool blocks with compact layout.

**Tech Stack:** React 19, TypeScript, Next.js 16, Tailwind CSS 4, motion/react

---

## File Structure

| File | Responsibility |
|------|----------------|
| `src/types/index.ts` | `StreamingBlock` type definition |
| `src/lib/stream-session-manager.ts` | Block accumulation and ordering logic |
| `src/components/chat/StreamingMessage.tsx` | Block iteration rendering |
| `src/components/chat/MessageList.tsx` | Pass streamingBlocks prop |
| `src/components/chat/ChatView.tsx` | Read streamingBlocks from snapshot |
| `src/components/chat/ToolCallBlock.tsx` | tool_use block rendering (new) |
| `src/components/chat/ToolResultBlock.tsx` | tool_result block rendering (new) |

---

## Task 1: Add StreamingBlock Type

**Files:**
- Modify: `src/types/index.ts:854-887`

- [ ] **Step 1: Add StreamingBlock interface after ToolResultInfo**

Add the following interface after `ToolResultInfo` (around line 865):

```typescript
export interface StreamingBlock {
  type: 'text' | 'reasoning' | 'tool_use' | 'tool_result';
  id: string;
  content: string;
  toolName?: string;
  toolId?: string;
  isStreaming?: boolean;
  isError?: boolean;
}
```

- [ ] **Step 2: Add streamingBlocks to SessionStreamSnapshot**

Modify `SessionStreamSnapshot` interface to add `streamingBlocks` field (around line 874):

```typescript
export interface SessionStreamSnapshot {
  sessionId: string;
  phase: StreamPhase;
  streamingContent: string;
  streamingReasoning: string;
  streamingBlocks: StreamingBlock[];
  toolUses: ToolUseInfo[];
  toolResults: ToolResultInfo[];
  streamingToolOutput: string;
  statusText: string | undefined;
  pendingPermission: PermissionRequestEvent | null;
  permissionResolved: 'allow' | 'deny' | null;
  tokenUsage: TokenUsage | null;
  startedAt: number;
  completedAt: number | null;
  error: string | null;
  finalMessageContent: string | null;
}
```

- [ ] **Step 3: Run typecheck to verify**

Run: `npm run typecheck`
Expected: No new errors related to StreamingBlock

- [ ] **Step 4: Commit**

```bash
git add src/types/index.ts
git commit -m "feat: add StreamingBlock type for ordered message blocks"
```

---

## Task 2: Add Block Accumulation Logic in Stream Session Manager

**Files:**
- Modify: `src/lib/stream-session-manager.ts:27-44, 98-117, 167-201, 256-287`

- [ ] **Step 1: Add streamingBlocksArray to ActiveStream interface**

Add field to `ActiveStream` interface (line 37):

```typescript
interface ActiveStream {
  sessionId: string;
  abortController: AbortController;
  snapshot: SessionStreamSnapshot;
  idleCheckTimer: ReturnType<typeof setInterval> | null;
  lastEventTime: number;
  gcTimer: ReturnType<typeof setTimeout> | null;
  accumulatedText: string;
  accumulatedReasoning: string;
  streamingBlocksArray: StreamingBlock[];
  toolUsesArray: ToolUseInfo[];
  toolResultsArray: ToolResultInfo[];
  toolOutputAccumulated: string;
  toolTimeoutInfo: { toolName: string; elapsedSeconds: number } | null;
  isIdleTimeout: boolean;
  sendMessageFn: ((content: string, files?: FileAttachment[]) => void) | null;
  rewindPoints: Array<{ userMessageId: string }>;
}
```

- [ ] **Step 2: Import StreamingBlock type**

Add import at top of file (line 14):

```typescript
import type {
  StreamingBlock,
  ToolUseInfo,
  ToolResultInfo,
  SessionStreamSnapshot,
  StreamEvent,
  StreamEventListener,
  FileAttachment,
} from '@/types';
```

- [ ] **Step 3: Add streamingBlocks to buildSnapshot function**

Modify `buildSnapshot` to include streamingBlocks (line 99-117):

```typescript
function buildSnapshot(stream: ActiveStream): SessionStreamSnapshot {
  return {
    sessionId: stream.sessionId,
    phase: stream.snapshot.phase,
    streamingContent: stream.accumulatedText,
    streamingReasoning: stream.accumulatedReasoning,
    streamingBlocks: [...stream.streamingBlocksArray],
    toolUses: [...stream.toolUsesArray],
    toolResults: [...stream.toolResultsArray],
    streamingToolOutput: stream.toolOutputAccumulated,
    statusText: stream.snapshot.statusText,
    pendingPermission: stream.snapshot.pendingPermission,
    permissionResolved: stream.snapshot.permissionResolved,
    tokenUsage: stream.snapshot.tokenUsage,
    startedAt: stream.snapshot.startedAt,
    completedAt: stream.snapshot.completedAt,
    error: stream.snapshot.error,
    finalMessageContent: stream.snapshot.finalMessageContent,
  };
}
```

- [ ] **Step 4: Initialize streamingBlocksArray in startStream**

Add initialization in `startStream` (line 167-201):

```typescript
const stream: ActiveStream = {
  sessionId: params.sessionId,
  abortController,
  snapshot: {
    sessionId: params.sessionId,
    phase: 'active',
    streamingContent: '',
    streamingReasoning: '',
    streamingBlocks: [],
    toolUses: [],
    toolResults: [],
    streamingToolOutput: '',
    statusText: undefined,
    pendingPermission: null,
    permissionResolved: null,
    tokenUsage: null,
    startedAt: Date.now(),
    completedAt: null,
    error: null,
    finalMessageContent: null,
  },
  idleCheckTimer: null,
  lastEventTime: Date.now(),
  gcTimer: null,
  accumulatedText: '',
  accumulatedReasoning: '',
  streamingBlocksArray: [],
  toolUsesArray: [],
  toolResultsArray: [],
  toolOutputAccumulated: '',
  toolTimeoutInfo: null,
  isIdleTimeout: false,
  sendMessageFn: params.sendMessageFn ?? null,
  rewindPoints: [],
};
```

- [ ] **Step 5: Add helper functions for block management**

Add these helper functions before the `runStream` function (after line 152):

```typescript
function updateOrAppendTextBlock(
  stream: ActiveStream,
  type: 'text' | 'reasoning',
  content: string
): void {
  const lastBlock = stream.streamingBlocksArray[stream.streamingBlocksArray.length - 1];
  if (lastBlock?.type === type && lastBlock.isStreaming) {
    stream.streamingBlocksArray = [
      ...stream.streamingBlocksArray.slice(0, -1),
      { ...lastBlock, content },
    ];
  } else {
    stream.streamingBlocksArray = [
      ...stream.streamingBlocksArray,
      {
        type,
        id: `${type}-${Date.now()}`,
        content,
        isStreaming: true,
      },
    ];
  }
}

function insertToolUseBlock(stream: ActiveStream, tool: ToolUseInfo): void {
  const exists = stream.streamingBlocksArray.some(b => b.toolId === tool.id);
  if (!exists) {
    stream.streamingBlocksArray = [
      ...stream.streamingBlocksArray,
      {
        type: 'tool_use',
        id: `tu-${tool.id}`,
        toolName: tool.name,
        toolId: tool.id,
        content: JSON.stringify(tool.input),
        isStreaming: true,
      },
    ];
  }
}

function insertToolResultBlock(stream: ActiveStream, result: ToolResultInfo): void {
  const exists = stream.streamingBlocksArray.some(
    b => b.toolId === result.tool_use_id && b.type === 'tool_result'
  );
  if (!exists) {
    const toolUseIdx = stream.streamingBlocksArray.findIndex(
      b => b.toolId === result.tool_use_id && b.type === 'tool_use'
    );
    if (toolUseIdx !== -1) {
      const newBlocks = [...stream.streamingBlocksArray];
      newBlocks.splice(toolUseIdx + 1, 0, {
        type: 'tool_result',
        id: `tr-${result.tool_use_id}`,
        toolId: result.tool_use_id,
        content: result.content,
        isError: result.is_error,
        isStreaming: false,
      });
      stream.streamingBlocksArray = newBlocks;
    }
  }
}

function markBlocksComplete(stream: ActiveStream): void {
  stream.streamingBlocksArray = stream.streamingBlocksArray.map(b => ({
    ...b,
    isStreaming: false,
  }));
}
```

- [ ] **Step 6: Integrate block updates in onText/onReasoning callbacks**

Modify `consumeSSEStream` callbacks in `runStream` (line 256-287):

```typescript
const result = await consumeSSEStream(reader, {
  onText: (acc) => {
    markActive();
    stream.accumulatedText = acc;
    updateOrAppendTextBlock(stream, 'text', acc);
    emit(stream, 'snapshot-updated');
  },
  onReasoning: (acc) => {
    markActive();
    stream.accumulatedReasoning = acc;
    updateOrAppendTextBlock(stream, 'reasoning', acc);
    emit(stream, 'snapshot-updated');
  },
  onToolUse: (tool) => {
    markActive();
    stream.toolOutputAccumulated = '';
    if (!stream.toolUsesArray.some(t => t.id === tool.id)) {
      stream.toolUsesArray = [...stream.toolUsesArray, tool];
    }
    insertToolUseBlock(stream, tool);
    emit(stream, 'snapshot-updated');
  },
  onToolResult: (res) => {
    markActive();
    stream.toolOutputAccumulated = '';
    const existingIdx = stream.toolResultsArray.findIndex(r => r.tool_use_id === res.tool_use_id);
    if (existingIdx >= 0) {
      const next = [...stream.toolResultsArray];
      next[existingIdx] = res;
      stream.toolResultsArray = next;
    } else {
      stream.toolResultsArray = [...stream.toolResultsArray, res];
    }
    insertToolResultBlock(stream, res);
    emit(stream, 'snapshot-updated');
    window.dispatchEvent(new Event('refresh-file-tree'));
  },
  // ... rest of callbacks unchanged
});
```

- [ ] **Step 7: Mark blocks complete on stream end**

Add `markBlocksComplete` call before resetting arrays (around line 402):

```typescript
// Stream completed successfully
markBlocksComplete(stream);

stream.snapshot = {
  ...buildSnapshot(stream),
  phase: 'completed',
  completedAt: Date.now(),
  tokenUsage: result.tokenUsage,
  finalMessageContent: messageContent || null,
  statusText: undefined,
  pendingPermission: null,
  permissionResolved: null,
};

stream.accumulatedText = '';
stream.accumulatedReasoning = '';
stream.streamingBlocksArray = [];
stream.toolUsesArray = [];
stream.toolResultsArray = [];
stream.toolOutputAccumulated = '';
```

- [ ] **Step 8: Clear streamingBlocksArray in error/stop handlers**

Add clearing in error handlers (lines 436, 464, 496, 516):

```typescript
// In each error/stop handler, add:
stream.streamingBlocksArray = [];
```

- [ ] **Step 9: Run typecheck**

Run: `npm run typecheck`
Expected: No errors

- [ ] **Step 10: Commit**

```bash
git add src/lib/stream-session-manager.ts
git commit -m "feat: add streamingBlocks accumulation in session manager"
```

---

## Task 3: Create ToolCallBlock Component

**Files:**
- Create: `src/components/chat/ToolCallBlock.tsx`

- [ ] **Step 1: Create ToolCallBlock.tsx**

```tsx
'use client';

import { useState, createElement } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import type { Icon } from '@phosphor-icons/react';
import {
  File,
  NotePencil,
  Terminal,
  MagnifyingGlass,
  Wrench,
  SpinnerGap,
  CheckCircle,
  XCircle,
  CaretRight,
} from '@phosphor-icons/react';
import { cn } from '@/lib/utils';
import { CodeBlock } from '@/components/ai-elements/code-block';

type ToolCategory = 'read' | 'write' | 'bash' | 'search' | 'other';
type ToolStatus = 'running' | 'success' | 'error' | 'denied';

interface ToolCallBlockProps {
  toolName: string;
  toolId: string;
  input: unknown;
  status: ToolStatus;
}

function getToolCategory(name: string): ToolCategory {
  const lower = name.toLowerCase();
  if (lower === 'read' || lower === 'readfile' || lower === 'read_file') return 'read';
  if (
    lower === 'write' || lower === 'edit' || lower === 'writefile' ||
    lower === 'write_file' || lower === 'create_file' || lower === 'createfile'
  ) return 'write';
  if (
    lower === 'bash' || lower === 'execute' || lower === 'run' ||
    lower === 'shell' || lower === 'execute_command'
  ) return 'bash';
  if (
    lower === 'search' || lower === 'glob' || lower === 'grep' ||
    lower === 'find_files' || lower === 'search_files'
  ) return 'search';
  return 'other';
}

function getToolIcon(category: ToolCategory): Icon {
  switch (category) {
    case 'read': return File;
    case 'write': return NotePencil;
    case 'bash': return Terminal;
    case 'search': return MagnifyingGlass;
    case 'other': return Wrench;
  }
}

function extractFilename(path: string): string {
  const parts = path.split('/');
  return parts[parts.length - 1] || path;
}

function getToolSummary(name: string, input: unknown, category: ToolCategory): string {
  const inp = input as Record<string, unknown> | undefined;
  if (!inp) return name;

  switch (category) {
    case 'read':
    case 'write': {
      const path = (inp.file_path || inp.path || inp.filePath || '') as string;
      return path ? extractFilename(path) : name;
    }
    case 'bash': {
      const cmd = (inp.command || inp.cmd || '') as string;
      if (cmd) return cmd.length > 60 ? cmd.slice(0, 57) + '...' : cmd;
      return name;
    }
    case 'search': {
      const pattern = (inp.pattern || inp.query || inp.glob || '') as string;
      return pattern ? `"${pattern.length > 50 ? pattern.slice(0, 47) + '...' : pattern}"` : name;
    }
    default:
      return name;
  }
}

function StatusDot({ status }: { status: ToolStatus }) {
  switch (status) {
    case 'running':
      return <SpinnerGap size={14} className="shrink-0 animate-spin text-muted-foreground/50" />;
    case 'success':
      return <CheckCircle size={14} className="shrink-0 text-green-500" />;
    case 'error':
    case 'denied':
      return <XCircle size={14} className="shrink-0 text-red-500" />;
  }
}

export function ToolCallBlock({ toolName, toolId, input, status }: ToolCallBlockProps) {
  const category = getToolCategory(toolName);
  const toolIcon = getToolIcon(category);
  const summary = getToolSummary(toolName, input, category);
  const [expanded, setExpanded] = useState(false);

  const label = category === 'bash' ? '' : toolName;

  return (
    <div className="w-full">
      <button
        type="button"
        onClick={() => setExpanded(!expanded)}
        className="flex w-full items-center gap-2 px-2 py-1 min-h-[28px] text-xs hover:bg-muted/30 rounded-sm transition-colors"
      >
        <CaretRight
          size={12}
          className={cn(
            "shrink-0 text-muted-foreground/60 transition-transform duration-200",
            expanded && "rotate-90"
          )}
        />
        {createElement(toolIcon, { size: 14, className: "shrink-0 text-muted-foreground" })}
        {label && (
          <span className="font-medium text-muted-foreground shrink-0">{label}</span>
        )}
        <span className="font-mono text-muted-foreground/60 truncate flex-1">
          {summary}
        </span>
        <StatusDot status={status} />
      </button>

      <AnimatePresence initial={false}>
        {expanded && (
          <motion.div
            initial={{ height: 0 }}
            animate={{ height: 'auto' }}
            exit={{ height: 0 }}
            transition={{ duration: 0.15, ease: 'easeOut' }}
            style={{ overflow: 'hidden', transformOrigin: 'top' }}
          >
            <motion.div
              initial={{ opacity: 0, y: -4 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -4 }}
              transition={{ duration: 0.12, ease: 'easeOut' }}
            >
              <div className="ml-1.5 mt-0.5 border-l-2 border-border/50 pl-2 py-1">
                <CodeBlock code={JSON.stringify(input, null, 2)} language="json" />
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
```

- [ ] **Step 2: Run lint and typecheck**

Run: `npm run lint && npm run typecheck`
Expected: No errors

- [ ] **Step 3: Commit**

```bash
git add src/components/chat/ToolCallBlock.tsx
git commit -m "feat: add ToolCallBlock component for ordered blocks"
```

---

## Task 4: Create ToolResultBlock Component

**Files:**
- Create: `src/components/chat/ToolResultBlock.tsx`

- [ ] **Step 1: Create ToolResultBlock.tsx**

```tsx
'use client';

import { useState } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import { CaretRight, CheckCircle, XCircle } from '@phosphor-icons/react';
import { cn } from '@/lib/utils';
import { CodeBlock } from '@/components/ai-elements/code-block';

interface ToolResultBlockProps {
  content: string;
  isError?: boolean;
}

function truncateContent(content: string, maxLen: number = 100): string {
  if (content.length <= maxLen) return content;
  return content.slice(0, maxLen) + '...';
}

export function ToolResultBlock({ content, isError }: ToolResultBlockProps) {
  const [expanded, setExpanded] = useState(false);

  const statusIcon = isError
    ? <XCircle size={14} className="shrink-0 text-red-500" />
    : <CheckCircle size={14} className="shrink-0 text-green-500" />;

  const truncated = truncateContent(content);

  return (
    <div className="w-full">
      <button
        type="button"
        onClick={() => setExpanded(!expanded)}
        className={cn(
          "flex w-full items-center gap-2 px-2 py-1 min-h-[28px] text-xs hover:bg-muted/30 rounded-sm transition-colors",
          isError && "bg-destructive/5"
        )}
      >
        <CaretRight
          size={12}
          className={cn(
            "shrink-0 text-muted-foreground/60 transition-transform duration-200",
            expanded && "rotate-90"
          )}
        />
        <span className="font-mono text-muted-foreground/60 truncate flex-1">
          {truncated}
        </span>
        {statusIcon}
      </button>

      <AnimatePresence initial={false}>
        {expanded && (
          <motion.div
            initial={{ height: 0 }}
            animate={{ height: 'auto' }}
            exit={{ height: 0 }}
            transition={{ duration: 0.15, ease: 'easeOut' }}
            style={{ overflow: 'hidden', transformOrigin: 'top' }}
          >
            <motion.div
              initial={{ opacity: 0, y: -4 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -4 }}
              transition={{ duration: 0.12, ease: 'easeOut' }}
            >
              <div className={cn(
                "ml-1.5 mt-0.5 border-l-2 pl-2 py-1",
                isError ? "border-destructive/50" : "border-border/50"
              )}>
                <CodeBlock
                  code={content.length > 5000 ? content.slice(0, 5000) + '\n...(truncated)' : content}
                  language="json"
                />
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
```

- [ ] **Step 2: Run lint and typecheck**

Run: `npm run lint && npm run typecheck`
Expected: No errors

- [ ] **Step 3: Commit**

```bash
git add src/components/chat/ToolResultBlock.tsx
git commit -m "feat: add ToolResultBlock component for ordered blocks"
```

---

## Task 5: Refactor StreamingMessage to Iterate Blocks

**Files:**
- Modify: `src/components/chat/StreamingMessage.tsx`

- [ ] **Step 1: Update StreamingMessageProps interface**

Replace the props interface (line 19-29):

```typescript
interface StreamingMessageProps {
  streamingBlocks: StreamingBlock[];
  isStreaming: boolean;
  sessionId?: string;
  streamingToolOutput?: string;
  statusText?: string;
  onForceStop?: () => void;
}
```

Add import for StreamingBlock (line 17):

```typescript
import type { StreamingBlock } from '@/types';
```

- [ ] **Step 2: Add imports for new components**

Add imports (after line 11):

```typescript
import { ToolCallBlock } from './ToolCallBlock';
import { ToolResultBlock } from './ToolResultBlock';
```

- [ ] **Step 3: Refactor main render function**

Replace the entire `StreamingMessage` function body (line 100-325) with:

```tsx
export function StreamingMessage({
  streamingBlocks,
  isStreaming,
  sessionId,
  streamingToolOutput,
  statusText,
  onForceStop,
}: StreamingMessageProps) {
  const { t } = useTranslation();

  const getToolStatus = (toolId: string): 'running' | 'success' | 'error' | 'denied' => {
    const hasResult = streamingBlocks.some(
      b => b.toolId === toolId && b.type === 'tool_result'
    );
    if (!hasResult) return 'running';
    const resultBlock = streamingBlocks.find(
      b => b.toolId === toolId && b.type === 'tool_result'
    );
    return resultBlock?.isError ? 'error' : 'success';
  };

  const getRunningCommandSummary = (): string | undefined => {
    const runningTools = streamingBlocks.filter(
      b => b.type === 'tool_use' && !streamingBlocks.some(
        r => r.toolId === b.toolId && r.type === 'tool_result'
      )
    );
    if (runningTools.length === 0) {
      if (streamingBlocks.some(b => b.type === 'tool_use')) {
        return 'Generating response...';
      }
      return undefined;
    }
    const last = runningTools[runningTools.length - 1];
    const input = JSON.parse(last.content) as Record<string, unknown>;
    if (last.toolName === 'Bash' && input.command) {
      const cmd = String(input.command);
      return cmd.length > 80 ? cmd.slice(0, 80) + '...' : cmd;
    }
    if (input.file_path) return `${last.toolName}: ${String(input.file_path)}`;
    if (input.path) return `${last.toolName}: ${String(input.path)}`;
    return `Running ${last.toolName}...`;
  };

  return (
    <AIMessage from="assistant">
      <MessageContent>
        {streamingBlocks.map((block) => {
          switch (block.type) {
            case 'reasoning':
              return (
                <Reasoning key={block.id} isStreaming={block.isStreaming}>
                  <ReasoningTrigger />
                  <ReasoningContent>{block.content}</ReasoningContent>
                </Reasoning>
              );
            case 'tool_use':
              return (
                <ToolCallBlock
                  key={block.id}
                  toolName={block.toolName!}
                  toolId={block.toolId!}
                  input={JSON.parse(block.content)}
                  status={getToolStatus(block.toolId!)}
                />
              );
            case 'tool_result':
              return (
                <ToolResultBlock
                  key={block.id}
                  content={block.content}
                  isError={block.isError}
                />
              );
            case 'text':
              return renderTextBlock(block, isStreaming, t);
            default:
              return null;
          }
        })}

        {isStreaming && streamingBlocks.length === 0 && (
          <div className="py-2">
            <ThinkingPhaseLabel />
          </div>
        )}

        {isStreaming && <StreamingStatusBar statusText={
          statusText
          || getRunningCommandSummary()
          || (streamingBlocks.some(b => b.type === 'text') ? t('streaming.generating') : undefined)
        } onForceStop={onForceStop} />}
      </MessageContent>
    </AIMessage>
  );
}

function renderTextBlock(block: StreamingBlock, isStreaming: boolean, t: (key: string) => string) {
  const content = block.content;
  const hasWidgetFence = /```show-widget/.test(content);

  if (hasWidgetFence && isStreaming) {
    const lastFenceStart = content.lastIndexOf('```show-widget');
    const afterLastFence = content.slice(lastFenceStart);
    const lastFenceClosed = /```show-widget\s*\n?[\s\S]*?\n?\s*```/.test(afterLastFence);

    if (lastFenceClosed) {
      const allSegments = parseAllShowWidgets(content);
      return (
        <>
          {allSegments.map((seg, i) =>
            seg.type === 'text'
              ? <MessageResponse key={`t-${i}`}>{seg.content}</MessageResponse>
              : <WidgetRenderer key={`w-${i}`} widgetCode={seg.data.widget_code} isStreaming={false} title={seg.data.title} />
          )}
        </>
      );
    }

    const beforePart = content.slice(0, lastFenceStart).trim();
    const hasCompletedFences = beforePart && /```show-widget/.test(beforePart);
    const completedSegments = hasCompletedFences ? parseAllShowWidgets(beforePart) : [];

    const fenceBody = content.slice(lastFenceStart + '```show-widget'.length).trim();
    let partialCode: string | null = null;
    const keyIdx = fenceBody.indexOf('"widget_code"');
    if (keyIdx !== -1) {
      const colonIdx = fenceBody.indexOf(':', keyIdx + 13);
      if (colonIdx !== -1) {
        const quoteIdx = fenceBody.indexOf('"', colonIdx + 1);
        if (quoteIdx !== -1) {
          let raw = fenceBody.slice(quoteIdx + 1);
          raw = raw.replace(/"\s*\}\s*$/, '');
          if (raw.endsWith('\\')) raw = raw.slice(0, -1);
          try {
            partialCode = raw
              .replace(/\\\\/g, '\x00BACKSLASH\x00')
              .replace(/\\n/g, '\n')
              .replace(/\\t/g, '\t')
              .replace(/\\r/g, '\r')
              .replace(/\\"/g, '"')
              .replace(/\x00BACKSLASH\x00/g, '\\');
          } catch { partialCode = null; }
        }
      }
    }

    let scriptsTruncated = false;
    if (partialCode) {
      const lastScript = partialCode.lastIndexOf('<script');
      if (lastScript !== -1) {
        const afterScript = partialCode.slice(lastScript);
        if (!/<script[\s\S]*?<\/script>/i.test(afterScript)) {
          partialCode = partialCode.slice(0, lastScript).trim() || null;
          scriptsTruncated = true;
        }
      }
    }

    let partialTitle: string | undefined;
    const titleMatch = fenceBody.match(/"title"\s*:\s*"([^"]*?)"/);
    if (titleMatch) partialTitle = titleMatch[1];

    const partialWidgetKey = computePartialWidgetKey(content);

    return (
      <>
        {!hasCompletedFences && beforePart && (
          <MessageResponse key="pre-text">{beforePart}</MessageResponse>
        )}
        {completedSegments.map((seg, i) =>
          seg.type === 'text'
            ? <MessageResponse key={`t-${i}`}>{seg.content}</MessageResponse>
            : <WidgetRenderer key={`w-${i}`} widgetCode={seg.data.widget_code} isStreaming={false} title={seg.data.title} />
        )}
        {partialCode && partialCode.length > 10 ? (
          <WidgetRenderer key={partialWidgetKey} widgetCode={partialCode} isStreaming={true} title={partialTitle} showOverlay={scriptsTruncated} />
        ) : (
          <Shimmer>{t('widget.loading')}</Shimmer>
        )}
      </>
    );
  }

  if (hasWidgetFence && !isStreaming) {
    const widgetSegments = parseAllShowWidgets(content);
    if (widgetSegments.length > 0) {
      return (
        <>
          {widgetSegments.map((seg, i) =>
            seg.type === 'text'
              ? <MessageResponse key={`t-${i}`}>{seg.content}</MessageResponse>
              : <WidgetRenderer key={`w-${i}`} widgetCode={seg.data.widget_code} isStreaming={false} title={seg.data.title} />
          )}
        </>
      );
    }
  }

  if (isStreaming) {
    const stripped = content
      .replace(/```show-widget[\s\S]*$/, '')
      .trim();
    if (stripped) return <MessageResponse key="pre-text">{stripped}</MessageResponse>;
    return null;
  }
  const stripped = content
    .replace(/```show-widget[\s\S]*?(```|$)/g, '')
    .trim();
  return stripped ? <MessageResponse>{stripped}</MessageResponse> : null;
}
```

- [ ] **Step 4: Remove unused imports**

Remove imports for `ToolActionsGroup`, `ToolUseInfo`, `ToolResultInfo` since they're no longer used:

```typescript
// Remove these:
// import { ToolActionsGroup } from '@/components/ai-elements/tool-actions-group';
// import type { ToolUseInfo, ToolResultInfo } from '@/types';
```

- [ ] **Step 5: Run lint and typecheck**

Run: `npm run lint && npm run typecheck`
Expected: No errors

- [ ] **Step 6: Commit**

```bash
git add src/components/chat/StreamingMessage.tsx
git commit -m "refactor: StreamingMessage to iterate ordered blocks"
```

---

## Task 6: Update MessageList Props

**Files:**
- Modify: `src/components/chat/MessageList.tsx:158-191, 269-281`

- [ ] **Step 1: Add streamingBlocks to MessageListProps**

Update interface (line 158-174):

```typescript
import type { Message, StreamingBlock } from '@/types';

interface MessageListProps {
  messages: Message[];
  streamingBlocks: StreamingBlock[];
  isStreaming: boolean;
  streamingToolOutput?: string;
  statusText?: string;
  onForceStop?: () => void;
  hasMore?: boolean;
  loadingMore?: boolean;
  onLoadMore?: () => void;
  rewindPoints?: RewindPoint[];
  sessionId?: string;
}
```

Remove local `ToolUseInfo` and `ToolResultInfo` interfaces (line 141-151) since they're imported from types.

- [ ] **Step 2: Update function signature and StreamingMessage props**

Update function (line 176-191):

```typescript
export function MessageList({
  messages,
  streamingBlocks,
  isStreaming,
  streamingToolOutput,
  statusText,
  onForceStop,
  hasMore,
  loadingMore,
  onLoadMore,
  rewindPoints = [],
  sessionId,
}: MessageListProps) {
```

Update StreamingMessage call (line 269-281):

```tsx
{isStreaming && (
  <StreamingMessage
    streamingBlocks={streamingBlocks}
    isStreaming={isStreaming}
    sessionId={sessionId}
    streamingToolOutput={streamingToolOutput}
    statusText={statusText}
    onForceStop={onForceStop}
  />
)}
```

- [ ] **Step 3: Run typecheck**

Run: `npm run typecheck`
Expected: No errors

- [ ] **Step 4: Commit**

```bash
git add src/components/chat/MessageList.tsx
git commit -m "refactor: MessageList to accept streamingBlocks prop"
```

---

## Task 7: Update ChatView to Pass streamingBlocks

**Files:**
- Modify: `src/components/chat/ChatView.tsx:87-96, 400-415`

- [ ] **Step 1: Derive streamingBlocks from snapshot**

Add after line 96:

```typescript
const streamingBlocks = streamSnapshot?.streamingBlocks ?? [];
```

- [ ] **Step 2: Pass streamingBlocks to MessageList**

Update MessageList call (line 400-415):

```tsx
<MessageList
  messages={messages}
  streamingBlocks={streamingBlocks}
  isStreaming={isStreaming}
  streamingToolOutput={streamingToolOutput}
  statusText={statusText}
  onForceStop={stopStreaming}
  hasMore={hasMore}
  loadingMore={loadingMore}
  onLoadMore={loadEarlierMessages}
  rewindPoints={rewindPoints}
  sessionId={sessionId}
/>
```

- [ ] **Step 3: Run typecheck**

Run: `npm run typecheck`
Expected: No errors

- [ ] **Step 4: Commit**

```bash
git add src/components/chat/ChatView.tsx
git commit -m "refactor: ChatView to pass streamingBlocks to MessageList"
```

---

## Task 8: Run Full Test Suite

- [ ] **Step 1: Run all tests**

Run: `npm run test`
Expected: All tests pass

- [ ] **Step 2: Run lint**

Run: `npm run lint`
Expected: No errors

- [ ] **Step 3: Run smoke tests**

Run: `npm run test:smoke`
Expected: All smoke tests pass (requires dev server)

- [ ] **Step 4: Visual verification**

Start dev server: `npm run dev`
Open browser at `http://localhost:3000/chat`
Test scenarios:
1. Basic chat → verify blocks render in order
2. Thinking + Tool + Text → verify temporal sequence
3. Multiple tools → verify each tool_use followed by tool_result
4. Tool timeout/stop → verify graceful handling

- [ ] **Step 5: Final commit**

```bash
git add -A
git commit -m "feat: ordered message blocks rendering complete"
```

---

## Self-Review Checklist

1. **Spec coverage**: Each section in the design spec has a corresponding task
2. **Placeholder scan**: No TBD/TODO placeholders in code blocks
3. **Type consistency**: StreamingBlock type used consistently across all files
4. **Import consistency**: All imports reference correct paths (@/types, @/components)
5. **Component props**: ToolCallBlock/ToolResultBlock props match StreamingBlock fields