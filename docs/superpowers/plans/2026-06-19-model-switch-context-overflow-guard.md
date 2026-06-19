# Model-Switch Context Overflow Guard — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Before switching to a model whose context window is smaller than the current conversation's token usage + a 20K buffer, show an advisory dialog suggesting `/compact`; the user can cancel or switch anyway. The app performs no proactive action.

**Architecture:** A pure helper `isContextOverflowRisk(used, targetWindow, buffer=20_000)` decides whether to warn. `ModelSelectorDropdown` (the switch trigger) calls it in `handleModelSelect`, looks up the target window from the `providerGroups` it already receives, and shows a local `AlertDialog` instead of switching immediately. `MessageInput` computes the current absolute usage via the existing `useContextUsage` hook and passes `currentUsedTokens` down. No DB, no streaming-state checks, no auto-compact.

**Tech Stack:** Next.js (App Router), React 19, TypeScript, radix `AlertDialog`, `node:test`.

**Spec:** `docs/superpowers/specs/2026-06-19-model-switch-context-overflow-guard-design.md`

**Repo conventions (from AGENTS.md):**
- Pre-commit hook runs lint-staged → `tsc --noEmit` → `tsx --test`. Run `npm run typecheck` and `npm run lint` as you go.
- Single unit test: `npx tsx --test src/__tests__/unit/<file>.test.ts` (safe here — no `better-sqlite3`).
- Import order: `'use client'` → React → third-party → internal components → internal lib/hooks → `import type`.
- Business components: use `@/components/ui/*` (the AlertDialog is from there — OK). No `lucide-react`. No native `<button>`.
- i18n: keep `src/i18n/en.ts` and `zh.ts` in sync.
- No code comments unless asked. No `eslint-disable`. No `any`.
- **Commit discipline:** Per AGENTS.md, do not commit unless the user explicitly asks. Keep changes ready; commit only on approval.

---

## File Structure

| File | Responsibility | Action |
|------|----------------|--------|
| `src/lib/model-switch-guard.ts` | Pure `isContextOverflowRisk(...)` threshold check (no React) | Create |
| `src/__tests__/unit/model-switch-guard.test.ts` | Unit tests for the helper (boundary cases) | Create |
| `src/i18n/en.ts` + `src/i18n/zh.ts` | New `modelSwitch.*` keys | Modify |
| `src/components/chat/ModelSelectorDropdown.tsx` | Add `currentUsedTokens` prop; extract `doSwitch`; guard in `handleModelSelect`; advisory `AlertDialog` | Modify |
| `src/components/chat/MessageInput.tsx` | Compute `usage.used` via `useContextUsage`; pass to dropdown | Modify |

**Unchanged:** `useContextUsage.ts`, `ContextUsageIndicator.tsx`, model-state owners (`ChatView`, `chat/page.tsx`), cron model selectors, DB.

---

## Task 1: Pure `isContextOverflowRisk` helper + tests

**Files:**
- Create: `src/lib/model-switch-guard.ts`
- Create: `src/__tests__/unit/model-switch-guard.test.ts`

- [ ] **Step 1: Write the failing test**

Create `src/__tests__/unit/model-switch-guard.test.ts`:

```typescript
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { isContextOverflowRisk } from '../../lib/model-switch-guard';

describe('isContextOverflowRisk', () => {
  it('returns true when used + buffer exceeds the target window', () => {
    assert.equal(isContextOverflowRisk(190_000, 200_000), true);
  });

  it('returns false when used + buffer is under the target window', () => {
    assert.equal(isContextOverflowRisk(100_000, 200_000), false);
  });

  it('returns false at exact equality (strict >)', () => {
    assert.equal(isContextOverflowRisk(180_000, 200_000), false);
  });

  it('honors a custom buffer', () => {
    assert.equal(isContextOverflowRisk(190_000, 200_000, 5_000), false);
    assert.equal(isContextOverflowRisk(190_000, 200_000, 20_000), true);
  });

  it('returns false when usedTokens is undefined/null', () => {
    assert.equal(isContextOverflowRisk(undefined, 200_000), false);
    assert.equal(isContextOverflowRisk(null, 200_000), false);
  });

  it('returns false when targetContextWindow is undefined/null', () => {
    assert.equal(isContextOverflowRisk(190_000, undefined), false);
    assert.equal(isContextOverflowRisk(190_000, null), false);
  });

  it('returns false when both are undefined', () => {
    assert.equal(isContextOverflowRisk(undefined, undefined), false);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx tsx --test src/__tests__/unit/model-switch-guard.test.ts`
Expected: FAIL — `Cannot find module '../../lib/model-switch-guard'`.

- [ ] **Step 3: Implement the helper**

Create `src/lib/model-switch-guard.ts`:

```typescript
export function isContextOverflowRisk(
  usedTokens: number | undefined | null,
  targetContextWindow: number | undefined | null,
  bufferTokens = 20_000,
): boolean {
  if (usedTokens == null || targetContextWindow == null) return false;
  return usedTokens + bufferTokens > targetContextWindow;
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npx tsx --test src/__tests__/unit/model-switch-guard.test.ts`
Expected: PASS (7 tests).

- [ ] **Step 5: Verify typecheck**

Run: `npm run typecheck`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add src/lib/model-switch-guard.ts src/__tests__/unit/model-switch-guard.test.ts
git commit -m "feat(chat): add isContextOverflowRisk guard helper"
```

---

## Task 2: i18n keys (en + zh)

`TranslationKey` is derived from the keys of `src/i18n/en.ts`, so adding keys there makes them type-safe to use in Task 3.

**Files:**
- Modify: `src/i18n/en.ts` (add after the `compact.*` block, around line 719)
- Modify: `src/i18n/zh.ts` (matching location)

- [ ] **Step 1: Add English keys**

In `src/i18n/en.ts`, immediately after the `'compact.confirmDescription'` line (around line 719), add:

```typescript
  'modelSwitch.warningTitle': 'Context may exceed this model',
  'modelSwitch.warningDescription': 'Current token usage is close to {model}\'s context window. Consider running /compact first, otherwise the conversation may not continue.',
  'modelSwitch.switchAnyway': 'Switch anyway',
```

- [ ] **Step 2: Add Chinese keys**

In `src/i18n/zh.ts`, immediately after the matching `'compact.confirmDescription'` line, add:

```typescript
  'modelSwitch.warningTitle': '上下文可能超出该模型',
  'modelSwitch.warningDescription': '当前 Token 用量接近 {model} 的上下文窗口。建议先使用 /compact 压缩，否则可能无法继续对话。',
  'modelSwitch.switchAnyway': '仍要切换',
```

- [ ] **Step 3: Verify typecheck**

Run: `npm run typecheck`
Expected: PASS. (If a key is missing in one file, the type derivation from `en.ts` won't error — both files are plain `Record<string,string>`-style objects — but confirm no syntax errors.)

- [ ] **Step 4: Commit**

```bash
git add src/i18n/en.ts src/i18n/zh.ts
git commit -m "feat(i18n): add modelSwitch context-overflow warning keys"
```

---

## Task 3: Guard + advisory dialog in `ModelSelectorDropdown`

**Files:**
- Modify: `src/components/chat/ModelSelectorDropdown.tsx`

- [ ] **Step 1: Add imports**

At the top of `src/components/chat/ModelSelectorDropdown.tsx`:

1. Add `import { isContextOverflowRisk } from '@/lib/model-switch-guard';` in the internal-lib import group (after the `cn` import, before the type imports — keep import order: React → third-party → internal components → internal lib/hooks → types).
2. Add the AlertDialog imports in the internal-components group (after the `@/components/patterns` import block):

```typescript
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
```

- [ ] **Step 2: Add the `currentUsedTokens` prop**

In the `ModelSelectorDropdownProps` interface (around line 28), add a new prop:

```typescript
  /** Current absolute token usage of the conversation; used to guard switches to smaller-context models. */
  currentUsedTokens?: number;
```

Destructure it in the component params (around line 41-50), alongside the other props.

- [ ] **Step 3: Extract `doSwitch` and add `pendingSwitch` state**

Add state near the other `useState` calls (after `modelSearch`):

```typescript
  const [pendingSwitch, setPendingSwitch] = useState<{ providerId: string; modelValue: string } | null>(null);
```

Replace the existing `handleModelSelect` (lines 81-88) with a `doSwitch` helper + a guarding `handleModelSelect`:

```typescript
  const doSwitch = useCallback((providerId: string, modelValue: string) => {
    onModelChange?.(modelValue);
    onProviderModelChange?.(providerId, modelValue);
    localStorage.setItem('yione:last-model', modelValue);
    localStorage.setItem('yione:last-provider-id', providerId);
    setModelMenuOpen(false);
    setModelSearch('');
  }, [onModelChange, onProviderModelChange]);

  const handleModelSelect = useCallback((providerId: string, modelValue: string) => {
    const targetModel = providerGroups
      .find((g) => g.provider_id === providerId)
      ?.models.find((m) => m.value === modelValue);
    if (isContextOverflowRisk(currentUsedTokens, targetModel?.contextWindow)) {
      setPendingSwitch({ providerId, modelValue });
      setModelMenuOpen(false);
      setModelSearch('');
      return;
    }
    doSwitch(providerId, modelValue);
  }, [providerGroups, currentUsedTokens, doSwitch]);
```

- [ ] **Step 4: Add the advisory AlertDialog**

Immediately before the closing `</div>` of the root container (after the `{modelMenuOpen && (...)}` block, around line 177), add:

```typescript
      <AlertDialog open={!!pendingSwitch} onOpenChange={(open) => { if (!open) setPendingSwitch(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t('modelSwitch.warningTitle' as TranslationKey)}</AlertDialogTitle>
            <AlertDialogDescription>
              {t('modelSwitch.warningDescription' as TranslationKey, {
                model: pendingSwitch
                  ? (providerGroups
                      .find((g) => g.provider_id === pendingSwitch.providerId)
                      ?.models.find((m) => m.value === pendingSwitch.modelValue)?.label ?? pendingSwitch.modelValue)
                  : '',
              })}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t('common.cancel')}</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                if (pendingSwitch) {
                  doSwitch(pendingSwitch.providerId, pendingSwitch.modelValue);
                  setPendingSwitch(null);
                }
              }}
            >
              {t('modelSwitch.switchAnyway' as TranslationKey)}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
```

- [ ] **Step 5: Verify typecheck + lint**

Run: `npm run typecheck && npm run lint`
Expected: PASS. (If lint flags `pendingSwitch` reassignment inside `onClick`, that's fine — it's a state setter call, not a direct mutation.)

- [ ] **Step 6: Commit**

```bash
git add src/components/chat/ModelSelectorDropdown.tsx
git commit -m "feat(chat): warn before switching to a smaller-context model"
```

---

## Task 4: Pass current usage from `MessageInput`

**Files:**
- Modify: `src/components/chat/MessageInput.tsx`

- [ ] **Step 1: Import `useContextUsage`**

Add to the internal-hooks import group (after the `useTranslation` import):

```typescript
import { useContextUsage } from '@/hooks/useContextUsage';
```

- [ ] **Step 2: Compute usage**

Inside the `MessageInput` component body (after `currentModelOption` is available — i.e. after the `useProviderModels` destructure around line 178, and near where `currentModelMeta` is defined around line 381), add:

```typescript
  const usage = useContextUsage(
    messages ?? [],
    modelName,
    streamSnapshot,
    currentModelOption?.contextWindow,
  );
```

Place it before the `return` / before the JSX that renders `<ModelSelectorDropdown>`. It must be called unconditionally (it is a hook), so guard `messages` with `?? []` rather than conditionally calling.

- [ ] **Step 3: Pass the prop to the dropdown**

In the `<ModelSelectorDropdown>` JSX (around line 500-509), add the `currentUsedTokens` prop:

```typescript
                <ModelSelectorDropdown
                  currentModelValue={currentModelValue}
                  currentProviderIdValue={currentProviderIdValue}
                  providerGroups={providerGroups}
                  modelOptions={modelOptions}
                  onModelChange={onModelChange}
                  onProviderModelChange={onProviderModelChange}
                  globalDefaultModel={globalDefaultModel}
                  globalDefaultProvider={globalDefaultProvider}
                  currentUsedTokens={usage.used}
                />
```

- [ ] **Step 4: Verify typecheck + lint + unit suite**

Run: `npm run typecheck && npm run lint && npm run test:unit`
Expected: PASS (all existing tests + the 7 new helper tests).

- [ ] **Step 5: Commit**

```bash
git add src/components/chat/MessageInput.tsx
git commit -m "feat(chat): feed current token usage into model-switch guard"
```

---

## Task 5: Manual / smoke verification

**Files:** none (runtime verification)

- [ ] **Step 1: Start the dev server**

Run: `npm run dev`
Open: `http://localhost:3000`

- [ ] **Step 2: Build a conversation with high token usage**

On a large-context model (e.g. a 1M model), hold a multi-turn conversation until the context-usage indicator shows usage well above ~200K tokens.

- [ ] **Step 3: Switch to a small-context model**

Open the model selector and pick a 200K model. Expected: the advisory dialog appears, showing the target model's name, suggesting `/compact`, with [Cancel] and [Switch anyway].

- [ ] **Step 4: Verify both actions**

- Click **Cancel** → dialog closes, model does NOT change.
- Re-open the selector, pick the small-context model again, click **Switch anyway** → model switches (selector label updates).

- [ ] **Step 5: Verify no false positive**

Switch from the large-context model to another large-context model (or switch on a fresh conversation). Expected: NO dialog; switch is immediate.

---

## Self-Review (completed by plan author)

**Spec coverage:**
- Pure helper `isContextOverflowRisk` with buffer default 20K → Task 1 ✓
- Boundary: undefined/null target or used → false; strict `>` → Task 1 tests ✓
- i18n `modelSwitch.*` keys (en + zh) → Task 2 ✓
- Guard inside `ModelSelectorDropdown`, target window from `providerGroups`, `doSwitch` extraction, advisory AlertDialog, [Cancel]/[Switch anyway] → Task 3 ✓
- `MessageInput` computes `usage.used` and passes `currentUsedTokens` → Task 4 ✓
- No proactive action / no auto-switch / no auto-compact → design + Task 3 (cancel = no-op, switch anyway = normal switch) ✓
- Target lookup miss → unknown window → `isContextOverflowRisk` returns false → no dialog → Task 3 + Task 1 ✓
- Cron selectors / DB / `useContextUsage` / `ContextUsageIndicator` unchanged → File Structure ✓

**Placeholder scan:** None — every code step contains complete code.

**Type/name consistency:** `isContextOverflowRisk(usedTokens, targetContextWindow, bufferTokens)` signature matches across Task 1 (def) and Task 3 (call). `currentUsedTokens` prop name matches between Task 3 (declared) and Task 4 (passed). `doSwitch(providerId, modelValue)` consistent. `pendingSwitch: { providerId, modelValue }` shape consistent. i18n key `modelSwitch.warningDescription` interpolated with `{model}` matches the en/zh strings.
