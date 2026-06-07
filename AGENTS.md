# AGENTS.md

Yi-One — unified desktop client for Claude Code. Electron 40 + Next.js 16 (App Router) + React 19 + better-sqlite3.

> Architecture: [ARCHITECTURE.md](./ARCHITECTURE.md). This file = rules + workflows only.

## Build/Lint/Test

```bash
npm run dev          # Dev server (http://localhost:3000)
npm run build        # Production build (Next.js standalone output)
npm run lint         # ESLint
npm run lint:colors  # Grep-based raw status-color check in business components
npm run typecheck    # tsc --noEmit

# Tests
npm run test                    # typecheck + unit tests (~4s)
npm run test:unit               # Unit tests only
npm run test:smoke              # Smoke (@smoke tag, ~15s, needs dev server)
npm run test:e2e                # Full E2E (~60s+, needs dev server)
npm run test:visual             # Visual regression (@visual tag)

# Single unit test
npx tsx --test src/__tests__/unit/provider-resolver.test.ts
# Single Playwright test
npx playwright test --grep "test name pattern"

# Electron
npm run electron:dev            # next dev + electron (concurrently)
npm run electron:pack           # build → esbuild electron → electron-builder
```

## Gotchas

- **Dev/test commands run through Electron's Node**: `npm run dev` and `npm run test:unit` both use `ELECTRON_RUN_AS_NODE=1 ./node_modules/.bin/electron` instead of plain `node`/`tsx`. This is required because `better-sqlite3` is rebuilt for Electron's Node ABI by postinstall. Running `npx tsx --test` directly may crash on native module tests.
- **`npm install` triggers postinstall** (`scripts/postinstall.mjs`): downloads better-sqlite3 prebuilt binary for Electron v40. Needs internet. If it fails, the app will fall back to the Node binary which won't work in Electron runtime.
- **Electron code is compiled separately**: `electron/*.ts` has its own tsconfig (`ES2020 / commonjs`), built by `scripts/build-electron.mjs` via esbuild → `dist-electron/`. The main tsconfig excludes `electron/`.
- **Electron build pipeline** (`scripts/build-electron.mjs`) also: resolves Next.js standalone symlinks to real copies (electron-builder can't follow symlinks), copies `.next/static` + `public/` into standalone, and ensures sharp native bindings are complete.
- **`workspaces: ["packages/*"]`** exists in package.json but no packages are present. `apps/site/` is dormant. Safe to ignore.
- **`package-lock.json` is gitignored** — intentional for this repo.
- **No CI config** (no `.gitlab-ci.yml` / `.github/workflows`). Release builds run locally via scripts in `scripts/`.
- **Data directory**: `~/.yione/` (SQLite DB, WAL mode). Not in repo.
- **Themes** in `themes/*.json` are bundled via electron-builder `extraResources`.
- **SDK**: `@zerone-agent/open-agent-sdk` (npm package, no GitHub dep).

## Dev Discipline

**Worktree isolation:**
- Changes in a worktree must be committed in that worktree only
- Never `git push` unless user explicitly asks
- Port isolation: worktree dev servers use non-default port (e.g. `PORT=3001`)

**Commit format:** Conventional commits (feat/fix/refactor/chore). Body grouped by file/function.

## 代码风格

**Import order (strict):**
```typescript
// 1. 'use client' 指令（如需要）
'use client';
// 2. React 和框架
import { useRef, useEffect } from 'react';
// 3. 第三方库
import { useStickToBottomContext } from 'use-stick-to-bottom';
// 4. 内部组件（按路径深度排序）
import { Button } from '@/components/ui/button';
import { Conversation } from '@/components/ai-elements/conversation';
// 5. 内部 lib/hooks
import { useTranslation } from '@/hooks/useTranslation';
import { cn } from '@/lib/utils';
// 6. 类型（必须用 type 导入）
import type { Message } from '@/types';
```

**Naming conventions:**
- Files: PascalCase for components, kebab-case for lib/hooks (`provider-resolver.ts`)
- Hooks: camelCase + `use` prefix (`useTranslation`)
- Constants: UPPER_SNAKE_CASE (`VENDOR_PRESETS`) or camelCase (internal)

**TypeScript rules:**
- Strict mode (`"strict": true`)
- Type imports must use `import type { X } from '@/types'`
- Avoid `any`; use `unknown` + type guards when needed
- Component props must have typed interfaces
- Return types can be omitted (TS inference)

**Styling:**
- Tailwind CSS + `cn()` for class merging
- Semantic status colors: `--status-success/warning/error/info-*`
- Raw colors need `// lint-allow-raw-color` comment

**Component layering (strict):**
```
src/components/ui/          → 纯 primitives（Button, Input, Select…）
src/components/patterns/    → 复用展示模式（禁止导入 @/hooks/* 和 @/lib/*，仅可用 @/lib/utils 的 cn）
src/components/{feature}/   → 组合 hooks + patterns + 业务状态
src/app/                    → 页面装配
```

**ESLint governance (eslint.config.mjs):**
- Business components: no native `<button/input/select/textarea>` → use `@/components/ui/*`
- Project-wide: no `lucide-react` → use `@phosphor-icons/react`
- Business components: no direct `@phosphor-icons/react` → use `@/components/ui/icon`
- `patterns/` layer: no `@/hooks/*` or `@/lib/*` (only `cn` from `@/lib/utils`)
- Business component files: max 500 lines (ui/ and ai-elements/ exempt)
- **禁止用 `eslint-disable` 隐藏问题** — 应修复根因（删除未使用的变量、改用 ESM import、移除无用参数等）

**Error handling:**
- API routes must have try-catch, return proper JSON error responses
- Component async ops use try-catch, no silent failures
- Error classification: `src/lib/error-classifier.ts` (16 structured error categories)

**Comment style:**
- Sparse comments; JSDoc only for public API
- Internal code is self-documenting
- Section dividers: `// ── Section ──`

**File organization:**
```
src/types/index.ts     → 所有业务类型
src/lib/               → 核心业务逻辑（无 React 依赖）
src/hooks/             → React Hooks
src/components/ui/     → Radix 基础组件
src/components/patterns/ → 纯展示组件
```

**Unit tests:**
- Use `node:test` + `node:assert/strict` (not Jest)
- Test files in `src/__tests__/unit/*.test.ts`
- Import paths must be relative: `import { foo } from '../../lib/foo'`

## Self-check before commit

**Pre-commit hook** (`.husky/pre-commit`) runs: `lint-staged` → `tsc --noEmit` → `tsx --test`. Note: `lint:colors` is NOT in the hook; run it manually when changing colors.

Additional checks for specific change types:
- **UI changes**: run `npm run test:smoke` (~15s, needs dev server)
- **i18n**: sync `src/i18n/en.ts` and `zh.ts`
- **DB schema**: update `src/lib/db.ts`
- **Types**: update `src/types/index.ts`
- **Docs**: update `docs/handover/` if architecture changed

## Release

**Flow:** Update package.json version → `npm install` → commit & push → `git tag v{version} && git push origin v{version}` → build locally or via scripts.

**Discipline:** Never push or tag without explicit user instruction.

**Build:** macOS DMG (arm64 + x64), Windows NSIS, Linux (AppImage/deb/rpm). Clean before build: `rm -rf release/ .next/ dist-electron/`.

## Docs index

| Doc | Path | Content |
|-----|------|---------|
| Architecture | [ARCHITECTURE.md](./ARCHITECTURE.md) | Dir structure, data flow, tech stack |
| Bridge | `docs/handover/bridge-system.md` | IM integration architecture |
| Bridge module | `src/lib/bridge/CLAUDE.md` | Bridge-specific conventions |
| Agent tools | `docs/handover/agent-tooling-todo-bridge.md` | SDK tool calls |
| Tech debt | `docs/exec-plans/tech-debt-tracker.md` | Known debt list |