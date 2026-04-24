# Smart Permission Policy Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Implement intelligent tool permission policy with risk-level classification, workspace path checking, and session-level approval caching.

**Architecture:** Extract canUseTool logic into `src/lib/permission-policy.ts`. Three-level risk classification (high/medium/low). Workspace path extraction + validation. SessionApprovedRegistry stores approved risk levels per session using globalThis.

**Tech Stack:** TypeScript, path module, globalThis for cross-module state sharing

---

## Task 1: Create permission-policy.ts with core types and constants

**Files:**
- Create: `src/lib/permission-policy.ts`

**Step 1: Write the file with risk level constants and types**

```typescript
import path from 'path';
import os from 'os';
import type { CanUseToolResult } from '@zerone-agent/open-agent-sdk';

export const TOOL_RISK_LEVELS = {
  high: ['Write', 'Edit', 'Bash', 'Agent', 'CronCreate', 'RemoteTrigger'],
  medium: [
    'EnterWorktree', 'ExitWorktree',
    'TeamCreate', 'TeamDelete',
    'NotebookEdit', 'Config', 'SendMessage',
  ],
  low: [
    'Read', 'Glob', 'Grep', 'LSP', 'Skill', 'TodoWrite',
    'WebFetch', 'WebSearch', 'ListMcpResource', 'ReadMcpResource',
    'ToolSearch', 'TaskCreate', 'TaskList', 'TaskUpdate', 'TaskGet',
    'TaskStop', 'TaskOutput', 'AskUserQuestion', 'CronList', 'CronDelete',
  ],
} as const;

export type RiskLevel = 'high' | 'medium' | 'low';

export function getRiskLevel(toolName: string): RiskLevel {
  if (TOOL_RISK_LEVELS.high.includes(toolName as typeof TOOL_RISK_LEVELS.high[number])) return 'high';
  if (TOOL_RISK_LEVELS.medium.includes(toolName as typeof TOOL_RISK_LEVELS.medium[number])) return 'medium';
  return 'low';
}
```

**Step 2: Run typecheck**

Run: `npm run typecheck`
Expected: PASS (file is valid TypeScript)

**Step 3: Commit**

```bash
git add src/lib/permission-policy.ts
git commit -m "feat(permission): add risk level constants and getRiskLevel function"
```

---

## Task 2: Add path extraction and workspace validation functions

**Files:**
- Modify: `src/lib/permission-policy.ts`

**Step 1: Add path extraction function**

```typescript
export function extractPathFromInput(toolName: string, input: unknown): string | null {
  const inp = input as Record<string, unknown>;
  
  // Common path fields
  if (inp.file_path && typeof inp.file_path === 'string') return inp.file_path;
  if (inp.path && typeof inp.path === 'string') return inp.path;
  
  // Tool-specific fields
  if (toolName === 'NotebookEdit' && inp.notebook_path && typeof inp.notebook_path === 'string') {
    return inp.notebook_path;
  }
  if (toolName === 'LSP' && inp.root_path && typeof inp.root_path === 'string') {
    return inp.root_path;
  }
  if (toolName === 'Bash' && inp.command && typeof inp.command === 'string') {
    const cmd = inp.command;
    const match = cmd.match(/(?:~\/|\.\/|\/)[\w\/.\-]+/);
    return match ? match[0] : null;
  }
  
  return null;
}
```

**Step 2: Add workspace path validation function**

```typescript
export function isPathInWorkspace(pathStr: string, workingDir: string): boolean {
  if (!pathStr || !workingDir) return true;
  
  let normalizedPath = pathStr;
  if (pathStr.startsWith('~')) {
    normalizedPath = pathStr.replace('~', os.homedir());
  }
  
  const absolutePath = path.isAbsolute(normalizedPath)
    ? normalizedPath
    : path.resolve(workingDir, normalizedPath);
  
  const absoluteWorkingDir = path.resolve(workingDir);
  
  return absolutePath.startsWith(absoluteWorkingDir);
}
```

**Step 3: Run typecheck**

Run: `npm run typecheck`
Expected: PASS

**Step 4: Commit**

```bash
git add src/lib/permission-policy.ts
git commit -m "feat(permission): add extractPathFromInput and isPathInWorkspace functions"
```

---

## Task 3: Add SessionApprovedRegistry class

**Files:**
- Modify: `src/lib/permission-policy.ts`

**Step 1: Add SessionApprovedRegistry class**

```typescript
const GLOBAL_KEY_PREFIX = '__yione_session_approved__';

class SessionApprovedRegistryImpl {
  private getKey(sessionId: string): string {
    return `${GLOBAL_KEY_PREFIX}${sessionId}`;
  }
  
  get(sessionId: string): Set<RiskLevel> {
    const key = this.getKey(sessionId);
    const existing = (globalThis as Record<string, unknown>)[key];
    if (!existing || !(existing instanceof Set)) {
      const newSet = new Set<RiskLevel>();
      (globalThis as Record<string, unknown>)[key] = newSet;
      return newSet;
    }
    return existing as Set<RiskLevel>;
  }
  
  approve(sessionId: string, riskLevel: RiskLevel): void {
    this.get(sessionId).add(riskLevel);
  }
  
  isApproved(sessionId: string, riskLevel: RiskLevel): boolean {
    return this.get(sessionId).has(riskLevel);
  }
  
  clear(sessionId: string): void {
    const key = this.getKey(sessionId);
    (globalThis as Record<string, unknown>)[key] = undefined;
  }
}

export const SessionApprovedRegistry = new SessionApprovedRegistryImpl();
```

**Step 2: Run typecheck**

Run: `npm run typecheck`
Expected: PASS

**Step 3: Commit**

```bash
git add src/lib/permission-policy.ts
git commit -m "feat(permission): add SessionApprovedRegistry for session-level approval caching"
```

---

## Task 4: Add PermissionDecision type to types/index.ts

**Files:**
- Modify: `src/types/index.ts`

**Step 1: Add PermissionDecision type**

Find the `PermissionRequestEvent` type definition and update the decision-related types:

```typescript
export type PermissionDecision = 'allow' | 'allow_session' | 'deny';
```

Also update `PermissionResponseRequest` if needed to use this type.

**Step 2: Run typecheck**

Run: `npm run typecheck`
Expected: PASS

**Step 3: Commit**

```bash
git add src/types/index.ts
git commit -m "feat(permission): add PermissionDecision type"
```

---

## Task 5: Create createCanUseToolHandler function

**Files:**
- Modify: `src/lib/permission-policy.ts`

**Step 1: Add createCanUseToolHandler function**

```typescript
import { registerPendingPermission } from './permission-registry';
import { createPermissionRequest } from './db';
import type { PermissionRequestEvent } from '@/types';

interface CanUseToolHandlerOptions {
  sessionId: string;
  workingDir: string;
  sendSSE: (event: PermissionRequestEvent) => void;
  abortSignal?: AbortSignal;
}

export function createCanUseToolHandler(
  options: CanUseToolHandlerOptions,
): (tool: { name: string }, input: unknown) => Promise<CanUseToolResult> {
  return async (tool, input) => {
    const toolName = tool.name;
    const riskLevel = getRiskLevel(toolName);
    
    const pathStr = extractPathFromInput(toolName, input);
    const pathOutsideWorkspace = pathStr && !isPathInWorkspace(pathStr, options.workingDir);
    
    if (!pathOutsideWorkspace && SessionApprovedRegistry.isApproved(options.sessionId, riskLevel)) {
      return { behavior: 'allow', updatedInput: input as Record<string, unknown> };
    }
    
    const permissionRequestId = `perm-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    
    const permEvent: PermissionRequestEvent = {
      permissionRequestId,
      toolName,
      toolInput: input as Record<string, unknown>,
      riskLevel,
      pathOutside: pathOutsideWorkspace
        ? { path: pathStr!, workspace: options.workingDir }
        : undefined,
      suggestions: undefined,
      decisionReason: undefined,
      blockedPath: undefined,
      toolUseId: '',
      description: undefined,
    };
    
    const expiresAt = new Date(Date.now() + 5 * 60 * 1000).toISOString().replace('T', ' ').split('.')[0];
    try {
      createPermissionRequest({
        id: permissionRequestId,
        sessionId: options.sessionId,
        sdkSessionId: '',
        toolName,
        toolInput: JSON.stringify(input),
        decisionReason: '',
        expiresAt,
      });
    } catch (e) {
      console.warn('[permission-policy] Failed to persist permission request:', e);
    }
    
    options.sendSSE(permEvent);
    
    const result = await registerPendingPermission(
      permissionRequestId,
      input as Record<string, unknown>,
      options.abortSignal,
    );
    
    if (result.behavior === 'allow_session') {
      SessionApprovedRegistry.approve(options.sessionId, riskLevel);
      return { behavior: 'allow', updatedInput: input as Record<string, unknown> };
    }
    
    return result;
  };
}
```

**Step 2: Run typecheck**

Run: `npm run typecheck`
Expected: PASS (may need to add riskLevel/pathOutside fields to PermissionRequestEvent type)

**Step 3: Update PermissionRequestEvent type if needed**

If typecheck fails due to missing fields in `PermissionRequestEvent`, add them in `src/types/index.ts`:

```typescript
export interface PermissionRequestEvent {
  permissionRequestId: string;
  toolName: string;
  toolInput: Record<string, unknown>;
  riskLevel?: 'high' | 'medium' | 'low';
  pathOutside?: { path: string; workspace: string };
  suggestions?: string[];
  decisionReason?: string;
  blockedPath?: string;
  toolUseId: string;
  description?: string;
}
```

**Step 4: Run typecheck again**

Run: `npm run typecheck`
Expected: PASS

**Step 5: Commit**

```bash
git add src/lib/permission-policy.ts src/types/index.ts
git commit -m "feat(permission): add createCanUseToolHandler with risk-based decision logic"
```

---

## Task 6: Refactor agent-client.ts to use permission-policy

**Files:**
- Modify: `src/lib/agent-client.ts:447-502` (replace canUseTool implementation)

**Step 1: Import permission-policy module**

At the top of `agent-client.ts`, add:

```typescript
import { createCanUseToolHandler } from './permission-policy';
```

**Step 2: Replace canUseTool implementation**

Replace the existing `agentOptions.canUseTool = async (tool, input) => { ... }` block with:

```typescript
agentOptions.canUseTool = createCanUseToolHandler({
  sessionId,
  workingDir: resolvedWorkingDirectory.path,
  sendSSE: (event) => {
    controller.enqueue(formatSSE({
      type: 'permission_request',
      data: JSON.stringify(event),
    }));
  },
  abortSignal: abortController?.signal,
});
```

**Step 3: Remove unused imports if any**

Remove imports that are now only used in permission-policy.ts if they're no longer needed in agent-client.ts.

**Step 4: Run typecheck**

Run: `npm run typecheck`
Expected: PASS

**Step 5: Commit**

```bash
git add src/lib/agent-client.ts
git commit -m "refactor(agent): delegate canUseTool to permission-policy module"
```

---

## Task 7: Update PermissionPrompt.tsx to display risk level

**Files:**
- Modify: `src/components/chat/PermissionPrompt.tsx`

**Step 1: Add risk level and path outside display in ConfirmationTitle**

Find the `<ConfirmationTitle>` section and add:

```tsx
<ConfirmationTitle>
  <span className="font-medium">{pendingPermission.toolName}</span>
  {pendingPermission.riskLevel === 'high' && (
    <span className="ml-2 rounded bg-status-error-muted px-1.5 py-0.5 text-xs text-status-error-foreground">
      High risk
    </span>
  )}
  {pendingPermission.riskLevel === 'medium' && (
    <span className="ml-2 rounded bg-status-warning-muted px-1.5 py-0.5 text-xs text-status-warning-foreground">
      Medium risk
    </span>
  )}
  {pendingPermission.decisionReason && (
    <span className="text-muted-foreground ml-2">
      — {pendingPermission.decisionReason}
    </span>
  )}
</ConfirmationTitle>
```

**Step 2: Add path outside workspace warning above ToolInputDisplay**

Add before `<ToolInputDisplay>`:

```tsx
{pendingPermission.pathOutside && (
  <div className="mb-2 rounded border border-status-warning-border bg-status-warning-muted px-3 py-2 text-xs text-status-warning-foreground">
    ⚠️ Path outside workspace: {pendingPermission.pathOutside.path}
  </div>
)}
```

**Step 3: Run typecheck**

Run: `npm run typecheck`
Expected: PASS

**Step 4: Commit**

```bash
git add src/components/chat/PermissionPrompt.tsx
git commit -m "feat(ui): display risk level and path outside workspace warning in permission prompt"
```

---

## Task 8: Add "Allow for session" button handling

**Files:**
- Modify: `src/components/chat/PermissionPrompt.tsx`
- Modify: `src/app/api/chat/permission/route.ts`

**Step 1: Update PermissionPrompt.tsx to handle 'allow_session' decision**

In the `<ConfirmationActions>` section, update the button to pass 'allow_session':

```tsx
<ConfirmationAction
  variant="default"
  onClick={() => onPermissionResponse('allow_session')}
>
  {t('streaming.allowForSession')}
</ConfirmationAction>
```

Note: The existing code already has this button with `onPermissionResponse('allow_session')`. Verify it works correctly.

**Step 2: Update permission/route.ts to handle 'allow_session'**

In the route handler, the existing code already handles the decision. Verify that `decision.behavior === 'allow'` also works for 'allow_session' from the permission-policy perspective.

The `createCanUseToolHandler` converts `allow_session` result to `{ behavior: 'allow' }` after recording the session approval, so the API route should treat both as success.

**Step 3: Run typecheck**

Run: `npm run typecheck`
Expected: PASS

**Step 4: Commit**

```bash
git add src/components/chat/PermissionPrompt.tsx src/app/api/chat/permission/route.ts
git commit -m "feat(permission): ensure allow_session decision is properly handled"
```

---

## Task 9: Update i18n translations if needed

**Files:**
- Modify: `src/i18n/en.ts`
- Modify: `src/i18n/zh.ts`

**Step 1: Check for needed translation keys**

Check if the following keys exist:
- `streaming.allowForSession` (should already exist)
- `permission.highRisk` (may need to add)
- `permission.mediumRisk` (may need to add)
- `permission.pathOutsideWorkspace` (may need to add)

**Step 2: Add missing keys**

In `src/i18n/en.ts`:

```typescript
permission: {
  // ... existing
  highRisk: 'High risk',
  mediumRisk: 'Medium risk',
  pathOutsideWorkspace: 'Path outside workspace',
},
```

In `src/i18n/zh.ts`:

```typescript
permission: {
  // ... existing
  highRisk: '高风险',
  mediumRisk: '中风险',
  pathOutsideWorkspace: '路径在工作区外',
},
```

**Step 3: Run typecheck**

Run: `npm run typecheck`
Expected: PASS

**Step 4: Commit**

```bash
git add src/i18n/en.ts src/i18n/zh.ts
git commit -m "feat(i18n): add risk level and path warning translations"
```

---

## Task 10: Clear session approval state on session end

**Files:**
- Modify: `src/lib/agent-client.ts` (in the finally block)

**Step 1: Import SessionApprovedRegistry**

```typescript
import { SessionApprovedRegistry } from './permission-policy';
```

**Step 2: Add cleanup in finally block**

In the `finally` block of the stream handler (around line 906), add:

```typescript
} finally {
  unregisterConversation(sessionId);
  SessionApprovedRegistry.clear(sessionId);
  sdkAgent?.close().catch(() => { });
}
```

**Step 3: Run typecheck**

Run: `npm run typecheck`
Expected: PASS

**Step 4: Commit**

```bash
git add src/lib/agent-client.ts
git commit -m "feat(permission): clear session approval state on stream end"
```

---

## Task 11: Write unit tests for permission-policy

**Files:**
- Create: `src/__tests__/unit/permission-policy.test.ts`

**Step 1: Write tests**

```typescript
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  getRiskLevel,
  extractPathFromInput,
  isPathInWorkspace,
  SessionApprovedRegistry,
  TOOL_RISK_LEVELS,
} from '../../lib/permission-policy';

describe('getRiskLevel', () => {
  it('returns high for Write', () => {
    assert.strictEqual(getRiskLevel('Write'), 'high');
  });
  
  it('returns high for Bash', () => {
    assert.strictEqual(getRiskLevel('Bash'), 'high');
  });
  
  it('returns medium for EnterWorktree', () => {
    assert.strictEqual(getRiskLevel('EnterWorktree'), 'medium');
  });
  
  it('returns low for Read', () => {
    assert.strictEqual(getRiskLevel('Read'), 'low');
  });
  
  it('returns low for Skill', () => {
    assert.strictEqual(getRiskLevel('Skill'), 'low');
  });
  
  it('returns low for unknown tools', () => {
    assert.strictEqual(getRiskLevel('UnknownTool'), 'low');
  });
});

describe('extractPathFromInput', () => {
  it('extracts file_path', () => {
    const input = { file_path: '/tmp/test.txt' };
    assert.strictEqual(extractPathFromInput('Read', input), '/tmp/test.txt');
  });
  
  it('extracts path', () => {
    const input = { path: '/home/user/project' };
    assert.strictEqual(extractPathFromInput('Glob', input), '/home/user/project');
  });
  
  it('extracts notebook_path for NotebookEdit', () => {
    const input = { notebook_path: '/tmp/notebook.ipynb' };
    assert.strictEqual(extractPathFromInput('NotebookEdit', input), '/tmp/notebook.ipynb');
  });
  
  it('returns null for input without path', () => {
    const input = { query: 'test' };
    assert.strictEqual(extractPathFromInput('WebSearch', input), null);
  });
});

describe('isPathInWorkspace', () => {
  const workspace = '/home/user/project';
  
  it('returns true for path inside workspace', () => {
    assert.strictEqual(isPathInWorkspace('/home/user/project/src/file.ts', workspace), true);
  });
  
  it('returns true for relative path inside workspace', () => {
    assert.strictEqual(isPathInWorkspace('./src/file.ts', workspace), true);
  });
  
  it('returns false for path outside workspace', () => {
    assert.strictEqual(isPathInWorkspace('/tmp/test.txt', workspace), false);
  });
  
  it('handles ~ prefix', () => {
    assert.strictEqual(isPathInWorkspace('~/.config/settings.json', workspace), false);
  });
});

describe('SessionApprovedRegistry', () => {
  const sessionId = 'test-session-123';
  
  it('starts with empty approved set', () => {
    SessionApprovedRegistry.clear(sessionId);
    assert.strictEqual(SessionApprovedRegistry.isApproved(sessionId, 'high'), false);
  });
  
  it('records approval', () => {
    SessionApprovedRegistry.clear(sessionId);
    SessionApprovedRegistry.approve(sessionId, 'high');
    assert.strictEqual(SessionApprovedRegistry.isApproved(sessionId, 'high'), true);
  });
  
  it('clears approval state', () => {
    SessionApprovedRegistry.approve(sessionId, 'high');
    SessionApprovedRegistry.clear(sessionId);
    assert.strictEqual(SessionApprovedRegistry.isApproved(sessionId, 'high'), false);
  });
});
```

**Step 2: Run tests**

Run: `npx tsx --test src/__tests__/unit/permission-policy.test.ts`
Expected: All tests pass

**Step 3: Commit**

```bash
git add src/__tests__/unit/permission-policy.test.ts
git commit -m "test(permission): add unit tests for permission-policy module"
```

---

## Task 12: Run full test suite and final verification

**Files:**
- None (verification only)

**Step 1: Run typecheck**

Run: `npm run typecheck`
Expected: PASS

**Step 2: Run lint**

Run: `npm run lint`
Expected: PASS

**Step 3: Run unit tests**

Run: `npm run test:unit`
Expected: All tests pass

**Step 4: Run lint:colors**

Run: `npm run lint:colors`
Expected: PASS

**Step 5: Run full test**

Run: `npm run test`
Expected: typecheck + unit tests pass

**Step 6: Manual smoke test**

Run: `npm run dev` and verify:
1. Start a chat session
2. Trigger a low-risk tool (Read) — should execute without permission prompt
3. Trigger a high-risk tool (Write) — should show permission prompt with "High risk" label
4. Click "Allow for session" — should approve
5. Trigger another high-risk tool — should auto-approve (no prompt)
6. Verify session approval clears on new message start

---

## Summary

| Task | Description | Files |
|------|-------------|-------|
| 1 | Create permission-policy.ts with risk constants | `src/lib/permission-policy.ts` |
| 2 | Add path extraction + workspace validation | `src/lib/permission-policy.ts` |
| 3 | Add SessionApprovedRegistry class | `src/lib/permission-policy.ts` |
| 4 | Add PermissionDecision type | `src/types/index.ts` |
| 5 | Create createCanUseToolHandler function | `src/lib/permission-policy.ts` |
| 6 | Refactor agent-client.ts | `src/lib/agent-client.ts` |
| 7 | Update PermissionPrompt.tsx UI | `src/components/chat/PermissionPrompt.tsx` |
| 8 | Handle 'allow_session' decision | `PermissionPrompt.tsx`, `permission/route.ts` |
| 9 | Update i18n translations | `src/i18n/en.ts`, `src/i18n/zh.ts` |
| 10 | Clear session approval on end | `src/lib/agent-client.ts` |
| 11 | Write unit tests | `src/__tests__/unit/permission-policy.test.ts` |
| 12 | Final verification | — |

---

**Plan complete and saved to `docs/plans/2026-04-14-smart-permission-policy.md`.**

**Two execution options:**

1. **Subagent-Driven (this session)** — I dispatch fresh subagent per task, review between tasks, fast iteration

2. **Parallel Session (separate)** — Open new session with executing-plans, batch execution with checkpoints

**Which approach?**