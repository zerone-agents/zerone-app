'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import type { InputRestoreHandle, RestorableInput } from '@/components/chat/MessageInputParts';
import { parseUserInput } from '@/components/chat/message-parsers';

// A committed rollback no longer has a message to click. Keep just the parsed
// draft (not SDK image data) if navigation or a draft change interrupts delivery.
type PendingRestore = { input: RestorableInput; controller: AbortController };
const undelivered = new Map<string, PendingRestore>();

export function useRollbackInput(sessionId: string, ready: boolean) {
  const restoreInputRef = useRef<InputRestoreHandle>(null);
  const [retry, setRetry] = useState(false);

  const deliver = useCallback(async (pending: PendingRestore) => {
    const restored = await restoreInputRef.current?.restore(pending.input, pending.controller.signal);
    if (undelivered.get(sessionId) !== pending) return;
    if (restored) undelivered.delete(sessionId);
    setRetry(!restored);
  }, [sessionId]);

  const restoreRollback = useCallback(async (prompt?: string | null) => {
    if (!prompt) return;
    const pending = { input: parseUserInput(prompt, 'sdk'), controller: new AbortController() };
    undelivered.set(sessionId, pending);
    await deliver(pending);
  }, [sessionId, deliver]);

  const retryRestore = useCallback(() => {
    const pending = undelivered.get(sessionId);
    if (pending) void deliver(pending);
  }, [sessionId, deliver]);

  useEffect(() => {
    if (!ready || !undelivered.has(sessionId)) return;
    // Let the composer apply its separately loaded draft before checking for conflicts.
    const frame = requestAnimationFrame(retryRestore);
    return () => cancelAnimationFrame(frame);
  }, [sessionId, ready, retryRestore]);

  const dismiss = useCallback(() => {
    undelivered.get(sessionId)?.controller.abort();
    undelivered.delete(sessionId);
    setRetry(false);
  }, [sessionId]);

  return { restoreInputRef, restoreRollback, retryRestore, retry, dismiss };
}
