# /undo Slash Command Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add a `/undo` built-in slash command to the chat input that reverts the conversation to the previous turn by reusing the existing `/api/chat/rollback` endpoint.

**Architecture:** Extend the existing action-command pattern used by `/compact`. A new `triggerUndo()` helper computes the last user message rowid, calls `/api/chat/rollback`, and reuses `ChatView.handleRollback` to refresh the message list and restore the prompt.

**Tech Stack:** React, TypeScript, Next.js App Router (API already exists), existing rollback/revert infrastructure.

**Spec:** `docs/superpowers/specs/2026-06-26-undo-slash-command-design.md`

---

## File Structure

| File | Responsibility |
|------|---------------|
| `src/types/index.ts` | Extend `PopoverItem.action` to `'compact' \| 'undo'` |
| `src/lib/message-input-logic.ts` | Update `resolveActionCommand()` to recognize `'undo'` |
| `src/lib/undo-trigger.ts` | **New** — client-side undo trigger function |
| `src/i18n/en.ts` | Add 3 undo i18n keys |
| `src/i18n/zh.ts` | Add 3 undo i18n keys |
| `src/hooks/useSkillsPopover.ts` | Inject `/undo` item, intercept selection, add `onUndoTrigger` param |
| `src/hooks/useMessageInput.ts` | Add `handleUndoTrigger`, pass `messages` and callback to popover hook |
| `src/components/chat/MessageInput.tsx` | Accept `messages` prop and forward to `useMessageInput` |
| `src/components/chat/ChatView.tsx` | Pass `messages` to `MessageInput` |
| `src/__tests__/unit/message-input-interactions.test.ts` | Extend `resolveActionCommand` tests |
| `src/__tests__/unit/undo-trigger.test.ts` | **New** — tests for `triggerUndo` |

---

## Task 1: Type Extension + i18n Keys

**Files:**
- Modify: `src/types/index.ts:209`
- Modify: `src/i18n/en.ts:746`
- Modify: `src/i18n/zh.ts:742`

- [ ] **Step 1: Extend `PopoverItem.action`**

In `src/types/index.ts`, find the `PopoverItem` interface and change the `action` field:

```typescript
export interface PopoverItem {
  label: string;
  value: string;
  description?: string;
  descriptionKey?: TranslationKey;
  source?: 'global' | 'project' | 'installed' | 'sdk';
  icon?: IconComponent;
  action?: 'compact' | 'undo';
}
```

- [ ] **Step 2: Add i18n keys to en.ts**

In `src/i18n/en.ts`, after the rollback keys (around line 746), add:

```typescript
  'undo.trigger': 'Undo last turn',
  'undo.triggerDescription': 'Revert to the previous conversation turn',
  'undo.noHistory': 'Nothing to undo',
```

- [ ] **Step 3: Add i18n keys to zh.ts**

In `src/i18n/zh.ts`, after the rollback keys (around line 742), add:

```typescript
  'undo.trigger': '撤销上一次对话',
  'undo.triggerDescription': '回退到上一次对话',
  'undo.noHistory': '没有可撤销的内容',
```

- [ ] **Step 4: Run typecheck to verify**

Run: `npm run typecheck`
Expected: PASS (only additive changes)

- [ ] **Step 5: Commit**

```bash
git add src/types/index.ts src/i18n/en.ts src/i18n/zh.ts
git commit -m "feat: add undo PopoverItem action and i18n keys"
```

---

## Task 2: Action Command Logic (TDD)

**Files:**
- Modify: `src/lib/message-input-logic.ts:168`
- Test: `src/__tests__/unit/message-input-interactions.test.ts:337`

- [ ] **Step 1: Write the failing test**

In `src/__tests__/unit/message-input-interactions.test.ts`, find the `resolveActionCommand` describe block (line 337) and add two new tests after the existing ones:

```typescript
  it('returns "undo" for an item with action="undo"', () => {
    const item: PopoverItem = { label: 'undo', value: '/undo', action: 'undo' };
    assert.equal(resolveActionCommand(item), 'undo');
  });

  it('returns null for an item with an unknown action', () => {
    const item: PopoverItem = { label: 'unknown', value: '/unknown', action: 'unknown' as 'compact' };
    assert.equal(resolveActionCommand(item), null);
  });
```

- [ ] **Step 2: Run the failing tests**

Run:
```bash
ELECTRON_RUN_AS_NODE=1 ./node_modules/.bin/electron ./node_modules/tsx/dist/cli.mjs --test src/__tests__/unit/message-input-interactions.test.ts
```

Expected: FAIL — `resolveActionCommand` does not return `'undo'`.

- [ ] **Step 3: Update `resolveActionCommand` implementation**

In `src/lib/message-input-logic.ts`, replace the existing function with:

```typescript
/**
 * Detects whether a popover item is an action command (not a skill).
 * Returns the action name if it is, or null for regular skills/files.
 * Used by insertItem in useSkillsPopover to intercept action commands.
 */
export function resolveActionCommand(item: PopoverItem): 'compact' | 'undo' | null {
  if (item.action === 'compact') return 'compact';
  if (item.action === 'undo') return 'undo';
  return null;
}
```

- [ ] **Step 4: Run the passing tests**

Run:
```bash
ELECTRON_RUN_AS_NODE=1 ./node_modules/.bin/electron ./node_modules/tsx/dist/cli.mjs --test src/__tests__/unit/message-input-interactions.test.ts
```

Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add src/lib/message-input-logic.ts src/__tests__/unit/message-input-interactions.test.ts
git commit -m "feat: resolveActionCommand supports undo action command"
```

---

## Task 3: Undo Trigger Helper (TDD)

**Files:**
- Create: `src/lib/undo-trigger.ts`
- Test: `src/__tests__/unit/undo-trigger.test.ts`

- [ ] **Step 1: Write the failing test**

Create `src/__tests__/unit/undo-trigger.test.ts`:

```typescript
/**
 * Tests for src/lib/undo-trigger.ts
 *
 * Run with:
 *   ELECTRON_RUN_AS_NODE=1 ./node_modules/.bin/electron ./node_modules/tsx/dist/cli.mjs --test src/__tests__/unit/undo-trigger.test.ts
 */

import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';

const originalFetch = globalThis.fetch;

describe('triggerUndo', () => {
  let fetchCalls: Array<{ url: string; init: RequestInit }> = [];
  let onRollbackCalls: Array<{ rowid: number; promptToRestore: string | null | undefined }> = [];

  before(() => {
    globalThis.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.toString();
      fetchCalls.push({ url, init: init ?? {} });
      return {
        ok: true,
        status: 200,
        json: async () => ({ success: true, deletedCount: 2, promptToRestore: 'hello' }),
      } as Response;
    };
  });

  after(() => {
    globalThis.fetch = originalFetch;
  });

  it('does nothing when there is no last user rowid', async () => {
    const { triggerUndo } = await import('../../lib/undo-trigger');
    await triggerUndo('sess-1', () => null, () => {});
    assert.equal(fetchCalls.length, 0);
  });

  it('calls rollback with the last user rowid and invokes onRollback', async () => {
    const { triggerUndo } = await import('../../lib/undo-trigger');
    await triggerUndo(
      'sess-1',
      () => 42,
      (rowid, promptToRestore) => {
        onRollbackCalls.push({ rowid, promptToRestore });
      },
    );

    assert.equal(fetchCalls.length, 1);
    assert.ok(fetchCalls[0].url.includes('/api/chat/rollback'));
    const body = JSON.parse(fetchCalls[0].init.body as string);
    assert.equal(body.sessionId, 'sess-1');
    assert.equal(body.rowid, 42);

    assert.equal(onRollbackCalls.length, 1);
    assert.equal(onRollbackCalls[0].rowid, 42);
    assert.equal(onRollbackCalls[0].promptToRestore, 'hello');
  });

  it('does not invoke onRollback when rollback fails', async () => {
    globalThis.fetch = async () =>
      ({
        ok: true,
        status: 200,
        json: async () => ({ success: false, error: 'busy' }),
      }) as Response;

    const { triggerUndo } = await import('../../lib/undo-trigger');
    let called = false;
    await triggerUndo('sess-1', () => 7, () => {
      called = true;
    });

    assert.equal(called, false);
  });
});
```

- [ ] **Step 2: Run the failing test**

Run:
```bash
ELECTRON_RUN_AS_NODE=1 ./node_modules/.bin/electron ./node_modules/tsx/dist/cli.mjs --test src/__tests__/unit/undo-trigger.test.ts
```

Expected: FAIL — `undo-trigger` module not found.

- [ ] **Step 3: Implement `triggerUndo`**

Create `src/lib/undo-trigger.ts`:

```typescript
/**
 * Client-side trigger for the /undo slash command.
 * Reuses the existing /api/chat/rollback endpoint.
 */

export async function triggerUndo(
  sessionId: string,
  getLastUserRowid: () => number | null,
  onRollback: (keepUpToRowid: number, promptToRestore?: string | null) => void,
): Promise<void> {
  const rowid = getLastUserRowid();
  if (!rowid) return;

  const res = await fetch('/api/chat/rollback', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ sessionId, rowid }),
  });

  const data = (await res.json()) as {
    success?: boolean;
    promptToRestore?: string | null;
    error?: string;
  };

  if (data.success) {
    onRollback(rowid, data.promptToRestore);
  }
}
```

- [ ] **Step 4: Run the passing test**

Run:
```bash
ELECTRON_RUN_AS_NODE=1 ./node_modules/.bin/electron ./node_modules/tsx/dist/cli.mjs --test src/__tests__/unit/undo-trigger.test.ts
```

Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add src/lib/undo-trigger.ts src/__tests__/unit/undo-trigger.test.ts
git commit -m "feat: add undo-trigger helper with tests"
```

---

## Task 4: Popover Hook Integration

**Files:**
- Modify: `src/hooks/useSkillsPopover.ts:129`
- Modify: `src/hooks/useSkillsPopover.ts:32`
- Modify: `src/hooks/useSkillsPopover.ts:141`

- [ ] **Step 1: Add `onUndoTrigger` parameter**

In `src/hooks/useSkillsPopover.ts`, update the options interface (around line 32):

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
  onUndoTrigger: () => void;
}): UseSkillsPopoverReturn {
```

And destructure it (around line 52):

```typescript
    onCompactTrigger,
    onUndoTrigger,
  } = opts;
```

- [ ] **Step 2: Inject `/undo` item in `fetchSkills()`**

Replace the existing `/compact` injection block (around line 129) with:

```typescript
    const compactItem: PopoverItem = {
      label: 'compact',
      value: '/compact',
      descriptionKey: 'compact.triggerDescription',
      source: 'installed',
      action: 'compact',
    };

    const undoItem: PopoverItem = {
      label: 'undo',
      value: '/undo',
      descriptionKey: 'undo.triggerDescription',
      source: 'installed',
      action: 'undo',
    };

    apiSkills = [compactItem, undoItem, ...apiSkills];
```

- [ ] **Step 3: Handle `/undo` selection in `insertItem()`**

In `src/hooks/useSkillsPopover.ts`, replace the beginning of `insertItem` (around line 141) with:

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

    if (actionCommand === 'undo') {
      closePopover();
      setInputValue('');
      onUndoTrigger();
      setTimeout(() => textareaRef.current?.focus(), 0);
      return;
    }

    if (triggerPos === null) return;
    // ... rest of insertItem unchanged
```

- [ ] **Step 4: Run typecheck**

Run: `npm run typecheck`
Expected: PASS (the new prop is not yet wired, so callers will fail in next task)

- [ ] **Step 5: Commit**

```bash
git add src/hooks/useSkillsPopover.ts
git commit -m "feat: wire /undo action command into skills popover"
```

---

## Task 5: Input Hook Integration

**Files:**
- Modify: `src/hooks/useMessageInput.ts:192`
- Modify: `src/hooks/useMessageInput.ts:171`

- [ ] **Step 1: Pass `messages` to `useSkillsPopover`**

`messages` is already in `UseMessageInputProps` and destructured at line 95. We only need to use it.

Add `handleUndoTrigger` callback before the `skillsPopover` call (around line 192):

```typescript
  const handleUndoTrigger = useCallback(() => {
    if (!sessionId) return;
    const lastUser = messages
      ?.slice()
      .reverse()
      .find((m) => m.role === 'user' && m._rowid);
    void triggerUndo(sessionId, () => (lastUser?._rowid ?? null), handleRollback);
  }, [sessionId, messages, handleRollback]);
```

Note: `handleRollback` must be defined before this callback. The existing `handleRollback` in `ChatView.tsx` is the function we want to pass down. In this hook, we receive it as a new prop.

- [ ] **Step 2: Add `onRollback` prop to `UseMessageInputProps`**

At the top of `src/hooks/useMessageInput.ts`, add to the props interface:

```typescript
export interface UseMessageInputProps {
  onSend: (content: string, files?: FileAttachment[], userPromptAppend?: string, displayOverride?: string, skillName?: string) => void;
  onStop?: () => void;
  disabled?: boolean;
  isStreaming?: boolean;
  sessionId?: string;
  modelName?: string;
  onModelChange?: (model: string) => void;
  providerId?: string;
  onProviderModelChange?: (providerId: string, model: string) => void;
  workingDirectory?: string;
  sdkInitMeta?: { tools?: unknown; slash_commands?: unknown; skills?: unknown } | null;
  prefill?: string;
  initialDraft?: string;
  onDraftClear?: () => void;
  onDraftSave?: (text: string) => void;
  effort?: string;
  onEffortChange?: (effort: string | undefined) => void;
  agentId?: string;
  onAgentChange?: (agentId: string | null) => void;
  extraDirectories?: string[];
  onExtraDirectoriesChange?: (dirs: string[]) => void;
  messages?: Message[];
  streamSnapshot?: SessionStreamSnapshot | null;
  onLocalUserMessage?: (message: Message) => void;
  onRollback?: (keepUpToRowid: number, promptToRestore?: string | null) => void;
}
```

Destructure it at line 98:

```typescript
    onLocalUserMessage,
    onRollback,
  } = props;
```

- [ ] **Step 3: Import `triggerUndo`**

At the top of `src/hooks/useMessageInput.ts`, add:

```typescript
import { triggerUndo } from '@/lib/undo-trigger';
```

- [ ] **Step 4: Pass `onUndoTrigger` to `useSkillsPopover`**

In the `skillsPopover` call (around line 210), add:

```typescript
    setCliBadge,
    onCompactTrigger: handleCompactTrigger,
    onUndoTrigger: handleUndoTrigger,
  });
```

- [ ] **Step 5: Run typecheck**

Run: `npm run typecheck`
Expected: PASS

- [ ] **Step 6: Commit**

```bash
git add src/hooks/useMessageInput.ts
git commit -m "feat: add undo trigger to message input hook"
```

---

## Task 6: Component Wiring

**Files:**
- Modify: `src/components/chat/MessageInput.tsx`
- Modify: `src/components/chat/ChatView.tsx`

- [ ] **Step 1: Update `MessageInput` props**

In `src/components/chat/MessageInput.tsx`, add `messages` to the props interface and forward it to `useMessageInput`.

Example prop addition:

```typescript
interface MessageInputProps {
  // ...existing props
  messages?: Message[];
}
```

Pass it in the `useMessageInput` call:

```typescript
const input = useMessageInput({
  // ...existing props
  messages,
});
```

- [ ] **Step 2: Pass `onRollback` from `ChatView` to `MessageInput`**

In `src/components/chat/ChatView.tsx`, the `handleRollback` callback is already defined (line 260). Pass it to `MessageInput`:

```typescript
      <MessageInput
        key={sessionId}
        onSend={sendMessage}
        onStop={stopStreaming}
        disabled={false}
        isStreaming={isStreaming}
        sessionId={sessionId}
        modelName={currentModel}
        onModelChange={setCurrentModel}
        providerId={currentProviderId}
        onProviderModelChange={handleProviderModelChange}
        workingDirectory={workingDirectory}
        effort={selectedEffort}
        onEffortChange={setSelectedEffort}
        sdkInitMeta={initMetaRef.current}
        prefill={prefill}
        initialDraft={draft}
        onDraftClear={clearDraft}
        onDraftSave={updateDraft}
        onOpenFolder={showFolderPicker ? handleSelectFolder : undefined}
        folderLocked={showFolderPicker ? localIsUserBound : undefined}
        attachFileDisabled={false}
        permissionProfile={permissionProfile}
        onPermissionChange={setPermissionProfile}
        messages={messages}
        onRollback={handleRollback}
      />
```

- [ ] **Step 3: Handle `app/chat/page.tsx` MessageInput usage**

In `src/app/chat/page.tsx`, `MessageInput` is used for the first-message state before a session exists. There is no `sessionId` and no rollback target. Pass no-op props:

```typescript
      <MessageInput
        onSend={sendFirstMessage}
        onStop={stopStreaming}
        disabled={!modelReady}
        isStreaming={isStreaming}
        modelName={currentModel}
        onModelChange={setCurrentModel}
        providerId={currentProviderId}
        onProviderModelChange={(pid, model) => {
          setCurrentProviderId(pid);
          setCurrentModel(model);
          localStorage.setItem('yione:last-provider-id', pid);
          localStorage.setItem('yione:last-model', model);
        }}
        agentId={selectedAgentId || 'general'}
        onAgentChange={setSelectedAgentId}
        workingDirectory={workingDir}
        onOpenFolder={handleSelectFolder}
        highlightFolder={folderHighlight}
        effort={selectedEffort}
        onEffortChange={setSelectedEffort}
        permissionProfile={permissionProfile}
        onPermissionChange={setPermissionProfile}
        prefill={prefillContent}
        messages={messages}
        onRollback={() => {}}
      />
```

- [ ] **Step 4: Run typecheck**

Run: `npm run typecheck`
Expected: PASS

- [ ] **Step 5: Run unit tests**

Run:
```bash
npm run test:unit
```

Expected: PASS

- [ ] **Step 6: Commit**

```bash
git add src/components/chat/MessageInput.tsx src/components/chat/ChatView.tsx src/app/chat/page.tsx
git commit -m "feat: wire /undo through MessageInput and ChatView"
```

---

## Task 7: Final Verification

- [ ] **Step 1: Run lint**

Run: `npm run lint`
Expected: PASS

- [ ] **Step 2: Run typecheck**

Run: `npm run typecheck`
Expected: PASS

- [ ] **Step 3: Run full test suite**

Run: `npm run test`
Expected: PASS

- [ ] **Step 4: Commit any fixes**

If any lint/type issues were found and fixed, commit them.

---

## Spec Coverage Check

| Spec Requirement | Plan Task |
|------------------|-----------|
| Extend `PopoverItem.action` | Task 1 |
| Update `resolveActionCommand` | Task 2 |
| Create `triggerUndo` helper | Task 3 |
| Inject `/undo` in popover | Task 4 |
| Intercept `/undo` selection | Task 4 |
| Compute last user rowid | Task 5 |
| Call `/api/chat/rollback` | Task 3 |
| Refresh messages + restore prompt | Task 5 (via `onRollback`/`handleRollback`) |
| Add i18n keys | Task 1 |
| Add tests | Tasks 2, 3 |

## Placeholder Scan

- No TBD/TODO placeholders.
- All code blocks contain concrete implementation.
- All test commands include expected outputs.
- All file paths are exact.

## Execution Handoff

Plan complete and saved to `docs/superpowers/plans/2026-06-26-undo-slash-command.md`.

Two execution options:

1. **Subagent-Driven (recommended)** — Dispatch a fresh subagent per task, review between tasks, fast iteration.
2. **Inline Execution** — Execute tasks in this session using executing-plans, batch execution with checkpoints.

Which approach would you like?
