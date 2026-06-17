# Session Revert Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Upgrade the "rollback to here" feature to revert both conversation AND files, using SDK 0.6.5's `revertSession`.

**Architecture:** Capture SDK user-message UUIDs during streaming into a new `sdk_message_id` DB column. On rollback confirm, call `revertSession(sdkSessionId, sdkMessageId, { cwd })` to revert SDK transcript + files, then sync the Yi-One DB by truncating messages. Keep `sdk_session_id` so the next message resumes from the reverted state.

**Tech Stack:** open-agent-sdk 0.6.5 (`revertSession`, `SDKUserMessage`), better-sqlite3, Next.js API routes.

**Design doc:** `docs/plans/2026-06-17-session-revert-design.md`

---

### Task 1: Bump SDK version

**Files:**
- Modify: `package.json:60`

**Step 1: Update SDK dependency**

Change line 60 in `package.json`:

```json
"@zerone-agent/open-agent-sdk": "^0.6.5",
```

**Step 2: Install**

Run: `npm install`
Expected: installs `@zerone-agent/open-agent-sdk@0.6.5` (already in node_modules, but lock version pin).

**Step 3: Verify version**

Run: `node -e "console.log(require('@zerone-agent/open-agent-sdk/package.json').version)"`
Expected: `0.6.5`

**Step 4: Commit**

```bash
git add package.json
git commit -m "chore: bump @zerone-agent/open-agent-sdk to ^0.6.5"
```

---

### Task 2: DB migration — add `sdk_message_id` column

**Files:**
- Modify: `src/lib/db/migrations/steps/messages-columns.ts`
- Test: `src/__tests__/unit/session-revert-migration.test.ts` (create)

**Step 1: Write the failing test**

Create `src/__tests__/unit/session-revert-migration.test.ts`:

```ts
import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import { messagesColumns } from '../../lib/db/migrations/steps/messages-columns';

function makeDb(): Database.Database {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE messages (
      id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL,
      role TEXT NOT NULL,
      content TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
  `);
  return db;
}

describe('messages-columns migration: sdk_message_id', () => {
  let db: Database.Database;
  beforeEach(() => { db = makeDb(); });
  afterEach(() => { db.close(); });

  it('adds sdk_message_id column', () => {
    messagesColumns.migrate(db);
    const cols = db.prepare("PRAGMA table_info(messages)").all() as { name: string }[];
    assert.ok(cols.some(c => c.name === 'sdk_message_id'));
  });

  it('is idempotent (running twice does not error)', () => {
    messagesColumns.migrate(db);
    messagesColumns.migrate(db);
    const cols = db.prepare("PRAGMA table_info(messages)").all() as { name: string }[];
    assert.ok(cols.some(c => c.name === 'sdk_message_id'));
  });
});
```

**Step 2: Run test to verify it fails**

Run: `npx tsx --test src/__tests__/unit/session-revert-migration.test.ts`
Expected: FAIL — `sdk_message_id` column not found.

**Step 3: Implement the migration**

Add to `src/lib/db/migrations/steps/messages-columns.ts` inside `migrate()`, after the `feedback` column block (line 23-24):

```ts
    if (!msgColNames.includes('sdk_message_id')) {
      db.exec("ALTER TABLE messages ADD COLUMN sdk_message_id TEXT");
    }
```

**Step 4: Run test to verify it passes**

Run: `npx tsx --test src/__tests__/unit/session-revert-migration.test.ts`
Expected: PASS (2 tests).

**Step 5: Commit**

```bash
git add src/lib/db/migrations/steps/messages-columns.ts src/__tests__/unit/session-revert-migration.test.ts
git commit -m "feat(db): add sdk_message_id column to messages table"
```

---

### Task 3: Update Message type + DB helper functions

**Files:**
- Modify: `src/types/index.ts:262-273`
- Modify: `src/lib/db/messages.ts`
- Modify: `src/lib/db/index.ts` (if it re-exports message functions)
- Test: `src/__tests__/unit/session-revert-db.test.ts` (create)

**Step 1: Write the failing test**

Create `src/__tests__/unit/session-revert-db.test.ts`:

```ts
import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';

// Minimal in-memory DB with the schema we need
function makeDb(): Database.Database {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE messages (
      id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL,
      role TEXT NOT NULL,
      content TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      sdk_message_id TEXT
    );
    CREATE TABLE chat_sessions (
      id TEXT PRIMARY KEY,
      sdk_session_id TEXT NOT NULL DEFAULT ''
    );
    INSERT INTO chat_sessions (id, sdk_session_id) VALUES ('s1', 'sdk-aaa');
  `);
  return db;
}

describe('session revert DB helpers', () => {
  let db: Database.Database;
  beforeEach(() => {
    db = makeDb();
    // Inject into the module's db singleton
    const { __setTestDb } = require('../../lib/db/connection');
    __setTestDb(db);
  });
  afterEach(() => { db.close(); });

  it('updateMessageSdkId sets the column', () => {
    db.prepare("INSERT INTO messages (id, session_id, role, content) VALUES ('m1', 's1', 'user', 'hi')").run();
    const { updateMessageSdkId } = require('../../lib/db/messages');
    updateMessageSdkId('m1', 'uuid-123');
    const row = db.prepare('SELECT sdk_message_id FROM messages WHERE id = ?').get('m1') as { sdk_message_id: string };
    assert.equal(row.sdk_message_id, 'uuid-123');
  });

  it('truncateMessagesAfterKeepSdk truncates but preserves sdk_session_id', () => {
    db.prepare("INSERT INTO messages (id, session_id, role, content) VALUES ('m1', 's1', 'user', 'a')").run();
    db.prepare("INSERT INTO messages (id, session_id, role, content) VALUES ('m2', 's1', 'assistant', 'b')").run();
    db.prepare("INSERT INTO messages (id, session_id, role, content) VALUES ('m3', 's1', 'user', 'c')").run();
    const { truncateMessagesAfterKeepSdk } = require('../../lib/db/messages');
    const deleted = truncateMessagesAfterKeepSdk('s1', 1);
    assert.equal(deleted, 2);
    const session = db.prepare('SELECT sdk_session_id FROM chat_sessions WHERE id = ?').get('s1') as { sdk_session_id: string };
    assert.equal(session.sdk_session_id, 'sdk-aaa');
  });
});
```

> **Note:** The test injects an in-memory DB via a `__setTestDb` test helper on the connection module. Check `src/lib/db/connection.ts` — if no such helper exists, adapt the test to use the existing test DB pattern in the repo (look at other `src/__tests__/unit/*.test.ts` for the established pattern, e.g. `message-persistence.test.ts`).

**Step 2: Run test to verify it fails**

Run: `npx tsx --test src/__tests__/unit/session-revert-db.test.ts`
Expected: FAIL — functions not exported.

**Step 3: Update Message type**

In `src/types/index.ts`, add `sdk_message_id` to the `Message` interface (after line 272, before closing brace):

```ts
  sdk_message_id?: string | null;
```

**Step 4: Add DB helper functions**

In `src/lib/db/messages.ts`, add after `truncateMessagesAfter` (after line 269):

```ts
export function updateMessageSdkId(messageId: string, sdkMessageId: string): void {
  const db = getDb();
  db.prepare('UPDATE messages SET sdk_message_id = ? WHERE id = ?').run(sdkMessageId, messageId);
}

export function truncateMessagesAfterKeepSdk(sessionId: string, keepUpToRowid: number): number {
  const db = getDb();
  const result = db.prepare(
    'DELETE FROM messages WHERE session_id = ? AND rowid > ?'
  ).run(sessionId, keepUpToRowid);
  return result.changes;
}

export function getMessageSdkId(rowid: number): string | null {
  const db = getDb();
  const row = db.prepare('SELECT sdk_message_id FROM messages WHERE rowid = ?').get(rowid) as { sdk_message_id: string | null } | undefined;
  return row?.sdk_message_id ?? null;
}
```

> **Key difference:** `truncateMessagesAfterKeepSdk` does NOT run `UPDATE chat_sessions SET sdk_session_id = ''`. The original `truncateMessagesAfter` clears it — we keep it so resume works after revert.

**Step 5: Ensure functions are re-exported**

Check `src/lib/db/index.ts`. If it re-exports from `messages.ts` via `export *` or named exports, add the three new functions. If it uses a barrel pattern, verify they're accessible as `import { updateMessageSdkId } from '@/lib/db'`.

**Step 6: Run test to verify it passes**

Run: `npx tsx --test src/__tests__/unit/session-revert-db.test.ts`
Expected: PASS (2 tests).

**Step 7: Commit**

```bash
git add src/types/index.ts src/lib/db/messages.ts src/lib/db/index.ts src/__tests__/unit/session-revert-db.test.ts
git commit -m "feat(db): add updateMessageSdkId, truncateMessagesAfterKeepSdk, getMessageSdkId"
```

---

### Task 4: Capture user message SDK UUID during streaming

**Files:**
- Modify: `src/lib/agent-client.ts:233-240` (destructure) and `434-478` (switch)
- Test: manual verification (stream handler is hard to unit test in isolation)

**Step 1: Add `currentUserMessageId` to destructuring**

In `src/lib/agent-client.ts`, the `streamChat` function destructures options at line 233-240. Add `currentUserMessageId`:

```ts
  const {
    prompt,
    sessionId,
    abortController,
    files,
    onRuntimeStatusChange,
    effort,
    currentUserMessageId,
  } = options;
```

**Step 2: Add import for the DB helper**

At the top of `src/lib/agent-client.ts` (near line 12 where `updateSdkSessionId` is imported from `./db`), ensure `updateMessageSdkId` is imported:

```ts
import { updateSdkSessionId, getMessages, updateMessageSdkId } from './db';
```

**Step 3: Add `case 'user'` branch to the message loop**

In the `switch` statement (line 434), add a new case before `case 'assistant'`:

```ts
            case 'user': {
              const userMsg = message as import('@zerone-agent/open-agent-sdk').SDKUserMessage;
              if (currentUserMessageId && userMsg.uuid) {
                try {
                  updateMessageSdkId(currentUserMessageId, userMsg.uuid);
                  console.log('[agent-client] Captured sdk_message_id', { dbMessageId: currentUserMessageId, sdkUuid: userMsg.uuid });
                } catch (e) {
                  console.warn('[agent-client] Failed to persist sdk_message_id', e);
                }
              }
              break;
            }
```

**Step 4: Verify typecheck**

Run: `npm run typecheck`
Expected: PASS — `SDKUserMessage` is in the SDK 0.6.5 type union.

**Step 5: Commit**

```bash
git add src/lib/agent-client.ts
git commit -m "feat(agent-client): capture SDK user message UUID into sdk_message_id"
```

---

### Task 5: Integrate `revertSession` into rollback API

**Files:**
- Modify: `src/app/api/chat/rollback/route.ts`
- Test: `src/__tests__/unit/session-revert-rollback.test.ts` (create, if feasible to unit test the route logic)

**Step 1: Rewrite the rollback route**

Replace the entire content of `src/app/api/chat/rollback/route.ts`:

```ts
import { NextRequest, NextResponse } from 'next/server';
import { revertSession } from '@zerone-agent/open-agent-sdk';
import { getSession, getMessageCountAfter, getMessageSdkId, truncateMessagesAfterKeepSdk } from '@/lib/db';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(request: NextRequest) {
  try {
    const body = await request.json();
    const { sessionId, rowid, dryRun } = body;

    if (!sessionId || !rowid) {
      return NextResponse.json(
        { success: false, error: 'sessionId and rowid are required' },
        { status: 400 },
      );
    }

    const session = getSession(sessionId);
    if (!session) {
      return NextResponse.json(
        { success: false, error: 'Session not found' },
        { status: 404 },
      );
    }

    const { getDb } = await import('@/lib/db');
    const db = getDb();

    const userRow = db.prepare(
      'SELECT content FROM messages WHERE session_id = ? AND rowid = ?'
    ).get(sessionId, rowid) as { content: string | null } | undefined;

    const keepUpToRowid = rowid - 1;
    const deletedCount = getMessageCountAfter(sessionId, keepUpToRowid);

    if (dryRun) {
      return NextResponse.json({
        success: true,
        deletedCount,
        promptToRestore: userRow?.content ?? null,
      });
    }

    // ── Attempt SDK-level revert (conversation + files) ──
    const sdkSessionId = session.sdk_session_id;
    const sdkMessageId = getMessageSdkId(rowid);
    let changedFiles: string[] = [];
    let revertSkipped = false;

    if (sdkSessionId && sdkMessageId) {
      try {
        const cwd = session.sdk_cwd || session.working_directory || session.workspace_directory;
        const result = await revertSession(sdkSessionId, sdkMessageId, { cwd: cwd || undefined });
        changedFiles = result.changedFiles;
        console.log('[rollback] SDK revert succeeded', {
          sdkSessionId, sdkMessageId, changedFiles: changedFiles.length, hasDiff: !!result.diff,
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        console.warn('[rollback] SDK revert failed, falling back to DB-only truncation', msg);
        revertSkipped = true;
      }
    } else {
      revertSkipped = true;
    }

    // ── DB truncation (always runs; syncs Yi-One DB with SDK transcript) ──
    const deleted = truncateMessagesAfterKeepSdk(sessionId, keepUpToRowid);

    // If SDK revert was skipped (old message / no sdk session), clear sdk_session_id
    // so next message starts fresh instead of resuming a stale transcript.
    if (revertSkipped && sdkSessionId) {
      const { updateSdkSessionId } = await import('@/lib/db');
      updateSdkSessionId(sessionId, '');
    }

    return NextResponse.json({
      success: true,
      deletedCount: deleted,
      changedFiles,
      revertSkipped,
      promptToRestore: userRow?.content ?? null,
    });
  } catch (error) {
    console.error('[rollback] Failed:', error);
    return NextResponse.json(
      { success: false, error: String(error) },
      { status: 500 },
    );
  }
}
```

**Step 2: Verify typecheck**

Run: `npm run typecheck`
Expected: PASS.

**Step 3: Verify lint**

Run: `npm run lint`
Expected: PASS.

**Step 4: Commit**

```bash
git add src/app/api/chat/rollback/route.ts
git commit -m "feat(rollback): integrate SDK revertSession for conversation + file revert"
```

---

### Task 6: Clean up deprecated code

**Files:**
- Delete: `src/app/api/chat/rewind/route.ts`
- Modify: `src/lib/agent-client/resolve-config.ts:102,273-275`

**Step 1: Delete the deprecated rewind endpoint**

```bash
rm src/app/api/chat/rewind/route.ts
```

If the `rewind/` directory is now empty, remove it too:

```bash
rmdir src/app/api/chat/rewind 2>/dev/null; true
```

**Step 2: Search for any remaining references to /api/chat/rewind**

Run: `grep -rn "chat/rewind" src/`
Expected: No matches (or only comments). If found, update/remove them.

**Step 3: Remove enableFileCheckpointing from resolve-config.ts**

In `src/lib/agent-client/resolve-config.ts`:

- Line 102: remove `enableFileCheckpointing,` from the destructuring of `options`.
- Lines 273-275: remove the block:
  ```ts
    if (enableFileCheckpointing) {
      agentOptions.enableFileCheckpointing = true;
    }
  ```

The SDK's `enableFileRevert` defaults to true and auto-manages `SnapshotEngine` when git is available, so no replacement is needed.

**Step 4: Verify typecheck + lint**

Run: `npm run typecheck && npm run lint`
Expected: PASS.

> **Note:** The `enableFileCheckpointing` field can stay in `AgentStreamOptions` (`src/types/index.ts:955`) and `route.ts` for backward compatibility — it just becomes a no-op. Removing it from the type would be a larger refactor across the frontend. Leave it.

**Step 5: Commit**

```bash
git add -A src/app/api/chat/rewind src/lib/agent-client/resolve-config.ts
git commit -m "refactor: remove deprecated rewind endpoint and enableFileCheckpointing"
```

---

### Task 7: Full test suite + manual verification

**Step 1: Run unit tests**

Run: `npm run test:unit`
Expected: All tests PASS including the 2 new test files.

**Step 2: Run typecheck + lint**

Run: `npm run typecheck && npm run lint && npm run lint:colors`
Expected: PASS.

**Step 3: Manual test — git workspace revert (primary scenario)**

1. Open a session with a git working directory.
2. Send a message that causes the agent to modify a file (e.g., "Create a file test.txt with hello world").
3. Wait for the response to complete.
4. Verify `test.txt` exists.
5. Click "回退到此处" (rollback) on your user message.
6. Confirm.
7. **Verify:** the user + assistant messages are removed, `test.txt` is deleted/reverted, and the prompt is restored to the input box.
8. Send a new message → verify the agent resumes correctly (no duplicate context).

**Step 4: Manual test — non-git workspace revert**

1. Open a session with a non-git working directory (or auto-workspace).
2. Have a conversation.
3. Rollback.
4. **Verify:** conversation is reverted (messages removed), files are NOT reverted (SDK Mode B), prompt restored.

**Step 5: Manual test — old session without sdk_message_id**

1. Find or create a session where messages pre-date this feature (no `sdk_message_id`).
2. Rollback.
3. **Verify:** falls back to DB-only truncation, `sdk_session_id` is cleared, next message starts fresh.

**Step 6: Manual test — compaction boundary**

1. Have a long conversation that triggers auto-compaction.
2. Try to rollback to a message before the compaction boundary.
3. **Verify:** SDK returns an error, the API catches it and falls back to DB-only truncation (or returns an error message — verify the behavior is graceful).

**Step 7: Commit any final fixes**

```bash
git add -A
git commit -m "test: verify session revert integration"
```

---

## Summary of Changes

| File | Change |
|------|--------|
| `package.json` | Bump SDK to `^0.6.5` |
| `src/lib/db/migrations/steps/messages-columns.ts` | Add `sdk_message_id` column |
| `src/types/index.ts` | Add `sdk_message_id` to `Message` interface |
| `src/lib/db/messages.ts` | Add `updateMessageSdkId`, `truncateMessagesAfterKeepSdk`, `getMessageSdkId` |
| `src/lib/agent-client.ts` | Capture `SDKUserMessage.uuid` → write `sdk_message_id` |
| `src/app/api/chat/rollback/route.ts` | Integrate `revertSession`, keep `sdk_session_id` |
| `src/app/api/chat/rewind/route.ts` | **Delete** (deprecated) |
| `src/lib/agent-client/resolve-config.ts` | Remove dead `enableFileCheckpointing` |
