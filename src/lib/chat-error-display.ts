import { translate, type TranslationKey } from '@/i18n';

export type ChatErrorTranslator = (key: TranslationKey, params?: Record<string, string | number>) => string;
export type LocalSessionErrorCategory = 'SESSION_RUNTIME_ERROR' | 'SESSION_PERSISTENCE_ERROR';

export function getLocalSessionError(rawMessage: string, category?: string): {
  category: LocalSessionErrorCategory;
  errorCode: TranslationKey;
  actionHintCode: TranslationKey;
} | undefined {
  if (category === 'SESSION_RUNTIME_ERROR' || /session runtime already registered|runtime closing|session runtimes shutting down/i.test(rawMessage)) {
    return {
      category: 'SESSION_RUNTIME_ERROR',
      errorCode: 'chat.error.runtimeUnavailable',
      actionHintCode: 'chat.error.runtimeUnavailableHint',
    };
  }
  if (category === 'persistence' || category === 'SESSION_PERSISTENCE_ERROR' || /fencing:|WriteNotAuthorizedError|SessionCloseTimeoutError/i.test(rawMessage)) {
    return {
      category: 'SESSION_PERSISTENCE_ERROR',
      errorCode: 'chat.error.persistenceFailed',
      actionHintCode: 'chat.error.persistenceFailedHint',
    };
  }
}

const DIAGNOSTIC_CATEGORIES = new Set([
  'AUTH_REJECTED', 'AUTH_FORBIDDEN', 'AUTH_STYLE_MISMATCH',
  'NO_CREDENTIALS', 'PROVIDER_NOT_APPLIED', 'MODEL_NOT_AVAILABLE',
  'NETWORK_UNREACHABLE', 'ENDPOINT_NOT_FOUND', 'PROCESS_CRASH',
  'CLI_NOT_FOUND', 'UNSUPPORTED_FEATURE',
]);

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value ? value : undefined;
}

function params(value: unknown): Record<string, string | number> | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  return Object.fromEntries(Object.entries(value).filter(([, entry]) => typeof entry === 'string' || typeof entry === 'number'));
}

/** Format at the display boundary; live and persisted payloads stay locale-neutral. */
export function formatChatError(content: string, t: ChatErrorTranslator = (key, values) => translate('en', key, values)): string {
  let parsed: unknown;
  try { parsed = JSON.parse(content); }
  catch { return content; }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return content;
  const data = parsed as Record<string, unknown>;
  const rawMessage = text(data.rawMessage);
  const local = getLocalSessionError(rawMessage ?? '', text(data.category));
  const errorCode = local?.errorCode ?? text(data.errorCode);
  const actionHintCode = local?.actionHintCode ?? text(data.actionHintCode);
  const message = errorCode
    ? t(errorCode as TranslationKey, params(data.errorParams))
    : text(data.userMessage);
  if (!message) return text(data._formattedMessage) ?? rawMessage ?? content;

  const sections = [message];
  const hint = actionHintCode ? t(actionHintCode as TranslationKey) : text(data.actionHint);
  if (hint) sections.push(`${t('chat.error.action')}: ${hint}`);
  const details = text(data.details);
  if (details) sections.push(`${t('chat.error.details')}: ${details}`);
  if (rawMessage && rawMessage !== message && rawMessage !== details) sections.push(`${t('chat.error.original')}: ${rawMessage}`);
  if (!local && typeof data.category === 'string' && DIAGNOSTIC_CATEGORIES.has(data.category)) {
    sections.push(t('chat.error.providerDiagnostics'));
  }
  return sections.join('\n\n');
}
