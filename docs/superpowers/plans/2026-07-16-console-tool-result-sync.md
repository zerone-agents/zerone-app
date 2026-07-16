# Console Tool Result Sync Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Adapt local tool-result blocks to control-panel persisted content parts only when pushing chat history to the cloud.

**Architecture:** A pure sync-content transformer parses a persisted local message string and returns an upload-only string. It converts `tool_use_id` to `toolUseId` for `tool_result` blocks without mutating source data, while preserving all other blocks and plain text. `sync-engine.ts` invokes it only when creating `SyncMessagePayload`.

**Tech Stack:** TypeScript, Node.js built-in test runner, existing sync engine.

## Global Constraints

- Do not modify local SQLite content, local SSE events, WebSocket snapshots, or local rendering.
- Transform only upload payload content sent to `/api/v1/chat/push`.
- Preserve `tool_use` IDs, result content, error state, metadata, non-tool blocks, and plain text.

---

### Task 1: Create the upload-only content transformer

**Files:**
- Create: `src/lib/sync/content-transformer.ts`
- Create: `src/__tests__/unit/sync-content-transformer.test.ts`
- Modify: `src/lib/sync/sync-engine.ts:10-20`

**Interfaces:**
- Produces: `toConsoleSyncContent(content: string): string`.
- Consumes: persisted `Message.content` strings containing JSON block arrays or plain text.
- Used by: `toSyncMessagePayload()` before the request body is serialized.

- [ ] **Step 1: Write the failing tests**

Create `src/__tests__/unit/sync-content-transformer.test.ts`:

```ts
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { toConsoleSyncContent } from '../../lib/sync/content-transformer';

test('converts local tool results to control-panel pairing fields', () => {
  const original = JSON.stringify([
    { type: 'tool_use', id: 'toolu-1', name: 'web_search', input: { query: 'news' } },
    { type: 'tool_result', tool_use_id: 'toolu-1', content: 'result', is_error: false },
  ]);

  assert.deepEqual(JSON.parse(toConsoleSyncContent(original)), [
    { type: 'tool_use', id: 'toolu-1', name: 'web_search', input: { query: 'news' } },
    { type: 'tool_result', toolUseId: 'toolu-1', content: 'result', isError: false },
  ]);
  assert.match(original, /tool_use_id/);
});

test('preserves non-tool blocks and plain text', () => {
  const blocks = JSON.stringify([{ type: 'text', text: 'hello' }, { type: 'reasoning', reasoning: 'think' }]);
  assert.equal(toConsoleSyncContent(blocks), blocks);
  assert.equal(toConsoleSyncContent('legacy text'), 'legacy text');
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run `npm run test:unit`. Expected: the test file cannot import `toConsoleSyncContent` before the transformer exists.

- [ ] **Step 3: Write the minimal implementation**

Create `src/lib/sync/content-transformer.ts`:

```ts
export function toConsoleSyncContent(content: string): string {
  try {
    const blocks: unknown = JSON.parse(content);
    if (!Array.isArray(blocks)) return content;

    const transformed = blocks.map((block) => {
      if (!block || typeof block !== 'object' || (block as { type?: unknown }).type !== 'tool_result') {
        return block;
      }
      const { tool_use_id, content: output, is_error, metadata, ...rest } = block as Record<string, unknown>;
      if (typeof tool_use_id !== 'string') return block;
      return {
        ...rest,
        type: 'tool_result',
        toolUseId: tool_use_id,
        content: output,
        ...(typeof is_error === 'boolean' ? { isError: is_error } : {}),
        ...(metadata === undefined ? {} : { metadata }),
      };
    });
    return JSON.stringify(transformed);
  } catch {
    return content;
  }
}
```

In `src/lib/sync/sync-engine.ts`, import `toConsoleSyncContent` and set `content: toConsoleSyncContent(msg.content)` inside `toSyncMessagePayload()`.

- [ ] **Step 4: Run verification**

Run `npm run test:unit`, `npm run typecheck`, and `git diff --check`. Expected: all tests pass, TypeScript exits with code 0, and diff check produces no output.

- [ ] **Step 5: Commit**

Run `git add src/lib/sync/content-transformer.ts src/lib/sync/sync-engine.ts src/__tests__/unit/sync-content-transformer.test.ts` and `git commit -m "fix: adapt tool results for console sync"`.
