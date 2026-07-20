# Global Default Model Selection ID Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Persist and resolve the global default model by its exact provider-local selection ID while using its model ID only for runtime calls.

**Architecture:** Store provider, selection, and model separately. Catalogue consumers validate all three before using a global default; ambiguous legacy settings are cleared rather than inferred.

**Tech Stack:** TypeScript, Next.js/React, SQLite settings, Node test runner.

## Global Constraints

- `selectionId` is catalogue/persistence identity; `modelId` is the LLM/API name.
- Never infer an alias from a shared `modelId`.
- Clear stale or legacy explicit defaults; do not remap them.
- Preserve existing session-level `model_selection_id` behavior.

---

### Task 1: Persist global selection identity

**Files:**
- Modify: `src/types/index.ts:422-425`
- Modify: `src/lib/db/providers.ts:85-111`
- Modify: `src/lib/provider-service.ts:241-251`
- Modify: `src/hooks/useProviderMutations.ts:61-72`
- Test: `src/__tests__/unit/provider-service.test.ts`

**Interfaces:** Adds `ProviderOptions.default_model_selection_id?: string` and changes `setDefaultModel` to `(modelId, selectionId, providerId)`.

- [ ] **Step 1: Write failing persistence test**

```ts
it('stores the global default selection ID with its model and provider', () => {
  setDefaultModel('kimi-k3', 'kimi-k3-2', 'provider-a');
  assert.deepEqual(getOptions('__global__'), {
    default_model: 'kimi-k3',
    default_model_selection_id: 'kimi-k3-2',
    default_model_provider: 'provider-a',
  });
});
```

- [ ] **Step 2: Verify red** — run `npm test -- src/__tests__/unit/provider-service.test.ts`; expected failure: no `default_model_selection_id`.
- [ ] **Step 3: Implement minimal storage**

```ts
default_model_selection_id?: string;
if (options.default_model_selection_id !== undefined) {
  setSetting('global_default_model_selection_id', options.default_model_selection_id);
}
```

Return this option from global reads and include it in the client mutation payload.
- [ ] **Step 4: Verify green** — run `npm test -- src/__tests__/unit/provider-service.test.ts`; expected PASS.
- [ ] **Step 5: Commit** — stage the five listed files and commit `feat: persist global model selection ID`.

### Task 2: Resolve exact aliases and clear invalid defaults

**Files:**
- Modify: `src/lib/provider-catalog-client.ts:8-15, 82-121`
- Modify: `src/lib/provider-resolver.ts:181-215`
- Modify: `src/lib/provider-service.ts:203-224`
- Modify: `src/components/layout/resolve-default-model.ts:17-30`
- Test: `src/__tests__/unit/provider-catalog-client.test.ts`
- Test: `src/__tests__/unit/provider-resolver.test.ts`

**Interfaces:** Consumes all three `default_model*` options and returns the exact entry's `model` and `model_selection_id` for new chats.

- [ ] **Step 1: Write failing tests**

```ts
it('uses the saved selection ID when aliases share a model ID', async () => {
  assert.deepEqual(await bootstrapDefaultProvider(), {
    model: 'kimi-k3', provider_id: 'builtin-id', model_selection_id: 'kimi-k3-2',
  });
});
it('clears a legacy default without a selection ID instead of choosing an alias', async () => {
  await bootstrapDefaultProvider();
  assert.deepEqual(lastOptionsPut, {
    default_model: '', default_model_selection_id: '', default_model_provider: '',
  });
});
```

- [ ] **Step 2: Verify red** — run `npm test -- src/__tests__/unit/provider-catalog-client.test.ts src/__tests__/unit/provider-resolver.test.ts`; expected failure: current code matches only `model.value`.
- [ ] **Step 3: Implement exact validation**

```ts
const configured = defaultGroup?.models.find((entry) => (
  entry.selectionId === globalDefaultSelectionId && entry.value === globalDefaultModel
));
```

If a configured default is missing, clear all three fields via the options endpoint. Apply equivalent validation in the resolver and pass only the matched entry's `modelId` to the runtime. Make the layout helper apply the same exact `selectionId` match so navigation cannot revive an ambiguous `modelId` default.
- [ ] **Step 4: Verify green** — re-run the focused tests; expected PASS.
- [ ] **Step 5: Commit** — stage the five listed files and commit `fix: resolve global defaults by selection ID`.

### Task 3: Update Settings selection and cleanup paths

**Files:**
- Modify: `src/components/settings/ProviderManager.tsx:52-60, 86-101, 201-220, 251-276`
- Modify: `src/hooks/useProviderModels.ts:14-32, 61-65`
- Modify: `src/lib/db/sessions.ts:155-165`
- Test: `src/__tests__/unit/model-selector-selection.test.ts`

**Interfaces:** Settings select values are `providerId::selectionId`; lookup derives `modelId` from the matching catalogue entry.

- [ ] **Step 1: Write failing identity test**

```ts
it('distinguishes default choices that share a model ID', () => {
  assert.notEqual(
    optionKey('provider-a', { value: 'kimi-k3', selectionId: 'kimi-k3' }),
    optionKey('provider-a', { value: 'kimi-k3', selectionId: 'kimi-k3-2' }),
  );
});
```

- [ ] **Step 2: Verify red** — run `npm test -- src/__tests__/unit/model-selector-selection.test.ts`; expected failure: Settings serializes `providerId::modelId`.
- [ ] **Step 3: Implement Settings persistence**

```ts
const selected = group.models.find((entry) => entry.selectionId === selectionId);
await mutations.updateOptions('__global__', {
  default_model: selected.value,
  default_model_selection_id: selected.selectionId,
  default_model_provider: providerId,
  legacy_default_provider_id: providerId,
});
```

Use selection ID when showing the current selection. Auto selection, provider deletion, and default-provider reset must clear model, selection ID, and provider together.
- [ ] **Step 4: Verify green** — re-run the focused test; expected PASS.
- [ ] **Step 5: Commit** — stage the four listed files and commit `fix: select exact global model aliases`.

### Task 4: Verify regressions

- [ ] **Step 1: Run targeted suite** — `npm test -- src/__tests__/unit/provider-catalog-client.test.ts src/__tests__/unit/provider-service.test.ts src/__tests__/unit/provider-resolver.test.ts src/__tests__/unit/model-selector-selection.test.ts src/__tests__/unit/session-model-selection.test.ts`; expected zero failures.
- [ ] **Step 2: Typecheck** — `npm run typecheck`; expected exit 0.
- [ ] **Step 3: Inspect final changes** — `git diff --check && git status --short`; expected no whitespace errors and only intentional files.
