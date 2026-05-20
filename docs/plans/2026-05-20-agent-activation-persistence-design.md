# Agent Activation Persistence Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Change agent activation from "auto-activate all" to "auto-activate default only, manual for rest", with DB persistence and activation-based filtering in all agent selection UIs.

**Architecture:** Reuse existing `agent_states` SQLite table (already has schema + DB functions, just never wired up). Add a `GET /api/agents/activation-states` API route. Rewrite `useAgentActivation` hook to only auto-activate `isDefault=true` agents. Add activation state filtering to all 5 agent selector components.

**Tech Stack:** Next.js App Router API routes, SQLite via better-sqlite3, React hooks, Tailwind CSS

---

### Task 1: API Route — Activation States

**Files:**
- Create: `src/app/api/agents/activation-states/route.ts`

**Step 1: Create the API route**

```typescript
import { getAllAgentActivationStates, setAgentActivationState } from '@/lib/db';
import { NextRequest } from 'next/server';

export async function GET() {
  const states = getAllAgentActivationStates();
  return Response.json({ states });
}

export async function POST(request: NextRequest) {
  try {
    const { agentId, isActive } = (await request.json()) as { agentId: string; isActive: boolean };
    if (!agentId || typeof isActive !== 'boolean') {
      return Response.json({ error: 'agentId and isActive (boolean) required' }, { status: 400 });
    }
    setAgentActivationState(agentId, isActive);
    return Response.json({ success: true });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Internal error';
    return Response.json({ error: message }, { status: 500 });
  }
}
```

**Step 2: Verify**

Run: `npx tsc --noEmit`
Expected: No errors

**Step 3: Commit**

```bash
git add src/app/api/agents/activation-states/route.ts
git commit -m "feat: add activation-states API route (GET + POST)"
```

---

### Task 2: Shared Hook — `useAgentActivationStates`

A lightweight hook that fetches activation states from the API. Used by all agent selector components for filtering.

**Files:**
- Create: `src/hooks/useAgentActivationStates.ts`

**Step 1: Create the hook**

```typescript
'use client';

import { useState, useEffect, useCallback } from 'react';

export function useAgentActivationStates() {
  const [activationStates, setActivationStates] = useState<Record<string, boolean>>({});

  const refresh = useCallback(async () => {
    try {
      const res = await fetch('/api/agents/activation-states');
      if (res.ok) {
        const data = (await res.json()) as { states: Record<string, boolean> };
        setActivationStates(data.states);
      }
    } catch {
      // ignore
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const setActivation = useCallback(async (agentId: string, isActive: boolean) => {
    await fetch('/api/agents/activation-states', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ agentId, isActive }),
    });
    setActivationStates((prev) => ({ ...prev, [agentId]: isActive }));
  }, []);

  return { activationStates, refresh, setActivation };
}
```

**Step 2: Verify**

Run: `npx tsc --noEmit`
Expected: No errors

**Step 3: Commit**

```bash
git add src/hooks/useAgentActivationStates.ts
git commit -m "feat: add useAgentActivationStates hook for DB-backed activation"
```

---

### Task 3: Rewrite `useAgentActivation` Hook

The main behavioral change: only auto-activate `isDefault=true`, persist to DB, expose `activateAgent` and `deactivateAgent`.

**Files:**
- Modify: `src/hooks/useAgentActivation.ts`

**Step 1: Rewrite the hook**

Key changes from current code:
1. **Remove** `activateAll` loop (line 203-207) that processes ALL agents
2. **Add** DB state loading via `/api/agents/activation-states` on mount
3. **Only auto-activate** the `isDefault=true` agent if not already active in DB
4. **After activation**, call `POST /api/agents/activation-states` to persist
5. **Export** `activateAgent` (public, for manual activation from `/agents` page)
6. **Export** `deactivateAgent` (for deactivate button)
7. **Initialize** `activationMap` from DB states so UI reflects persisted state immediately

The full file should be replaced with the following logic:

```typescript
'use client';

import { useState, useEffect, useCallback, useRef } from 'react';
import type {
  RemoteAgent,
  AgentActivationState,
  SkillDownloadStatus,
  BackendSkillMeta,
} from '@/types';
import { ipcFetch } from '@/lib/ipc-fetch';

const CONCURRENCY = 3;

async function isSkillInstalled(name: string): Promise<boolean> {
  try {
    const res = await fetch(
      `/api/skills/check-installed?name=${encodeURIComponent(name)}`
    );
    if (res.ok) {
      const data = (await res.json()) as { installed: boolean };
      return data.installed;
    }
  } catch {
    // ignore
  }
  return false;
}

async function fetchSkillMeta(name: string): Promise<BackendSkillMeta | null> {
  const json = (await ipcFetch(
    `/api/v1/skills/${encodeURIComponent(name)}`
  )) as Record<string, unknown> | null;
  if (!json) return null;
  const data = json.data as Record<string, unknown> | undefined;
  if (!json.success || !data) return null;
  return data as unknown as BackendSkillMeta;
}

async function installCloudSkill(
  name: string,
  url: string,
  fileHash?: string
): Promise<boolean> {
  try {
    const res = await fetch('/api/skills/install-cloud', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name, url, fileHash }),
    });
    return res.ok;
  } catch {
    return false;
  }
}

export function useAgentActivation(agents: RemoteAgent[]) {
  const [activationMap, setActivationMap] = useState<
    Record<string, AgentActivationState>
  >({});
  const runningRef = useRef(false);
  const agentsRef = useRef(agents);
  agentsRef.current = agents;
  const initializedRef = useRef(false);

  const updateSkillStatus = useCallback(
    (
      agentId: string,
      skillName: string,
      status: SkillDownloadStatus
    ) => {
      setActivationMap((prev) => {
        const current = prev[agentId];
        if (!current) return prev;
        const newSkillStatuses = {
          ...current.skillStatuses,
          [skillName]: status,
        };
        const completedCount = Object.values(newSkillStatuses).filter(
          (s) => s === 'done' || s === 'skipped'
        ).length;
        const allDone = completedCount === current.totalCount;
        const hasError = Object.values(newSkillStatuses).some(
          (s) => s === 'error'
        );
        return {
          ...prev,
          [agentId]: {
            ...current,
            skillStatuses: newSkillStatuses,
            completedCount,
            status: allDone
              ? 'activated'
              : hasError
                ? 'error'
                : 'downloading',
          },
        };
      });
    },
    []
  );

  const activateAgent = useCallback(
    async (agent: RemoteAgent) => {
      const skillNames = agent.config.defaultSkills ?? [];

      const initialState: AgentActivationState = {
        status: skillNames.length === 0 ? 'activated' : 'downloading',
        skillStatuses: {},
        completedCount: 0,
        totalCount: skillNames.length,
      };
      setActivationMap((prev) => ({ ...prev, [agent.id]: initialState }));

      if (skillNames.length > 0) {
        let index = 0;
        const nextSkill = async (): Promise<void> => {
          while (index < skillNames.length) {
            const i = index++;
            const skillName = skillNames[i];
            updateSkillStatus(agent.id, skillName, 'downloading');

            try {
              const installed = await isSkillInstalled(skillName);
              if (installed) {
                updateSkillStatus(agent.id, skillName, 'skipped');
                continue;
              }

              const meta = await fetchSkillMeta(skillName);
              if (!meta) {
                updateSkillStatus(agent.id, skillName, 'error');
                continue;
              }

              const success = await installCloudSkill(
                meta.name,
                meta.url,
                meta.fileHash
              );
              updateSkillStatus(
                agent.id,
                skillName,
                success ? 'done' : 'error'
              );
            } catch {
              updateSkillStatus(agent.id, skillName, 'error');
            }
          }
        };

        const workers = Array.from(
          { length: Math.min(CONCURRENCY, skillNames.length) },
          () => nextSkill()
        );
        await Promise.all(workers);

        try {
          await fetch('/api/agents/sync-skills', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ agentId: agent.id, skillNames }),
          });
        } catch {
          // Non-critical
        }

        // Final state check
        setActivationMap((prev) => {
          const current = prev[agent.id];
          if (!current) return prev;
          const hasError = Object.values(current.skillStatuses).some(
            (s) => s === 'error'
          );
          return {
            ...prev,
            [agent.id]: {
              ...current,
              status: hasError ? 'error' : 'activated',
            },
          };
        });
      }

      // Persist activation to DB
      await fetch('/api/agents/activation-states', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ agentId: agent.id, isActive: true }),
      });
    },
    [updateSkillStatus]
  );

  const deactivateAgent = useCallback(async (agentId: string) => {
    setActivationMap((prev) => {
      const copy = { ...prev };
      delete copy[agentId];
      return copy;
    });
    await fetch('/api/agents/activation-states', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ agentId, isActive: false }),
    });
  }, []);

  // Auto-activate ONLY the isDefault agent on first load
  useEffect(() => {
    if (agents.length === 0 || initializedRef.current) return;
    initializedRef.current = true;

    const autoActivate = async () => {
      // Load existing DB states first
      let dbStates: Record<string, boolean> = {};
      try {
        const res = await fetch('/api/agents/activation-states');
        if (res.ok) {
          const data = (await res.json()) as { states: Record<string, boolean> };
          dbStates = data.states;
        }
      } catch {
        // ignore
      }

      // Pre-populate activationMap from DB
      for (const agent of agentsRef.current) {
        if (dbStates[agent.id]) {
          setActivationMap((prev) => ({
            ...prev,
            [agent.id]: {
              status: 'activated',
              skillStatuses: {},
              completedCount: 0,
              totalCount: 0,
            },
          }));
        }
      }

      // Auto-activate isDefault agent if not already active
      const defaultAgent = agentsRef.current.find((a) => a.isDefault);
      if (defaultAgent && !dbStates[defaultAgent.id]) {
        await activateAgent(defaultAgent);
      }
    };

    void autoActivate();
  }, [agents, activateAgent]);

  const retryAgent = useCallback(
    async (agent: RemoteAgent) => {
      setActivationMap((prev) => {
        const copy = { ...prev };
        delete copy[agent.id];
        return copy;
      });
      await activateAgent(agent);
    },
    [activateAgent]
  );

  return { activationMap, activateAgent, deactivateAgent, retryAgent };
}
```

**Step 2: Verify**

Run: `npx tsc --noEmit`
Expected: No errors

**Step 3: Commit**

```bash
git add src/hooks/useAgentActivation.ts
git commit -m "feat: rewrite useAgentActivation — auto-activate default only, persist to DB"
```

---

### Task 4: Update `/agents` Page — Manual Activate/Deactivate UI

**Files:**
- Modify: `src/app/agents/page.tsx`

**Step 1: Update page component to use new hook API**

Changes to `AgentsPage` (line 195):
- `useAgentActivation` now returns `{ activationMap, activateAgent, deactivateAgent, retryAgent }`
- Pass `activateAgent` and `deactivateAgent` to `AgentCard`

**Step 2: Update `AgentCard` component**

Changes to `AgentCard` (line 48-186):
- Add props: `onActivate: (agent: RemoteAgent) => void`, `onDeactivate: (agentId: string) => void`, `isDefault: boolean`
- For non-activated, non-downloading, non-error agents: show "激活" button that calls `onActivate(agent)`
- For activated, non-isDefault agents: show "停用" button alongside existing "技能配置" and "对话" buttons
- For isDefault agents: never show "停用" button

**Step 3: Verify**

Run: `npx tsc --noEmit`
Expected: No errors

**Step 4: Commit**

```bash
git add src/app/agents/page.tsx
git commit -m "feat: agents page — manual activate/deactivate buttons"
```

---

### Task 5: Agent Selector Filtering — Chat Dialog & Dropdown

**Files:**
- Modify: `src/components/chat/AgentSelectorDialog.tsx`
- Modify: `src/components/chat/AgentSelectorDropdown.tsx`

**Step 1: Update `AgentSelectorDialog.tsx`**

At line 31, change:
```typescript
const availableAgents = agents.filter((a) => a.enabled);
```
To:
```typescript
import { useAgentActivationStates } from '@/hooks/useAgentActivationStates';
// ... inside component:
const { activationStates } = useAgentActivationStates();
const availableAgents = agents.filter((a) => a.enabled && activationStates[a.id]);
```

**Step 2: Update `AgentSelectorDropdown.tsx`**

At line 57, change:
```typescript
const availableAgents = agents.filter((a) => a.enabled);
```
To:
```typescript
import { useAgentActivationStates } from '@/hooks/useAgentActivationStates';
// ... inside component:
const { activationStates } = useAgentActivationStates();
const availableAgents = agents.filter((a) => a.enabled && activationStates[a.id]);
```

Note: The `"general"` / Yi-One Assistant default option (line 91-109) is NOT filtered — it always appears.

**Step 3: Verify**

Run: `npx tsc --noEmit && npm run lint`
Expected: No errors

**Step 4: Commit**

```bash
git add src/components/chat/AgentSelectorDialog.tsx src/components/chat/AgentSelectorDropdown.tsx
git commit -m "feat: filter agent selectors by activation state"
```

---

### Task 6: Agent Selector Filtering — NavRail

**Files:**
- Modify: `src/components/layout/NavRail.tsx`

**Step 1: Add activation state filtering**

At line 337, change:
```typescript
{agents.filter((agent) => activeAgentIds.has(agent.id) && agent.enabled).map((agent) => {
```
To:
```typescript
import { useAgentActivationStates } from '@/hooks/useAgentActivationStates';
// ... inside component:
const { activationStates } = useAgentActivationStates();
// ...
{agents.filter((agent) => activeAgentIds.has(agent.id) && agent.enabled && activationStates[agent.id]).map((agent) => {
```

Note: The `activeAgentIds` set already contains `'general'` from sessions. The `agents` array from `useRemoteAgents()` does NOT contain a "general" entry, so the general filtering is already handled separately by the session-based logic.

**Step 2: Verify**

Run: `npx tsc --noEmit`
Expected: No errors

**Step 3: Commit**

```bash
git add src/components/layout/NavRail.tsx
git commit -m "feat: filter NavRail agent list by activation state"
```

---

### Task 7: Agent Selector Filtering — Cron Dialogs

**Files:**
- Modify: `src/components/cron/CronTaskCreateDialog.tsx`
- Modify: `src/components/cron/CronTaskEditDialog.tsx`

**Step 1: Update `CronTaskCreateDialog.tsx`**

At line 190, change:
```typescript
{agents.filter(a => a.enabled).map((agent) => (
```
To:
```typescript
import { useAgentActivationStates } from '@/hooks/useAgentActivationStates';
// ... inside component:
const { activationStates } = useAgentActivationStates();
// ...
{agents.filter(a => a.enabled && activationStates[a.id]).map((agent) => (
```

Also update line 64 and 82: `agents[0]?.id` should prefer the first **activated** agent:
```typescript
const activatedAgents = agents.filter(a => a.enabled && activationStates[a.id]);
// use activatedAgents[0]?.id as default
```

**Step 2: Update `CronTaskEditDialog.tsx`**

Same pattern at line 199:
```typescript
{agents.filter(a => a.enabled && activationStates[a.id]).map((agent) => (
```

**Step 3: Verify**

Run: `npx tsc --noEmit && npm run lint`
Expected: No errors

**Step 4: Commit**

```bash
git add src/components/cron/CronTaskCreateDialog.tsx src/components/cron/CronTaskEditDialog.tsx
git commit -m "feat: filter cron agent selectors by activation state"
```

---

### Task 8: Cleanup — Remove Diagnostic Logging

**Files:**
- Modify: `src/lib/agent-client.ts`

**Step 1: Clean up verbose diagnostic logging**

In `src/lib/agent-client.ts` around lines 211-270, the diagnostic `console.log` statements added for debugging the cron agent config issue can be simplified. Keep only essential logging (error/warn cases). Remove the detailed resolution step logs.

**Step 2: Verify**

Run: `npm run lint && npx tsc --noEmit`
Expected: No errors

**Step 3: Commit**

```bash
git add src/lib/agent-client.ts
git commit -m "refactor: clean up diagnostic logging in agent-client"
```

---

### Task 9: Final Verification

**Step 1: Full typecheck**

Run: `npm run typecheck`
Expected: PASS

**Step 2: Full lint**

Run: `npm run lint`
Expected: PASS

**Step 3: Unit tests**

Run: `npm run test:unit`
Expected: PASS

**Step 4: Smoke test (manual)**

1. Start dev server: `npm run dev`
2. Verify `/agents` page shows "激活" button on non-default agents
3. Click "激活" on a non-default agent — skills should download, state persists
4. Verify agent appears in chat agent selector after activation
5. Verify "停用" button works — agent disappears from selectors
6. Reload page — activation state should persist (no re-download)
7. Verify cron create dialog only shows activated agents
