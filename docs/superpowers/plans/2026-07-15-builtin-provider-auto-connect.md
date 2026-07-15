# Builtin Provider Auto-connect Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Initialize Zerone Working Plan as the default builtin provider when a fresh database first reads provider or model data.

**Architecture:** Keep initialization in `ensureProviderExists()` and make provider query functions call it before reading rows. The initializer remains idempotent: it only creates a provider when no provider exists, then records that provider as the default.

**Tech Stack:** TypeScript, better-sqlite3, node:test, Electron test runner.

## Global Constraints

- Preserve existing provider and default-model settings.
- Do not add network calls to provider initialization.
- Use `node:test` and `node:assert/strict` tests in `src/__tests__/unit`.
- Run `npm run test:unit`, `npm run typecheck`, `npm run lint`, and `git diff --check` before completion.

---

### Task 1: Cover first-read initialization

**Files:**
- Modify: `src/__tests__/unit/provider-service.test.ts`
- Modify: `src/lib/provider-service.ts`

**Interfaces:**
- Consumes: `getProviders(): ApiProvider[]`, `getAllModelGroups(): ProviderModelGroup[]`, `getDefaultProviderId(): string | undefined`
- Produces: Query functions that return an automatically-created builtin provider and a corresponding model group for an empty database.

- [ ] **Step 1: Write the failing test**

```ts
it('initializes the builtin provider as default when providers are first read', () => {
  seedBuiltinPreset();

  const providers = getProviders();

  assert.equal(providers.length, 1);
  assert.equal(providers[0].is_builtin, 1);
  assert.equal(providers[0].preset_key, 'zerone-working-plan');
  assert.equal(getDefaultProviderId(), providers[0].id);
});

it('initializes builtin models when model groups are first read', () => {
  seedBuiltinPreset();

  const groups = getAllModelGroups();

  assert.equal(groups.length, 1);
  assert.equal(groups[0].models[0].value, 'zerone-model');
});
```

- [ ] **Step 2: Run the focused test to verify it fails**

Run: `npm run test:unit -- src/__tests__/unit/provider-service.test.ts`

Expected: the first-read assertions fail because `getProviders()` and `getAllModelGroups()` only read existing database rows.

- [ ] **Step 3: Implement the minimal initialization path**

```ts
export function getProviders(): ApiProvider[] {
  ensureProviderExists();
  return getAllProviders().map(mergeBuiltinProvider);
}

export function ensureProviderExists(): void {
  if (getAllProviders().length !== 0) return;
  const builtinPreset = getVendorPresets().find((preset) => preset.builtin);
  if (!builtinPreset) return;
  const provider = createFromPreset(builtinPreset.key);
  setDefaultProviderId(provider.id);
}
```

`getAllModelGroups()` invokes `ensureProviderExists()` before its first provider query.

- [ ] **Step 4: Run the focused test to verify it passes**

Run: `npm run test:unit -- src/__tests__/unit/provider-service.test.ts`

Expected: all provider-service tests pass.

- [ ] **Step 5: Run regression verification**

Run: `npm run test:unit && npm run typecheck && npm run lint && git diff --check`

Expected: all commands exit successfully.

- [ ] **Step 6: Commit when requested**

```bash
git add src/lib/provider-service.ts src/__tests__/unit/provider-service.test.ts docs/superpowers/specs/2026-07-15-builtin-provider-auto-connect-design.md docs/superpowers/plans/2026-07-15-builtin-provider-auto-connect.md
git commit -m "fix: auto-connect builtin provider on first load"
```
