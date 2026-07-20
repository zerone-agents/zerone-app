# Theme Family Refresh Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make the Anthropic palette the default theme, add Slack/Twitter/Discord families, and migrate saved Anthropic selections safely.

**Architecture:** A pure normalization helper maps the retired `anthropic` ID to `default` at every persistence boundary. Theme appearance remains declarative JSON; the loader discovers and validates all families without hardcoded catalog entries.

**Tech Stack:** TypeScript, React, Electron, node:test, JSON theme families, Shiki/react-syntax-highlighter.

## Global Constraints

- `themes/default.json` uses the current Anthropic warm palette under ID `default`.
- Remove `themes/authropic.json`; do not preserve an `anthropic` selectable alias.
- Preserve GitHub and existing theme selector/light-dark architecture.
- Slack, Twitter, and Discord files provide every `ThemeColors` token and valid light/dark highlighter mappings.
- Normalize only retired `anthropic`; unknown IDs retain existing fallback behavior.

---

### Task 1: Normalize retired theme IDs

**Files:**
- Create: `src/lib/theme/normalize-family.ts`
- Create: `src/__tests__/unit/theme-family-normalize.test.ts`
- Modify: `src/components/layout/ThemeFamilyProvider.tsx`
- Modify: `src/app/layout.tsx`
- Modify: `electron/main.ts`

**Interfaces:**
- Produces: `normalizeThemeFamilyId(id: string | undefined): string | undefined`.
- Guarantees: only `anthropic` becomes `default`.

- [x] **Step 1: Write a failing normalizer test**

```ts
import { normalizeThemeFamilyId } from '../../lib/theme/normalize-family';

it('migrates the retired anthropic family to default', () => {
  assert.equal(normalizeThemeFamilyId('anthropic'), 'default');
  assert.equal(normalizeThemeFamilyId('github'), 'github');
  assert.equal(normalizeThemeFamilyId(undefined), undefined);
});
```

- [x] **Step 2: Run it before implementation**

Run: `npx tsx --test src/__tests__/unit/theme-family-normalize.test.ts`

Expected: FAIL because `normalize-family.ts` does not exist.

- [x] **Step 3: Implement the normalizer**

```ts
const RETIRED_THEME_FAMILY_IDS: Record<string, string> = { anthropic: 'default' };

export function normalizeThemeFamilyId(id: string | undefined): string | undefined {
  return id === undefined ? undefined : (RETIRED_THEME_FAMILY_IDS[id] ?? id);
}
```

- [x] **Step 4: Normalize startup and persistence data**

Use the helper in `ThemeFamilyProvider` before validation. Persist `default` after mount when the stored value was `anthropic`. In `src/app/layout.tsx`, normalize `anthropic` in the inline startup script before checking valid IDs. In Electron `getThemeData`, normalize and write the changed cache back before returning it.

- [x] **Step 5: Verify and commit Task 1**

Run: `npx tsx --test src/__tests__/unit/theme-family-normalize.test.ts`

Expected: PASS.

Commit: `git add src/lib/theme/normalize-family.ts src/__tests__/unit/theme-family-normalize.test.ts src/components/layout/ThemeFamilyProvider.tsx src/app/layout.tsx electron/main.ts && git commit -m "feat: migrate retired anthropic theme"`

### Task 2: Replace and expand the theme catalog

**Files:**
- Modify: `themes/default.json`
- Delete: `themes/authropic.json`
- Create: `themes/slack.json`
- Create: `themes/twitter.json`
- Create: `themes/discord.json`
- Modify: `src/__tests__/unit/theme-loader.test.ts`

**Interfaces:**
- Produces: catalog IDs in order `default`, `github`, `slack`, `twitter`, `discord`.

- [x] **Step 1: Write a failing repository catalog test**

```ts
it('ships the curated theme catalog without a retired Anthropic entry', () => {
  const repoRoot = path.resolve(__dirname, '../../..');
  const files = fs.readdirSync(path.join(repoRoot, 'themes'));
  assert.deepEqual(files.filter((file) => file.endsWith('.json')).sort(), [
    'default.json', 'discord.json', 'github.json', 'slack.json', 'twitter.json',
  ]);
});
```

- [x] **Step 2: Run it before configuration changes**

Run: `npx tsx --test src/__tests__/unit/theme-loader.test.ts`

Expected: FAIL because `authropic.json` remains and Slack/Twitter/Discord files are absent.

- [x] **Step 3: Write all complete JSON theme definitions**

Copy current Anthropic tokens into `themes/default.json`, with `id: "default"`, `label: "Default"`, `order: 0`, and a Zerone warm-default description. Delete `authropic.json`. Add all required 30 tokens to `slack` (order 2), `twitter` (order 3), and `discord` (order 4), plus supported `codeTheme` and `shikiTheme` mappings.

- [x] **Step 4: Verify and commit Task 2**

Run: `npx tsx --test src/__tests__/unit/theme-loader.test.ts`

Expected: PASS.

Commit: `git add themes/default.json themes/slack.json themes/twitter.json themes/discord.json themes/authropic.json src/__tests__/unit/theme-loader.test.ts && git commit -m "feat: expand theme family catalog"`

### Task 3: Verify the complete refresh

**Files:**
- Modify: `docs/superpowers/plans/2026-07-18-theme-family-refresh.md`

**Interfaces:**
- Produces: verified theme refresh with documented execution status.

- [x] **Step 1: Mark completed plan steps**

Change each completed checkbox in this plan from `- [ ]` to `- [x]` only after its associated command passes.

- [x] **Step 2: Run targeted validation**

Run: `npx tsx --test src/__tests__/unit/theme-family-normalize.test.ts src/__tests__/unit/theme-loader.test.ts && npm run typecheck`

Expected: all targeted tests and TypeScript compilation pass.

- [x] **Step 3: Run full validation**

Run: `npm test && git diff --check`

Expected: both commands exit with code 0.

- [x] **Step 4: Commit verification status**

Commit: `git add docs/superpowers/plans/2026-07-18-theme-family-refresh.md && git commit -m "docs: record theme refresh verification"`
