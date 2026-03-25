# Skills Module Rewrite Design

## Overview

Simplify the Skills module from a feature-rich marketplace + editor system to a read-only discovery viewer + chat slash command trigger. Remove all creation/editing/marketplace installation capabilities.

## Requirements

| Dimension | Decision |
|-----------|----------|
| Scan scope (management page) | Global only: `~/.claude/skills/` + `~/.claude/commands/` |
| Scan scope (chat popover) | Global + project-level `.claude/commands/` + `.claude/skills/` |
| API design | `GET /api/skills?scope=global\|all` |
| Frontend interaction | Read-only preview, client-side string filtering |
| Marketplace | Remove install/uninstall, keep empty placeholder tab |
| Editor/creator | Remove entirely |
| Nested skills | Support two levels: `skills/*/SKILL.md` and `skills/*/skills/*/SKILL.md` |
| Dev strategy | Feature branch `refactor/skills-module` + PR |

## Architecture: Approach B — Thin API + Pure Frontend

No separate scanner module. Scanning logic lives inline in `route.ts` (only 2-3 directories per scope — not worth a separate file). Frontend components handle rendering and client-side filtering via React state.

---

## Backend API

### `GET /api/skills?scope=global|all`

**Parameters:**
- `scope` (query, required): `"global"` or `"all"`
- `projectDir` (query, optional): Project root path (required when `scope=all`)

**scope=global** (management page):
- Scan `~/.claude/skills/*/SKILL.md` (level 1)
- Scan `~/.claude/skills/*/skills/*/SKILL.md` (level 2, nested sub-skills)
- Scan `~/.claude/commands/*.md`
- Return merged list sorted by name

**scope=all** (chat popover):
- All global items
- Plus `{projectDir}/.claude/skills/*/SKILL.md` (level 1)
- Plus `{projectDir}/.claude/skills/*/skills/*/SKILL.md` (level 2)
- Plus `{projectDir}/.claude/commands/*.md`
- Dedup: project-level items take priority on name collision

**Response shape:**
```typescript
interface SkillFile {
  name: string;
  description: string;
  content: string;
  source: "global" | "project";
  kind: "agent_skill" | "slash_command";
  filePath: string;
}
```

**Inline helpers in `route.ts`:**
- `parseFrontMatter(raw: string)` — Parse YAML front matter + content body
- `scanSkillsDir(dir: string, depth?: 1 | 2)` — Scan `*/SKILL.md` (and optionally `*/skills/*/SKILL.md`)
- `scanCommandsDir(dir: string)` — Scan `*.md` files
- `getGlobalSkillsDir()` / `getGlobalCommandsDir()` — Path utilities

### `GET /api/skills/[name]` (keep, simplify)

- Accept `?scope=global|all&projectDir=...`
- Call inline `findSkillFile(name, scope, projectDir)` to locate the file
- Return full `SkillFile` including `content`

### Removed endpoints

- `POST /api/skills`
- `PUT /api/skills/[name]`
- `DELETE /api/skills/[name]`
- `GET /api/skills/search`
- `GET /api/skills/marketplace/search`
- `POST /api/skills/marketplace/install`
- `POST /api/skills/marketplace/remove`
- `GET /api/skills/marketplace/readme`

---

## Frontend

### Page Layout: `/skills`

```
┌─────────────────────────────────────────────────┐
│  Skills                          [Search input]  │
├──────────┬──────────────────────────────────────┤
│ My Skills │  Marketplace                          │
├──────────┤                                      │
│ ▸ Installed (3)                                 │
│   ├ skill-a                                     │
│   └ skill-b                                     │
│ ▸ Commands (5)                                  │
│   ├ commit                                      │
│   └ review-pr                                   │
└──────────┤                                      │
           │  (read-only Markdown preview when    │
           │   a skill/command is selected)       │
           │  Name + source badge + rendered MD   │
           │  + file path                         │
           └──────────────────────────────────────┘
```

### Tab 1: My Skills

- Left panel: Two groups — `Installed` (skills) and `Commands`, each with item count
- Search input at top, client-side filtering (match name + description)
- Click list item → right panel shows read-only preview
- Default state: empty state prompt when nothing selected

### Tab 2: Marketplace

- Empty dual-pane layout + "Coming soon" placeholder

### Component Tree

```
SkillsManager (main orchestrator)
├── TabNav (My Skills | Marketplace)
├── MySkillsTab
│   ├── SearchInput
│   ├── SkillGroup heading="Installed" count={n}
│   │   └── SkillListItem[] (click to select)
│   └── SkillGroup heading="Commands" count={n}
│       └── SkillListItem[] (click to select)
├── SkillPreview (right panel, shown on selection)
│   ├── Name + source badge (global/project)
│   ├── Markdown rendered content
│   └── File path display
└── MarketplacePlaceholder
```

### Data flow

```
SkillsManager
  → fetch(`/api/skills?scope=global`)
  → useState for skill list
  → useState for selected skill
  → useState for search query
  → filteredList = skills.filter(matches query)
  → selectedSkill ? <SkillPreview /> : <EmptyState />
```

### Components deleted

- `SkillEditor.tsx`
- `CreateSkillDialog.tsx`
- `MarketplaceBrowser.tsx`
- `MarketplaceSkillCard.tsx`
- `MarketplaceSkillDetail.tsx`
- `InstallProgressDialog.tsx`

### Components created/rewritten

| Component | Action |
|-----------|--------|
| `SkillsManager.tsx` | Rewrite — two tabs, read-only, client filtering |
| `SkillListItem.tsx` | Simplify — remove delete button, pure display |
| `SkillPreview.tsx` | New — read-only Markdown renderer |
| `MarketplacePlaceholder.tsx` | New — empty shell with "coming soon" |

---

## Types Cleanup (`src/types/index.ts`)

**Remove:**
- `MarketplaceSkill`
- `SkillLockFile`
- `SkillLockEntry`
- `SkillDefinition`
- `installedSource` field from `SkillFile`

**Retain:**
- `SkillKind` (simplify to `"agent_skill" | "slash_command"`)
- `SkillFile` (keep: name, description, content, source, kind, filePath)
- `PopoverItem`, `CommandBadge`, `PopoverMode`

---

## i18n

**Remove** (~20 keys): All create/edit/marketplace install/uninstall keys including `skills.createSkill`, `skills.nameRequired`, `skills.save`, `skills.edit`, `skills.preview`, `skills.deleteConfirm`, `skills.install`, `skills.installing`, `skills.uninstall`, `skills.marketplaceSearch`, `skills.marketplaceError`, etc.

**Add:**
- `skills.comingSoon` — Marketplace placeholder text
- `skills.commands` — Commands group label
- `skills.installedCount` — "Installed ({n})"
- `skills.commandsCount` — "Commands ({n})"
- `skills.noSkillSelected` — Empty state hint
- `skills.filePath` — File path label
- `skills.searchPlaceholder` — Search input placeholder

---

## SlashCommandPopover Changes

- Call `GET /api/skills?scope=all&projectDir=...` to get both global and project-level items
- Remove or keep "Manage Skills" footer link (page still exists)

---

## File Change Summary

| Action | File |
|--------|------|
| Rewrite | `src/app/api/skills/route.ts` |
| Simplify | `src/app/api/skills/[name]/route.ts` (GET only) |
| Delete | `src/app/api/skills/search/route.ts` |
| Delete | `src/app/api/skills/marketplace/` (entire directory) |
| Delete | `src/lib/skills-lock.ts` |
| Rewrite | `src/components/skills/SkillsManager.tsx` |
| Simplify | `src/components/skills/SkillListItem.tsx` |
| Create | `src/components/skills/SkillPreview.tsx` |
| Create | `src/components/skills/MarketplacePlaceholder.tsx` |
| Delete | `SkillEditor.tsx`, `CreateSkillDialog.tsx`, `MarketplaceBrowser.tsx`, `MarketplaceSkillCard.tsx`, `MarketplaceSkillDetail.tsx`, `InstallProgressDialog.tsx` |
| Modify | `src/components/chat/SlashCommandPopover.tsx` |
| Modify | `src/types/index.ts` |
| Modify | `src/i18n/en.ts`, `src/i18n/zh.ts` |
| Rewrite | `src/__tests__/e2e/skills.spec.ts` |

---

## Verification

1. `npm run typecheck` — pass
2. `npm run test` — pass
3. `npm run test:smoke` — pass
4. Manual + CDP verification:
   - `/skills` page renders both tabs
   - My Skills tab shows Installed and Commands groups
   - Click skill → read-only preview renders correctly
   - Marketplace tab shows placeholder
   - Chat `/` popover shows global + project commands
   - No console errors
5. `npm run test:e2e` — pass
