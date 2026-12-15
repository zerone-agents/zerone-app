import type { PermissionBehavior } from '@zerone-agent/agent-sdk';
import { resolvePermissionRequest as dbResolvePermission } from './db';

export type InternalPermissionBehavior = PermissionBehavior | 'allow_session';

export interface InternalCanUseToolResult {
  behavior: InternalPermissionBehavior;
  updatedInput?: Record<string, unknown>;
  message?: string;
}

interface PendingPermission {
  sessionId: string;
  allowSession: boolean;
  resolve: (result: InternalCanUseToolResult) => void;
  createdAt: number;
  abortSignal?: AbortSignal;
  toolInput: Record<string, unknown>;
  timer: ReturnType<typeof setTimeout>;
}

const TIMEOUT_MS = 30 * 60 * 1000; // 30 minutes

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

export function canGrantForSession(id: string): boolean {
  return getMap().get(id)?.allowSession === true;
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
  sessionId: string,
  toolInput: Record<string, unknown>,
  abortSignal?: AbortSignal,
  allowSession = true,
): Promise<InternalCanUseToolResult> {
  const map = getMap();

  return new Promise<InternalCanUseToolResult>((resolve) => {
    const timer = setTimeout(() => {
      if (map.has(id)) {
        console.warn(`[permission-registry] Permission request ${id} timed out after ${TIMEOUT_MS / 1000}s`);
        resolve({ behavior: 'deny', message: 'Permission request timed out' });
        map.delete(id);
        try {
          dbResolvePermission(id, 'timeout', { message: 'Permission request timed out' });
        } catch {
        }
      }
    }, TIMEOUT_MS);

    map.set(id, {
      sessionId,
      allowSession,
      resolve,
      createdAt: Date.now(),
      abortSignal,
      toolInput,
      timer,
    });

    if (abortSignal) {
      abortSignal.addEventListener('abort', () => denyAndRemove(id, 'Request aborted'), { once: true });
    }
  });
}

/** Reject and remove every pending permission that belongs to one session. */
export function rejectPendingPermissionsForSession(sessionId: string): number {
  const map = getMap();
  let count = 0;
  for (const [id, entry] of map.entries()) {
    if (entry.sessionId !== sessionId) continue;
    clearTimeout(entry.timer);
    entry.resolve({ behavior: 'deny', message: 'Session permanently deleted' });
    map.delete(id);
    count++;
  }
  return count;
}

/**
 * Resolve a pending permission request with the user's decision.
 * Returns true if the permission was found and resolved, false otherwise.
 */
export function resolvePendingPermission(
  id: string,
  result: InternalCanUseToolResult,
): boolean {
  return resolvePermissionDecision(id, result) !== false;
}

// Return the effective decision so IM receipts match the scope of the original request.
export function resolvePermissionDecision(
  id: string,
  result: InternalCanUseToolResult,
): InternalPermissionBehavior | false {
  const map = getMap();
  const entry = map.get(id);
  if (!entry) return false;
  if (!entry.allowSession && result.behavior === 'allow_session') {
    result = { ...result, behavior: 'allow' };
  }

  clearTimeout(entry.timer);

  if ((result.behavior === 'allow' || result.behavior === 'allow_session') && !result.updatedInput) {
    result = { ...result, updatedInput: entry.toolInput };
  }

  const effectiveBehavior = result.behavior === 'allow_session' ? 'allow' : result.behavior;
  try {
    const dbStatus = effectiveBehavior === 'allow' ? 'allow' as const : 'deny' as const;
    dbResolvePermission(id, dbStatus, {
      updatedInput: effectiveBehavior === 'allow' ? (result.updatedInput as Record<string, unknown>) : undefined,
      message: effectiveBehavior === 'deny' ? result.message : undefined,
    });
  } catch {
  }

  entry.resolve(result);
  map.delete(id);
  return result.behavior;
}
