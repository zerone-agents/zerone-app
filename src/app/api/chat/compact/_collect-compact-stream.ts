import { releaseSessionLock, renewSessionLock, setSessionRuntimeStatus } from '@/lib/db';
import type { StreamGenerationHandle } from '@/lib/stream-registry';
import type { AgentRuntimeEvent } from '@/types';
import { collectStreamResponse } from '../_stream-collector';

/** Keep compact persistence and its runtime ownership in the same lifecycle. */
export async function collectCompactStream(
  stream: ReadableStream<AgentRuntimeEvent>, sessionId: string, lockId: string,
  generation: StreamGenerationHandle,
): Promise<void> {
  const renewal = setInterval(() => {
    try { renewSessionLock(sessionId, lockId, 600); } catch { /* retry on the next tick */ }
  }, 60000);
  try {
    await collectStreamResponse(stream, sessionId, {}, () => {
      releaseSessionLock(sessionId, lockId);
      setSessionRuntimeStatus(sessionId, 'idle');
    }, generation);
  } finally {
    clearInterval(renewal);
  }
}
