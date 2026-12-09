/**
 * Error Classifier — structured error categorization for Agent SDK process errors.
 *
 * Replaces the ad-hoc if/else chain in agent-client.ts with a pattern-matching
 * classifier that produces actionable, user-facing error messages.
 */
import { translate, type TranslationKey } from '@/i18n';
import { getLocalSessionError } from './chat-error-display';

// ── Error categories ────────────────────────────────────────────

export type ErrorCategory =
  | 'NO_CREDENTIALS'
  | 'AUTH_REJECTED'
  | 'AUTH_FORBIDDEN'
  | 'AUTH_STYLE_MISMATCH'
  | 'RATE_LIMITED'
  | 'NETWORK_UNREACHABLE'
  | 'ENDPOINT_NOT_FOUND'
  | 'MODEL_NOT_AVAILABLE'
  | 'CONTEXT_TOO_LONG'
  | 'MISSING_GIT_BASH'
  | 'RESUME_FAILED'
  | 'SESSION_STATE_ERROR'
  | 'SESSION_RUNTIME_ERROR'
  | 'SESSION_PERSISTENCE_ERROR'
  | 'PROVIDER_NOT_APPLIED'
  | 'PROCESS_CRASH'
  | 'UNKNOWN';

export interface ClassifiedError {
  category: ErrorCategory;
  errorCode?: TranslationKey;
  actionHintCode?: TranslationKey;
  /** User-facing message explaining what went wrong */
  userMessage: string;
  /** Actionable hint telling the user how to fix it */
  actionHint: string;
  /** Original raw error message */
  rawMessage: string;
  /** Provider name if available */
  providerName?: string;
  /** Additional detail (stderr, cause, etc.) */
  details?: string;
  /** Whether this error is likely transient and retryable */
  retryable: boolean;
}

// ── Classification context ──────────────────────────────────────

export interface ErrorContext {
  /** The raw Error object */
  error: unknown;
  /** Accumulated stderr output from the CLI process */
  stderr?: string;
  /** Provider name for error messages */
  providerName?: string;
  /** Provider base URL */
  baseUrl?: string;
  /** Whether images were attached */
  hasImages?: boolean;
  /** Whether effort was set */
  effortSet?: boolean;
}

// ── Pattern definitions ─────────────────────────────────────────

interface ErrorPattern {
  category: ErrorCategory;
  /** Patterns to match against error message + stderr */
  patterns: Array<string | RegExp>;
  /** Match against error code (ENOENT, ECONNREFUSED, etc.) */
  codes?: string[];
  userMessage: (ctx: ErrorContext) => string;
  actionHint: (ctx: ErrorContext) => string;
  retryable: boolean;
}

const providerHint = (ctx: ErrorContext) =>
  ctx.providerName ? ` (Provider: ${ctx.providerName})` : '';

const ERROR_PATTERNS: ErrorPattern[] = [
  // ── No credentials ──
  {
    category: 'NO_CREDENTIALS',
    patterns: ['no api key', 'missing api key', 'api key required', 'missing credentials'],
    userMessage: (ctx) => `No API credentials found${providerHint(ctx)}.`,
    actionHint: () => 'Go to Settings → Providers and add your API key.',
    retryable: false,
  },

  // ── Auth rejected (401) ──
  {
    category: 'AUTH_REJECTED',
    patterns: ['401', 'Unauthorized', 'invalid_api_key', 'invalid api key', 'authentication failed', 'authentication_error'],
    userMessage: (ctx) => `Authentication failed${providerHint(ctx)}.`,
    actionHint: () => 'Verify your API key is correct and has not expired. If using a third-party provider, check that the auth style (API Key vs Auth Token) matches.',
    retryable: false,
  },

  // ── Auth forbidden (403) ──
  {
    category: 'AUTH_FORBIDDEN',
    patterns: ['403', 'Forbidden', 'permission_error', 'access denied'],
    userMessage: (ctx) => `Access denied${providerHint(ctx)}.`,
    actionHint: () => 'Your API key may lack permissions for this operation. Check your plan limits or contact your provider.',
    retryable: false,
  },

  // ── Auth style mismatch ──
  {
    category: 'AUTH_STYLE_MISMATCH',
    patterns: ['x-api-key', 'bearer token', 'auth_token.*invalid', 'api_key.*invalid'],
    userMessage: (ctx) => `Auth style mismatch${providerHint(ctx)}.`,
    actionHint: () => 'This provider may require a different auth style. Try switching between "API Key" and "Auth Token" in provider settings.',
    retryable: false,
  },

  // ── Rate limited (429) ──
  {
    category: 'RATE_LIMITED',
    patterns: ['429', 'rate limit', 'Rate limit', 'too many requests', 'overloaded'],
    userMessage: () => 'Rate limit exceeded.',
    actionHint: () => 'Wait a moment before retrying. If this persists, consider upgrading your API plan.',
    retryable: true,
  },

  // ── Model not available ──
  {
    category: 'MODEL_NOT_AVAILABLE',
    patterns: ['model_not_found', 'model not found', 'model_not_available', 'invalid model', 'does not exist', 'not_found_error.*model'],
    userMessage: (ctx) => `Model not available${providerHint(ctx)}.`,
    actionHint: () => 'The selected model may not be supported by this provider. Check the model name in provider settings or try a different model.',
    retryable: false,
  },

  // ── Context too long ──
  {
    category: 'CONTEXT_TOO_LONG',
    patterns: ['context_length', 'context window', 'too many tokens', 'max_tokens', 'prompt is too long'],
    userMessage: () => 'Conversation context is too long.',
    actionHint: () => 'Try starting a new conversation or use /compact to compress the context.',
    retryable: false,
  },

  // ── Network unreachable ──
  {
    category: 'NETWORK_UNREACHABLE',
    patterns: ['ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT', 'fetch failed', 'network error', 'DNS', 'ENOTFOUND'],
    codes: ['ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT', 'ENOTFOUND'],
    userMessage: (ctx) => `Cannot connect to API endpoint${ctx.baseUrl ? ` (${ctx.baseUrl})` : ''}.`,
    actionHint: () => 'Check your network connection and the Base URL in provider settings.',
    retryable: true,
  },

  // ── Endpoint not found (404) ──
  {
    category: 'ENDPOINT_NOT_FOUND',
    patterns: ['404', 'Not Found', 'endpoint not found'],
    userMessage: (ctx) => `API endpoint not found${providerHint(ctx)}.`,
    actionHint: () => 'The Base URL may be incorrect. Check your provider settings and ensure the URL includes the correct path (e.g. /v1).',
    retryable: false,
  },

  // ── Resume failed ──
  // Must be before PROCESS_CRASH so session-related crashes don't get
  // misclassified as provider configuration problems.
  {
    category: 'RESUME_FAILED',
    patterns: [
      'resume failed',
      'session not found',
      'invalid session',
      'session expired',
      'could not resume',
      'failed to resume',
      'resume_failed',
      'conversation not found',
      /session\s+id\s+.*\s*(invalid|expired|not found|missing)/,
    ],
    userMessage: () => 'Failed to resume previous conversation.',
    actionHint: () => 'The conversation will start fresh automatically. No action needed.',
    retryable: false,
  },

  // ── Session state error ──
  // Catches stale/corrupt session state that causes CLI crashes.
  // Must be before PROCESS_CRASH to prevent misclassification as provider issues.
  {
    category: 'SESSION_STATE_ERROR',
    patterns: [
      'stale session',
      'stale sdk_session',
      'session state',
      'session_state',
      'corrupt session',
      'session mismatch',
      'session context',
      /sdk_session_id.*(?:invalid|stale|expired|corrupt|mismatch)/,
      /(?:invalid|stale|expired|corrupt)\s*(?:session|sdk_session)/,
    ],
    userMessage: () => 'Session state is invalid or corrupted.',
    actionHint: () => 'The stored session state has become stale. Please start a new conversation, or retry — the session will be automatically reset.',
    retryable: true,
  },

  // ── Process crash (exit code) ──
  {
    category: 'PROCESS_CRASH',
    patterns: [/exited with code \d+/, /exit code \d+/],
    userMessage: (ctx) => {
      const hints: string[] = [];
      hints.push('Invalid or missing API Key');
      hints.push('Incorrect Base URL configuration');
      hints.push('Network connectivity issues');
      if (ctx.hasImages) hints.push('Provider may not support image/vision input');
      return `Agent SDK process exited with an error${providerHint(ctx)}. Common causes:\n• ${hints.join('\n• ')}`;
    },
    actionHint: () => 'Check your API key and provider settings. Run Provider Doctor in Settings for detailed diagnostics.',
    retryable: false,
  },
];

// ── Session-related keywords for PROCESS_CRASH refinement ────
// When a process crash stderr contains these keywords, the error is likely
// a session state issue rather than a provider configuration problem.
const SESSION_RELATED_KEYWORDS = [
  'resume', 'session', 'sdk_session', 'conversation_id',
  'stale', 'corrupt', 'session_id',
];

// ── Classifier ──────────────────────────────────────────────────

/**
 * Classify an error from the Agent SDK process into a structured error
 * with user-facing message and actionable hints.
 */
export function classifyError(ctx: ErrorContext): ClassifiedError {
  const error = ctx.error;
  const rawMessage = error instanceof Error ? error.message : String(error);
  const errorCode = error instanceof Error ? (error as NodeJS.ErrnoException).code : undefined;
  const stderrContent = ctx.stderr || '';
  const cause = error instanceof Error ? (error as { cause?: unknown }).cause : undefined;
  const extraDetail = stderrContent || (cause instanceof Error ? cause.message : cause ? String(cause) : '');

  // Combined text to search through
  const searchText = `${rawMessage}\n${stderrContent}\n${extraDetail}`.toLowerCase();

  const local = getLocalSessionError(searchText);
  if (local) {
    return {
      ...local,
      userMessage: translate('en', local.errorCode),
      actionHint: translate('en', local.actionHintCode),
      rawMessage,
      details: extraDetail || undefined,
      retryable: true,
    };
  }

  for (const pattern of ERROR_PATTERNS) {
    // Check error code first (most specific)
    if (pattern.codes && errorCode && pattern.codes.includes(errorCode)) {
      return buildResult(pattern, ctx, rawMessage, extraDetail);
    }

    // Check patterns against combined text
    const matched = pattern.patterns.some(p => {
      if (typeof p === 'string') {
        return searchText.includes(p.toLowerCase());
      }
      return p.test(searchText);
    });

    if (matched) {
      // Refinement: if matched as PROCESS_CRASH but stderr contains
      // session-related keywords, reclassify as SESSION_STATE_ERROR
      // to avoid misleading "check API Key / Base URL" prompts.
      if (pattern.category === 'PROCESS_CRASH') {
        const hasSessionKeywords = SESSION_RELATED_KEYWORDS.some(kw =>
          searchText.includes(kw),
        );
        if (hasSessionKeywords) {
          return {
            category: 'SESSION_STATE_ERROR',
            userMessage: 'Session state is invalid or corrupted.',
            actionHint: 'The stored session state has become stale. Please start a new conversation, or retry — the session will be automatically reset.',
            rawMessage,
            providerName: ctx.providerName,
            details: extraDetail || undefined,
            retryable: true,
          };
        }
      }
      return buildResult(pattern, ctx, rawMessage, extraDetail);
    }
  }

  // Fallback: unknown error
  return {
    category: 'UNKNOWN',
    userMessage: `An unexpected error occurred${providerHint(ctx)}.`,
    actionHint: 'Check the error details below. If the problem persists, run Provider Doctor in Settings.',
    rawMessage,
    providerName: ctx.providerName,
    details: extraDetail || undefined,
    retryable: false,
  };
}

function buildResult(
  pattern: ErrorPattern,
  ctx: ErrorContext,
  rawMessage: string,
  extraDetail: string,
): ClassifiedError {
  return {
    category: pattern.category,
    userMessage: pattern.userMessage(ctx),
    actionHint: pattern.actionHint(ctx),
    rawMessage,
    providerName: ctx.providerName,
    details: extraDetail || undefined,
    retryable: pattern.retryable,
  };
}

// ── Formatting helper ───────────────────────────────────────────

/**
 * Format a ClassifiedError into a user-friendly runtime error string.
 */
export function formatClassifiedError(err: ClassifiedError): string {
  let msg = err.userMessage;
  if (err.actionHint) {
    msg += `\n\n**What to do:** ${err.actionHint}`;
  }
  if (err.details) {
    msg += `\n\nDetails: ${err.details}`;
  }
  msg += `\n\nOriginal error: ${err.rawMessage}`;
  return msg;
}

/**
 * Serialize a ClassifiedError for runtime error events.
 * Frontend can parse this to extract structured error information.
 */
export function serializeClassifiedError(err: ClassifiedError): string {
  return JSON.stringify({
    category: err.category,
    errorCode: err.errorCode,
    actionHintCode: err.actionHintCode,
    userMessage: err.userMessage,
    actionHint: err.actionHint,
    retryable: err.retryable,
    providerName: err.providerName,
    details: err.details,
    rawMessage: err.rawMessage,
  });
}

/** Persistence failures originate locally, even when their underlying cause is unknown. */
export function classifyPersistenceError(error: unknown): ClassifiedError {
  const local = getLocalSessionError('', 'persistence')!;
  const cause = error instanceof Error ? error.cause : undefined;
  return {
    ...local,
    userMessage: translate('en', local.errorCode),
    actionHint: translate('en', local.actionHintCode),
    rawMessage: String(error),
    details: cause instanceof Error ? cause.message : undefined,
    retryable: true,
  };
}

/**
 * Determine if an SDK result message represents an error.
 * Some providers (e.g. Xiaomi) set subtype='error' but leave is_error undefined,
 * so we check both fields. A partially received stream may still use success
 * while setting truncated=true; it must not be shown as a completed response.
 */
export function isSdkResultError(result: { is_error?: boolean; subtype?: string; truncated?: boolean }): boolean {
  if (result.is_error || result.truncated === true) return true;
  return !!result.subtype && result.subtype !== 'success';
}

/** Keep structured error codes durable so history can render in the current locale. */
export function getSdkResultErrorContent(result: {
  subtype?: string;
  truncated?: boolean;
  errors?: string[];
  num_turns?: number;
}): string {
  if (result.truncated === true) {
    return JSON.stringify({
      errorCode: 'chat.error.responseInterrupted',
      ...(result.errors?.length ? { rawMessage: result.errors.join('\n') } : {}),
    });
  }
  return result.errors?.join('\n') || getSdkResultErrorMessage(result.subtype || 'error', result.num_turns);
}

/**
 * Map SDK result subtype to user-friendly error message.
 * Used when the SDK returns is_error=true with a subtype like 'error_max_turns'.
 */
export function getSdkResultErrorMessage(subtype: string, numTurns?: number, maxBudgetUsd?: number): string {
  const errorMap: Record<string, string> = {
    'error': 'The model encountered an error and stopped generating.',
    'error_max_turns': `Maximum turns (${numTurns || 10}) reached. The conversation was stopped to prevent runaway execution.`,
    'error_max_budget_usd': `Budget limit ($${maxBudgetUsd || 0}) reached. The conversation was stopped.`,
    'error_during_execution': 'An error occurred during execution.',
    'error_tool_execution': 'Tool execution failed.',
    'error_permission_denied': 'Permission was denied.',
    'error_canceled': 'Conversation was canceled.',
  };
  return errorMap[subtype] || `Conversation error: ${subtype}`;
}
