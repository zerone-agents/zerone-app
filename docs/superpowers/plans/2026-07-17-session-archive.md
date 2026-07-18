# Session Archive Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace sidebar session deletion with reversible archiving and add Settings-based archive management.

**Architecture:** Reuse `chat_sessions.status` as the source of truth. Database helpers and the existing sessions API expose active and archived subsets; the sidebar changes status to archived while Settings restores or permanently deletes archived rows.

**Tech Stack:** Next.js App Router, React 19, TypeScript, SQLite/better-sqlite3, node:test, Tailwind CSS.

## Global Constraints

- Preserve hidden sessions; archive queries must include `hidden = 0`.
- Sidebar removal must be reversible; only Settings may call physical session deletion.
- Archiving clears `pinned` and does not delete messages or workspace data.
- Keep English and Chinese translations synchronized.
- Use `npm run typecheck` and Electron-compatible unit-test commands.

---

### Task 1: Session archive data helpers

**Files:**
- Modify: `src/lib/db/sessions.ts`
- Test: `src/__tests__/unit/session-archive.test.ts`

**Interfaces:**
- Produces `getAllSessions(): ChatSession[]` restricted to active visible sessions.
- Produces `getArchivedSessions(): ChatSession[]` for archived visible sessions.
- Produces `updateSessionStatus(id: string, status: 'active' | 'archived'): void`, clearing `pinned` only for archived status.

- [ ] **Step 1: Write failing database tests**

```ts
test('getAllSessions excludes archived sessions', () => {
  // create one active and one archived test row
  assert.deepEqual(getAllSessions().map((session) => session.id), ['active']);
});

test('getArchivedSessions returns only archived visible sessions', () => {
  assert.deepEqual(getArchivedSessions().map((session) => session.id), ['archived']);
});

test('archiving a session clears its pin', () => {
  updateSessionStatus('pinned-session', 'archived');
  assert.equal(getSession('pinned-session')?.status, 'archived');
  assert.equal(getSession('pinned-session')?.pinned, false);
});
```

- [ ] **Step 2: Run the test to verify RED**

Run: `npm run test:unit -- src/__tests__/unit/session-archive.test.ts`

Expected: FAIL because `getArchivedSessions` is not exported and active queries still include archived rows.

- [ ] **Step 3: Implement the queries and status update**

```ts
export function getAllSessions(): ChatSession[] {
  return rows(
    'SELECT * FROM chat_sessions WHERE hidden = 0 AND status = ? ORDER BY pinned DESC, updated_at DESC',
    'active',
  );
}

export function getArchivedSessions(): ChatSession[] {
  return rows(
    'SELECT * FROM chat_sessions WHERE hidden = 0 AND status = ? ORDER BY updated_at DESC',
    'archived',
  );
}

export function updateSessionStatus(id: string, status: 'active' | 'archived'): void {
  getDb().prepare('UPDATE chat_sessions SET status = ?, pinned = CASE WHEN ? = \'archived\' THEN 0 ELSE pinned END WHERE id = ?')
    .run(status, status, id);
}
```

- [ ] **Step 4: Run the focused test to verify GREEN**

Run: `npm run test:unit -- src/__tests__/unit/session-archive.test.ts`

Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/lib/db/sessions.ts src/__tests__/unit/session-archive.test.ts
git commit -m "feat: add session archive data helpers"
```

### Task 2: Archive-aware sessions API

**Files:**
- Modify: `src/app/api/chat/sessions/route.ts`
- Modify: `src/app/api/chat/sessions/[id]/route.ts`
- Test: `src/__tests__/unit/session-archive-api.test.ts`

**Interfaces:**
- `GET /api/chat/sessions?status=archived` returns archived sessions.
- `PATCH /api/chat/sessions/:id` accepts exactly `status: 'active' | 'archived'`.

- [ ] **Step 1: Write failing route tests**

```ts
test('sessions GET returns archived rows for status=archived', async () => {
  const response = await GET(new NextRequest('http://localhost/api/chat/sessions?status=archived'));
  assert.equal((await response.json()).sessions[0].status, 'archived');
});

test('session PATCH rejects an unknown status', async () => {
  const response = await PATCH(requestWithJson({ status: 'deleted' }), params('session-id'));
  assert.equal(response.status, 400);
});
```

- [ ] **Step 2: Run the tests to verify RED**

Run: `npm run test:unit -- src/__tests__/unit/session-archive-api.test.ts`

Expected: FAIL because archived filtering and PATCH validation are absent.

- [ ] **Step 3: Implement status filtering and mutation**

```ts
const status = request.nextUrl.searchParams.get('status');
const sessions = status === 'running'
  ? getActiveSessions()
  : status === 'archived'
    ? getArchivedSessions()
    : getAllSessions();

if (body.status !== undefined) {
  if (body.status !== 'active' && body.status !== 'archived') {
    return Response.json({ error: 'status must be "active" or "archived"' }, { status: 400 });
  }
  updateSessionStatus(id, body.status);
}
```

Keep the existing `status=active` runtime-status behavior intact, and add the archive branch without changing `DELETE`.

- [ ] **Step 4: Run focused tests to verify GREEN**

Run: `npm run test:unit -- src/__tests__/unit/session-archive-api.test.ts`

Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/app/api/chat/sessions/route.ts src/app/api/chat/sessions/[id]/route.ts src/__tests__/unit/session-archive-api.test.ts
git commit -m "feat: expose session archive API"
```

### Task 3: Replace sidebar deletion with archiving

**Files:**
- Modify: `src/components/layout/SessionListSection.tsx`
- Modify: `src/components/layout/SessionListItem.tsx`
- Modify: `src/components/layout/DeleteSessionDialog.tsx` or rename to archive-specific component if needed
- Modify: `src/i18n/en.ts`
- Modify: `src/i18n/zh.ts`
- Test: `src/__tests__/unit/session-archive-policy.test.ts`

**Interfaces:**
- The sidebar calls `PATCH /api/chat/sessions/:id` with `{ status: 'archived' }`.
- The existing inline confirmation state becomes archive-oriented.

- [ ] **Step 1: Write a failing navigation policy test**

```ts
test('archiving the current session selects the newest active sibling', () => {
  assert.equal(getArchiveDestination('removed', sessions), '/chat/newest-sibling');
});

test('archiving the only session returns to chat root', () => {
  assert.equal(getArchiveDestination('only', [only]), '/chat');
});
```

- [ ] **Step 2: Run the test to verify RED**

Run: `npm run test:unit -- src/__tests__/unit/session-archive-policy.test.ts`

Expected: FAIL because the extraction and archive policy do not exist.

- [ ] **Step 3: Implement archive behavior**

Extract a pure `getArchiveDestination(sessionId, sessions)` helper beside the list utilities. Replace `DELETE` with `PATCH` `{ status: 'archived' }`; remove the row optimistically after success; retain route redirection and `clearQueue(sessionId)`. Rename component props/copy from delete to archive, replace the Trash icon with Archive, and provide translated title/tooltips.

- [ ] **Step 4: Run focused test to verify GREEN**

Run: `npm run test:unit -- src/__tests__/unit/session-archive-policy.test.ts`

Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/components/layout src/i18n/en.ts src/i18n/zh.ts src/__tests__/unit/session-archive-policy.test.ts
git commit -m "feat: archive sessions from sidebar"
```

### Task 4: Build Settings archive management

**Files:**
- Create: `src/components/settings/ArchiveSection.tsx`
- Modify: `src/components/settings/SettingsLayout.tsx`
- Modify: `src/i18n/en.ts`
- Modify: `src/i18n/zh.ts`

**Interfaces:**
- `ArchiveSection` fetches `/api/chat/sessions?status=archived`.
- Restore issues `PATCH { status: 'active' }`; permanent delete issues `DELETE` after confirmation.

- [ ] **Step 1: Write a failing ArchiveSection test**

```ts
test('archive section displays archived session and restores it', async () => {
  render(<ArchiveSection />);
  await screen.findByText('Archived chat');
  await user.click(screen.getByRole('button', { name: /restore/i }));
  assert.deepEqual(fetchCall('/api/chat/sessions/a'), { method: 'PATCH', body: { status: 'active' } });
});
```

- [ ] **Step 2: Run it to verify RED**

Run: `npm run test:unit -- src/__tests__/unit/archive-section.test.ts`

Expected: FAIL because `ArchiveSection` does not exist.

- [ ] **Step 3: Implement the section**

Use a `SettingsCard` list with title, project, updated time, Restore button, and destructive Delete button. Keep pending row IDs in state. Use `AlertDialog` for permanent deletion and render an archive-specific empty state. Add `archive` to the Settings section union, nav items, hash validation, labels, and content switch.

- [ ] **Step 4: Run focused test to verify GREEN**

Run: `npm run test:unit -- src/__tests__/unit/archive-section.test.ts`

Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/components/settings/ArchiveSection.tsx src/components/settings/SettingsLayout.tsx src/i18n/en.ts src/i18n/zh.ts src/__tests__/unit/archive-section.test.ts
git commit -m "feat: manage archived sessions in settings"
```

### Task 5: End-to-end regression verification

**Files:**
- Modify: `src/__tests__/e2e/settings.spec.ts`

- [ ] **Step 1: Add smoke coverage**

Add a test that navigates to `/settings#archive` and asserts the Archive navigation item and empty state are visible.

- [ ] **Step 2: Run targeted checks**

Run: `npm run typecheck && npm run test:unit && npm run lint:colors`

Expected: all pass.

- [ ] **Step 3: Run Settings smoke test**

Run: `npm run test:smoke -- --grep "Settings"`

Expected: PASS with a running development server.

- [ ] **Step 4: Check the diff**

Run: `git diff --check`

Expected: no output.

- [ ] **Step 5: Commit verification coverage**

```bash
git add src/__tests__/e2e/settings.spec.ts
git commit -m "test: cover session archive settings"
```
