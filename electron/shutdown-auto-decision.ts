import type { GenerationRef } from './shutdown-coordinator';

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
  approvedKeys: Array<Required<GenerationRef>>;
  vetoedKeys: Array<Required<GenerationRef>>;
  allowAutoResume: boolean;
  /** Fixed account snapshot; null forces an unauthorized silent drain. */
  accountKey?: string | null;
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

/**
 * Pin the trusted account BEFORE fetching candidates and re-verify it right
 * before returning the decision that will be persisted. If the user signed
 * out or switched accounts (A -> B) while candidate fetch was in flight,
 * fall back to an unauthorized silent drain: drain still runs, no dialog is
 * shown, nothing is approved, and no auto-resume batch can be activated.
 */
export async function decideAutomaticShutdownForAccount(options: {
  getAccountKey: () => string | null;
  fetchCandidates: () => Promise<AutoShutdownCandidate[]>;
}): Promise<AutomaticShutdownDecision & { accountKey: string | null }> {
  const accountKeyBefore = options.getAccountKey();
  if (!accountKeyBefore) {
    return { ...decideAutomaticShutdown([]), approvedKeys: [], allowAutoResume: false, accountKey: null };
  }
  const candidates = await options.fetchCandidates();
  const accountKeyAfter = options.getAccountKey();
  if (!accountKeyAfter || accountKeyAfter !== accountKeyBefore) {
    return { ...decideAutomaticShutdown([]), approvedKeys: [], allowAutoResume: false, accountKey: null };
  }
  return { ...decideAutomaticShutdown(candidates), accountKey: accountKeyAfter };
}
