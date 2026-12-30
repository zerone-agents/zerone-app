import type { TranslationKey } from '@/i18n';

export interface ContinuationErrorContext {
  /** True ONLY when durable transcript inspection found assistant fragment text. */
  hasPartialOutput?: boolean;
}

/**
 * Map a /api/chat/continue error code to a localized hint that matches the
 * REAL reason. Partial-output copy is selected exclusively when the caller
 * observed hasPartialOutput=true — missing receipts, branch drift, unsealed
 * parents or side-effect uncertainty must never claim the reply was partial.
 */
export function continuationErrorKey(
  code: unknown,
  context: ContinuationErrorContext = {},
): TranslationKey {
  switch (code) {
    case 'PARENT_INCOMPLETE_MANUAL_REQUIRED':
      return context.hasPartialOutput
        ? 'chat.interruption.error.incompletePartial'
        : 'chat.interruption.error.incomplete';
    case 'PARENT_UNSEALED_MANUAL_REQUIRED':
      return 'chat.interruption.error.unsealed';
    case 'PARENT_TAIL_WRITE_UNRESOLVED_MANUAL_REQUIRED':
    case 'CONTINUE_CHILD_UNSEALED_MANUAL_REQUIRED':
    case 'CONTINUE_CHILD_HANDOFF_PENDING':
    case 'CONTINUE_CHILD_NOT_STARTED_MANUAL_REQUIRED':
    case 'CONTINUE_CLAIM_OWNER_EXITED_MANUAL_REQUIRED':
      return 'chat.interruption.error.manualVerify';
    case 'PARENT_FAILED_MANUAL_REQUIRED':
      return 'chat.interruption.error.failed';
    case 'PARENT_BRANCH_CHANGED_MANUAL_REQUIRED':
    case 'NEWER_USER_INSTRUCTION_MANUAL_REQUIRED':
      return 'chat.interruption.error.branchChanged';
    case 'ORIGINAL_INPUT_RECEIPT_MISSING':
      return 'chat.interruption.error.missingReceipt';
    case 'PARENT_STEER_PENDING_MANUAL_REQUIRED':
      return 'chat.interruption.error.pendingSteer';
    case 'PARENT_NOT_CONTINUABLE':
    case 'PARENT_NOT_INTERRUPTED':
    case 'PARENT_ORIGIN_INELIGIBLE':
    case 'PARENT_HANDOFF_PENDING':
      return 'chat.interruption.error.notContinuable';
    case 'PARENT_USER_CANCELLED':
    case 'CONTINUE_REVOKED_BY_STOP':
      return 'chat.interruption.error.userCancelled';
    case 'ALREADY_COMPLETED':
      return 'chat.interruption.error.alreadyCompleted';
    case 'STALE_EXPECTED_GENERATION':
    case 'PARENT_NOT_FOUND':
      return 'chat.interruption.error.stale';
    case 'PENDING_PERMISSION':
      return 'chat.interruption.error.pendingPermission';
    case 'PENDING_QUESTIONS':
      return 'chat.interruption.error.pendingQuestions';
    case 'SESSION_BUSY':
    case 'SHUTDOWN_IN_PROGRESS':
      return 'chat.interruption.error.busy';
    default:
      return 'chat.interruption.error.generic';
  }
}

/** Explain a non-auto-resumed status already loaded with the interruption. */
export function autoResumeSkipKey(status: string | null): TranslationKey | null {
  switch (status) {
    case 'skipped_vetoed':
      return 'chat.interruption.autoSkip.vetoed';
    case 'skipped_ineligible':
      return 'chat.interruption.autoSkip.ineligible';
    case 'skipped_drain_timeout':
      return 'chat.interruption.autoSkip.drainTimeout';
    case 'failed':
      return 'chat.interruption.autoSkip.failed';
    default:
      return null;
  }
}

/** Codes after which the banner should re-read the authoritative state. */
export function shouldRefreshAfterContinuationError(code: unknown): boolean {
  return code === 'ALREADY_COMPLETED'
    || code === 'STALE_EXPECTED_GENERATION'
    || code === 'PARENT_NOT_FOUND';
}
