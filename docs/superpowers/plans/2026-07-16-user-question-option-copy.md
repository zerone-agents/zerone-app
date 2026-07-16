# AskUserQuestion Option Text Selection Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let users select and copy AskUserQuestion option text while preserving the option button's normal arrow cursor and selection behavior.

**Architecture:** The option remains the existing `Button`; only its nested text wrapper receives Tailwind's `select-text` utility. No event handlers or option-state logic change, so clicks and keyboard option selection continue to use the existing button behavior.

**Tech Stack:** React 19, TypeScript, Tailwind CSS, node:test.

## Global Constraints

- Apply `select-text` to the option text wrapper only.
- Do not add `cursor-text`; the button must retain the normal arrow cursor.
- Do not change option labels, descriptions, selected-state logic, submit behavior, or keyboard selection.

---

### Task 1: Make AskUserQuestion option text selectable

**Files:**
- Modify: `src/components/chat/UserQuestionPanel.tsx:117-123`
- Modify: `src/__tests__/unit/user-question-option-copy.test.ts`

**Interfaces:**
- Consumes: the existing option text wrapper `<span className="flex flex-col">` in `OptionsQuestion`.
- Produces: selectable option label and description text while the enclosing `Button` remains unchanged.

- [ ] **Step 1: Write the failing test**

Create `src/__tests__/unit/user-question-option-copy.test.ts`:

```ts
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

test('makes AskUserQuestion option text selectable without changing the button cursor', () => {
  const source = readFileSync('src/components/chat/UserQuestionPanel.tsx', 'utf8');

  assert.match(source, /<span className="flex flex-col select-text">/);
  assert.doesNotMatch(source, /cursor-text/);
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run:

```bash
ELECTRON_RUN_AS_NODE=1 ./node_modules/.bin/electron ./node_modules/tsx/dist/cli.mjs --test --import ./src/__tests__/unit/setup.ts src/__tests__/unit/user-question-option-copy.test.ts
```

Expected: FAIL because the option text wrapper does not yet include `select-text`.

- [ ] **Step 3: Write the minimal implementation**

Change the option text wrapper in `src/components/chat/UserQuestionPanel.tsx`:

```tsx
<span className="flex flex-col select-text">
  <span>{opt.label}</span>
  {opt.description && (
    <span className="text-xs font-normal text-muted-foreground">
      {opt.description}
    </span>
  )}
</span>
```

- [ ] **Step 4: Run focused verification**

Run:

```bash
ELECTRON_RUN_AS_NODE=1 ./node_modules/.bin/electron ./node_modules/tsx/dist/cli.mjs --test --import ./src/__tests__/unit/setup.ts src/__tests__/unit/user-question-option-copy.test.ts
npm run typecheck
npm run lint
```

Expected: focused test passes, TypeScript reports no errors, and ESLint reports no errors.

- [ ] **Step 5: Run full verification**

Run:

```bash
npm run test
git diff --check
```

Expected: all unit tests pass and the diff has no whitespace errors.

- [ ] **Step 6: Commit**

```bash
git add src/components/chat/UserQuestionPanel.tsx src/__tests__/unit/user-question-option-copy.test.ts
git commit -m "fix: allow copying user question option text"
```

## Self-Review

- Spec coverage: Task 1 applies selectable text only to the option wrapper, preserves the arrow cursor by omitting `cursor-text`, and leaves option state and submission behavior untouched.
- Placeholder scan: no placeholders or deferred steps.
- Type consistency: the plan modifies existing JSX only and adds a standalone source-level `node:test` regression test.
