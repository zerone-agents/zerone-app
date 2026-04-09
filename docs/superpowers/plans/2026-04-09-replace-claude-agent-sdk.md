# Replace @anthropic-ai/claude-agent-sdk Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace `@anthropic-ai/claude-agent-sdk` with `@codeany/open-agent-sdk` across all 10 source files.

**Architecture:** Swap npm dependency, then update each file: simple import-path renames first (Tasks 2–6), capability layer simplification (Task 7), then the large `claude-client.ts` refactor (Task 8). `claude-client.ts` changes from `query()` standalone call to `createAgent()` + `agent.query()` so the `Agent` object can be stored in the conversation registry for `setPermissionMode()`.

**Tech Stack:** `@codeany/open-agent-sdk@0.2.0`, TypeScript, Next.js App Router, Node.js

---

## File Map

| File | Change Type |
|---|---|
| `package.json` | Replace dependency |
| `src/lib/conversation-registry.ts` | `Query` → `Agent` |
| `src/lib/agent-sdk-agents.ts` | Import path only |
| `src/lib/widget-guidelines.ts` | Import path only |
| `src/app/api/chat/mode/route.ts` | Import path only |
| `src/app/api/chat/structured/route.ts` | `Options`→`AgentOptions`, `SDKResultSuccess`→`SDKResultMessage` |
| `src/lib/permission-registry.ts` | `PermissionResult`→`CanUseToolResult`, remove `updatedPermissions` |
| `src/lib/bridge/permission-broker.ts` | Remove `PermissionUpdate` import |
| `src/app/api/chat/permission/route.ts` | `PermissionResult`→`CanUseToolResult`, remove `updatedPermissions` |
| `src/lib/agent-sdk-capabilities.ts` | Disable capability queries, return empty values |
| `src/lib/claude-client.ts` | Full refactor: `createAgent()`, `Agent`, new message types |

---

### Task 1: Replace npm dependency

**Files:**
- Modify: `package.json`

- [ ] **Step 1: Replace the dependency in package.json**

Open `package.json` and replace:
```json
"@anthropic-ai/claude-agent-sdk": "^0.2.62",
```
with:
```json
"@codeany/open-agent-sdk": "^0.2.0",
```

- [ ] **Step 2: Install the new package**

```bash
npm install
```

Expected: resolves without peer-dependency conflicts. `package-lock.json` updated.

- [ ] **Step 3: Verify the package is installed**

```bash
ls node_modules/@codeany/open-agent-sdk/src/index.ts
```

Expected: file exists.

- [ ] **Step 4: Commit**

```bash
git add package.json package-lock.json
git commit -m "chore: replace claude-agent-sdk with open-agent-sdk"
```

---

### Task 2: Minimal import-path changes (4 small files)

**Files:**
- Modify: `src/lib/conversation-registry.ts`
- Modify: `src/lib/agent-sdk-agents.ts`
- Modify: `src/lib/widget-guidelines.ts`
- Modify: `src/app/api/chat/mode/route.ts`

- [ ] **Step 1: Update conversation-registry.ts**

Replace line 1:
```ts
import type { Query } from '@anthropic-ai/claude-agent-sdk';
```
with:
```ts
import type { Agent } from '@codeany/open-agent-sdk';
```

Then replace ALL occurrences of `Query` with `Agent` in the file (there are 4: `Map<string, Query>`, `Map<string, Query>`, `conversation: Query`, `Query | undefined`):

Full new content of `src/lib/conversation-registry.ts`:
```ts
import type { Agent } from '@codeany/open-agent-sdk';

const globalKey = '__activeConversations__' as const;
const interruptedKey = '__interruptedSessions__' as const;

function getMap(): Map<string, Agent> {
  if (!(globalThis as Record<string, unknown>)[globalKey]) {
    (globalThis as Record<string, unknown>)[globalKey] = new Map<string, Agent>();
  }
  return (globalThis as Record<string, unknown>)[globalKey] as Map<string, Agent>;
}

function getInterruptedSet(): Set<string> {
  if (!(globalThis as Record<string, unknown>)[interruptedKey]) {
    (globalThis as Record<string, unknown>)[interruptedKey] = new Set<string>();
  }
  return (globalThis as Record<string, unknown>)[interruptedKey] as Set<string>;
}

export function registerConversation(sessionId: string, conversation: Agent): void {
  getMap().set(sessionId, conversation);
}

export function unregisterConversation(sessionId: string): void {
  getMap().delete(sessionId);
}

export function getConversation(sessionId: string): Agent | undefined {
  return getMap().get(sessionId);
}

export function markSessionInterrupted(sessionId: string): void {
  getInterruptedSet().add(sessionId);
}

export function wasSessionInterrupted(sessionId: string): boolean {
  return getInterruptedSet().has(sessionId);
}

export function clearSessionInterrupted(sessionId: string): void {
  getInterruptedSet().delete(sessionId);
}
```

- [ ] **Step 2: Update agent-sdk-agents.ts**

Replace line 10:
```ts
import type { AgentDefinition } from '@anthropic-ai/claude-agent-sdk';
```
with:
```ts
import type { AgentDefinition } from '@codeany/open-agent-sdk';
```

No other changes needed — `AgentDefinition` name is the same.

- [ ] **Step 3: Update widget-guidelines.ts**

Replace line 12:
```ts
import { createSdkMcpServer, tool } from '@anthropic-ai/claude-agent-sdk';
```
with:
```ts
import { createSdkMcpServer, tool } from '@codeany/open-agent-sdk';
```

No other changes — function names are identical.

- [ ] **Step 4: Update api/chat/mode/route.ts**

Replace line 3:
```ts
import type { PermissionMode } from '@anthropic-ai/claude-agent-sdk';
```
with:
```ts
import type { PermissionMode } from '@codeany/open-agent-sdk';
```

No other changes — `PermissionMode` name is the same.

- [ ] **Step 5: Commit**

```bash
git add src/lib/conversation-registry.ts src/lib/agent-sdk-agents.ts \
  src/lib/widget-guidelines.ts src/app/api/chat/mode/route.ts
git commit -m "refactor: update import paths to open-agent-sdk (simple renames)"
```

---

### Task 3: Update api/chat/structured/route.ts

**Files:**
- Modify: `src/app/api/chat/structured/route.ts`

- [ ] **Step 1: Replace the file content**

Full new content of `src/app/api/chat/structured/route.ts`:
```ts
import { NextRequest, NextResponse } from 'next/server';
import { query } from '@codeany/open-agent-sdk';
import type { AgentOptions, SDKResultMessage } from '@codeany/open-agent-sdk';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(request: NextRequest) {
  try {
    const body = await request.json();
    const { prompt, outputFormat, options } = body;

    if (!prompt) {
      return NextResponse.json({ error: 'prompt is required' }, { status: 400 });
    }

    // Validate outputFormat: must be { type: 'json_schema', schema: { ... } }
    if (
      !outputFormat ||
      typeof outputFormat !== 'object' ||
      outputFormat.type !== 'json_schema' ||
      !outputFormat.schema ||
      typeof outputFormat.schema !== 'object'
    ) {
      return NextResponse.json(
        { error: 'outputFormat must be { type: "json_schema", schema: { ... } }' },
        { status: 400 },
      );
    }

    const queryOptions: Partial<AgentOptions> = {
      cwd: options?.cwd || process.cwd(),
      model: options?.model,
      outputFormat,
    };

    // Collect the result message which contains structured_output
    let structuredOutput: unknown = undefined;
    let resultText = '';

    for await (const message of query({
      prompt,
      options: queryOptions as AgentOptions,
    })) {
      if (message.type === 'result' && message.subtype === 'success') {
        const successResult = message as SDKResultMessage;
        // Primary path: read structured_output directly from the SDK result
        if (successResult.structured_output !== undefined) {
          structuredOutput = successResult.structured_output;
        }
        // Also capture result text as fallback
        if (successResult.result) {
          resultText = successResult.result;
        }
      } else if (message.type === 'assistant') {
        // Fallback: accumulate assistant text in case structured_output is absent
        const msg = message.message as { content?: Array<{ type: string; text?: string }> } | string;
        if (typeof msg === 'string') {
          resultText += msg;
        } else if (msg && Array.isArray(msg.content)) {
          for (const block of msg.content) {
            if (block.type === 'text' && block.text) {
              resultText += block.text;
            }
          }
        }
      }
    }

    // Prefer structured_output from the SDK result message
    if (structuredOutput !== undefined) {
      return NextResponse.json({ result: structuredOutput });
    }

    // Fallback: try to parse accumulated text as JSON
    if (resultText) {
      try {
        const parsed = JSON.parse(resultText);
        return NextResponse.json({ result: parsed });
      } catch {
        return NextResponse.json({ result: resultText });
      }
    }

    return NextResponse.json({ result: null });
  } catch (error) {
    console.error('[structured] Structured query failed:', error);
    return NextResponse.json({ error: String(error) }, { status: 500 });
  }
}
```

- [ ] **Step 2: Commit**

```bash
git add src/app/api/chat/structured/route.ts
git commit -m "refactor: update structured route to open-agent-sdk types"
```

---

### Task 4: Update permission-registry.ts

**Files:**
- Modify: `src/lib/permission-registry.ts`

Key changes:
- `PermissionResult` → `CanUseToolResult` (from `@codeany/open-agent-sdk`)
- Remove `updatedPermissions` from DB write (not in `CanUseToolResult`)

- [ ] **Step 1: Replace the file content**

Full new content of `src/lib/permission-registry.ts`:
```ts
import type { CanUseToolResult } from '@codeany/open-agent-sdk';
import { resolvePermissionRequest as dbResolvePermission } from './db';

interface PendingPermission {
  resolve: (result: CanUseToolResult) => void;
  createdAt: number;
  abortSignal?: AbortSignal;
  toolInput: Record<string, unknown>;
  timer: ReturnType<typeof setTimeout>;
}

const TIMEOUT_MS = 5 * 60 * 1000; // 5 minutes

// Use globalThis to ensure the Map is shared across all module instances.
// In Next.js dev mode (Turbopack), different API routes may load separate
// module instances, so a module-level variable would NOT be shared.
const globalKey = '__pendingPermissions__' as const;

function getMap(): Map<string, PendingPermission> {
  if (!(globalThis as Record<string, unknown>)[globalKey]) {
    (globalThis as Record<string, unknown>)[globalKey] = new Map<string, PendingPermission>();
  }
  return (globalThis as Record<string, unknown>)[globalKey] as Map<string, PendingPermission>;
}

/**
 * Helper to deny and remove a pending permission entry.
 * Also writes the denial to DB for persistence/audit.
 */
function denyAndRemove(id: string, message: string, dbStatus: 'timeout' | 'aborted' = 'aborted') {
  const map = getMap();
  const entry = map.get(id);
  if (!entry) return;
  clearTimeout(entry.timer);
  entry.resolve({ behavior: 'deny', message });
  map.delete(id);
  try {
    dbResolvePermission(id, dbStatus, { message });
  } catch {
    // DB write failure should not affect in-memory path
  }
}

/**
 * Register a pending permission request.
 * Returns a Promise that resolves when the user responds or after TIMEOUT_MS.
 */
export function registerPendingPermission(
  id: string,
  toolInput: Record<string, unknown>,
  abortSignal?: AbortSignal,
): Promise<CanUseToolResult> {
  const map = getMap();

  return new Promise<CanUseToolResult>((resolve) => {
    // Per-request independent timer: auto-deny after TIMEOUT_MS
    const timer = setTimeout(() => {
      if (map.has(id)) {
        console.warn(`[permission-registry] Permission request ${id} timed out after ${TIMEOUT_MS / 1000}s`);
        resolve({ behavior: 'deny', message: 'Permission request timed out' });
        map.delete(id);
        try {
          dbResolvePermission(id, 'timeout', { message: 'Permission request timed out' });
        } catch {
          // DB write failure should not affect in-memory path
        }
      }
    }, TIMEOUT_MS);

    map.set(id, {
      resolve,
      createdAt: Date.now(),
      abortSignal,
      toolInput,
      timer,
    });

    // Auto-deny if the abort signal fires (client disconnect / stop button)
    if (abortSignal) {
      abortSignal.addEventListener('abort', () => denyAndRemove(id, 'Request aborted'), { once: true });
    }
  });
}

/**
 * Resolve a pending permission request with the user's decision.
 * Returns true if the permission was found and resolved, false otherwise.
 */
export function resolvePendingPermission(
  id: string,
  result: CanUseToolResult,
): boolean {
  const map = getMap();
  const entry = map.get(id);
  if (!entry) return false;

  clearTimeout(entry.timer);

  if (result.behavior === 'allow' && !result.updatedInput) {
    result = { ...result, updatedInput: entry.toolInput };
  }

  // Dual-write: persist to DB before resolving in-memory
  try {
    const dbStatus = result.behavior === 'allow' ? 'allow' as const : 'deny' as const;
    dbResolvePermission(id, dbStatus, {
      // updatedPermissions removed — not available in open-agent-sdk's CanUseToolResult
      updatedInput: result.behavior === 'allow' ? (result.updatedInput as Record<string, unknown>) : undefined,
      message: result.behavior === 'deny' ? result.message : undefined,
    });
  } catch {
    // DB write failure should not affect in-memory path
  }

  entry.resolve(result);
  map.delete(id);
  return true;
}
```

- [ ] **Step 2: Commit**

```bash
git add src/lib/permission-registry.ts
git commit -m "refactor: PermissionResult → CanUseToolResult in permission-registry"
```

---

### Task 5: Update bridge/permission-broker.ts

**Files:**
- Modify: `src/lib/bridge/permission-broker.ts`

Key changes:
- Remove `PermissionUpdate` import (not exported by open-agent-sdk)
- Change `updatedPermissions: PermissionUpdate[]` to `updatedPermissions: unknown[]`
- Drop `updatedPermissions` from `resolvePendingPermission` call (field not in `CanUseToolResult`)

- [ ] **Step 1: Remove PermissionUpdate import (line 12)**

Replace:
```ts
import type { PermissionUpdate } from '@anthropic-ai/claude-agent-sdk';
```
with: *(delete the line — no replacement needed)*

- [ ] **Step 2: Update the allow_session branch (lines ~200–211)**

Replace:
```ts
    case 'allow_session': {
      // Parse stored suggestions so subsequent same-tool calls auto-approve
      let updatedPermissions: PermissionUpdate[] | undefined;
      if (link.suggestions) {
        try {
          updatedPermissions = JSON.parse(link.suggestions) as PermissionUpdate[];
        } catch { /* fall through without updatedPermissions */ }
      }

      resolved = resolvePendingPermission(permissionRequestId, {
        behavior: 'allow',
        ...(updatedPermissions ? { updatedPermissions } : {}),
      });
      break;
    }
```
with:
```ts
    case 'allow_session': {
      // Note: open-agent-sdk's CanUseToolResult does not support updatedPermissions,
      // so allow_session behaves the same as allow (no session-level auto-approval).
      resolved = resolvePendingPermission(permissionRequestId, {
        behavior: 'allow',
      });
      break;
    }
```

- [ ] **Step 3: Commit**

```bash
git add src/lib/bridge/permission-broker.ts
git commit -m "refactor: remove PermissionUpdate dependency in permission-broker"
```

---

### Task 6: Update api/chat/permission/route.ts

**Files:**
- Modify: `src/app/api/chat/permission/route.ts`

Key changes:
- `PermissionResult`, `PermissionUpdate` → `CanUseToolResult` (remove `PermissionUpdate`)
- Drop `updatedPermissions` from the allow result

- [ ] **Step 1: Replace the file content**

Full new content of `src/app/api/chat/permission/route.ts`:
```ts
import { NextRequest } from 'next/server';
import { resolvePendingPermission } from '@/lib/permission-registry';
import { getPermissionRequest } from '@/lib/db';
import type { PermissionResponseRequest } from '@/types';
import type { CanUseToolResult } from '@codeany/open-agent-sdk';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(request: NextRequest) {
  try {
    const body: PermissionResponseRequest = await request.json();
    const { permissionRequestId, decision } = body;

    if (!permissionRequestId || !decision) {
      return new Response(
        JSON.stringify({ error: 'permissionRequestId and decision are required' }),
        { status: 400, headers: { 'Content-Type': 'application/json' } },
      );
    }

    // Validate against DB before resolving in-memory
    const dbRecord = getPermissionRequest(permissionRequestId);
    if (!dbRecord) {
      return new Response(
        JSON.stringify({ error: 'Permission request not found', code: 'NOT_FOUND' }),
        { status: 404, headers: { 'Content-Type': 'application/json' } },
      );
    }
    if (dbRecord.status !== 'pending') {
      return new Response(
        JSON.stringify({ error: `Permission request already resolved (status: ${dbRecord.status})`, code: 'ALREADY_RESOLVED' }),
        { status: 409, headers: { 'Content-Type': 'application/json' } },
      );
    }

    let result: CanUseToolResult;
    if (decision.behavior === 'allow') {
      result = {
        behavior: 'allow',
        // updatedPermissions not available in open-agent-sdk — dropped
        ...(decision.updatedInput ? { updatedInput: decision.updatedInput } : {}),
      };
    } else {
      result = {
        behavior: 'deny',
        message: decision.message || 'User denied permission',
      };
    }

    const found = resolvePendingPermission(permissionRequestId, result);

    if (!found) {
      return new Response(
        JSON.stringify({
          error: 'Permission request exists in DB but the in-memory waiter is gone (process may have restarted)',
          code: 'WAITER_GONE',
        }),
        { status: 410, headers: { 'Content-Type': 'application/json' } },
      );
    }

    return new Response(
      JSON.stringify({ success: true }),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Internal server error';
    return new Response(
      JSON.stringify({ error: message }),
      { status: 500, headers: { 'Content-Type': 'application/json' } },
    );
  }
}
```

- [ ] **Step 2: Commit**

```bash
git add src/app/api/chat/permission/route.ts
git commit -m "refactor: PermissionResult → CanUseToolResult in permission route"
```

---

### Task 7: Simplify agent-sdk-capabilities.ts

**Files:**
- Modify: `src/lib/agent-sdk-capabilities.ts`

open-agent-sdk's `Agent` class has no `supportedModels()`, `supportedCommands()`, `accountInfo()`, or `mcpServerStatus()` methods. All capability queries become no-ops; all cache getters return empty values. The public API surface (function signatures) is preserved so callers continue to compile.

- [ ] **Step 1: Replace the file content**

Full new content of `src/lib/agent-sdk-capabilities.ts`:
```ts
/**
 * Agent SDK Capabilities Cache — stub implementation for open-agent-sdk.
 *
 * open-agent-sdk does not expose capability query methods (supportedModels,
 * supportedCommands, accountInfo, mcpServerStatus). All functions return
 * empty values. The public API surface is preserved for call-site compatibility.
 */

import type { Agent } from '@codeany/open-agent-sdk';
import type { ModelInfo } from '@codeany/open-agent-sdk';

// ── Stub types (not exported by open-agent-sdk) ──────────────────────────────

export interface SlashCommand {
  name: string;
  description?: string;
}

export interface AccountInfo {
  email?: string;
  name?: string;
}

export interface McpServerStatus {
  name: string;
  status: string;
}

// ── Cache freshness (always stale — capture is disabled) ─────────────────────

/** Always returns false — capability capture is disabled for open-agent-sdk. */
export function isCacheFresh(_providerId: string = ''): boolean {
  return false;
}

// ── Capture (no-op) ───────────────────────────────────────────────────────────

/**
 * No-op: open-agent-sdk's Agent does not expose capability query methods.
 */
export async function captureCapabilities(
  _sessionId: string,
  _conversation: unknown,
  _providerId: string = '',
): Promise<void> {
  // No-op: open-agent-sdk does not support supportedModels() / supportedCommands() / etc.
}

// ── Cache getters (always empty) ──────────────────────────────────────────────

export function getCachedModels(_providerId: string = ''): ModelInfo[] {
  return [];
}

export function getCachedCommands(_providerId: string = ''): SlashCommand[] {
  return [];
}

export function getCachedAccountInfo(_providerId: string = ''): AccountInfo | null {
  return null;
}

export function getCachedMcpStatus(_providerId: string = ''): McpServerStatus[] {
  return [];
}

// ── Plugin cache ──────────────────────────────────────────────────────────────

const pluginCache = new Map<string, Array<{ name: string; path: string }>>();

export function getCachedPlugins(providerId: string = ''): Array<{ name: string; path: string }> {
  return pluginCache.get(providerId) ?? [];
}

export function setCachedPlugins(providerId: string, plugins: Array<{ name: string; path: string }>): void {
  pluginCache.set(providerId, plugins);
}

// ── Cache age ─────────────────────────────────────────────────────────────────

/** Always returns Infinity — cache is never populated. */
export function getCapabilityCacheAge(_providerId: string = ''): number {
  return Infinity;
}

// ── Refresh (no-op) ────────────────────────────────────────────────────────────

/**
 * No-op: returns empty array.
 * Signature preserved for call-site compatibility.
 */
export async function refreshMcpStatus(
  _sessionId: string,
  _providerId: string = '',
): Promise<McpServerStatus[]> {
  return [];
}

// ── Conversation type re-export (used by conversation-registry callers) ────────

export type { Agent };
```

- [ ] **Step 2: Commit**

```bash
git add src/lib/agent-sdk-capabilities.ts
git commit -m "refactor: stub out agent-sdk-capabilities for open-agent-sdk (no capability query API)"
```

---

### Task 8: Refactor claude-client.ts

**Files:**
- Modify: `src/lib/claude-client.ts`

This is the largest change. The key structural shift:
- Remove all CLI binary resolution logic (`findClaudePath`, `resolveScriptFromCmd`, cache vars)  
- `let conversation = query(...)` → `const agent = createAgent(...) + agent.query(...)`
- Register `agent` (not conversation generator) in the conversation registry
- `canUseTool(toolName, input, opts)` → `canUseTool(tool, input)` — opts fields are unavailable, set to undefined
- `stream_event` → `partial_message` for streaming text deltas
- `user` message type (tool results) → `tool_result` message type
- `SDKPartialAssistantMessage` → `SDKPartialMessage` (remove `UserMessage` — no longer needed)
- `McpStdioServerConfig` → `McpStdioConfig`, etc.
- `systemPrompt: { preset: 'claude_code' }` → `{ preset: 'default' }`
- Remove `allowDangerouslySkipPermissions`, `pathToClaudeCodeExecutable`, `stderr` callback
- Pass `apiKey` and `baseURL` extracted from `sdkEnv` directly to agent options
- `SDKResultSuccess` → `SDKResultMessage` (check `subtype === 'success'`)
- `invalidateClaudeClientCache` becomes a no-op (no CLI path cache)
- `buildFinalPrompt` for images: return content block array directly (not `AsyncIterable<SDKUserMessage>`)
- Remove `capturePending` / deferred `captureCapabilities` call (it's a no-op)

- [ ] **Step 8.1: Update the imports block (lines 1–15)**

Replace:
```ts
import { query } from '@anthropic-ai/claude-agent-sdk';
import type {
  SDKAssistantMessage,
  SDKUserMessage,
  SDKResultMessage,
  SDKResultSuccess,
  SDKPartialAssistantMessage,
  SDKSystemMessage,
  SDKToolProgressMessage,
  Options,
  McpStdioServerConfig,
  McpSSEServerConfig,
  McpHttpServerConfig,
  McpServerConfig,
} from '@anthropic-ai/claude-agent-sdk';
```
with:
```ts
import { createAgent } from '@codeany/open-agent-sdk';
import type {
  Agent,
  SDKAssistantMessage,
  SDKResultMessage,
  SDKPartialMessage,
  SDKSystemMessage,
  AgentOptions,
  McpStdioConfig,
  McpSseConfig,
  McpHttpConfig,
  McpServerConfig,
  ContentBlockParam,
} from '@codeany/open-agent-sdk';
```

Note: `UserMessage`, `SDKUserMessage`, `SDKResultSuccess`, `SDKPartialAssistantMessage`, `SDKToolProgressMessage` are all removed — they are either renamed, merged, or no longer used.

- [ ] **Step 8.2: Replace `invalidateClaudeClientCache` + remove CLI cache variables (lines 91–107)**

Replace the block:
```ts
let cachedClaudePath: string | null | undefined;

function findClaudePath(): string | undefined {
  if (cachedClaudePath !== undefined) return cachedClaudePath || undefined;
  const found = findClaudeBinary();
  cachedClaudePath = found ?? null;
  return found;
}

/**
 * Invalidate the cached Claude binary path in this module AND in platform.ts.
 * Must be called after installation so the next SDK call picks up the new binary.
 */
export function invalidateClaudeClientCache(): void {
  cachedClaudePath = undefined; // reset to "not yet looked up"
  invalidateClaudePathCache();  // also reset the 60s TTL cache in platform.ts
}
```
with:
```ts
/**
 * No-op: open-agent-sdk is in-process and does not use a CLI binary.
 * Preserved for call-site compatibility (used by api/claude-status/invalidate/route.ts).
 */
export function invalidateClaudeClientCache(): void {
  // No-op: no CLI path cache to invalidate
}
```

- [ ] **Step 8.3: Remove `resolveScriptFromCmd` function (lines 61–89)**

Delete the entire `resolveScriptFromCmd` function (from its JSDoc comment through the closing `}`).

- [ ] **Step 8.4: Remove unused imports from platform.ts**

In the import line:
```ts
import { findClaudeBinary, findGitBash, getExpandedPath, invalidateClaudePathCache } from './platform';
```
Change to:
```ts
import { findGitBash, getExpandedPath } from './platform';
```

(`findClaudeBinary` and `invalidateClaudePathCache` are no longer used.)

- [ ] **Step 8.5: Update `toSdkMcpConfig` return type and internal types (lines 113–170)**

Replace:
```ts
function toSdkMcpConfig(
  servers: Record<string, MCPServerConfig>
): Record<string, McpServerConfig> {
  const result: Record<string, McpServerConfig> = {};
  for (const [name, config] of Object.entries(servers)) {
    const transport = config.type || 'stdio';

    switch (transport) {
      case 'sse': {
        if (!config.url) {
          console.warn(`[mcp] SSE server "${name}" is missing url, skipping`);
          continue;
        }
        const sseConfig: McpSSEServerConfig = {
          type: 'sse',
          url: config.url,
        };
        if (config.headers && Object.keys(config.headers).length > 0) {
          sseConfig.headers = config.headers;
        }
        result[name] = sseConfig;
        break;
      }

      case 'http': {
        if (!config.url) {
          console.warn(`[mcp] HTTP server "${name}" is missing url, skipping`);
          continue;
        }
        const httpConfig: McpHttpServerConfig = {
          type: 'http',
          url: config.url,
        };
        if (config.headers && Object.keys(config.headers).length > 0) {
          httpConfig.headers = config.headers;
        }
        result[name] = httpConfig;
        break;
      }

      case 'stdio':
      default: {
        if (!config.command) {
          console.warn(`[mcp] stdio server "${name}" is missing command, skipping`);
          continue;
        }
        const stdioConfig: McpStdioServerConfig = {
          command: config.command,
          args: config.args,
          env: config.env,
        };
        result[name] = stdioConfig;
        break;
      }
    }
  }
  return result;
}
```
with:
```ts
function toSdkMcpConfig(
  servers: Record<string, MCPServerConfig>
): Record<string, McpServerConfig> {
  const result: Record<string, McpServerConfig> = {};
  for (const [name, config] of Object.entries(servers)) {
    const transport = config.type || 'stdio';

    switch (transport) {
      case 'sse': {
        if (!config.url) {
          console.warn(`[mcp] SSE server "${name}" is missing url, skipping`);
          continue;
        }
        const sseConfig: McpSseConfig = {
          type: 'sse',
          url: config.url,
        };
        if (config.headers && Object.keys(config.headers).length > 0) {
          sseConfig.headers = config.headers;
        }
        result[name] = sseConfig;
        break;
      }

      case 'http': {
        if (!config.url) {
          console.warn(`[mcp] HTTP server "${name}" is missing url, skipping`);
          continue;
        }
        const httpConfig: McpHttpConfig = {
          type: 'http',
          url: config.url,
        };
        if (config.headers && Object.keys(config.headers).length > 0) {
          httpConfig.headers = config.headers;
        }
        result[name] = httpConfig;
        break;
      }

      case 'stdio':
      default: {
        if (!config.command) {
          console.warn(`[mcp] stdio server "${name}" is missing command, skipping`);
          continue;
        }
        const stdioConfig: McpStdioConfig = {
          command: config.command,
          args: config.args,
          env: config.env,
        };
        result[name] = stdioConfig;
        break;
      }
    }
  }
  return result;
}
```

- [ ] **Step 8.6: Update `generateTextViaSdk` — remove CLI options, add apiKey/baseURL**

In `generateTextViaSdk`, replace the `queryOptions` construction:
```ts
  const queryOptions: Options = {
    cwd: os.homedir(),
    abortController,
    permissionMode: 'bypassPermissions',
    allowDangerouslySkipPermissions: true,
    env: sanitizeEnv(sdkEnv),
    settingSources: resolved.settingSources as Options['settingSources'],
    systemPrompt: params.system,
    maxTurns: 1,
  };

  if (params.model) {
    queryOptions.model = params.model;
  }

  const claudePath = findClaudePath();
  if (claudePath) {
    const ext = path.extname(claudePath).toLowerCase();
    if (ext === '.cmd' || ext === '.bat') {
      const scriptPath = resolveScriptFromCmd(claudePath);
      if (scriptPath) queryOptions.pathToClaudeCodeExecutable = scriptPath;
    } else {
      queryOptions.pathToClaudeCodeExecutable = claudePath;
    }
  }

  const conversation = query({
    prompt: params.prompt,
    options: queryOptions,
  });

  // Iterate through all messages; the last one with type 'result' has the answer
  let resultText = '';
  try {
    for await (const msg of conversation) {
      if (msg.type === 'result' && 'result' in msg) {
        resultText = (msg as SDKResultSuccess).result || '';
      }
    }
  } catch (err) {
```
with:
```ts
  const queryOptions: AgentOptions = {
    cwd: os.homedir(),
    abortController,
    permissionMode: 'bypassPermissions',
    env: sanitizeEnv(sdkEnv),
    settingSources: resolved.settingSources as AgentOptions['settingSources'],
    systemPrompt: params.system,
    maxTurns: 1,
    // Pass API credentials directly — open-agent-sdk reads CODEANY_API_KEY from env
    // but our env uses ANTHROPIC_API_KEY. Extract and pass explicitly.
    apiKey: sdkEnv.ANTHROPIC_API_KEY || sdkEnv.ANTHROPIC_AUTH_TOKEN,
    baseURL: sdkEnv.ANTHROPIC_BASE_URL,
  };

  if (params.model) {
    queryOptions.model = params.model;
  }

  const agent = createAgent(queryOptions);
  const conversation = agent.query(params.prompt);

  // Iterate through all messages; the last one with type 'result' has the answer
  let resultText = '';
  try {
    for await (const msg of conversation) {
      if (msg.type === 'result' && msg.subtype === 'success') {
        resultText = (msg as SDKResultMessage).result || '';
      }
    }
  } catch (err) {
```

- [ ] **Step 8.7: Update `streamClaude` — build AgentOptions, use createAgent**

In `streamClaude`, replace the `queryOptions` construction block (starting with `const queryOptions: Options = {` through the CLI path detection block):

Replace:
```ts
        const queryOptions: Options = {
          cwd: resolvedWorkingDirectory.path,
          abortController,
          includePartialMessages: true,
          permissionMode: skipPermissions
            ? 'bypassPermissions'
            : ((permissionMode as Options['permissionMode']) || 'acceptEdits'),
          env: sanitizeEnv(sdkEnv),
          // Load settings so the SDK behaves like the CLI (tool permissions,
          // CLAUDE.md, etc.). When an active provider is configured in
          // Yi-One, skip 'user' settings because ~/.claude/settings.json
          // may contain env overrides (ANTHROPIC_BASE_URL, ANTHROPIC_MODEL,
          // etc.) that would conflict with the provider's configuration.
          settingSources: resolved.settingSources as Options['settingSources'],
        };

        if (skipPermissions) {
          queryOptions.allowDangerouslySkipPermissions = true;
        }

        // Find claude binary for packaged app where PATH is limited.
        // On Windows, npm installs Claude CLI as a .cmd wrapper which cannot
        // be spawned directly without shell:true. Parse the wrapper to
        // extract the real .js script path and pass that to the SDK instead.
        const claudePath = findClaudePath();
        if (claudePath) {
          const ext = path.extname(claudePath).toLowerCase();
          if (ext === '.cmd' || ext === '.bat') {
            const scriptPath = resolveScriptFromCmd(claudePath);
            if (scriptPath) {
              queryOptions.pathToClaudeCodeExecutable = scriptPath;
            } else {
              console.warn('[claude-client] Could not resolve .js path from .cmd wrapper, falling back to SDK resolution:', claudePath);
            }
          } else {
            queryOptions.pathToClaudeCodeExecutable = claudePath;
          }
        }
```
with:
```ts
        const queryOptions: AgentOptions = {
          cwd: resolvedWorkingDirectory.path,
          abortController,
          includePartialMessages: true,
          permissionMode: skipPermissions
            ? 'bypassPermissions'
            : ((permissionMode as AgentOptions['permissionMode']) || 'acceptEdits'),
          env: sanitizeEnv(sdkEnv),
          settingSources: resolved.settingSources as AgentOptions['settingSources'],
          // Pass API credentials directly — our env uses ANTHROPIC_* keys but
          // open-agent-sdk looks for CODEANY_* keys. Extract and pass explicitly.
          apiKey: sdkEnv.ANTHROPIC_API_KEY || sdkEnv.ANTHROPIC_AUTH_TOKEN,
          baseURL: sdkEnv.ANTHROPIC_BASE_URL,
        };
```

- [ ] **Step 8.8: Update systemPrompt preset name**

Replace:
```ts
          queryOptions.systemPrompt = {
            type: 'preset',
            preset: 'claude_code',
            append: systemPrompt,
          };
```
with:
```ts
          queryOptions.systemPrompt = {
            type: 'preset',
            preset: 'default',
            append: systemPrompt,
          };
```

- [ ] **Step 8.9: Update stderr removal and betas block**

The `queryOptions.stderr` callback does not exist in `AgentOptions`. Remove the entire `stderr` block:
```ts
        // Capture real-time stderr output from Claude Code process
        queryOptions.stderr = (data: string) => {
          // ...entire block until closing };
        };
```
Delete these ~20 lines entirely.

- [ ] **Step 8.10: Update canUseTool callback signature**

Replace the `queryOptions.canUseTool = async (toolName, input, opts) => {` handler. The new signature is `(tool, input)` where `tool` is `ToolDefinition`. `opts` fields (suggestions, decisionReason, blockedPath, toolUseID, signal) are unavailable:

Replace:
```ts
        // Permission handler: sends SSE event and waits for user response
        queryOptions.canUseTool = async (toolName, input, opts) => {
          const permissionRequestId = `perm-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

          const permEvent: PermissionRequestEvent = {
            permissionRequestId,
            toolName,
            toolInput: input,
            suggestions: opts.suggestions as PermissionRequestEvent['suggestions'],
            decisionReason: opts.decisionReason,
            blockedPath: opts.blockedPath,
            toolUseId: opts.toolUseID,
            description: undefined,
          };
```
with:
```ts
        // Permission handler: sends SSE event and waits for user response.
        // Note: open-agent-sdk's CanUseToolFn receives (tool, input) only.
        // opts fields (suggestions, decisionReason, blockedPath, toolUseID, signal)
        // are not available and set to undefined.
        queryOptions.canUseTool = async (tool, input) => {
          const toolName = tool.name;
          const permissionRequestId = `perm-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

          const permEvent: PermissionRequestEvent = {
            permissionRequestId,
            toolName,
            toolInput: input as Record<string, unknown>,
            suggestions: undefined,
            decisionReason: undefined,
            blockedPath: undefined,
            toolUseId: undefined,
            description: undefined,
          };
```

And update the `registerPendingPermission` call at the end of the callback (where `opts.signal` was used):

Replace:
```ts
          const result = await registerPendingPermission(permissionRequestId, input, opts.signal);
```
with:
```ts
          const result = await registerPendingPermission(
            permissionRequestId,
            input as Record<string, unknown>,
            abortController?.signal,
          );
```

- [ ] **Step 8.11: Replace `query()` call with `createAgent()` + register agent**

Replace the conversation start block:
```ts
        let conversation = query({
          prompt: finalPrompt,
          options: queryOptions,
        });

        // Wrap the iterator so we can detect resume failures on the first message
        if (shouldResume) {
          try {
            // Peek at the first message to verify resume works
            const iter = conversation[Symbol.asyncIterator]();
            const first = await iter.next();

            // Re-wrap into an async iterable that yields the first message then the rest
            conversation = (async function* () {
              if (!first.done) yield first.value;
              while (true) {
                const next = await iter.next();
                if (next.done) break;
                yield next.value;
              }
            })() as ReturnType<typeof query>;
          } catch (resumeError) {
            const errMsg = resumeError instanceof Error ? resumeError.message : String(resumeError);
            console.warn('[claude-client] Resume failed, retrying without resume:', errMsg);
            // Clear stale sdk_session_id so future messages don't retry this broken resume
            if (sessionId) {
              try { updateSdkSessionId(sessionId, ''); } catch { /* best effort */ }
            }
            // Notify frontend about the fallback
            controller.enqueue(formatSSE({
              type: 'status',
              data: JSON.stringify({
                _internal: true,
                resumeFallback: true,
                title: 'Session fallback',
                message: 'Previous session could not be resumed. Starting fresh conversation.',
              }),
            }));
            // Remove resume and try again as a fresh conversation with history context
            delete queryOptions.resume;
            conversation = query({
              prompt: buildFinalPrompt(true),
              options: queryOptions,
            });
          }
        }

        registerConversation(sessionId, conversation);
```
with:
```ts
        // Create agent (open-agent-sdk is in-process, no subprocess required).
        // Resume is handled internally: if the session file is missing, the agent
        // silently starts fresh without throwing.
        if (shouldResume) {
          queryOptions.resume = sdkSessionId;
        }

        const agent = createAgent(queryOptions);
        // Register the agent so mode/interrupt routes can call setPermissionMode/interrupt
        registerConversation(sessionId, agent);

        // For the actual query, use the final prompt
        const conversation = agent.query(
          finalPrompt as unknown as string,  // cast: engine accepts string | any[] for image content
        );
```

- [ ] **Step 8.12: Update the message loop — replace `stream_event` and `user` handlers**

In the `for await (const message of conversation)` loop:

**Replace the `stream_event` case:**
```ts
            case 'stream_event': {
              const streamEvent = message as SDKPartialAssistantMessage;
              const evt = streamEvent.event;
              if (evt.type === 'content_block_delta' && 'delta' in evt) {
                const delta = evt.delta;
                if ('text' in delta && delta.text) {
                  controller.enqueue(formatSSE({ type: 'text', data: delta.text }));
                }
              }
              break;
            }
```
with:
```ts
            case 'partial_message': {
              const partialMsg = message as SDKPartialMessage;
              if (partialMsg.partial.type === 'text' && partialMsg.partial.text) {
                controller.enqueue(formatSSE({ type: 'text', data: partialMsg.partial.text }));
              }
              break;
            }
```

**Replace the `user` case** (tool results now come as `tool_result` type):
```ts
            case 'user': {
              // Tool execution results come back as user messages with tool_result blocks
              const userMsg = message as SDKUserMessage;
              const content = userMsg.message.content;
              if (Array.isArray(content)) {
                for (const block of content) {
                  if (block.type === 'tool_result') {
                    const resultContent = typeof block.content === 'string'
                      ? block.content
                      : Array.isArray(block.content)
                        ? block.content
                            .filter((c: { type: string }) => c.type === 'text')
                            .map((c: { text?: string }) => c.text)
                            .join('\n')
                        : String(block.content ?? '');
                    controller.enqueue(formatSSE({
                      type: 'tool_result',
                      data: JSON.stringify({
                        tool_use_id: block.tool_use_id,
                        content: resultContent,
                        is_error: block.is_error || false,
                      }),
                    }));

                    // Deferred TodoWrite sync: only emit task_update after successful execution
                    if (!block.is_error && pendingTodoWrites.has(block.tool_use_id)) {
                      const todos = pendingTodoWrites.get(block.tool_use_id)!;
                      pendingTodoWrites.delete(block.tool_use_id);
                      controller.enqueue(formatSSE({
                        type: 'task_update',
                        data: JSON.stringify({
                          session_id: sessionId,
                          todos: todos.map((t, i) => ({
                            id: String(i),
                            content: t.content,
                            status: t.status,
                            activeForm: t.activeForm || '',
                          })),
                        }),
                      }));
                    }
                  }
                }
              }

              // Emit rewind_point for file checkpointing — only for prompt-level
              // user messages (parent_tool_use_id === null), and skip auto-trigger
              // turns which are invisible to the user (onboarding/check-in).
              if (
                userMsg.parent_tool_use_id === null &&
                !autoTrigger &&
                userMsg.uuid
              ) {
                controller.enqueue(formatSSE({
                  type: 'rewind_point',
                  data: JSON.stringify({ userMessageId: userMsg.uuid }),
                }));
              }
              break;
            }
```
with:
```ts
            case 'tool_result': {
              // open-agent-sdk emits tool results as top-level tool_result messages
              const toolResultMsg = message as { type: 'tool_result'; result: { tool_use_id: string; tool_name: string; output: string } };
              const { tool_use_id, output } = toolResultMsg.result;
              controller.enqueue(formatSSE({
                type: 'tool_result',
                data: JSON.stringify({
                  tool_use_id,
                  content: output,
                  is_error: false,
                }),
              }));

              // Deferred TodoWrite sync: only emit task_update after successful execution
              if (pendingTodoWrites.has(tool_use_id)) {
                const todos = pendingTodoWrites.get(tool_use_id)!;
                pendingTodoWrites.delete(tool_use_id);
                controller.enqueue(formatSSE({
                  type: 'task_update',
                  data: JSON.stringify({
                    session_id: sessionId,
                    todos: todos.map((t, i) => ({
                      id: String(i),
                      content: t.content,
                      status: t.status,
                      activeForm: t.activeForm || '',
                    })),
                  }),
                }));
              }
              // Note: rewind_point removed — open-agent-sdk does not emit user messages
              // in the stream, so there is no equivalent of parent_tool_use_id === null.
              break;
            }
```

- [ ] **Step 8.13: Update system message handler**

In the `case 'system'` block, the `status` subtype handler references `statusMsg.permissionMode` (camelCase). open-agent-sdk uses `permission_mode` (snake_case) only on `init`, and the `status` subtype has no permission mode field. Update:

Replace:
```ts
                } else if (sysMsg.subtype === 'status') {
                  // SDK sends status messages when permission mode changes (e.g. ExitPlanMode)
                  const statusMsg = sysMsg as SDKSystemMessage & { permissionMode?: string };
                  if (statusMsg.permissionMode) {
                    controller.enqueue(formatSSE({
                      type: 'mode_changed',
                      data: statusMsg.permissionMode,
                    }));
                  }
```
with:
```ts
                } else if (sysMsg.subtype === 'status') {
                  // open-agent-sdk status messages carry a plain 'message' string.
                  // mode_changed events are not emitted by open-agent-sdk.
                  void sysMsg; // suppress unused variable warning
```

Replace in task_notification handler (field `summary` → `message`):
```ts
                  const taskMsg = sysMsg as SDKSystemMessage & {
                    status: string; summary: string; task_id: string;
                  };
                  const title = taskMsg.status === 'completed' ? 'Task completed' : `Task ${taskMsg.status}`;
                  controller.enqueue(formatSSE({
                    type: 'status',
                    data: JSON.stringify({
                      notification: true,
                      title,
                      message: taskMsg.summary || '',
                    }),
                  }));
                  notifyGeneric(title, taskMsg.summary || '', telegramOpts).catch(() => {});
```
with:
```ts
                  const taskMsg = sysMsg as SDKSystemMessage & {
                    status: string; message?: string; task_id: string;
                  };
                  const title = taskMsg.status === 'completed' ? 'Task completed' : `Task ${taskMsg.status}`;
                  controller.enqueue(formatSSE({
                    type: 'status',
                    data: JSON.stringify({
                      notification: true,
                      title,
                      message: taskMsg.message || '',
                    }),
                  }));
                  notifyGeneric(title, taskMsg.message || '', telegramOpts).catch(() => {});
```

- [ ] **Step 8.14: Remove `tool_progress` case block**

Delete the entire `case 'tool_progress'` block:
```ts
            case 'tool_progress': {
              const progressMsg = message as SDKToolProgressMessage;
              controller.enqueue(formatSSE({
                type: 'tool_output',
                data: JSON.stringify({
                  _progress: true,
                  tool_use_id: progressMsg.tool_use_id,
                  tool_name: progressMsg.tool_name,
                  elapsed_time_seconds: progressMsg.elapsed_time_seconds,
                }),
              }));
              // Auto-timeout: abort if tool runs longer than configured threshold
              if (toolTimeoutSeconds > 0 && progressMsg.elapsed_time_seconds >= toolTimeoutSeconds) {
                controller.enqueue(formatSSE({
                  type: 'tool_timeout',
                  data: JSON.stringify({
                    tool_name: progressMsg.tool_name,
                    elapsed_seconds: Math.round(progressMsg.elapsed_time_seconds),
                  }),
                }));
                abortController?.abort();
              }
              break;
            }
```
Delete these lines entirely.

- [ ] **Step 8.15: Update `buildFinalPrompt` for image attachments**

The original function returns `AsyncIterable<SDKUserMessage>` for image messages. open-agent-sdk's `engine.submitMessage` accepts `string | any[]` (content blocks array), but not an async generator. Change the return type to `string | ContentBlockParam[]`.

Replace the inner image return block in `buildFinalPrompt` (the `return (async function* () {...})()` part):
```ts
            const userMessage: SDKUserMessage = {
              type: 'user',
              message: {
                role: 'user',
                content: contentBlocks,
              },
              parent_tool_use_id: null,
              session_id: sdkSessionId || '',
            };

            return (async function* () {
              yield userMessage;
            })();
```
with:
```ts
            // Return content blocks directly — open-agent-sdk's engine.submitMessage
            // accepts string | any[] where any[] is a content blocks array.
            return contentBlocks as ContentBlockParam[];
```

Also update the function return type annotation. Replace:
```ts
        function buildFinalPrompt(useHistory: boolean): string | AsyncIterable<SDKUserMessage> {
```
with:
```ts
        function buildFinalPrompt(useHistory: boolean): string | ContentBlockParam[] {
```

- [ ] **Step 8.16: Remove dead `capturePending` / `captureCapabilities` code**

`captureCapabilities` is now a no-op (Task 7). Remove the deferred capture logic in `streamClaude`:

Delete these lines:
```ts
        // Defer capability capture until first assistant response to avoid
        // competing with first-token latency. Skip entirely if cache is fresh.
        const capProviderId = resolved.provider?.id || '';
        let capturePending = !isCacheFresh(capProviderId);
```

And inside the `case 'assistant'` block, delete:
```ts
              // Deferred capability capture: trigger after first assistant message
              if (capturePending) {
                capturePending = false;
                captureCapabilities(sessionId, conversation, capProviderId).catch((err) => {
                  console.warn('[claude-client] Deferred capability capture failed:', err);
                });
              }
```

Also remove `captureCapabilities` and `isCacheFresh` from the import on line 20:
```ts
import { captureCapabilities, isCacheFresh, setCachedPlugins } from './agent-sdk-capabilities';
```
→
```ts
import { setCachedPlugins } from './agent-sdk-capabilities';
```

- [ ] **Step 8.17: Add agent cleanup in finally block**

In the `finally` block:
```ts
      } finally {
        unregisterConversation(sessionId);
      }
```
Replace with:
```ts
      } finally {
        unregisterConversation(sessionId);
        // Close agent (flushes MCP connections, persists session if configured)
        agent.close().catch(() => {});
      }
```

Note: `agent` must be declared in the outer scope of the `start()` function (before the try block). Move `const agent = createAgent(queryOptions)` to before the `try {` block but after all the option building. Since `queryOptions` is built inside the try block, keep `agent` creation inside try but declare the variable outside for `finally` access:

Before the `try {` block, add `let agent: ReturnType<typeof createAgent> | null = null;` and update the creation line to `agent = createAgent(queryOptions)`. Then in `finally`: `agent?.close().catch(() => {})`.

- [ ] **Step 8.18: Commit**

```bash
git add src/lib/claude-client.ts
git commit -m "refactor: replace claude-agent-sdk with open-agent-sdk in claude-client"
```

---

### Task 9: Run typecheck and fix remaining errors

**Files:**
- Fix any files with TypeScript errors

- [ ] **Step 1: Run typecheck**

```bash
npm run typecheck 2>&1 | head -60
```

Expected: ideally 0 errors. Common errors to expect:
- `Property 'X' does not exist on type 'Agent'` — likely in capabilities or conversation registry
- Unused import warnings from removed `findClaudeBinary` etc.
- Type mismatches on `canUseTool` callback

- [ ] **Step 2: Fix any type errors reported**

For each error, apply the corresponding fix from the design doc type mapping table. The most likely remaining issues:

**If `agent` variable not in scope for `finally`:** Add `let agent: import('@codeany/open-agent-sdk').Agent | null = null;` before the try block in `streamClaude.start()`.

**If any type missing from claude-client.ts imports:** Extend the import block from Step 8.1 as needed. The full expected import set is:
```ts
import { createAgent } from '@codeany/open-agent-sdk';
import type {
  Agent, SDKAssistantMessage, SDKResultMessage, SDKPartialMessage,
  SDKSystemMessage, AgentOptions, McpStdioConfig, McpSseConfig,
  McpHttpConfig, McpServerConfig, ContentBlockParam,
} from '@codeany/open-agent-sdk';
```

**If `toolInput: input` type error in canUseTool** (input is `unknown` not `Record<string, unknown>`): use `input as Record<string, unknown>`.

- [ ] **Step 3: Run lint**

```bash
npm run lint 2>&1 | head -40
```

Fix any auto-fixable issues (unused imports, etc.).

- [ ] **Step 4: Run unit tests**

```bash
npm run test:unit
```

Expected: all pass. Tests don't import from the SDK directly, so no changes should be needed.

- [ ] **Step 5: Commit fixes**

```bash
git add -A
git commit -m "fix: resolve type errors after open-agent-sdk migration"
```

---

## Removed Features Summary

After completing all tasks, the following features are intentionally removed:

| Feature | Reason |
|---|---|
| Tool progress tracking (`tool_progress` / `SDKToolProgressMessage`) | Not supported by open-agent-sdk |
| Tool timeout auto-abort (`toolTimeoutSeconds`) | Depends on tool progress; removed with it |
| `mode_changed` SSE event | open-agent-sdk status messages don't carry `permissionMode` |
| Capability queries (models, commands, account, MCP status) | Not exposed by open-agent-sdk Agent API |
| CLI binary resolution (`pathToClaudeCodeExecutable`) | In-process SDK, no CLI subprocess |
| `stderr` capture | No subprocess stderr |
| allow_session permission persistence (`updatedPermissions`) | Not in `CanUseToolResult` |
| `rewind_point` SSE events | No user messages emitted in stream |
