import type { TranslationKey } from '@/i18n';
import type { ErrorResponse } from '@/types';
import { RENAME_PATCH_UNAVAILABLE } from './git-diff';

export type PreviewError = string | { diff: Partial<ErrorResponse> | null } | null;

// Resolve API errors at render time so changing the locale does not require a refetch.
export function previewErrorMessage(error: PreviewError, t: (key: TranslationKey) => string) {
  if (error === null || typeof error === 'string') return error;
  const { diff } = error;
  if (diff?.code === RENAME_PATCH_UNAVAILABLE) return t('git.renamePatchUnavailable');
  return typeof diff?.error === 'string' && diff.error ? diff.error : t('git.diffLoadFailed');
}
