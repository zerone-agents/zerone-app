import type { TranslationKey } from '@/i18n';

const REASON_KEYS: Record<string, TranslationKey> = {
  OWNER_SESSION_ARCHIVED: 'cron.ownerPauseSessionArchived',
  OWNER_SESSION_DELETED: 'cron.ownerPauseSessionDeleted',
  OWNER_ACCOUNT_MISMATCH: 'cron.ownerPauseAccountMismatch',
  OWNER_ACCOUNT_UNAVAILABLE: 'cron.ownerPauseAccountUnavailable',
  OWNER_WORKSPACE_MISMATCH: 'cron.ownerPauseWorkspaceMismatch',
};

/** Map stable OWNER_* pause codes to bilingual UI strings (never raw English details). */
export function getOwnerPauseReasonTranslationKey(reason: string): TranslationKey {
  const code = reason.split(':')[0]?.trim() ?? '';
  return REASON_KEYS[code] ?? 'cron.ownerPauseUnknown';
}
