# Archive Bulk Delete Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add selection mode and confirmed batch permanent deletion to Archives.

**Architecture:** A pure archive-selection reducer owns selected IDs and reconciliation after deletion. `ArchiveSection` uses it for selection mode and invokes the existing session DELETE endpoint once per selected archived session.

**Tech Stack:** React 19, TypeScript, Next.js App Router, node:test, Tailwind CSS.

## Global Constraints

- Only currently loaded archived sessions can be selected and deleted.
- Reuse `DELETE /api/chat/sessions/:id`; do not add a bulk API route.
- Use exactly one destructive confirmation for a batch.
- Retain failed rows and selection after a partial batch failure.

---

### Task 1: Archive selection and deletion-result reducer

**Files:**
- Create: `src/lib/archive-selection.ts`
- Create: `src/__tests__/unit/archive-selection.test.ts`

**Interfaces:**
- Produces `toggleArchiveSelection(selected: Set<string>, id: string): Set<string>`.
- Produces `selectAllArchivedSessions(sessions: ChatSession[]): Set<string>`.
- Produces `reconcileBulkDeletion(selected: Set<string>, deleted: Set<string>): Set<string>`.

- [ ] **Step 1: Write failing tests**

```ts
test('selects all loaded archive sessions', () => {
  assert.deepEqual([...selectAllArchivedSessions([session('a'), session('b')])], ['a', 'b']);
});

test('keeps failed IDs selected after partial deletion', () => {
  assert.deepEqual([...reconcileBulkDeletion(new Set(['a', 'b']), new Set(['a']))], ['b']);
});
```

- [ ] **Step 2: Run RED test**

Run: `ELECTRON_RUN_AS_NODE=1 ./node_modules/.bin/electron ./node_modules/tsx/dist/cli.mjs --test --import ./src/__tests__/unit/setup.ts src/__tests__/unit/archive-selection.test.ts`

Expected: FAIL because archive-selection helpers do not exist.

- [ ] **Step 3: Implement minimal pure helpers**

```ts
export function reconcileBulkDeletion(selected: Set<string>, deleted: Set<string>): Set<string> {
  return new Set([...selected].filter((id) => !deleted.has(id)));
}
```

Implement toggle and select-all with new `Set` instances to keep React state immutable.

- [ ] **Step 4: Run GREEN test**

Run the Step 2 command.

Expected: PASS.

### Task 2: Archives selection mode and confirmed batch action

**Files:**
- Modify: `src/components/settings/ArchiveSection.tsx`
- Modify: `src/i18n/en.ts`
- Modify: `src/i18n/zh.ts`

**Interfaces:**
- Consumes selection helpers from Task 1.
- Uses `DELETE /api/chat/sessions/:id` for each selected ID.

- [ ] **Step 1: Add selection state and actions**

Use `selectionMode`, `selectedSessionIds`, `bulkDeleting`, and `bulkDeleteOpen`. Provide Select, Select all, Cancel, and Delete selected controls. Per-row restore/delete actions are replaced by checkboxes in selection mode.

- [ ] **Step 2: Implement one confirmed batch delete**

```ts
const results = await Promise.all(selectedIds.map(async (id) => ({
  id,
  deleted: (await fetch(`/api/chat/sessions/${id}`, { method: 'DELETE' })).ok,
})));
const deleted = new Set(results.filter((result) => result.deleted).map((result) => result.id));
setSessions((current) => current.filter((session) => !deleted.has(session.id)));
setSelectedSessionIds((current) => reconcileBulkDeletion(current, deleted));
```

Keep failed IDs selected and set a translated error message when `deleted.size !== selectedIds.length`.

- [ ] **Step 3: Add translations**

Add English and Chinese keys for Select, Select all, Cancel selection, selected count, Delete selected, bulk confirmation title/description, and partial-deletion failure.

- [ ] **Step 4: Run checks**

Run: `npm run typecheck && npm run lint:colors && git diff --check`

Expected: all commands exit 0.

### Task 3: Regression verification

**Files:**
- Test: `src/__tests__/unit/archive-selection.test.ts`

- [ ] **Step 1: Run complete unit suite**

Run: `ELECTRON_RUN_AS_NODE=1 ./node_modules/.bin/electron ./node_modules/tsx/dist/cli.mjs --test --test-reporter=dot --import ./src/__tests__/unit/setup.ts src/__tests__/unit/*.test.ts`

Expected: exit code 0.

- [ ] **Step 2: Review staged and unstaged diff**

Run: `git diff --check && git status --short`

Expected: no whitespace errors and only archive feature files are changed.
