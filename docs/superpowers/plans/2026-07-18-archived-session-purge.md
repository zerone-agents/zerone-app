# Archived Session Permanent Purge Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Permanently deleting an archived session removes its SDK transcript, safe temporary workspace, transient runtime state, and all session-owned database records.

**Architecture:** A server-only `session-purge` service coordinates ordered, idempotent cleanup. It removes SDK and safe filesystem resources before atomically removing database state, then evicts transient runtime state. The session route is the sole API entrypoint and rejects active sessions, so the existing archive UI automatically receives the stronger deletion behavior.

**Tech Stack:** Next.js route handlers, TypeScript, Node.js `fs/promises`, SQLite via `better-sqlite3`, `@zerone-agent/open-agent-sdk`, Node test runner.

## Global Constraints

- Permanently delete only sessions whose `status` is exactly `archived`.
- Never delete `working_directory`, `sdk_cwd`, user-bound directories, or an arbitrary database path.
- Missing SDK transcripts and temporary workspaces are successful idempotent cleanup.
- On any required cleanup failure, retain the database session and report failure so the archive UI can retry.
- Delete database state only after filesystem cleanup; delete non-cascading references and `chat_sessions` in one SQLite transaction.
- Do not add a cloud deletion request: local conversation history is not synced to Console.

---

## File Structure

- Create: `src/lib/session-purge.ts` — validates workspace ownership, deletes SDK/filesystem state, evicts runtime state, and invokes the database transaction.
- Modify: `src/lib/db/sessions.ts` — adds the final atomic database purge.
- Modify: `src/lib/stream-registry.ts` — adds per-session terminal snapshot removal.
- Modify: `src/lib/permission-registry.ts` and `src/lib/permission-policy.ts` — track a pending permission's session and reject only that session's pending requests during purge.
- Modify: `src/app/api/chat/sessions/[id]/route.ts` — allows DELETE only for archived sessions and calls the purge service.
- Create: `src/__tests__/unit/session-purge.test.ts` — database, filesystem, and runtime purge tests.
- Modify: `src/__tests__/unit/session-archive-api.test.ts` — DELETE route tests.

### Task 1: Add atomic database cleanup

**Files:**
- Modify: `src/lib/db/sessions.ts:80-84`
- Test: `src/__tests__/unit/session-purge.test.ts`

**Interfaces:**
- Produces: `purgeSessionDatabase(sessionId: string): boolean`.
- Consumes: `getDb()`.
- Used by: `purgeArchivedSession` in Task 3.

- [ ] **Step 1: Write the failing test**

```ts
test('purgeSessionDatabase removes direct and cascading records', () => {
  const session = createSession('archived');
  updateSessionStatus(session.id, 'archived');
  const message = addMessage(session.id, 'user', 'delete me');
  const db = getDb();
  db.prepare('INSERT INTO channel_outbound_refs (id, channel_type, chat_id, zerone_session_id, platform_message_id) VALUES (?, ?, ?, ?, ?)')
    .run('ref-1', 'test', 'chat-1', session.id, 'message-1');
  db.prepare('INSERT INTO cron_executions (id, cron_task_id, session_id, prompt) VALUES (?, ?, ?, ?)')
    .run('execution-1', 'task-1', session.id, 'prompt');

  assert.equal(purgeSessionDatabase(session.id), true);
  assert.equal(getSession(session.id), undefined);
  assert.equal(db.prepare('SELECT 1 FROM messages WHERE id = ?').get(message.id), undefined);
  assert.equal(db.prepare('SELECT 1 FROM message_texts WHERE message_id = ?').get(message.id), undefined);
  assert.equal(db.prepare('SELECT 1 FROM channel_outbound_refs WHERE zerone_session_id = ?').get(session.id), undefined);
  assert.equal(db.prepare('SELECT 1 FROM cron_executions WHERE session_id = ?').get(session.id), undefined);
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run:

```bash
ELECTRON_RUN_AS_NODE=1 ./node_modules/.bin/electron ./node_modules/tsx/dist/cli.mjs --test src/__tests__/unit/session-purge.test.ts
```

Expected: FAIL because `purgeSessionDatabase` is not exported.

- [ ] **Step 3: Write the minimal database implementation**

```ts
export function purgeSessionDatabase(id: string): boolean {
  const db = getDb();
  return db.transaction((sessionId: string) => {
    db.prepare('DELETE FROM message_texts WHERE session_id = ?').run(sessionId);
    db.prepare('DELETE FROM channel_outbound_refs WHERE zerone_session_id = ?').run(sessionId);
    db.prepare('DELETE FROM cron_executions WHERE session_id = ?').run(sessionId);
    return db.prepare('DELETE FROM chat_sessions WHERE id = ?').run(sessionId).changes > 0;
  })(id);
}
```

Keep `deleteSession` for unrelated callers. The final `chat_sessions` delete cascades messages, tasks, drafts, permission requests, media context events, session locks, and channel bindings. `media_jobs` retain generated artifacts and have `session_id` set to `NULL` by their declared foreign key.

- [ ] **Step 4: Run the test to verify it passes**

Run the command from Step 2.

Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/lib/db/sessions.ts src/__tests__/unit/session-purge.test.ts
git commit -m "feat: purge archived session database records"
```

### Task 2: Add explicit per-session runtime eviction

**Files:**
- Modify: `src/lib/stream-registry.ts:265-320`
- Test: `src/__tests__/unit/session-purge.test.ts`

**Interfaces:**
- Produces: `StreamRegistry.remove(sessionId: string): void`.
- Consumes: terminal `ServerStreamState` instances.
- Used by: `purgeArchivedSession` in Task 3.

- [ ] **Step 1: Write the failing test**

```ts
test('StreamRegistry remove closes subscribers and drops a terminal snapshot', async () => {
  const registry = new StreamRegistry();
  registry.register('archived-session', () => new ReadableStream({
    start(controller) { controller.close(); },
  }), { sdkSessionId: '' });
  await registry.waitForCompletion('archived-session');
  const reader = registry.subscribe('archived-session')!.getReader();
  await reader.read();

  registry.remove('archived-session');

  assert.equal(registry.getSnapshot('archived-session'), null);
  assert.equal((await reader.read()).done, true);
  registry.dispose();
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run the command from Task 1, Step 2.

Expected: FAIL because `remove` does not exist.

- [ ] **Step 3: Write the minimal registry implementation**

```ts
remove(sessionId: string): void {
  const state = this.states.get(sessionId);
  if (!state) return;
  for (const sub of state.subscribers.values()) {
    try {
      sub.controller.close();
    } catch {
      // Subscriber has already closed.
    }
  }
  state.subscribers.clear();
  state.runtimeListeners.clear();
  this.states.delete(sessionId);
}
```

Do not abort in `remove`: the route rejects active sessions and this method must not interrupt another generation.

- [ ] **Step 4: Run the test to verify it passes**

Run the command from Task 1, Step 2.

Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/lib/stream-registry.ts src/__tests__/unit/session-purge.test.ts
git commit -m "feat: evict purged session runtime snapshots"
```

### Task 3: Implement safe ordered purge orchestration

**Files:**
- Create: `src/lib/session-purge.ts`
- Modify: `src/lib/permission-registry.ts` and `src/lib/permission-policy.ts`
- Test: `src/__tests__/unit/session-purge.test.ts`

**Interfaces:**
- Consumes: `ChatSession`, `purgeSessionDatabase`, `getStreamRegistry`, `unregisterConversation`, `clearSessionInterrupted`, `rejectPendingQuestionsForSession`, `clearQueue`, `deletePendingCollect`, and `SessionApprovedRegistry.clear`.
- Produces: `purgeArchivedSession(session: ChatSession): Promise<void>` and `getExpectedWorkspacePath(sessionId: string): string`.
- Used by: the DELETE route in Task 4.

- [ ] **Step 1: Write the failing tests**

```ts
test('purgeArchivedSession removes SDK transcript and owned workspace', async () => {
  const session = createSession('purge');
  updateSessionStatus(session.id, 'archived');
  updateSdkSessionId(session.id, 'sdk-purge');
  await saveSession('sdk-purge', [], { cwd: process.cwd() });
  fs.writeFileSync(path.join(session.workspace_directory, 'scratch.txt'), 'temporary');

  await purgeArchivedSession(getSession(session.id)!);

  assert.equal(fs.existsSync(path.join(os.homedir(), '.openagent', 'sessions', 'sdk-purge')), false);
  assert.equal(fs.existsSync(session.workspace_directory), false);
  assert.equal(getSession(session.id), undefined);
});

test('purgeArchivedSession retains an unsafe workspace session', async () => {
  const session = createSession('unsafe');
  updateSessionStatus(session.id, 'archived');
  getDb().prepare('UPDATE chat_sessions SET workspace_directory = ? WHERE id = ?').run(os.tmpdir(), session.id);

  await assert.rejects(() => purgeArchivedSession(getSession(session.id)!));

  assert.notEqual(getSession(session.id), undefined);
});
```

- [ ] **Step 2: Run the tests to verify they fail**

Run the command from Task 1, Step 2.

Expected: FAIL because `session-purge.ts` and `purgeArchivedSession` do not exist.

- [ ] **Step 3: Write the minimal service**

```ts
const workspaceRoot = path.join(os.homedir(), '.zerone', 'workspace');

export function getExpectedWorkspacePath(sessionId: string): string {
  return path.join(workspaceRoot, sessionId);
}

function assertOwnedWorkspace(session: ChatSession): string {
  const expected = path.resolve(getExpectedWorkspacePath(session.id));
  const configured = path.resolve(session.workspace_directory);
  if (session.is_user_bound || configured !== expected) {
    throw new Error('Session workspace is not a removable temporary workspace');
  }
  return configured;
}

export async function purgeArchivedSession(session: ChatSession): Promise<void> {
  if (session.status !== 'archived') throw new Error('Only archived sessions can be permanently deleted');
  const workspace = assertOwnedWorkspace(session);
  if (session.sdk_session_id) {
    const deleted = await deleteSdkSession(session.sdk_session_id);
    if (!deleted) throw new Error('Failed to delete SDK session transcript');
  }
  await fs.rm(workspace, { recursive: true, force: true });
  purgeSessionDatabase(session.id);
  getStreamRegistry().remove(session.id);
  unregisterConversation(session.id);
  clearSessionInterrupted(session.id);
  rejectPendingQuestionsForSession(session.id);
  clearQueue(session.id);
  deletePendingCollect(session.id);
  SessionApprovedRegistry.clear(session.id);
}
```

Import the SDK function as `deleteSdkSession`. Before `fs.rm`, use `fs.lstat`: missing workspace is successful, every other filesystem error rejects. Do not perform runtime or database cleanup until both SDK and workspace cleanup complete.

Extend `registerPendingPermission` to receive `sessionId`, store it in `PendingPermission`, and export `rejectPendingPermissionsForSession(sessionId: string): number`. The helper clears each timer, resolves the matching promise with `{ behavior: 'deny', message: 'Session permanently deleted' }`, and removes the entry without attempting a database update, because the following database transaction deletes the owning session. Pass `options.sessionId` from `createCanUseToolHandler`, then call the helper before `purgeSessionDatabase(session.id)`.

- [ ] **Step 4: Add idempotence coverage and verify green**

```ts
test('purgeArchivedSession accepts absent SDK transcript and workspace', async () => {
  const session = createSession('missing-files');
  updateSessionStatus(session.id, 'archived');
  updateSdkSessionId(session.id, 'missing-sdk-session');
  fs.rmSync(session.workspace_directory, { recursive: true, force: true });

  await purgeArchivedSession(getSession(session.id)!);

  assert.equal(getSession(session.id), undefined);
});
```

Run the command from Task 1, Step 2.

Expected: PASS for safe cleanup, unsafe-path rejection, and absent-file idempotence.

- [ ] **Step 5: Commit**

```bash
git add src/lib/session-purge.ts src/__tests__/unit/session-purge.test.ts
git commit -m "feat: clean archived session local resources"
```

### Task 4: Integrate DELETE route and verify the archive contract

**Files:**
- Modify: `src/app/api/chat/sessions/[id]/route.ts:1-114`
- Modify: `src/__tests__/unit/session-archive-api.test.ts`

**Interfaces:**
- Consumes: `purgeArchivedSession(session: ChatSession): Promise<void>`.
- Produces: DELETE returns `409` for an active session, `404` for an unknown session, `200` after complete archived purge, and `500` after purge failure.
- Used by: existing single and bulk deletion in `src/components/settings/ArchiveSection.tsx`; no UI change is needed.

- [ ] **Step 1: Write failing route tests**

```ts
test('permanently deletes an archived session through the route', async () => {
  const { DELETE } = await import('../../app/api/chat/sessions/[id]/route');
  const session = createSession('Archived');
  updateSessionStatus(session.id, 'archived');

  const response = await DELETE(makeRequest(`http://localhost/api/chat/sessions/${session.id}`, { method: 'DELETE' }), {
    params: Promise.resolve({ id: session.id }),
  });

  assert.equal(response.status, 200);
  assert.equal(getSession(session.id), undefined);
});

test('rejects permanent deletion of an active session', async () => {
  const { DELETE } = await import('../../app/api/chat/sessions/[id]/route');
  const session = createSession('Active');

  const response = await DELETE(makeRequest(`http://localhost/api/chat/sessions/${session.id}`, { method: 'DELETE' }), {
    params: Promise.resolve({ id: session.id }),
  });

  assert.equal(response.status, 409);
  assert.notEqual(getSession(session.id), undefined);
});
```

- [ ] **Step 2: Run route tests to verify they fail**

```bash
ELECTRON_RUN_AS_NODE=1 ./node_modules/.bin/electron ./node_modules/tsx/dist/cli.mjs --test src/__tests__/unit/session-archive-api.test.ts
```

Expected: FAIL because the current route deletes active sessions and bypasses the purge service.

- [ ] **Step 3: Delegate route DELETE to the purge service**

```ts
if (session.status !== 'archived') {
  return Response.json({ error: 'Only archived sessions can be permanently deleted' }, { status: 409 });
}

await purgeArchivedSession(session);
return Response.json({ success: true });
```

Keep the existing 404 response before this guard and the existing catch-to-500 behavior. This preserves ArchiveSection's retry behavior for both single and partial bulk failures.

- [ ] **Step 4: Run focused and full verification**

```bash
ELECTRON_RUN_AS_NODE=1 ./node_modules/.bin/electron ./node_modules/tsx/dist/cli.mjs --test src/__tests__/unit/session-purge.test.ts src/__tests__/unit/session-archive-api.test.ts src/__tests__/unit/session-archive.test.ts
npm run typecheck
npm test
git diff --check
```

Expected: all tests pass, typecheck exits 0, and `git diff --check` has no output.

- [ ] **Step 5: Commit**

```bash
git add src/app/api/chat/sessions/[id]/route.ts src/__tests__/unit/session-archive-api.test.ts
git commit -m "feat: purge archived sessions on permanent delete"
```
