# Model-Switch Context Overflow Guard

**Date:** 2026-06-19
**Status:** Approved (design)
**Topic:** Warn the user before switching to a model whose context window is smaller than the current conversation's token usage (plus a buffer), advising them to `/compact` first.

## Problem

When a conversation has grown large on a high-context model (e.g. 1M tokens) and the user switches to a smaller-context model (e.g. 200K), the next request can overflow the target model's context window and the conversation may fail to continue. Today nothing warns the user before this happens.

## Goal

Intercept model selection in the chat composer. If `currentUsedTokens + 20_000 > targetModel.contextWindow`, show an **advisory** dialog suggesting the user run `/compact` first; let them either cancel or switch anyway.

## Non-Goals

- **No proactive actions.** The app does NOT trigger compact, does NOT auto-switch after compacting, and does NOT block the switch. The dialog is purely informational with a manual decision.
- **No streaming-state checks.** Switching affects the next message, not the active stream; the guard is concerned only with context size.
- **No coverage of non-conversation model selectors.** Cron task create/edit dialogs have their own model selectors and are out of scope (they configure future tasks, not live conversation context).
- **No persistence.** The guard is computed live from current usage; nothing is stored.

## Design Choice: Guard Inside `ModelSelectorDropdown`

The guard lives in `ModelSelectorDropdown` (where `handleModelSelect` fires) rather than hoisted to `MessageInput`, because:

- The dropdown already receives `providerGroups: ProviderModelGroup[]`, whose models (`ProviderModelEntry`) carry `contextWindow?` — the target window is directly reachable without re-deriving it in the parent.
- `ModelSelectorDropdown` is ~180 lines with headroom; `MessageInput` is already 571 lines (over the 500-line business-component limit), so adding logic there would worsen an existing debt.

The only thing the dropdown needs from the parent is the current absolute token usage, passed as a `currentUsedTokens?: number` prop.

Rejected alternatives:
- **Hoist to `MessageInput`** — keeps the dropdown dumb but requires re-deriving the target context window in the parent and adds to an already over-long file.
- **`useModelSwitchGuard` hook** — over-abstraction for a trivial threshold check (YAGNI).

## Data Flow

```
MessageInput
  usage = useContextUsage(messages, modelName, streamSnapshot, currentModelOption?.contextWindow)
        (usage.used = totalInputTokens + outputTokens — absolute token count, model-independent)
  <ModelSelectorDropdown currentUsedTokens={usage.used} providerGroups={...} ... />
       handleModelSelect(providerId, modelValue):
            targetCW = providerGroups[providerId].models[modelValue].contextWindow
            if isContextOverflowRisk(currentUsedTokens, targetCW):
                pendingSwitch = { providerId, modelValue }; open AlertDialog  (do NOT switch yet)
            else:
                doSwitch(providerId, modelValue)
       AlertDialog: [common.cancel]  /  [modelSwitch.switchAnyway → doSwitch(pendingSwitch)]
       doSwitch(p, m) = onModelChange(m) + onProviderModelChange(p, m) + localStorage + close menu
```

`usage.used` is the absolute token count of the conversation (model-independent), so comparing it against the target model's window is correct — the `ratio`/`contextWindow` fields of `useContextUsage` (which are current-model-relative) are not used by the guard.

## Change List

1. **`src/lib/model-switch-guard.ts`** (new, pure, no React) —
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

2. **`src/__tests__/unit/model-switch-guard.test.ts`** (new) — cases: exceeds → `true`; under → `false`; exact-equal (`used + buffer === target`) → `false`; `usedTokens` undefined → `false`; `targetContextWindow` undefined → `false`; both undefined → `false`.

3. **`src/components/chat/ModelSelectorDropdown.tsx`** —
   - Add prop `currentUsedTokens?: number`.
   - Extract the existing switch side-effects (the body of `handleModelSelect`) into `doSwitch(providerId: string, modelValue: string)`.
   - In `handleModelSelect`: look up the target `contextWindow` from `providerGroups` (find group by `provider_id`, model by `value`); if `isContextOverflowRisk(currentUsedTokens, targetCW)`, store `pendingSwitch = { providerId, modelValue }` in state and open the warning dialog **without** switching; otherwise call `doSwitch` directly.
   - Add an `AlertDialog` (reuse `@/components/ui/alert-dialog`, same shape as the compact confirm in `MessageInput.tsx:553`): title `modelSwitch.warningTitle`, description `modelSwitch.warningDescription` interpolated with the target model's label, footer `[common.cancel]` (clears `pendingSwitch`, no switch) and `[modelSwitch.switchAnyway]` (calls `doSwitch(pendingSwitch)` then clears it).

4. **`src/components/chat/MessageInput.tsx`** — call `useContextUsage(messages, modelName, streamSnapshot, currentModelOption?.contextWindow)` to obtain `usage`, and pass `currentUsedTokens={usage.used}` to `<ModelSelectorDropdown>`. `ContextUsageIndicator` is left unchanged (it keeps computing its own usage for display; the two `useMemo`s are cheap and serve distinct concerns).

5. **`src/i18n/en.ts` + `src/i18n/zh.ts`** — add keys:
   - `modelSwitch.warningTitle` — "Context may exceed this model" / "上下文可能超出该模型"
   - `modelSwitch.warningDescription` (interpolates `{model}`) — "Current token usage is close to {model}'s context window. Consider running /compact first, otherwise the conversation may not continue." / "当前 Token 用量接近 {model} 的上下文窗口。建议先使用 /compact 压缩，否则可能无法继续对话。"
   - `modelSwitch.switchAnyway` — "Switch anyway" / "仍要切换"
   - Cancel reuses `common.cancel`.

**Unchanged:** `useContextUsage.ts`, `ContextUsageIndicator.tsx`, `chat/route.ts`, all model-selection state owners (`ChatView`, `chat/page.tsx`), cron model selectors, DB.

## Boundary Handling

- **Target `contextWindow` unknown** (no value on the `ProviderModelEntry`) → `isContextOverflowRisk` returns `false` → switch proceeds with no dialog.
- **`currentUsedTokens` missing** (new conversation, no assistant usage yet, or `useContextUsage.hasData === false`) → `used` is `0`/absent → no dialog. (Passing `0` also yields no false positives since `0 + 20_000` won't exceed typical windows; but `undefined` is the expected value when there's no data, and the helper treats it as "no risk".)
- **Exact equality** (`used + 20_000 === targetContextWindow`) → no dialog (strict `>`).
- **Cancel** → clears `pendingSwitch`, performs no switch, menu already closed.
- **Switch anyway** → calls `doSwitch(pendingSwitch)` (identical path to a normal switch), then clears `pendingSwitch`.
- **Target model lookup miss** (providerId/modelValue not found in `providerGroups`) → treat as unknown context window → no dialog, switch directly.

## Testing

- **Unit — `isContextOverflowRisk` (`src/lib/model-switch-guard.ts`):** all boundary cases listed above (exceeds, under, exact-equal, each/both undefined).
- **Manual / smoke:** in dev, build a conversation whose `used` approaches a large-context model's window, then switch to a small-context model (e.g. 200K) — confirm the dialog appears, shows the target model name, and both Cancel and Switch Anyway behave correctly. Switching within the same/larger window must NOT show the dialog.

## Files Touched

- `src/lib/model-switch-guard.ts` (new)
- `src/__tests__/unit/model-switch-guard.test.ts` (new)
- `src/components/chat/ModelSelectorDropdown.tsx`
- `src/components/chat/MessageInput.tsx`
- `src/i18n/en.ts`
- `src/i18n/zh.ts`
