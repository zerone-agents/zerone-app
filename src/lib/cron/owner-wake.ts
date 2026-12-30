/**
 * Zero-dependency wake hook so lightweight callers (chat route, auth route)
 * can nudge owner Cron windows without statically importing the Cron runtime
 * (which pulls the agent SDK and its heavy transitive modules).
 *
 * Production Next bundles can load this module as more than one instance
 * (instrumentation vs route chunks), so the handler must live on process-shared
 * globalThis instead of module-local state. Keep it SSR-safe for non-Node builds.
 */
const OWNER_CRON_WAKE_HANDLER_KEY = '__zerone_owner_cron_wake_handler__' as const;

type OwnerCronWakeHandler = () => void | Promise<void>;
type OwnerCronWakeGlobal = typeof globalThis & {
  [OWNER_CRON_WAKE_HANDLER_KEY]?: OwnerCronWakeHandler | null;
};

function wakeGlobal(): OwnerCronWakeGlobal | undefined {
  return typeof globalThis === 'undefined' ? undefined : globalThis as OwnerCronWakeGlobal;
}

export function registerOwnerCronWakeHandler(handler: OwnerCronWakeHandler | null): void {
  const root = wakeGlobal();
  if (!root) return;
  if (handler) root[OWNER_CRON_WAKE_HANDLER_KEY] = handler;
  else delete root[OWNER_CRON_WAKE_HANDLER_KEY];
}

/** Stop owner clears only its own callback, never a replacement handler. */
export function unregisterOwnerCronWakeHandler(handler: OwnerCronWakeHandler): void {
  const root = wakeGlobal();
  if (root && root[OWNER_CRON_WAKE_HANDLER_KEY] === handler) {
    delete root[OWNER_CRON_WAKE_HANDLER_KEY];
  }
}

export function wakeOwnerCronTasks(): void {
  try {
    void wakeGlobal()?.[OWNER_CRON_WAKE_HANDLER_KEY]?.();
  } catch {
    // Wake is best effort; the next periodic scan/pump recovers.
  }
}
