# New Chat Provider Bootstrap Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Eliminate the first-install provider availability race in New Chat.

**Architecture:** A client-side helper synchronizes the catalog before resolving the default provider and model. New Chat consumes that helper as its single initialization source and derives send readiness from the resolved selection.

**Tech Stack:** Next.js App Router, React 19, TypeScript, node:test.

## Global Constraints

- Keep remote catalog synchronization best-effort so existing local providers still work offline.
- Do not use `/api/setup` as the New Chat send-readiness source.
- Maintain strict TypeScript and use `node:test` with `node:assert/strict`.

---

### Task 1: Test and add a default-provider bootstrap helper

**Files:**
- Modify: `src/lib/provider-catalog-client.ts`
- Modify: `src/__tests__/unit/provider-catalog-client.test.ts`

**Interfaces:**
- Produces: `bootstrapDefaultProvider(): Promise<{ model: string; provider_id: string; model_selection_id: string }>`.

- [ ] **Step 1: Write the failing test**

```ts
const selection = await bootstrapDefaultProvider();
assert.deepEqual(selection, {
  model: 'GLM-5-Turbo',
  provider_id: 'builtin-id',
  model_selection_id: 'GLM-5-Turbo',
});
assert.deepEqual(calls, ['sync', 'models', 'options']);
```

- [ ] **Step 2: Run the focused unit test and verify it fails because the helper is missing**

Run: `npx tsx --test src/__tests__/unit/provider-catalog-client.test.ts`

- [ ] **Step 3: Implement the minimal helper**

```ts
await syncProviderCatalogRemotely();
const [modelsRes, globalRes] = await Promise.all([
  fetch('/api/providers/models'),
  fetch('/api/providers/options?providerId=__global__'),
]);
// Resolve an explicit valid global default, otherwise the first model group.
```

- [ ] **Step 4: Run the focused unit test and verify it passes**

Run: `npm run test:unit -- src/__tests__/unit/provider-catalog-client.test.ts`

### Task 2: Make New Chat consume bootstrap state

**Files:**
- Modify: `src/app/chat/page.tsx`
- Test: `src/__tests__/unit/new-chat-provider-bootstrap.test.ts`

**Interfaces:**
- Consumes: `bootstrapDefaultProvider()` from `src/lib/provider-catalog-client.ts`.

- [ ] **Step 1: Write a failing source-level regression test**

```ts
assert.match(source, /bootstrapDefaultProvider\(\)/);
assert.doesNotMatch(source, /fetch\('\/api\/setup'\)/);
```

- [ ] **Step 2: Run the focused test and verify it fails**

Run: `npx tsx --test src/__tests__/unit/new-chat-provider-bootstrap.test.ts`

- [ ] **Step 3: Replace independent setup/model effects with one bootstrap effect**

```ts
bootstrapDefaultProvider().then((selection) => {
  setCurrentModel(selection.model);
  setCurrentProviderId(selection.provider_id);
  setCurrentModelSelectionId(selection.model_selection_id);
  setHasProvider(Boolean(selection.provider_id && selection.model));
  setModelReady(true);
});
```

- [ ] **Step 4: Run focused and full relevant tests**

Run: `npm run test:unit -- src/__tests__/unit/provider-catalog-client.test.ts src/__tests__/unit/new-chat-provider-bootstrap.test.ts`

### Task 3: Verify integration quality

**Files:**
- Modify: `docs/superpowers/specs/2026-07-20-new-chat-provider-bootstrap-design.md`

- [ ] **Step 1: Run static checks**

Run: `npm run typecheck && npm run lint`

- [ ] **Step 2: Run the unit suite**

Run: `npm run test:unit`

- [ ] **Step 3: Review the final diff and commit intentionally**

```bash
git add src/lib/provider-catalog-client.ts src/app/chat/page.tsx src/__tests__/unit/provider-catalog-client.test.ts src/__tests__/unit/new-chat-provider-bootstrap.test.ts docs/superpowers
git commit -m "fix: bootstrap providers before new chat sends"
```
