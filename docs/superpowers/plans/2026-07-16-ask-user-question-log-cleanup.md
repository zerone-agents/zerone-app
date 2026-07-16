# AskUserQuestion Log Cleanup Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Remove routine AskUserQuestion lifecycle logging without changing question delivery or resolution.

**Architecture:** Keep the existing registry and SSE data flow intact. Delete only normal-path `console.log` calls from the agent client and question registry, then use a static unit test to prevent diagnostic markers from returning.

**Tech Stack:** TypeScript, Node.js built-in test runner, Next.js application code.

## Global Constraints

- Preserve question registration, pending-question accounting, SSE delivery, and answer resolution.
- Do not print question text, option data, or answers during normal execution.
- Keep existing error handling unchanged.

---

### Task 1: Remove routine AskUserQuestion lifecycle logs

**Files:**
- Modify: `src/lib/agent-client.ts:249-296`
- Modify: `src/lib/question-registry.ts:47-48,87-88`
- Create: `src/__tests__/unit/ask-user-question-log-cleanup.test.ts`

**Interfaces:**
- Consumes: `handleAskUserQuestion()` in `src/lib/agent-client.ts` and registry question lifecycle functions in `src/lib/question-registry.ts`.
- Produces: The same question registration, SSE event, pending answer, and resolution behavior with no routine console diagnostics.

- [ ] **Step 1: Write the failing test**

Create `src/__tests__/unit/ask-user-question-log-cleanup.test.ts`:

```ts
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const agentClientSource = readFileSync('src/lib/agent-client.ts', 'utf8');
const questionRegistrySource = readFileSync('src/lib/question-registry.ts', 'utf8');

test('AskUserQuestion lifecycle does not emit routine logs', () => {
  assert.doesNotMatch(agentClientSource, /ASKUSERQUESTION HANDLER TRIGGERED/);
  assert.doesNotMatch(agentClientSource, /USER ANSWER RECEIVED/);
  assert.doesNotMatch(questionRegistrySource, /\[registry\] Question registered/);
  assert.doesNotMatch(questionRegistrySource, /\[registry\] Question resolved/);
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run `npm run test:unit`. Expected: the new test fails because the diagnostic markers are present.

- [ ] **Step 3: Write the minimal implementation**

Remove the normal-path `console.log` calls that emit the two boxed agent-client diagnostics, the user-question SSE/wait lines, and the registry registration, pending-count, resolution, and answer lines. Do not change function arguments, return values, promise resolution, SSE payloads, or registry map operations.

- [ ] **Step 4: Run verification**

Run `npm run test:unit`, `npm run typecheck`, and `git diff --check`. Expected: all tests pass, TypeScript exits with code 0, and diff check produces no output.

- [ ] **Step 5: Commit**

Run `git add src/lib/agent-client.ts src/lib/question-registry.ts src/__tests__/unit/ask-user-question-log-cleanup.test.ts` and `git commit -m "chore: silence question lifecycle logs"`.
