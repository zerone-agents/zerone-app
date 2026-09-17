import type { CompactSessionResult, SDKCompactMessage } from '@zerone-agent/agent-sdk';
import type { AgentRuntimeEvent } from '@/types';

type CompactGenerator = AsyncGenerator<SDKCompactMessage, CompactSessionResult>;

function compactEvent(payload: Record<string, unknown>): AgentRuntimeEvent {
  return { type: 'compact', data: JSON.stringify(payload) };
}

/**
 * Translate an SDK compaction generator into runtime stream events (issue #195).
 *
 * SDK 3.5.0 (agent-sdk#109) carries a sanitized `error` on the terminal `end`
 * event and the final result when compaction failed. Failures are re-emitted
 * as a `failed` compact phase so downstream consumers can never mistake them
 * for a success `end` — the block pipeline finalizes `failed` into a visible
 * error state instead of the "Context compressed" label.
 *
 * - Provider failure (`end` with `error`) → `{phase: 'failed', error}` + `done`
 * - Success (`end` without `error`) → forwarded unchanged + `done`
 * - `end` without `error` and empty summary (nothing-to-compact identity
 *   path) → forwarded as `end`, matching pre-existing semantics
 * - Generator throw → `failed` compact event + a hard `error` event, then close
 * - Contract violation (no terminal `end` yielded) → the authoritative
 *   `CompactSessionResult` decides the outcome
 */
export function createCompactRuntimeStream(generator: CompactGenerator): ReadableStream<AgentRuntimeEvent> {
  return new ReadableStream<AgentRuntimeEvent>({
    async start(controller) {
      let terminalEmitted = false;
      const emitFailed = (error: string) => {
        controller.enqueue(compactEvent({ phase: 'failed', error }));
      };
      try {
        for (;;) {
          const next = await generator.next();
          if (next.done) {
            const result = next.value;
            // Defensive only: the SDK always yields a terminal end event, but
            // honor the authoritative result if it never arrived.
            if (!terminalEmitted) {
              if (result && result.compacted === false && result.error) {
                emitFailed(result.error);
              } else {
                controller.enqueue(compactEvent({ phase: 'end', summary: result?.summary ?? '' }));
              }
            }
            controller.enqueue({ type: 'done', data: '' });
            break;
          }
          const msg = next.value;
          if (msg.phase === 'end') {
            terminalEmitted = true;
            if (msg.error) {
              emitFailed(msg.error);
            } else {
              controller.enqueue(compactEvent({ phase: 'end', summary: msg.summary ?? '' }));
            }
          } else {
            controller.enqueue(compactEvent({
              phase: msg.phase,
              ...(msg.text !== undefined ? { text: msg.text } : {}),
            }));
          }
        }
      } catch (err) {
        console.error('[compact] Stream error:', err);
        const message = err instanceof Error ? err.message : String(err);
        try {
          if (!terminalEmitted) {
            emitFailed(message);
          }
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
