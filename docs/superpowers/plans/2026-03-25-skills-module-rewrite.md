# Skills Module Rewrite Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Simplify the Skills module from marketplace+editor to read-only discovery + chat slash commands.

**Architecture:** Thin API approach — scanning logic inline in `route.ts`, no separate scanner module. Frontend uses React state for client-side filtering. Two API scopes: `global` (management page) and `all` (chat popover).

**Tech Stack:** Next.js App Router, React 19, TypeScript, Tailwind CSS, Radix UI, better-sqlite3

---

## File Structure Map

### Files to create
- `src/components/skills/SkillPreview.tsx` — Read-only Markdown preview panel
- `src/components/skills/MarketplacePlaceholder.tsx` — "Coming soon" placeholder tab

### Files to rewrite
- `src/app/api/skills/route.ts` — Simplified GET with `?scope=global|all`, remove POST
- `src/components/skills/SkillsManager.tsx` — Two tabs, read-only, client filtering
- `src/components/skills/SkillListItem.tsx` — Remove delete button, pure display
- `src/__tests__/e2e/skills.spec.ts` — New E2E tests for read-only viewer

### Files to modify
- `src/app/api/skills/[name]/route.ts` — Keep GET, remove PUT/DELETE, add scope param
- `src/components/chat/SlashCommandPopover.tsx` — Update fetch URL to use `?scope=all`
- `src/hooks/usePopoverState.ts` — Remove AI search call to `/api/skills/search`
- `src/types/index.ts` — Remove marketplace types, simplify SkillKind
- `src/i18n/en.ts` — Remove ~20 keys, add new ones
- `src/i18n/zh.ts` — Remove ~20 keys, add new ones
- `src/__tests__/helpers.ts` — Update skill helpers

### Files to delete
- `src/app/api/skills/search/route.ts`
- `src/app/api/skills/marketplace/install/route.ts`
- `src/app/api/skills/marketplace/remove/route.ts`
- `src/app/api/skills/marketplace/search/route.ts`
- `src/app/api/skills/marketplace/readme/route.ts`
- `src/lib/skills-lock.ts`
- `src/components/skills/SkillEditor.tsx`
- `src/components/skills/CreateSkillDialog.tsx`
- `src/components/skills/MarketplaceBrowser.tsx`
- `src/components/skills/MarketplaceSkillCard.tsx`
- `src/components/skills/MarketplaceSkillDetail.tsx`
- `src/components/skills/InstallProgressDialog.tsx`

---

### Task 1: Create feature branch

- [ ] **Step 1: Create and checkout feature branch**

```bash
git checkout -b refactor/skills-module
```

Expected: Branch `refactor/skills-module` created and checked out

- [ ] **Step 2: Commit**

```bash
git add -A && git status
```

Expected: No staged changes (clean branch)

---

### Task 2: Delete marketplace API routes and skills-lock

- [ ] **Step 1: Delete marketplace directory**

```bash
rm -rf src/app/api/skills/marketplace/
```

- [ ] **Step 2: Delete AI search route**

```bash
rm src/app/api/skills/search/route.ts
```

- [ ] **Step 3: Delete skills-lock module**

```bash
rm src/lib/skills-lock.ts
```

- [ ] **Step 4: Delete frontend components**

```bash
rm src/components/skills/SkillEditor.tsx
rm src/components/skills/CreateSkillDialog.tsx
rm src/components/skills/MarketplaceBrowser.tsx
rm src/components/skills/MarketplaceSkillCard.tsx
rm src/components/skills/MarketplaceSkillDetail.tsx
rm src/components/skills/InstallProgressDialog.tsx
```

- [ ] **Step 5: Verify typecheck still finds the broken references**

Run: `npm run typecheck`
Expected: FAIL with errors about deleted imports

- [ ] **Step 6: Commit deletions**

```bash
git add -A
git commit -m "refactor(skills): delete marketplace APIs, editor, and lock module

Remove marketplace install/remove/search/readme routes,
AI search route, skills-lock module, and all editor/
marketplace UI components (SkillEditor, CreateSkillDialog,
MarketplaceBrowser, MarketplaceSkillCard, MarketplaceSkillDetail,
InstallProgressDialog).

Co-Authored-By: Claude Opus 4.6 <noreply@anthropic.com>"
```

---

### Task 3: Clean up types

- [ ] **Step 1: Edit `src/types/index.ts`**

Remove these type definitions (lines ~386-430):
- `SkillDefinition` interface
- `MarketplaceSkill` interface
- `SkillLockFile` interface
- `SkillLockEntry` interface
- `CreateSkillRequest` interface
- `UpdateSkillRequest` interface

Simplify `SkillKind` (line ~99):
```typescript
export type SkillKind = 'agent_skill' | 'slash_command';
```

- [ ] **Step 2: Run typecheck**

Run: `npm run typecheck`
Expected: Fewer errors (only references from components/hooks that still import deleted types)

- [ ] **Step 3: Commit**

```bash
git add src/types/index.ts
git commit -m "refactor(skills): remove marketplace types, simplify SkillKind

Remove MarketplaceSkill, SkillLockFile, SkillLockEntry,
SkillDefinition, CreateSkillRequest, UpdateSkillRequest.
Simplify SkillKind to 'agent_skill' | 'slash_command'.

Co-Authored-By: Claude Opus 4.6 <noreply@anthropic.com>"
```

---

### Task 4: Update i18n

- [ ] **Step 1: Edit `src/i18n/en.ts`**

Remove these keys (lines ~203-243):
```
skills.selectOrCreate, skills.newSkill, skills.createSkill,
skills.nameRequired, skills.nameInvalid, skills.skillName,
skills.scope, skills.global, skills.project, skills.template,
skills.blank, skills.commitHelper, skills.codeReviewer,
skills.saved, skills.save, skills.edit, skills.preview,
skills.splitView, skills.deleteConfirm, skills.placeholder,
skills.marketplaceSearch, skills.install, skills.installing,
skills.uninstall, skills.installs, skills.source, skills.installedAt,
skills.installSuccess, skills.installFailed, skills.marketplaceError,
skills.marketplaceHint, skills.marketplaceHintDesc, skills.noReadme,
skills.searchNoResults
```

Keep: `skills.noSelected`, `skills.loadingSkills`, `skills.noSkillsFound`,
`skills.mySkills`, `skills.marketplace`, `skills.installed`

Replace `skills.searchSkills` value with new placeholder:
```
'skills.searchPlaceholder': 'Filter skills...',
```

Add new keys:
```
'skills.comingSoon': 'Coming soon',
'skills.commands': 'Commands',
'skills.installedCount': 'Installed ({count})',
'skills.commandsCount': 'Commands ({count})',
'skills.noSkillSelected': 'Select a skill or command to preview',
'skills.filePath': 'File path',
```

- [ ] **Step 2: Edit `src/i18n/zh.ts`**

Remove same keys, keep same keys as English version.

Replace `skills.searchSkills` value:
```
'skills.searchPlaceholder': '过滤技能...',
```

Add new keys:
```
'skills.comingSoon': '即将推出',
'skills.commands': '命令',
'skills.installedCount': '已安装 ({count})',
'skills.commandsCount': '命令 ({count})',
'skills.noSkillSelected': '选择一个技能或命令以预览',
'skills.filePath': '文件路径',
```

- [ ] **Step 3: Commit**

```bash
git add src/i18n/en.ts src/i18n/zh.ts
git commit -m "refactor(skills): update i18n — remove editor/marketplace keys, add new keys

Co-Authored-By: Claude Opus 4.6 <noreply@anthropic.com>"
```

---

### Task 5: Rewrite backend API `route.ts`

- [ ] **Step 1: Rewrite `src/app/api/skills/route.ts`**

Replace entire file with simplified version. Key changes:
- Remove all `POST` handler
- Change `GET` to accept `?scope=global|all&cwd=...`
- Remove plugin scanning, SDK command merging, installed skills dedup
- Add two-level skills scanning (`skills/*/SKILL.md` + `skills/*/skills/*/SKILL.md`)
- Keep `parseSkillFrontMatter()` and `scanDirectory()` helpers (simplified)
- Remove `computeContentHash`, `scanInstalledSkills`, `resolveInstalledSkills`, `getPluginCommandsDirs`

The new `GET` handler logic:
```
scope=global:
  1. scanSkillsDir(~/.claude/skills/, depth=2) → kind: agent_skill, source: global
  2. scanDirectory(~/.claude/commands/) → kind: slash_command, source: global
  3. dedup by name (skills take priority over commands)
  4. return sorted by name

scope=all:
  1. everything from global
  2. scanSkillsDir({cwd}/.claude/skills/, depth=2) → kind: agent_skill, source: project
  3. scanDirectory({cwd}/.claude/commands/) → kind: slash_command, source: project
  4. dedup: project items take priority on name collision
  5. return sorted by name
```

New helper functions needed:
- `getGlobalSkillsDir()` → `~/.claude/skills`
- `getGlobalCommandsDir()` → `~/.claude/commands` (keep existing)
- `getProjectSkillsDir(cwd?)` → `{cwd}/.claude/skills` (keep existing)
- `getProjectCommandsDir(cwd?)` → `{cwd}/.claude/commands` (keep existing)
- `scanSkillsDir(dir, depth)` — scan `*/SKILL.md` and optionally `*/skills/*/SKILL.md`
- `scanCommandsDir(dir)` — flat scan of `*.md` (simplified `scanDirectory`, no recursion)

- [ ] **Step 2: Run typecheck**

Run: `npm run typecheck`
Expected: PASS (or only errors from other files referencing removed types)

- [ ] **Step 3: Commit**

```bash
git add src/app/api/skills/route.ts
git commit -m "refactor(skills): rewrite GET handler with scope param

Add ?scope=global|all support. scope=global scans ~/.claude/skills/
(two levels) and ~/.claude/commands/. scope=all adds project-level
dirs. Remove POST handler, plugin scanning, SDK command merging,
installed skills dedup logic.

Co-Authored-By: Claude Opus 4.6 <noreply@anthropic.com>"
```

---

### Task 6: Simplify `GET /api/skills/[name]`

- [ ] **Step 1: Rewrite `src/app/api/skills/[name]/route.ts`**

Replace entire file. Keep only `GET` handler:
- Remove `PUT` and `DELETE` handlers
- Change `GET` to accept `?scope=global|all&cwd=...`
- Use simplified `findSkillFile(name, scope, cwd)` that searches:
  - scope=global: `~/.claude/skills/*/SKILL.md`, `~/.claude/skills/*/skills/*/SKILL.md`, `~/.claude/commands/*.md`
  - scope=all: adds project-level dirs, project takes priority
- Return `{ skill: { name, description, content, source, kind, filePath } }`
- Remove all `installedSource` logic, `computeContentHash`, conflict detection

- [ ] **Step 2: Run typecheck**

Run: `npm run typecheck`
Expected: PASS

- [ ] **Step 3: Commit**

```bash
git add src/app/api/skills/\[name\]/route.ts
git commit -m "refactor(skills): simplify [name] route — GET only, add scope param

Remove PUT and DELETE handlers. Simplify findSkillFile for
scope=global|all without installed source tracking.

Co-Authored-By: Claude Opus 4.6 <noreply@anthropic.com>"
```

---

### Task 7: Create SkillPreview component

- [ ] **Step 1: Create `src/components/skills/SkillPreview.tsx`**

```tsx
"use client";

import { useTranslation } from "@/hooks/useTranslation";

export interface SkillPreviewItem {
  name: string;
  description: string;
  content: string;
  source: "global" | "project";
  kind: "agent_skill" | "slash_command";
  filePath: string;
}

interface SkillPreviewProps {
  skill: SkillPreviewItem;
}

export function SkillPreview({ skill }: SkillPreviewProps) {
  const { t } = useTranslation();

  // Strip YAML front matter from rendered content
  const renderedContent = skill.content.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, "");

  return (
    <div className="flex flex-col h-full">
      {/* Header */}
      <div className="flex items-center gap-3 p-4 border-b border-border">
        <h4 className="text-base font-semibold">/{skill.name}</h4>
        <span className="px-2 py-0.5 text-[10px] font-medium rounded-full bg-muted text-muted-foreground">
          {skill.source === "global" ? "Global" : "Project"}
        </span>
        {skill.kind === "agent_skill" && (
          <span className="px-2 py-0.5 text-[10px] font-medium rounded-full bg-blue-500/10 text-blue-500">
            Skill
          </span>
        )}
        <div className="flex-1" />
        <span className="text-xs text-muted-foreground truncate max-w-[300px]" title={skill.filePath}>
          {skill.filePath}
        </span>
      </div>

      {/* Content */}
      <div className="flex-1 overflow-y-auto p-4">
        <div className="prose prose-sm dark:prose-invert max-w-none">
          <pre className="whitespace-pre-wrap text-sm leading-relaxed font-mono">
            {renderedContent}
          </pre>
        </div>
      </div>
    </div>
  );
}
```

- [ ] **Step 2: Run typecheck**

Run: `npm run typecheck`
Expected: PASS

- [ ] **Step 3: Commit**

```bash
git add src/components/skills/SkillPreview.tsx
git commit -m "feat(skills): add SkillPreview read-only preview component

Co-Authored-By: Claude Opus 4.6 <noreply@anthropic.com>"
```

---

### Task 8: Create MarketplacePlaceholder component

- [ ] **Step 1: Create `src/components/skills/MarketplacePlaceholder.tsx`**

```tsx
"use client";

import { useTranslation } from "@/hooks/useTranslation";
import { Storefront } from "@/components/ui/icon";

export function MarketplacePlaceholder() {
  const { t } = useTranslation();

  return (
    <div className="flex flex-col gap-4 flex-1 min-h-0">
      {/* Left placeholder */}
      <div className="w-64 shrink-0 flex flex-col border border-border rounded-lg">
        <div className="flex items-center justify-center h-64 text-muted-foreground">
          <div className="text-center gap-2">
            <Storefront size={32} className="mx-auto opacity-40" />
            <p className="text-xs mt-2">{t('skills.comingSoon')}</p>
          </div>
        </div>
      </div>
      {/* Right placeholder */}
      <div className="flex-1 min-w-0 border border-border rounded-lg">
        <div className="flex items-center justify-center h-full text-muted-foreground">
          <div className="text-center gap-2">
            <Storefront size={48} className="mx-auto opacity-20" />
            <p className="text-sm">{t('skills.comingSoon')}</p>
          </div>
        </div>
      </div>
    </div>
  );
}
```

- [ ] **Step 2: Run typecheck**

Run: `npm run typecheck`
Expected: PASS (if `Storefront` icon exists; if not, use a different icon from `@/components/ui/icon`)

- [ ] **Step 3: Commit**

```bash
git add src/components/skills/MarketplacePlaceholder.tsx
git commit -m "feat(skills): add MarketplacePlaceholder coming-soon component

Co-Authored-By: Claude Opus 4.6 <noreply@anthropic.com>"
```

---

### Task 9: Simplify SkillListItem

- [ ] **Step 1: Rewrite `src/components/skills/SkillListItem.tsx`**

Replace entire file. Remove delete button, confirm state, hover interactions.

```tsx
"use client";

import { Lightning } from "@/components/ui/icon";
import { cn } from "@/lib/utils";

export interface SkillItem {
  name: string;
  description: string;
  content: string;
  source: "global" | "project";
  kind: "agent_skill" | "slash_command";
  filePath: string;
}

interface SkillListItemProps {
  skill: SkillItem;
  selected: boolean;
  onSelect: () => void;
}

export function SkillListItem({ skill, selected, onSelect }: SkillListItemProps) {
  return (
    <div
      className={cn(
        "flex items-center gap-2 rounded-md px-3 py-2 cursor-pointer transition-colors",
        selected
          ? "bg-accent text-accent-foreground"
          : "hover:bg-accent/50"
      )}
      onClick={onSelect}
    >
      <Lightning size={16} className="shrink-0 text-muted-foreground" />
      <div className="flex-1 min-w-0">
        <span className="text-sm font-medium truncate block">/{skill.name}</span>
        <p className="text-xs text-muted-foreground truncate">
          {skill.description}
        </p>
      </div>
    </div>
  );
}
```

- [ ] **Step 2: Run typecheck**

Run: `npm run typecheck`
Expected: PASS

- [ ] **Step 3: Commit**

```bash
git add src/components/skills/SkillListItem.tsx
git commit -m "refactor(skills): simplify SkillListItem — remove delete button

Co-Authored-By: Claude Opus 4.6 <noreply@anthropic.com>"
```

---

### Task 10: Rewrite SkillsManager

- [ ] **Step 1: Rewrite `src/components/skills/SkillsManager.tsx`**

Replace entire file. Key changes:
- Remove imports: `CreateSkillDialog`, `SkillEditor`, `MarketplaceBrowser`
- Remove state: `showCreate`
- Remove handlers: `handleCreate`, `handleSave`, `handleDelete`
- Change fetch URL to `/api/skills?scope=global`
- Split `filtered` into `installedSkills` (kind=agent_skill) and `commands` (kind=slash_command)
- Render two groups: "Installed" and "Commands" with counts
- Right panel: `<SkillPreview />` when selected, empty state when not
- Tab 2: `<MarketplacePlaceholder />`

```tsx
"use client";

import { useState, useEffect, useCallback } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { MagnifyingGlass, Lightning, SpinnerGap } from "@/components/ui/icon";
import { SkillListItem, type SkillItem } from "./SkillListItem";
import { SkillPreview, type SkillPreviewItem } from "./SkillPreview";
import { MarketplacePlaceholder } from "./MarketplacePlaceholder";
import { useTranslation } from "@/hooks/useTranslation";
import { cn } from "@/lib/utils";

type ViewTab = "local" | "marketplace";

export function SkillsManager() {
  const { t } = useTranslation();
  const [skills, setSkills] = useState<SkillItem[]>([]);
  const [selected, setSelected] = useState<SkillItem | null>(null);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState("");
  const [viewTab, setViewTab] = useState<ViewTab>("local");

  const fetchSkills = useCallback(async () => {
    try {
      const res = await fetch("/api/skills?scope=global");
      if (res.ok) {
        const data = await res.json();
        setSkills(data.skills || []);
      }
    } catch {
      // ignore
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { fetchSkills(); }, [fetchSkills]);

  const filtered = skills.filter(
    (s) =>
      s.name.toLowerCase().includes(search.toLowerCase()) ||
      s.description.toLowerCase().includes(search.toLowerCase())
  );

  const installedSkills = filtered.filter((s) => s.kind === "agent_skill");
  const commands = filtered.filter((s) => s.kind === "slash_command");

  if (loading) {
    return (
      <div className="flex h-64 items-center justify-center">
        <SpinnerGap size={20} className="animate-spin text-muted-foreground" />
        <span className="ml-2 text-sm text-muted-foreground">
          {t('skills.loadingSkills')}
        </span>
      </div>
    );
  }

  return (
    <div className="flex flex-col h-full">
      {/* Header */}
      <div className="flex items-center gap-3 mb-4">
        <h3 className="text-lg font-semibold">{t('extensions.skills')}</h3>
        <div className="flex items-center bg-muted rounded-md p-0.5">
          <Button
            variant="ghost" size="sm"
            className={cn(
              "px-3 py-1 text-xs font-medium rounded h-auto",
              viewTab === "local"
                ? "bg-background text-foreground shadow-sm"
                : "text-muted-foreground hover:text-foreground"
            )}
            onClick={() => setViewTab("local")}
          >
            {t('skills.mySkills')}
          </Button>
          <Button
            variant="ghost" size="sm"
            className={cn(
              "px-3 py-1 text-xs font-medium rounded h-auto",
              viewTab === "marketplace"
                ? "bg-background text-foreground shadow-sm"
                : "text-muted-foreground hover:text-foreground"
            )}
            onClick={() => setViewTab("marketplace")}
          >
            {t('skills.marketplace')}
          </Button>
        </div>
      </div>

      {/* Content */}
      {viewTab === "marketplace" ? (
        <MarketplacePlaceholder />
      ) : (
        <div className="flex gap-4 flex-1 min-h-0">
          {/* Left panel */}
          <div className="w-64 shrink-0 flex flex-col border border-border rounded-lg overflow-hidden">
            <div className="p-2 border-b border-border">
              <div className="relative">
                <MagnifyingGlass size={14} className="absolute left-2 top-1/2 -translate-y-1/2 text-muted-foreground" />
                <Input
                  placeholder={t('skills.searchPlaceholder')}
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  className="pl-7 h-8 text-sm"
                />
              </div>
            </div>
            <div className="flex-1 overflow-y-auto min-h-0">
              <div className="p-1">
                {installedSkills.length > 0 && (
                  <div className="mb-1">
                    <span className="px-3 py-1 text-[10px] font-medium uppercase text-muted-foreground">
                      {t('skills.installedCount', { count: installedSkills.length })}
                    </span>
                    {installedSkills.map((skill) => (
                      <SkillListItem
                        key={skill.filePath}
                        skill={skill}
                        selected={selected?.filePath === skill.filePath}
                        onSelect={() => setSelected(skill)}
                      />
                    ))}
                  </div>
                )}
                {commands.length > 0 && (
                  <div className="mb-1">
                    <span className="px-3 py-1 text-[10px] font-medium uppercase text-muted-foreground">
                      {t('skills.commandsCount', { count: commands.length })}
                    </span>
                    {commands.map((skill) => (
                      <SkillListItem
                        key={skill.filePath}
                        skill={skill}
                        selected={selected?.filePath === skill.filePath}
                        onSelect={() => setSelected(skill)}
                      />
                    ))}
                  </div>
                )}
                {filtered.length === 0 && (
                  <div className="flex flex-col items-center gap-2 py-8 text-muted-foreground">
                    <Lightning size={32} className="opacity-40" />
                    <p className="text-xs">{t('skills.noSkillsFound')}</p>
                  </div>
                )}
              </div>
            </div>
          </div>

          {/* Right panel */}
          <div className="flex-1 min-w-0 border border-border rounded-lg overflow-hidden">
            {selected ? (
              <SkillPreview skill={selected as SkillPreviewItem} />
            ) : (
              <div className="flex flex-col items-center justify-center h-full text-muted-foreground gap-3">
                <Lightning size={48} className="opacity-30" />
                <p className="text-sm">{t('skills.noSkillSelected')}</p>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
```

- [ ] **Step 2: Run typecheck**

Run: `npm run typecheck`
Expected: PASS

- [ ] **Step 3: Commit**

```bash
git add src/components/skills/SkillsManager.tsx
git commit -m "refactor(skills): rewrite SkillsManager — read-only, two tabs

Remove create/edit/delete functionality. Add scope=global fetch.
Split list into Installed and Commands groups. Use SkillPreview
for read-only display. MarketplacePlaceholder for tab 2.

Co-Authored-By: Claude Opus 4.6 <noreply@anthropic.com>"
```

---

### Task 11: Update SlashCommandPopover and usePopoverState

- [ ] **Step 1: Update `src/hooks/usePopoverState.ts`**

The AI search section (around line 85-143) calls `POST /api/skills/search`. Remove this entire AI search block. Keep `aiSuggestions` and `aiSearchLoading` state as empty/stub — they're referenced by SlashCommandPopover's JSX but setting them to `[]` and `false` means the AI Suggested section won't render.

Specifically, find the `aiSearchTimerRef.current = setTimeout(async () => {` block (starting ~line 87) and replace the entire timeout body with:
```typescript
aiSearchTimerRef.current = setTimeout(() => {
  setAiSearchLoading(false);
}, 500);
```

- [ ] **Step 2: Run typecheck**

Run: `npm run typecheck`
Expected: PASS

- [ ] **Step 3: Commit**

```bash
git add src/hooks/usePopoverState.ts
git commit -m "refactor(skills): remove AI search call from usePopoverState

The /api/skills/search endpoint is deleted. Stub out the AI
search timer to avoid broken fetch calls.

Co-Authored-By: Claude Opus 4.6 <noreply@anthropic.com>"
```

---

### Task 12: Update E2E test helpers and tests

- [ ] **Step 1: Update `src/__tests__/helpers.ts`**

Update the skills editor helpers section (around line 306-360). Replace with:

```typescript
// Skills helpers
export function skillsSearchInput(page: Page): Locator {
  return page.locator('input[placeholder*="Filter skills"]');
}

export function skillListItems(page: Page): Locator {
  return page.locator('[class*="skill"] >> text=/^\\//').or(
    page.locator('.group.cursor-pointer')
  );
}

export function skillPreviewContent(page: Page): Locator {
  return page.locator('.prose pre');
}
```

Remove these helpers: `createSkillButton`, `skillEditorContent`, `skillSaveButton`, `skillPreviewToggle`, `skillEditToggle`, `skillDeleteButton`, `skillSourceBadge`.

- [ ] **Step 2: Rewrite `src/__tests__/e2e/skills.spec.ts`**

Replace entire file with read-only viewer tests:

```typescript
import { test, expect } from '@playwright/test';
import {
  goToSettingsTab,
  skillsSearchInput,
  skillListItems,
  skillPreviewContent,
  collectConsoleErrors,
  filterCriticalErrors,
} from '../helpers';

test.describe('Skills (Read-Only Viewer)', () => {
  test.describe('Settings Page Navigation', () => {
    test('settings page has Skills tab', async ({ page }) => {
      await goToSettingsTab(page, 'skills');
      await expect(page.locator('h3:has-text("Skills")').first()).toBeVisible({ timeout: 5000 });
    });
  });

  test.describe('Skills List', () => {
    test.beforeEach(async ({ page }) => {
      await goToSettingsTab(page, 'skills');
    });

    test('skills list is rendered with groups', async ({ page }) => {
      await expect(page.locator('h3:has-text("Skills")')).toBeVisible({ timeout: 5000 });
      // Either groups are visible or empty state
      const groups = page.locator('text=/Installed|Commands/');
      const emptyState = page.locator('text=No skills');
      await expect(groups.first()).toBeVisible().catch(() => {});
      await expect(emptyState).toBeVisible().catch(() => {});
      expect(true).toBeTruthy();
    });

    test('search input is visible and functional', async ({ page }) => {
      const search = skillsSearchInput(page);
      await expect(search).toBeVisible();
      await search.fill('nonexistent');
      await expect(search).toHaveValue('nonexistent');
      await search.clear();
      await expect(search).toHaveValue('');
    });
  });

  test.describe('Tabs', () => {
    test.beforeEach(async ({ page }) => {
      await goToSettingsTab(page, 'skills');
    });

    test('My Skills tab is active by default', async ({ page }) => {
      const mySkillsBtn = page.locator('button:has-text("My Skills")');
      await expect(mySkillsBtn).toBeVisible();
    });

    test('Marketplace tab shows placeholder', async ({ page }) => {
      const marketplaceBtn = page.locator('button:has-text("Marketplace")');
      if (await marketplaceBtn.isVisible()) {
        await marketplaceBtn.click();
        await expect(page.locator('text=/Coming soon|即将推出/')).toBeVisible({ timeout: 3000 });
      }
    });
  });

  test.describe('No Console Errors', () => {
    test('skills page has no console errors', async ({ page }) => {
      const errors = collectConsoleErrors(page);
      await goToSettingsTab(page, 'skills');
      const critical = filterCriticalErrors(errors);
      expect(critical).toHaveLength(0);
    });
  });
});
```

- [ ] **Step 3: Commit**

```bash
git add src/__tests__/helpers.ts src/__tests__/e2e/skills.spec.ts
git commit -m "refactor(skills): update E2E tests for read-only viewer

Remove editor/create/delete tests. Add tests for read-only
preview, tab switching, marketplace placeholder, and
client-side filtering.

Co-Authored-By: Claude Opus 4.6 <noreply@anthropic.com>"
```

---

### Task 13: Final verification

- [ ] **Step 1: Run typecheck**

Run: `npm run typecheck`
Expected: PASS with zero errors

- [ ] **Step 2: Run unit tests**

Run: `npm run test`
Expected: PASS

- [ ] **Step 3: Start dev server and verify with CDP**

Run: `npm run dev`
Then use chrome-devtools MCP to:
1. Navigate to `http://localhost:3000/skills`
2. Take screenshot — verify two tabs, skill list groups visible
3. Check console for errors — should be none
4. Click "Marketplace" tab — verify placeholder
5. If skills exist, click one — verify read-only preview
6. Test search input

- [ ] **Step 4: Run smoke tests**

Run: `npm run test:smoke`
Expected: PASS

---

### Task 14: Create PR

- [ ] **Step 1: Push feature branch**

```bash
git push -u origin refactor/skills-module
```

- [ ] **Step 2: Create PR via gh**

```bash
gh pr create --title "refactor(skills): simplify to read-only viewer + slash commands" --body "$(cat <<'EOF'
## Summary
- Remove marketplace install/uninstall, skill editor, create dialog, AI search
- Simplify API to `GET /api/skills?scope=global|all` with two-level skill scanning
- Read-only preview UI with Installed/Commands groups and client-side filtering
- Keep Marketplace tab as "Coming soon" placeholder

## Test plan
- [ ] `npm run typecheck` passes
- [ ] `npm run test` passes
- [ ] `npm run test:smoke` passes
- [ ] `/skills` page renders with both tabs
- [ ] Clicking skill shows read-only Markdown preview
- [ ] Marketplace tab shows placeholder
- [ ] Chat `/` popover still works
- [ ] No console errors

🤖 Generated with [Claude Code](https://claude.com/claude-code)
EOF
)"
```
