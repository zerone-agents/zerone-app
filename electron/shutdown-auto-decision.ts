/**
 * CEO policy (#310 follow-up): normal quit, explicit restart, update install
 * and tray quit never show a shutdown confirmation UI and never wait for one.
 * All eligible safe tasks are approved by default and auto-resume silently in
 * the background on the next start.
 *
 * Safety is unchanged: candidates flagged ineligible by the server (user
 * stop/cancel, pending permission/questions, pending steer, non-interactive
 * origin, exhausted retry budget) are NOT approved, and the shutdown/consume
 * pipeline still re-verifies eligibility before any dispatch. Ineligible
 * generations are deliberately not marked `vetoed` either — a veto is a user
 * decision, not an automatic safety classification.
 */
export interface AutoShutdownCandidate {
  processId: string;
  sessionId: string;
  generationId: string;
  eligibleForAutoResume: boolean;
  blockReason: string | null;
}

export interface AutomaticShutdownDecision {
  action: 'confirm';
  approvedKeys: Array<{ processId: string; sessionId: string; generationId: string }>;
  vetoedKeys: Array<{ processId: string; sessionId: string; generationId: string }>;
  allowAutoResume: true;
}

export function decideAutomaticShutdown(
  candidates: readonly AutoShutdownCandidate[],
): AutomaticShutdownDecision {
  return {
    action: 'confirm',
    approvedKeys: candidates
      .filter(candidate => candidate.eligibleForAutoResume)
      .map(({ processId, sessionId, generationId }) => ({ processId, sessionId, generationId })),
    vetoedKeys: [],
    allowAutoResume: true,
  };
}
