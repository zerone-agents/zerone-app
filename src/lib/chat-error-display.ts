import { translate, type TranslationKey } from '@/i18n';

export type ChatErrorTranslator = (key: TranslationKey, params?: Record<string, string | number>) => string;
export type LocalSessionErrorCategory = 'SESSION_RUNTIME_ERROR' | 'SESSION_PERSISTENCE_ERROR';
export interface ChatErrorPresentation {
  text: string;
  reason?: string;
  category?: string;
  providerDiagnostics: boolean;
}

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

/** Keep untrusted error text separate from trusted UI actions. */
export function getChatErrorPresentation(content: string, t: ChatErrorTranslator = (key, values) => translate('en', key, values)): ChatErrorPresentation {
  let parsed: unknown;
  try { parsed = JSON.parse(content); }
  catch { return { text: content, providerDiagnostics: false }; }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return { text: content, providerDiagnostics: false };
  const data = parsed as Record<string, unknown>;
  const rawMessage = text(data.rawMessage);
  const local = getLocalSessionError(rawMessage ?? '', text(data.category));
  const errorCode = local?.errorCode ?? text(data.errorCode);
  const actionHintCode = local?.actionHintCode ?? text(data.actionHintCode);
  const message = errorCode
    ? t(errorCode as TranslationKey, params(data.errorParams))
    : text(data.userMessage);
  if (!message) return { text: text(data._formattedMessage) ?? rawMessage ?? content, providerDiagnostics: false };

  const sections = [message];
  const hint = actionHintCode ? t(actionHintCode as TranslationKey) : text(data.actionHint);
  if (hint) sections.push(`${t('chat.error.action')}: ${hint}`);
  const details = text(data.details);
  if (details) sections.push(`${t('chat.error.details')}: ${details}`);
  if (rawMessage && rawMessage !== message && rawMessage !== details) sections.push(`${t('chat.error.original')}: ${rawMessage}`);
  return {
    text: sections.join('\n\n'),
    reason: message,
    category: local?.category ?? text(data.category),
    providerDiagnostics: !local && typeof data.category === 'string' && DIAGNOSTIC_CATEGORIES.has(data.category),
  };
}

/** Only the chat card folds diagnostics; keep the original text for expansion. */
export function chatErrorSummary({ text: message, reason: classified, category }: ChatErrorPresentation, t: ChatErrorTranslator): string | undefined {
  const http = message.match(/API error:\s*(\d{3})\b[^{\n]*(\{[\s\S]*)/i);
  if (http) {
    let code: unknown;
    try { code = JSON.parse(http[2])?.error?.code; }
    catch { /* A truncated response still has a usable status. */ }
    let reason = t('chat.error.requestFailed');
    if (code === 'no_candidates') reason = t('chat.error.noCandidates');
    else if (code === 'unsupported_request') reason = t('chat.error.unsupportedRequest');
    else if (code === 'invalid_api_key' || (!code && category === 'AUTH_REJECTED')) reason = t('chat.error.authenticationFailed');
    else if (code === 'rate_limit_exceeded' || (!code && category === 'RATE_LIMITED')) reason = t('chat.error.rateLimited');
    else if (classified && classified.length <= 120 && !/[{\n]|API error:/i.test(classified)) reason = classified;
    return `${reason} (${http[1]})`;
  }
  const first = message.split('\n', 1)[0].trim();
  if (/^[{[]/.test(first)) return t('chat.error.requestFailed');
  if (message.length > 140 || message.includes('\n\n') || message.split('\n', 4).length > 3) {
    const reason = first.split('{', 1)[0].trim() || t('chat.error.requestFailed');
    return reason.length > 120 ? Array.from(reason).slice(0, 119).join('') + '…' : reason;
  }
}

/** Preserve the text-only contract for bridge and notification consumers. */
export function formatChatError(content: string, t: ChatErrorTranslator = (key, values) => translate('en', key, values)): string {
  const presentation = getChatErrorPresentation(content, t);
  return presentation.providerDiagnostics
    ? `${presentation.text}\n\n${t('chat.error.providerDiagnostics')}`
    : presentation.text;
}
