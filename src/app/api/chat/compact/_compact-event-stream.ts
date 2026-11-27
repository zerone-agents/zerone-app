import type { SDKCompactMessage } from '@zerone-agent/agent-sdk';
import type { AppCompactResult } from '@/lib/session-store/compact';
import type { AgentRuntimeEvent } from '@/types';

type CompactGenerator = AsyncGenerator<SDKCompactMessage, AppCompactResult>;

function compactEvent(payload: Record<string, unknown>): AgentRuntimeEvent {
  return { type: 'compact', data: JSON.stringify(payload) };
}

/**
 * Translate an SDK compaction generator into runtime stream events (issue #195).
 *
 * The SDK's terminal `end` event is HELD BACK — the authoritative
 * App result (returned after SDK commit and runtime close) decides the terminal state, so a success `end`
 * can only ever be emitted when the SDK reports `compacted: true`:
 *
 * - `compacted: true`             → `{phase: 'end', summary}` (success)
 * - `compacted: false` + `error`  → `{phase: 'failed', error}` (visible error state)
 * - `compacted: false`, no error  → `{phase: 'end', compacted: false}`
 *   (nothing-to-compact neutral — explicitly not a success)
 * - Generator throw               → `failed` compact event + a hard `error`
 *   event, then close
 *
 * Provider errors remain visible; yielded preview events are not commit proofs.
 */
export function createCompactRuntimeStream(generator: CompactGenerator): ReadableStream<AgentRuntimeEvent> {
  return new ReadableStream<AgentRuntimeEvent>({
    async start(controller) {
      const emitTerminal = (result?: AppCompactResult) => {
        if (result?.compacted) {
          controller.enqueue(compactEvent({ phase: 'end', summary: result.summary ?? '' }));
        } else if (result?.error) {
          controller.enqueue(compactEvent({ phase: 'failed', error: result.error }));
        } else {
          controller.enqueue(compactEvent({ phase: 'end', summary: '', compacted: false }));
        }
      };
      try {
        for (;;) {
          const next = await generator.next();
          if (next.done) {
            emitTerminal(next.value);
            controller.enqueue({ type: 'done', data: '' });
            break;
          }
          const msg = next.value;
          if (msg.phase === 'end') {
            // Held back: the SDK's end event is not authoritative — the final
            // result decides, so nothing-to-compact can never render as success.
            continue;
          }
          controller.enqueue(compactEvent({
            phase: msg.phase,
            ...(msg.text !== undefined ? { text: msg.text } : {}),
          }));
        }
      } catch (err) {
        console.error('[compact] Stream error:', err);
        const message = err instanceof Error ? err.message : String(err);
        try {
          controller.enqueue(compactEvent({ phase: 'failed', error: message }));
          controller.enqueue({ type: 'error', data: message });
        } catch {
          // controller already closed
        }
      } finally {
        await generator.return(undefined as never).catch(() => {});
        try { controller.close(); } catch { /* already closed */ }
      }
    },
  });
}
