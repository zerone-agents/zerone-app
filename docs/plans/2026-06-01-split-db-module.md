# Split db.ts into domain modules

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Refactor the 3240-line `src/lib/db.ts` monolith into focused domain modules under `src/lib/db/`.

**Architecture:** Keep the existing API surface intact by re-exporting everything from `src/lib/db/index.ts`. Split by domain (sessions, messages, settings, tasks, providers, media, bridge, agents, etc.) so each file is <500 lines and owns one logical concern.

**Tech Stack:** TypeScript, better-sqlite3, Next.js App Router

---

## Overview

`src/lib/db.ts` currently contains:
- Database connection & lifecycle (`getDb`, `closeDb`, `initDb`)
- Schema migrations & integrity checks (`runMigrations`, `migrateDb`, `ensureFtsIntegrity`)
- ~25 domain sections (sessions, messages, settings, tasks, providers, media jobs/items/context, locks, permissions, bridge, weixin, users, drafts, cron, agents, etc.)

**38 files** import from `@/lib/db`. The refactor must not break any of them.

**Strategy:**
1. Create `src/lib/db/` directory
2. Extract each domain into its own file
3. `src/lib/db/index.ts` becomes the barrel file: re-exports everything + owns `getDb`/`closeDb`
4. Update all 38 import sites to use the new barrel (`@/lib/db` still works)
5. Delete `src/lib/db.ts`
6. Verify with lint + typecheck

---

## Task 1: Create directory + shared utilities

**Files:**
- Create: `src/lib/db/utils.ts`
- Create: `src/lib/db/index.ts` (shell)

**Step 1: Extract shared helpers to `utils.ts`**

Copy from `src/lib/db.ts`:
- `slugify` (lines 11-19)
- `generateProviderId` (lines 24-40)
- `parseSession` (lines 1161-1176)
- `extractCleanText` (find the function — search for it)

`utils.ts` should import `ChatSession` from `@/types` and `crypto` from `crypto`.

```typescript
import crypto from 'crypto';
import type { ChatSession } from '@/types';

export function slugify(text: string): string { ... }
export function generateProviderId(data: { name?: string; preset_key?: string; is_builtin?: boolean }): string { ... }
export function parseSession(row: Record<string, unknown>): ChatSession { ... }
```

**Step 2: Create `index.ts` shell**

```typescript
import Database from 'better-sqlite3';

export { getDb, closeDb } from './connection';
// Will add re-exports after all domain files are created
```

**Step 3: Verify no syntax errors**

Run: `npx tsc --noEmit src/lib/db/utils.ts 2>&1 | head -5`
Expected: No errors (or only "Cannot find module" for missing files, which is expected).

**Step 4: Commit**

```bash
git add src/lib/db/
git commit -m "chore(db): create db/ directory and shared utils"
```

---

## Task 2: Extract database connection + migrations

**Files:**
- Create: `src/lib/db/connection.ts`
- Create: `src/lib/db/migrations.ts`
- Modify: `src/lib/db/index.ts`

**Step 1: Extract connection logic**

From `src/lib/db.ts` lines 1-103, create `connection.ts`:

```typescript
import Database from 'better-sqlite3';
import path from 'path';
import fs from 'fs';
import os from 'os';

let db: Database.Database | null = null;
let dbPath: string | null = null;

function getDbPath(): string { ... }

export function getDb(): Database.Database { ... }
export function closeDb(): void { ... }
```

Move `registerShutdownHandlers` and its call from lines 2828-2889 + 3134 into `connection.ts` as a side-effect at the bottom.

**Step 2: Extract migrations**

From `src/lib/db.ts` lines 105-1155, create `migrations.ts`:

```typescript
import Database from 'better-sqlite3';
import crypto from 'crypto';
import { getDb } from './connection';
import { VENDOR_PRESETS } from '../provider-catalog';
import { generateProviderId } from './utils';

export function initDb(db: Database.Database): void { ... }
export function runMigrations(db: Database.Database): void { ... }
export function ensureFtsIntegrity(db: Database.Database): void { ... }
export function syncBuiltinProvider(db: Database.Database): void { ... }
export function migrateDb(db: Database.Database): void { ... }
```

Note: `migrateDb` is currently called from `initDb` inside `getDb`. Keep that call chain.

**Step 3: Wire connection.ts to call migrations**

In `connection.ts`, inside `getDb()`, after `initDb(db)` (line 100), ensure `initDb` is imported from `./migrations`.

**Step 4: Update `index.ts` to re-export connection**

```typescript
export { getDb, closeDb } from './connection';
```

**Step 5: Verify**

Run: `npx tsc --noEmit src/lib/db/connection.ts src/lib/db/migrations.ts 2>&1 | head -10`
Expected: No errors.

**Step 6: Commit**

```bash
git add src/lib/db/
git commit -m "chore(db): extract connection and migrations"
```

---

## Task 3: Extract sessions

**Files:**
- Create: `src/lib/db/sessions.ts`
- Modify: `src/lib/db/index.ts`

**Step 1: Copy session functions**

From `src/lib/db.ts` lines 1157-1329, create `sessions.ts`:

```typescript
import { getDb } from './connection';
import { parseSession } from './utils';
import type { ChatSession } from '@/types';
import crypto from 'crypto';
import path from 'path';
import os from 'os';
import fs from 'fs';

export function getAllSessions(): ChatSession[] { ... }
export function getActiveSessions(): ChatSession[] { ... }
export function getSession(id: string): ChatSession | undefined { ... }
export function createSession(...): ChatSession { ... }
// ... all session functions
```

**Step 2: Re-export from index.ts**

```typescript
export * from './sessions';
```

**Step 3: Verify**

Run: `npx tsc --noEmit src/lib/db/sessions.ts 2>&1 | head -5`
Expected: No errors.

**Step 4: Commit**

```bash
git add src/lib/db/
git commit -m "chore(db): extract sessions module"
```

---

## Task 4: Extract messages

**Files:**
- Create: `src/lib/db/messages.ts`
- Modify: `src/lib/db/index.ts`

**Step 1: Copy message functions**

From `src/lib/db.ts` lines 1330-1566, create `messages.ts`:

```typescript
import { getDb } from './connection';
import type { Message } from '@/types';

export function getMessages(...) { ... }
export function addMessage(...) { ... }
export function addSystemNotice(...) { ... }
export function updateMessageContent(...) { ... }
export function updateMessageFeedback(...) { ... }
export function updateLatestAssistantMessage(...) { ... }
export function updateMessageBySessionAndHint(...) { ... }
export function getMessageCountAfter(...) { ... }
export function clearSessionMessages(...) { ... }
export function getMessageRowidsBySession(...) { ... }
export function truncateMessagesAfter(...) { ... }
```

Note: `extractCleanText` (used by `ensureFtsIntegrity`) should be in `utils.ts`. If not already there, move it now.

**Step 2: Re-export**

Add to `index.ts`:
```typescript
export * from './messages';
```

**Step 3-4: Verify + commit**

---

## Task 5: Extract settings

**Files:**
- Create: `src/lib/db/settings.ts`
- Modify: `src/lib/db/index.ts`

**Step 1: Copy settings functions**

From `src/lib/db.ts` lines 1567-1602, create `settings.ts`:

```typescript
import { getDb } from './connection';
import type { SettingsMap } from '@/types';

export function getSetting(key: string): string | undefined { ... }
export function setSetting(key: string, value: string): void { ... }
export function deleteSetting(key: string): void { ... }
export function getAllSettings(): SettingsMap { ... }
```

**Step 2-4: Re-export, verify, commit**

---

## Task 6: Extract tasks

**Files:**
- Create: `src/lib/db/tasks.ts`
- Modify: `src/lib/db/index.ts`

**Step 1: Copy task functions**

From `src/lib/db.ts` lines 1603-1697, create `tasks.ts`:

```typescript
import { getDb } from './connection';
import type { TaskItem, TaskStatus } from '@/types';

export function getTasksBySession(...) { ... }
export function getTask(...) { ... }
export function createTask(...) { ... }
export function updateTask(...) { ... }
export function deleteTask(...) { ... }
export function syncSdkTasks(...) { ... }
```

**Step 2-4: Re-export, verify, commit**

---

## Task 7: Extract providers

**Files:**
- Create: `src/lib/db/providers.ts`
- Modify: `src/lib/db/index.ts`

**Step 1: Copy provider functions**

From `src/lib/db.ts` lines 1698-1871, create `providers.ts`:

```typescript
import { getDb } from './connection';
import crypto from 'crypto';
import type { ApiProvider, CreateProviderRequest, UpdateProviderRequest } from '@/types';

export function getAllProviders(): ApiProvider[] { ... }
export function getProvider(...) { ... }
export function createProvider(...) { ... }
export function updateProvider(...) { ... }
export function deleteProvider(...) { ... }
export function getProviderOptions(...) { ... }
export function setProviderOptions(...) { ... }
export function getModelsForProvider(...) { ... }
export function upsertProviderModel(...) { ... }
export function deleteProviderModel(...) { ... }
```

**Step 2-4: Re-export, verify, commit**

---

## Task 8: Extract media (jobs + items + context events)

**Files:**
- Create: `src/lib/db/media.ts`
- Modify: `src/lib/db/index.ts`

**Step 1: Copy media functions**

From `src/lib/db.ts` lines 1872-2094, create `media.ts`:

```typescript
import { getDb } from './connection';
import crypto from 'crypto';
import type { MediaJob, MediaJobStatus, MediaJobItem, MediaJobItemStatus, MediaContextEvent, BatchConfig } from '@/types';

export function createMediaJob(...) { ... }
export function getMediaJob(...) { ... }
export function getMediaJobsBySession(...) { ... }
export function getAllMediaJobs(...) { ... }
export function updateMediaJobStatus(...) { ... }
export function updateMediaJobCounters(...) { ... }
export function deleteMediaJob(...) { ... }
export function createMediaJobItems(...) { ... }
export function getMediaJobItems(...) { ... }
export function updateMediaJobItemStatus(...) { ... }
export function createContextEvent(...) { ... }
```

Note: Include the `DEFAULT_BATCH_CONFIG` constant.

**Step 2-4: Re-export, verify, commit**

---

## Task 9: Extract locks + permissions

**Files:**
- Create: `src/lib/db/locks.ts`
- Create: `src/lib/db/permissions.ts`
- Modify: `src/lib/db/index.ts`

**Step 1: Extract locks**

From `src/lib/db.ts` lines 2095-2175, create `locks.ts`:

```typescript
import { getDb } from './connection';
import crypto from 'crypto';

export function acquireSessionLock(...) { ... }
export function renewSessionLock(...) { ... }
export function releaseSessionLock(...) { ... }
export function setSessionRuntimeStatus(...) { ... }
```

**Step 2: Extract permissions**

From `src/lib/db.ts` lines 2176-2272, create `permissions.ts`:

```typescript
import { getDb } from './connection';
import crypto from 'crypto';

export function getPermissionRequest(...) { ... }
export function createPermissionRequest(...) { ... }
export function resolvePermissionRequest(...) { ... }
export function getPendingPermissionRequests(...) { ... }
```

**Step 3-5: Re-export, verify, commit**

---

## Task 10: Extract bridge

**Files:**
- Create: `src/lib/db/bridge.ts`
- Modify: `src/lib/db/index.ts`

**Step 1: Copy all bridge functions**

From `src/lib/db.ts` lines 2273-2603, create `bridge.ts`:

```typescript
import { getDb } from './connection';
import crypto from 'crypto';
import type { ChannelType, ChannelBinding } from '../bridge/types';

export function getChannelBinding(...) { ... }
export function upsertChannelBinding(...) { ... }
export function listChannelBindings(...) { ... }
export function updateChannelBinding(...) { ... }
export function getChannelOffset(...) { ... }
export function setChannelOffset(...) { ... }
export function checkDedup(...) { ... }
export function insertDedup(...) { ... }
export function cleanupExpiredDedup(...) { ... }
export function insertOutboundRef(...) { ... }
export function getOutboundRefs(...) { ... }
export function insertAuditLog(...) { ... }
export function getAuditLogs(...) { ... }
export function insertPermissionLink(...) { ... }
export function getPermissionLink(...) { ... }
export function markPermissionLinkResolved(...) { ... }
```

**Step 2-4: Re-export, verify, commit**

---

## Task 11: Extract weixin + users + drafts

**Files:**
- Create: `src/lib/db/weixin.ts`
- Create: `src/lib/db/users.ts`
- Create: `src/lib/db/drafts.ts`
- Modify: `src/lib/db/index.ts`

**Step 1: Extract weixin**

From `src/lib/db.ts` lines 2604-2709, create `weixin.ts`:

```typescript
import { getDb } from './connection';
import crypto from 'crypto';

export interface WeixinAccountRow { ... }
export function getWeixinAccount(...) { ... }
export function listWeixinAccounts(...) { ... }
export function setWeixinAccountEnabled(...) { ... }
export function deleteWeixinAccount(...) { ... }
```

**Step 2: Extract users**

From `src/lib/db.ts` lines 2710-2797, create `users.ts`:

```typescript
import { getDb } from './connection';

export function upsertUser(...) { ... }
export function getUserById(...) { ... }
```

**Step 3: Extract drafts**

From `src/lib/db.ts` lines 2798-2827, create `drafts.ts`:

```typescript
import { getDb } from './connection';

export function getDraft(...) { ... }
export function saveDraft(...) { ... }
export function deleteDraft(...) { ... }
```

**Step 4-6: Re-export, verify, commit**

---

## Task 12: Extract cron + agents + cleanup

**Files:**
- Create: `src/lib/db/cron.ts`
- Create: `src/lib/db/agents.ts`
- Modify: `src/lib/db/index.ts`

**Step 1: Extract cron**

From `src/lib/db.ts` lines 2891-3097, create `cron.ts`:

```typescript
import { getDb } from './connection';
import crypto from 'crypto';
import type { CronExecution } from '@/types';

export function createCronExecution(...) { ... }
export function getCronExecution(...) { ... }
export function updateCronExecution(...) { ... }
export function deleteCronExecution(...) { ... }
export function getCronExecutions(...) { ... }
```

**Step 2: Extract agents**

From `src/lib/db.ts` lines 3098-3240, create `agents.ts`:

```typescript
import { getDb } from './connection';

export function getAgentActivationState(...) { ... }
export function setAgentActivationState(...) { ... }
export function getAllAgentActivationStates(...) { ... }
export function getAgentSkillNames(...) { ... }
export function addAgentSkill(...) { ... }
export function removeAgentSkill(...) { ... }
export function getAllAgentConfigs(...) { ... }
export function getAgentConfig(...) { ... }
export function saveAgentConfigs(...) { ... }
export function syncAgentSkills(...) { ... }
```

**Step 3: Token Usage Cleanup**

The token usage cleanup function (lines 3130-3135) is just a few lines. Merge it into `cron.ts` or keep it as a small function in `agents.ts`. Add it to `cron.ts` since it's cleanup-related:

```typescript
export function cleanupTokenUsage(): void { ... }
```

**Step 4-6: Re-export, verify, commit**

---

## Task 13: Update all import sites

**Files:**
- Modify: 38 files listed below

The barrel `src/lib/db/index.ts` re-exports everything, so `@/lib/db` still works. However, some imports might need adjustment if we removed any functions or changed signatures.

**Import sites to verify:**

```
src/app/api/draft/route.ts
src/app/api/settings/discord/verify/route.ts
src/app/api/settings/discord/route.ts
src/app/api/settings/app/route.ts
src/app/api/settings/feishu/verify/route.ts
src/app/api/settings/feishu/route.ts
src/app/api/settings/weixin/accounts/[accountId]/route.ts
src/app/api/settings/weixin/accounts/route.ts
src/app/api/settings/weixin/route.ts
src/app/api/settings/telegram/verify/route.ts
src/app/api/settings/telegram/route.ts
src/app/api/settings/qq/verify/route.ts
src/app/api/settings/qq/route.ts
src/app/api/tasks/route.ts
src/app/api/tasks/[id]/route.ts
src/app/api/chat/messages/route.ts
src/app/api/chat/system-notice/route.ts
src/app/api/chat/sessions/by-cwd/route.ts
src/app/api/chat/sessions/route.ts
src/app/api/chat/sessions/[id]/messages/route.ts
src/app/api/chat/sessions/[id]/route.ts
src/app/api/chat/route.ts
src/app/api/chat/files/route.ts
src/app/api/chat/rollback/route.ts
src/app/api/chat/permission/route.ts
src/app/api/plugins/mcp/status/route.ts
src/app/api/bridge/settings/route.ts
src/app/api/bridge/channels/route.ts
src/app/api/setup/recent-projects/route.ts
src/app/api/setup/route.ts
src/app/api/agents/add-skill-default/route.ts
src/app/api/agents/sync-skills/route.ts
src/app/api/agents/activation-states/route.ts
src/app/api/agents/persist-configs/route.ts
src/app/api/cron/executions/[id]/route.ts
src/lib/cron/cron-service.ts
src/lib/cron/headless-executor.ts
src/lib/cron/cron-storage.ts
```

**Step 1: No code changes needed for imports**

Since `index.ts` re-exports everything as `export * from './X'`, all existing `import { ... } from '@/lib/db'` statements continue to work.

**Step 2: Verify no broken imports**

Run: `npx tsc --noEmit 2>&1 | grep "Cannot find module" | head -10`
Expected: No output (or only unrelated errors).

**Step 3: Commit**

```bash
git add src/app/api/ src/lib/cron/
git commit -m "chore(db): verify all imports work with new barrel"
```

---

## Task 14: Delete old db.ts + final verification

**Files:**
- Delete: `src/lib/db.ts`

**Step 1: Remove the monolith**

```bash
rm src/lib/db.ts
```

**Step 2: Ensure no stray references**

Run: `grep -rn "from '@/lib/db'" src/ | grep -v "db/"`
Expected: No output.

**Step 3: Run lint**

Run: `npm run lint`
Expected: No db-related errors.

**Step 4: Run typecheck**

Run: `npm run typecheck`
Expected: No db-related errors. (Note: main branch may have pre-existing errors unrelated to this change.)

**Step 5: Commit**

```bash
git add src/lib/db.ts
git commit -m "chore(db): delete monolithic db.ts"
```

---

## Task 15: Final review

**Checklist:**
- [ ] `src/lib/db/` directory exists with all domain files
- [ ] `src/lib/db.ts` is deleted
- [ ] All 38 import sites still compile
- [ ] `npm run lint` passes
- [ ] `npm run typecheck` has no new errors
- [ ] Database connection (`getDb`) still works at runtime
- [ ] Migrations still run on startup

**Optional: Add an index export list**

Instead of `export * from './X'`, consider being explicit in `index.ts`:

```typescript
export { getDb, closeDb } from './connection';
export { getAllSessions, getSession, createSession, ... } from './sessions';
// ... etc
```

This is cleaner but requires maintaining the list. For this refactor, `export *` is acceptable.

---

## Risks & Mitigations

| Risk | Mitigation |
|------|------------|
| Missing exports in barrel file | After each task, run `tsc --noEmit` on the new file |
| Circular dependencies | Never import from `index.ts` inside domain files; only import from `./connection` or sibling files |
| Lost side effects (`registerShutdownHandlers`) | Keep the call in `connection.ts` at module level |
| Pre-existing tsc errors mask new ones | Note baseline errors before starting; compare after |

---

## Post-Merge

After this refactor is merged:
1. Update `ARCHITECTURE.md` to document the new `src/lib/db/` structure
2. Future DB changes should touch only the relevant domain file
3. Consider adding unit tests per domain file (currently tests import from `@/lib/db` and will auto-adapt)
