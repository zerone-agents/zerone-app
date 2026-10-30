/** Stable public errors; never render filesystem paths or raw server exceptions. */
export class SessionHistoryLoadError extends Error {
  constructor(readonly translationKey: 'legacy.importRequired' | 'legacy.historyFailed' | 'legacy.sessionMissing') {
    super(translationKey);
  }
}
export async function requireHistoryResponse<T>(response: Response): Promise<T> {
  if (response.ok) return response.json() as Promise<T>;
  const body = await response.json().catch(() => null) as { code?: string } | null;
  throw new SessionHistoryLoadError(response.status === 404 ? 'legacy.sessionMissing'
    : body?.code === 'SESSION_IMPORT_REQUIRED' ? 'legacy.importRequired' : 'legacy.historyFailed');
}
