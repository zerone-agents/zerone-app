/**
 * Zero-dependency wake hook so lightweight callers (chat route, auth route)
 * can nudge owner Cron windows without statically importing the Cron runtime
 * (which pulls the agent SDK and its heavy transitive modules).
 */
let wakeHandler: (() => void | Promise<void>) | null = null;

export function registerOwnerCronWakeHandler(handler: (() => void | Promise<void>) | null): void {
  wakeHandler = handler;
}

export function wakeOwnerCronTasks(): void {
  try {
    void wakeHandler?.();
  } catch {
    // Wake is best effort; the next periodic scan/pump recovers.
  }
}
