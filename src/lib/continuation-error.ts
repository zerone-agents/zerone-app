import type { TranslationKey } from '@/i18n';

const CONTINUATION_ERROR_KEYS: Record<string, TranslationKey> = {
  PARENT_INCOMPLETE_MANUAL_REQUIRED: 'chat.interruption.error.incomplete',
  PARENT_UNSEALED_MANUAL_REQUIRED: 'chat.interruption.error.incomplete',
  PARENT_TAIL_WRITE_UNRESOLVED_MANUAL_REQUIRED: 'chat.interruption.error.incomplete',
  PARENT_FAILED_MANUAL_REQUIRED: 'chat.interruption.error.incomplete',
  PARENT_BRANCH_CHANGED_MANUAL_REQUIRED: 'chat.interruption.error.incomplete',
  NEWER_USER_INSTRUCTION_MANUAL_REQUIRED: 'chat.interruption.error.incomplete',
  ORIGINAL_INPUT_RECEIPT_MISSING: 'chat.interruption.error.incomplete',
  PARENT_STEER_PENDING_MANUAL_REQUIRED: 'chat.interruption.error.incomplete',
  CONTINUE_CHILD_UNSEALED_MANUAL_REQUIRED: 'chat.interruption.error.incomplete',
  CONTINUE_CHILD_NOT_STARTED_MANUAL_REQUIRED: 'chat.interruption.error.incomplete',
  CONTINUE_CLAIM_OWNER_EXITED_MANUAL_REQUIRED: 'chat.interruption.error.incomplete',
  PARENT_NOT_CONTINUABLE: 'chat.interruption.error.notContinuable',
  PARENT_NOT_INTERRUPTED: 'chat.interruption.error.notContinuable',
  PARENT_ORIGIN_INELIGIBLE: 'chat.interruption.error.notContinuable',
  PARENT_HANDOFF_PENDING: 'chat.interruption.error.notContinuable',
  PARENT_USER_CANCELLED: 'chat.interruption.error.userCancelled',
  CONTINUE_REVOKED_BY_STOP: 'chat.interruption.error.userCancelled',
  ALREADY_COMPLETED: 'chat.interruption.error.alreadyCompleted',
  STALE_EXPECTED_GENERATION: 'chat.interruption.error.stale',
  PARENT_NOT_FOUND: 'chat.interruption.error.stale',
  PENDING_PERMISSION: 'chat.interruption.error.pendingPermission',
  PENDING_QUESTIONS: 'chat.interruption.error.pendingQuestions',
  SESSION_BUSY: 'chat.interruption.error.busy',
  SHUTDOWN_IN_PROGRESS: 'chat.interruption.error.busy',
};

/** Map a /api/chat/continue error code to a localized, actionable hint. */
export function continuationErrorKey(code: unknown): TranslationKey {
  if (typeof code === 'string' && CONTINUATION_ERROR_KEYS[code]) return CONTINUATION_ERROR_KEYS[code];
  return 'chat.interruption.error.generic';
}

/** Codes after which the banner should re-read the authoritative state. */
export function shouldRefreshAfterContinuationError(code: unknown): boolean {
  return code === 'ALREADY_COMPLETED'
    || code === 'STALE_EXPECTED_GENERATION'
    || code === 'PARENT_NOT_FOUND';
}
