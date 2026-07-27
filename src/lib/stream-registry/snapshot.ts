import type { ServerStreamState } from './types';
import type { SessionStreamSnapshot } from '@/types';

/**
 * Build a `SessionStreamSnapshot` from server-side stream state.
 *
 * This is the platform-agnostic counterpart to `buildSnapshot` in
 * `stream-session-manager/stream-blocks.ts`. It reads only `StreamCore`-shaped
 * fields plus `snapshot` / `startedAt`, so it has no dependency on renderer
 * timers or emit machinery.
 */
export function buildServerSnapshot(state: ServerStreamState): SessionStreamSnapshot {
  return {
    sessionId: state.sessionId,
    phase: state.snapshot.phase,
    streamingContent: state.accumulatedText,
    streamingReasoning: state.accumulatedReasoning,
    streamingBlocks: state.streamingBlocksArray,
    toolUses: state.toolUsesArray,
    toolResults: state.toolResultsArray,
    streamingToolOutput: state.toolOutputAccumulated,
    statusText: state.snapshot.statusText,
    pendingPermission: state.snapshot.pendingPermission,
    permissionResolved: state.snapshot.permissionResolved,
    startedAt: state.startedAt,
    completedAt: state.snapshot.completedAt,
    error: state.snapshot.error,
    errorCode: state.snapshot.errorCode,
    errorParams: state.snapshot.errorParams,
    finalMessageContent: state.snapshot.finalMessageContent,
    isUserStopped: state.snapshot.isUserStopped,
    isSteered: state.snapshot.isSteered,
    pendingQuestions: state.snapshot.pendingQuestions,
    lastUsage: state.snapshot.lastUsage,
  };
}
