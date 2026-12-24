'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import type { InputRestoreHandle, RestorableInput } from '@/components/chat/MessageInputParts';
import { parseUserInput } from '@/components/chat/message-parsers';

// A committed rollback no longer has a message to click. Keep just the parsed
// draft (not SDK image data) if navigation or a draft change interrupts delivery.
const undelivered = new Map<string, RestorableInput>();

export function useRollbackInput(sessionId: string, ready: boolean) {
  const restoreInputRef = useRef<InputRestoreHandle>(null);
  const [retry, setRetry] = useState(false);

  const deliver = useCallback(async (input: RestorableInput) => {
    undelivered.set(sessionId, input);
    const restored = await restoreInputRef.current?.restore(input);
    if (undelivered.get(sessionId) !== input) return;
    if (restored) undelivered.delete(sessionId);
    setRetry(!restored);
  }, [sessionId]);

  const restoreRollback = useCallback(async (prompt?: string | null) => {
    if (prompt) await deliver(parseUserInput(prompt, 'sdk'));
  }, [deliver]);

  const retryRestore = useCallback(() => {
    const input = undelivered.get(sessionId);
    if (input) void deliver(input);
  }, [sessionId, deliver]);

  useEffect(() => {
    if (!ready || !undelivered.has(sessionId)) return;
    // Let the composer apply its separately loaded draft before checking for conflicts.
    const frame = requestAnimationFrame(retryRestore);
    return () => cancelAnimationFrame(frame);
  }, [sessionId, ready, retryRestore]);

  const dismiss = useCallback(() => {
    undelivered.delete(sessionId);
    setRetry(false);
  }, [sessionId]);

  return { restoreInputRef, restoreRollback, retryRestore, retry, dismiss };
}
