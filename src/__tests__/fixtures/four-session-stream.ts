import type { AgentRuntimeEvent } from '../../types';

export const FOUR_SESSION_IDS = ['fixture-a', 'fixture-b', 'fixture-c', 'fixture-d'];

/** Recorded-shape deterministic input, shared by protocol and browser performance fixtures. */
export function* fourSessionEvents(rounds = 40): Generator<{ sessionId: string; event: AgentRuntimeEvent }> {
  for (let round = 0; round < rounds; round++) {
    for (const [index, sessionId] of FOUR_SESSION_IDS.entries()) {
      yield { sessionId, event: { type: round % 10 === 0 ? 'reasoning' : 'text', data: `session ${index} round ${round}: 一段完整输出。\n` } };
    }
  }
  yield { sessionId: FOUR_SESSION_IDS[3], event: { type: 'tool_use', data: JSON.stringify({ id: 'large-tool', name: 'Bash', input: { command: 'fixture' } }) } };
  // Exactly 10 MiB before JSON framing. The collector and renderer must preserve every byte.
  yield { sessionId: FOUR_SESSION_IDS[3], event: { type: 'tool_output', data: 'x'.repeat(10 * 1024 * 1024) } };
  for (const sessionId of FOUR_SESSION_IDS) yield { sessionId, event: { type: 'done', data: '' } };
}
