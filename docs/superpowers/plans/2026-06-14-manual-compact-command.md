# Manual Compact Slash Command Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add a `/compact` built-in slash command that triggers SDK context compaction via `agent.compactStream()`, streaming progress to the UI and persisting the result like auto-compact.

**Architecture:** New `POST /api/chat/compact` endpoint creates a temporary Agent (resuming the SDK session), calls `compactStream()`, and streams SSE events. Client-side `triggerCompact()` creates a lightweight `ActiveStream` that reuses existing compact block rendering and triggers message refresh on completion.

**Tech Stack:** Next.js App Router API route, `@zerone-agent/open-agent-sdk` 0.5.7, existing `stream-session-manager` infrastructure, existing `_stream-collector` for persistence.

**Spec:** `docs/superpowers/specs/2026-06-14-manual-compact-command-design.md`

---

## File Structure

| File | Responsibility |
|------|---------------|
| `src/app/api/chat/compact/route.ts` | **New** — POST endpoint: validate session, acquire lock, create Agent, stream compact events, tee for collector |
| `src/lib/compact-trigger.ts` | **New** — Client-side function: create ActiveStream, fetch endpoint, consume SSE, emit events |
| `src/types/index.ts` | Add `action?: 'compact'` to `PopoverItem` |
| `src/i18n/en.ts` | Add 4 compact i18n keys |
| `src/i18n/zh.ts` | Add 4 compact i18n keys |
| `src/lib/message-input-logic.ts` | Add `resolveActionCommand()` pure function |
| `src/hooks/useSkillsPopover.ts` | Inject `/compact` item, intercept selection, add `onCompactTrigger` param |
| `src/components/chat/MessageInput.tsx` | Wire `onCompactTrigger` callback with streaming guard |
| `src/__tests__/unit/message-input-interactions.test.ts` | Add tests for `resolveActionCommand` |

---

## Task 1: Type Extension + i18n Keys

**Files:**
- Modify: `src/types/index.ts:209`
- Modify: `src/i18n/en.ts:708`
- Modify: `src/i18n/zh.ts:704`

- [ ] **Step 1: Add `action` field to PopoverItem**

In `src/types/index.ts`, find the `PopoverItem` interface (around line 209) and add the `action` field:

```typescript
export interface PopoverItem {
  label: string;
  value: string;
  description?: string;
  descriptionKey?: TranslationKey;
  source?: 'global' | 'project' | 'installed' | 'sdk';
  icon?: IconComponent;
  action?: 'compact';
}
```

- [ ] **Step 2: Add i18n keys to en.ts**

In `src/i18n/en.ts`, after the existing `compact.inProgress` key (line 708), add:

```typescript
  'compact.trigger': 'Compress context',
  'compact.triggerDescription': 'Manually summarize and compress conversation history',
  'compact.noHistory': 'Nothing to compact yet',
  'compact.streamingBlocked': 'Cannot compact while response is streaming',
```

- [ ] **Step 3: Add i18n keys to zh.ts**

In `src/i18n/zh.ts`, after the existing `compact.inProgress` key (line 704), add:

```typescript
  'compact.trigger': '压缩上下文',
  'compact.triggerDescription': '手动摘要并压缩对话历史',
  'compact.noHistory': '没有可压缩的内容',
  'compact.streamingBlocked': '对话进行中，无法压缩',
```

- [ ] **Step 4: Run typecheck to verify**

Run: `npm run typecheck`
Expected: PASS (no errors — only additive changes)

- [ ] **Step 5: Commit**

```bash
git add src/types/index.ts src/i18n/en.ts src/i18n/zh.ts
git commit -m "feat: add PopoverItem.action type and compact i18n keys"
```

---

## Task 2: Action Command Logic (TDD)

**Files:**
- Modify: `src/lib/message-input-logic.ts` (add function at end)
- Test: `src/__tests__/unit/message-input-interactions.test.ts`

- [ ] **Step 1: Write the failing test**

In `src/__tests__/unit/message-input-interactions.test.ts`, add `resolveActionCommand` to the import at line 16:

```typescript
import {
  detectPopoverTrigger,
  filterItems,
  resolveItemSelection,
  cycleIndex,
  isSubmitEnabled,
  resolveKeyAction,
  buildBadgeAppend,
  resolveActionCommand,
} from '../../lib/message-input-logic';
```

Then add a new test block at the end of the file (before the final closing of the file):

```typescript

// --- 8. Action command resolution ------------------------------------

describe('resolveActionCommand', () => {
  it('returns "compact" for an item with action="compact"', () => {
    const item: PopoverItem = { label: 'compact', value: '/compact', action: 'compact' };
    assert.equal(resolveActionCommand(item), 'compact');
  });

  it('returns null for a regular skill item', () => {
    const item: PopoverItem = { label: 'my-skill', value: '/my-skill' };
    assert.equal(resolveActionCommand(item), null);
  });

  it('returns null for a file mention item', () => {
    const item: PopoverItem = { label: 'README.md', value: 'README.md' };
    assert.equal(resolveActionCommand(item), null);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx tsx --test src/__tests__/unit/message-input-interactions.test.ts`
Expected: FAIL — `resolveActionCommand is not a function` (not yet exported)

- [ ] **Step 3: Implement `resolveActionCommand`**

In `src/lib/message-input-logic.ts`, add at the end of the file (after `buildBadgeAppend`):

```typescript
/**
 * Detects whether a popover item is an action command (not a skill).
 * Returns the action name if it is, or null for regular skills/files.
 * Used by insertItem in useSkillsPopover to intercept action commands.
 */
export function resolveActionCommand(item: PopoverItem): 'compact' | null {
  if (item.action === 'compact') return 'compact';
  return null;
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npx tsx --test src/__tests__/unit/message-input-interactions.test.ts`
Expected: PASS — all tests pass including the 3 new `resolveActionCommand` tests

- [ ] **Step 5: Commit**

```bash
git add src/lib/message-input-logic.ts src/__tests__/unit/message-input-interactions.test.ts
git commit -m "feat: add resolveActionCommand pure function with tests"
```

---

## Task 3: Backend — Compact API Route

**Files:**
- Create: `src/app/api/chat/compact/route.ts`

- [ ] **Step 1: Create the compact route**

Create `src/app/api/chat/compact/route.ts`:

```typescript
import { NextRequest, NextResponse } from 'next/server';
import crypto from 'crypto';
import { createAgent } from '@zerone-agent/open-agent-sdk';
import type { AgentOptions } from '@zerone-agent/open-agent-sdk';
import { getSession, acquireSessionLock, releaseSessionLock, setSessionRuntimeStatus } from '@/lib/db';
import { resolveForClaudeCode } from '@/lib/provider-resolver';
import { collectStreamResponse } from '../_stream-collector';
import type { SSEEvent } from '@/types';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

function formatSSE(event: SSEEvent): string {
  return `data: ${JSON.stringify(event)}\n\n`;
}

export async function POST(request: NextRequest) {
  let lockId: string | undefined;
  let sessionId: string | undefined;

  try {
    const body = await request.json();
    sessionId = body.sessionId;

    if (!sessionId) {
      return NextResponse.json({ error: 'sessionId is required' }, { status: 400 });
    }

    const session = getSession(sessionId);
    if (!session) {
      return NextResponse.json({ error: 'Session not found' }, { status: 404 });
    }

    if (!session.sdk_session_id) {
      return NextResponse.json({ error: 'NO_SDK_SESSION', compacted: false }, { status: 400 });
    }

    lockId = crypto.randomBytes(8).toString('hex');
    const lockAcquired = acquireSessionLock(sessionId, lockId, `compact-${process.pid}`, 600);
    if (!lockAcquired) {
      return NextResponse.json(
        { error: 'Session is busy processing another request', code: 'SESSION_BUSY' },
        { status: 409 },
      );
    }

    setSessionRuntimeStatus(sessionId, 'compacting');

    const resolved = resolveForClaudeCode(undefined, {
      providerId: session.provider_id || undefined,
      sessionProviderId: session.provider_id || undefined,
      model: session.model || undefined,
      sessionModel: session.model || undefined,
    });

    const cwd = session.sdk_cwd || session.working_directory || undefined;
    const currentModel = session.model || resolved.model;
    const catalogEntry = resolved.availableModels.find((m) => m.modelId === currentModel);

    const agentOptions: AgentOptions & { contextWindow?: number } = {
      cwd,
      apiKey: resolved.provider?.api_key ?? undefined,
      baseURL: resolved.provider?.base_url ?? undefined,
      apiType: resolved.apiType,
      model: currentModel,
      contextWindow: catalogEntry?.contextWindow,
      resume: session.sdk_session_id,
      permissionMode: 'bypassPermissions',
    };

    const agent = createAgent(agentOptions);

    const stream = new ReadableStream<string>({
      async start(controller) {
        try {
          for await (const msg of agent.compactStream()) {
            controller.enqueue(
              formatSSE({
                type: 'compact',
                data: JSON.stringify({
                  phase: msg.phase,
                  text: msg.text,
                  summary: msg.summary,
                }),
              }),
            );
          }
          controller.enqueue(formatSSE({ type: 'done', data: '' }));
        } catch (err) {
          console.error('[compact] Stream error:', err);
          try {
            controller.enqueue(formatSSE({ type: 'error', data: String(err) }));
          } catch {
            // controller already closed
          }
        } finally {
          try { agent.close(); } catch { /* best effort */ }
          try { controller.close(); } catch { /* already closed */ }
        }
      },
    });

    const [streamForClient, streamForCollect] = stream.tee();

    collectStreamResponse(
      streamForCollect,
      sessionId,
      {},
      () => {
        if (lockId) {
          releaseSessionLock(sessionId, lockId);
          setSessionRuntimeStatus(sessionId, 'idle');
        }
      },
    );

    return new Response(streamForClient, {
      headers: {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        'Connection': 'keep-alive',
      },
    });
  } catch (error) {
    console.error('[compact] Failed:', error);
    if (lockId && sessionId) {
      releaseSessionLock(sessionId, lockId);
      setSessionRuntimeStatus(sessionId, 'idle');
    }
    return NextResponse.json(
      { error: String(error) },
      { status: 500 },
    );
  }
}
```

- [ ] **Step 2: Run typecheck to verify**

Run: `npm run typecheck`
Expected: PASS — no type errors in the new route

- [ ] **Step 3: Run lint to verify**

Run: `npm run lint`
Expected: PASS — no lint errors

- [ ] **Step 4: Commit**

```bash
git add src/app/api/chat/compact/route.ts
git commit -m "feat: add POST /api/chat/compact endpoint for manual context compaction"
```

---

## Task 4: Client — Compact Trigger Function

**Files:**
- Create: `src/lib/compact-trigger.ts`

- [ ] **Step 1: Create the trigger function**

Create `src/lib/compact-trigger.ts`:

```typescript
import { consumeSSEStream } from '@/hooks/useSSEStream';
import type { SSECallbacks } from '@/hooks/useSSEStream';
import type { ActiveStream } from './stream-session-manager/stream-blocks';
import {
  getStreamsMap,
  buildSnapshot,
  emit,
  scheduleGC,
  markBlocksComplete,
  updateOrCreateCompactBlock,
} from './stream-session-manager/stream-blocks';

export async function triggerCompact(sessionId: string): Promise<void> {
  const map = getStreamsMap();
  const existing = map.get(sessionId);
  if (existing && existing.snapshot.phase === 'active') {
    existing.abortController.abort();
  }

  const abortController = new AbortController();

  const stream: ActiveStream = {
    sessionId,
    abortController,
    snapshot: {
      sessionId,
      phase: 'active',
      streamingContent: '',
      streamingReasoning: '',
      streamingBlocks: [],
      toolUses: [],
      toolResults: [],
      streamingToolOutput: '',
      statusText: 'Compressing context...',
      pendingPermission: null,
      permissionResolved: null,
      startedAt: Date.now(),
      completedAt: null,
      error: null,
      errorCode: null,
      errorParams: null,
      finalMessageContent: null,
      pendingQuestions: [],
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
    sendMessageFn: null,
  };

  map.set(sessionId, stream);
  emit(stream, 'phase-changed');

  const callbacks: SSECallbacks = {
    onText: () => {},
    onReasoning: () => {},
    onToolUse: () => {},
    onToolResult: () => {},
    onToolOutput: () => {},
    onToolProgress: () => {},
    onCompact: (data) => {
      stream.lastEventTime = Date.now();
      updateOrCreateCompactBlock(stream, data.phase, data.text, data.summary);
      const lastBlock = stream.streamingBlocksArray[stream.streamingBlocksArray.length - 1];
      if (lastBlock?.type === 'compact') {
        stream.snapshot = {
          ...stream.snapshot,
          statusText: lastBlock.isStreaming
            ? 'Compressing context...'
            : (lastBlock.compactSummary ? 'Context compressed' : undefined),
        };
      }
      emit(stream, 'snapshot-updated');
    },
    onStatus: () => {},
    onPermissionRequest: () => {},
    onToolTimeout: () => {},
    onModeChanged: () => {},
    onTaskUpdate: () => {},
    onKeepAlive: () => {},
    onError: (accumulated) => {
      stream.snapshot = {
        ...stream.snapshot,
        error: accumulated,
      };
    },
  };

  try {
    const response = await fetch('/api/chat/compact', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId }),
      signal: abortController.signal,
    });

    if (!response.ok) {
      const err = await response.json().catch(() => ({ error: response.statusText }));
      if (err.error === 'NO_SDK_SESSION') {
        stream.snapshot = {
          ...buildSnapshot(stream),
          phase: 'error',
          completedAt: Date.now(),
          error: 'Nothing to compact yet',
          errorCode: 'compact.noHistory',
          errorParams: null,
          finalMessageContent: null,
          pendingQuestions: [],
          statusText: undefined,
          pendingPermission: null,
          permissionResolved: null,
        };
        emit(stream, 'completed');
        scheduleGC(stream);
        return;
      }
      throw new Error(err.error || `Compact failed (${response.status})`);
    }

    const reader = response.body?.getReader();
    if (!reader) throw new Error('No response stream');

    await consumeSSEStream(reader, callbacks);

    markBlocksComplete(stream);
    stream.snapshot = {
      ...buildSnapshot(stream),
      phase: 'completed',
      completedAt: Date.now(),
      errorCode: null,
      errorParams: null,
      finalMessageContent: null,
      pendingQuestions: [],
      statusText: undefined,
      pendingPermission: null,
      permissionResolved: null,
    };
    emit(stream, 'completed');
    scheduleGC(stream);
  } catch (error) {
    const isAbort = error instanceof DOMException && error.name === 'AbortError';
    if (!isAbort) {
      console.error('[compact-trigger] Error:', error);
    }
    stream.snapshot = {
      ...buildSnapshot(stream),
      phase: 'error',
      completedAt: Date.now(),
      error: error instanceof Error ? error.message : String(error),
      errorCode: null,
      errorParams: null,
      finalMessageContent: null,
      pendingQuestions: [],
      statusText: undefined,
      pendingPermission: null,
      permissionResolved: null,
    };
    emit(stream, 'completed');
    scheduleGC(stream);
  }
}
```

- [ ] **Step 2: Run typecheck to verify**

Run: `npm run typecheck`
Expected: PASS — no type errors

- [ ] **Step 3: Run lint to verify**

Run: `npm run lint`
Expected: PASS — no lint errors

- [ ] **Step 4: Commit**

```bash
git add src/lib/compact-trigger.ts
git commit -m "feat: add triggerCompact client function with SSE stream integration"
```

---

## Task 5: Menu Integration — useSkillsPopover

**Files:**
- Modify: `src/hooks/useSkillsPopover.ts`

- [ ] **Step 1: Add `onCompactTrigger` to the hook options**

In `src/hooks/useSkillsPopover.ts`, add `onCompactTrigger` to the options interface (around line 13) and destructure it:

Find the options type starting at line 13:
```typescript
export function useSkillsPopover(opts: {
  sessionId?: string;
  workingDirectory?: string;
  sdkInitMeta?: { tools?: unknown; skills?: unknown } | null;
  agentId?: string;
  textareaRef: React.RefObject<HTMLTextAreaElement | null>;
  inputValue: string;
  setInputValue: (value: string) => void;
  popoverMode: PopoverMode;
  popoverFilter: string;
  triggerPos: number | null;
  setPopoverMode: (mode: PopoverMode) => void;
  setPopoverFilter: (filter: string) => void;
  setPopoverItems: (items: PopoverItem[]) => void;
  setSelectedIndex: React.Dispatch<React.SetStateAction<number>>;
  setTriggerPos: (pos: number | null) => void;
  closePopover: () => void;
  setCliBadge: (badge: { id: string; name: string; type: 'skill' } | null) => void;
}): UseSkillsPopoverReturn {
```

Replace with:
```typescript
export function useSkillsPopover(opts: {
  sessionId?: string;
  workingDirectory?: string;
  sdkInitMeta?: { tools?: unknown; skills?: unknown } | null;
  agentId?: string;
  textareaRef: React.RefObject<HTMLTextAreaElement | null>;
  inputValue: string;
  setInputValue: (value: string) => void;
  popoverMode: PopoverMode;
  popoverFilter: string;
  triggerPos: number | null;
  setPopoverMode: (mode: PopoverMode) => void;
  setPopoverFilter: (filter: string) => void;
  setPopoverItems: (items: PopoverItem[]) => void;
  setSelectedIndex: React.Dispatch<React.SetStateAction<number>>;
  setTriggerPos: (pos: number | null) => void;
  closePopover: () => void;
  setCliBadge: (badge: { id: string; name: string; type: 'skill' } | null) => void;
  onCompactTrigger: () => void;
}): UseSkillsPopoverReturn {
```

Add `onCompactTrigger` to the destructuring (after `setCliBadge,` around line 49):
```typescript
    closePopover,
    setCliBadge,
    onCompactTrigger,
  } = opts;
```

- [ ] **Step 2: Add `resolveActionCommand` import**

Update the import from `message-input-logic` (line 5):

```typescript
import { detectPopoverTrigger, resolveItemSelection, resolveActionCommand } from '@/lib/message-input-logic';
```

- [ ] **Step 3: Inject `/compact` into the skills list**

In the `fetchSkills` callback (around line 75), add the compact item at the head of `apiSkills` before the return at line 127. Find the line `return apiSkills;` and add before it:

```typescript
    const compactItem: PopoverItem = {
      label: 'compact',
      value: '/compact',
      description: 'Manually summarize and compress conversation history',
      source: 'installed',
      action: 'compact',
    };
    apiSkills = [compactItem, ...apiSkills];

    return apiSkills;
```

Update the dependency array of `fetchSkills` (around line 128) — no change needed since `compactItem` is not a dependency.

- [ ] **Step 4: Add action command interception in `insertItem`**

In the `insertItem` callback (around line 130), add the action check at the very beginning, before the existing `triggerPos` check:

Find:
```typescript
  const insertItem = useCallback((item: PopoverItem) => {
    if (triggerPos === null) return;
```

Replace with:
```typescript
  const insertItem = useCallback((item: PopoverItem) => {
    const actionCommand = resolveActionCommand(item);
    if (actionCommand === 'compact') {
      closePopover();
      setInputValue('');
      onCompactTrigger();
      setTimeout(() => textareaRef.current?.focus(), 0);
      return;
    }

    if (triggerPos === null) return;
```

Update the dependency array of `insertItem` (around line 151) to include `onCompactTrigger`:

Find:
```typescript
  }, [triggerPos, popoverMode, closePopover, inputValue, popoverFilter, textareaRef, setInputValue, setCliBadge]);
```

Replace with:
```typescript
  }, [triggerPos, popoverMode, closePopover, inputValue, popoverFilter, textareaRef, setInputValue, setCliBadge, onCompactTrigger]);
```

- [ ] **Step 5: Run typecheck to verify**

Run: `npm run typecheck`
Expected: FAIL — `MessageInput.tsx` does not yet pass `onCompactTrigger` (expected, will fix in Task 6)

- [ ] **Step 6: Commit (typecheck will pass after Task 6, commit both together)**

Skip commit for now — will commit after Task 6.

---

## Task 6: MessageInput Wiring

**Files:**
- Modify: `src/components/chat/MessageInput.tsx`

- [ ] **Step 1: Add imports**

In `src/components/chat/MessageInput.tsx`, add the `triggerCompact` import and `useTranslation` (if not already imported). Find the existing imports section and add:

```typescript
import { triggerCompact } from '@/lib/compact-trigger';
```

Also ensure `useStreamSession` or `isStreamActive` is available — check if the component already has access to streaming state. If `isStreaming` prop or state already exists in the component, use it. If not, import from stream-session-manager:

```typescript
import { isStreamActive } from '@/lib/stream-session-manager';
```

- [ ] **Step 2: Add `onCompactTrigger` handler**

Find where `useSkillsPopover` is called in `MessageInput.tsx` (around line 181):

```typescript
  const skillsPopover = useSkillsPopover({...});
```

Add the `onCompactTrigger` callback to the props passed to `useSkillsPopover`. Inside the component, before the `useSkillsPopover` call, add:

```typescript
  const handleCompactTrigger = useCallback(() => {
    if (isStreamActive(sessionId)) {
      return;
    }
    if (!sessionId) return;
    triggerCompact(sessionId);
  }, [sessionId]);
```

Then pass it to `useSkillsPopover`:

```typescript
  const skillsPopover = useSkillsPopover({
    ...existingProps,
    onCompactTrigger: handleCompactTrigger,
  });
```

Note: If `sessionId` is not directly available as a variable in the component, check the existing props — it may be `session?.id` or similar. Use the same variable name the component already uses for the session ID.

- [ ] **Step 3: Run typecheck to verify**

Run: `npm run typecheck`
Expected: PASS — all type errors resolved

- [ ] **Step 4: Run lint to verify**

Run: `npm run lint`
Expected: PASS — no lint errors

- [ ] **Step 5: Run unit tests**

Run: `npm run test:unit`
Expected: PASS — all existing tests still pass

- [ ] **Step 6: Commit Tasks 5 + 6 together**

```bash
git add src/hooks/useSkillsPopover.ts src/components/chat/MessageInput.tsx
git commit -m "feat: integrate /compact into skills menu with streaming guard"
```

---

## Task 7: Final Verification

- [ ] **Step 1: Run full test suite**

Run: `npm run test`
Expected: PASS — typecheck + all unit tests pass

- [ ] **Step 2: Run lint:colors (manual check per AGENTS.md)**

Run: `npm run lint:colors`
Expected: PASS — no raw color violations in business components

- [ ] **Step 3: Run typecheck one final time**

Run: `npm run typecheck`
Expected: PASS

- [ ] **Step 4: Smoke test (manual, requires dev server)**

Run: `npm run dev`

Test the following:
1. Type `/` in the chat input → `/compact` appears at the top of the skills menu
2. Select `/compact` → compact block appears with "Compressing context..." status
3. After completion → compact summary block renders, message list refreshes
4. Try `/compact` while streaming → no action (blocked)

---

## Self-Review Notes

- **Spec coverage:** All components from the spec are covered: API route (Task 3), trigger function (Task 4), menu integration (Task 5), MessageInput wiring (Task 6), types/i18n (Task 1), action command logic (Task 2).
- **Edge cases:** `NO_SDK_SESSION` handled in both route and trigger function. Streaming guard via `isStreamActive`. Session lock as secondary protection.
- **Persistence:** Reuses `collectStreamResponse` via tee'd stream — compact blocks persisted as assistant message content JSON, same as auto-compact.
- **No circular deps:** `compact-trigger.ts` imports from `stream-session-manager/stream-blocks` (lower-level primitives), not from `stream-session-manager` (higher-level `startStream`). This avoids any circular dependency.
