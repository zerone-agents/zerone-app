import type { SessionStreamSnapshot } from '@/types';
import en from '@/i18n/en';
import { getLocalSessionError, type ChatErrorTranslator } from '../chat-error-display';
import { getStreamErrorContent } from '../stream-error-content';
import type { StreamSignalFailure } from './protocol';

const PREVIEW_LIMIT = 512;
const CODE_LIMIT = 128;
const PARAM_LIMIT = 8;
const paramName = (key: string) => key.length <= 64 && /^[A-Za-z][A-Za-z0-9_]*$/.test(key);
const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const text = (value: unknown): string | undefined => typeof value === 'string' && value ? value : undefined;

/** Decode before bounding fields: never put a sliced JSON document on the control channel. */
export function getStreamSignalError(snapshot: Pick<SessionStreamSnapshot, 'error' | 'errorCode' | 'errorParams'>): StreamSignalFailure | undefined {
  const content = getStreamErrorContent(snapshot);
  if (!content) return undefined;
  let data: unknown;
  try { data = JSON.parse(content); }
  catch {
    // Old peers may already have sliced a serialized error. Use the localized
    // generic failure label instead of exposing an incomplete internal payload.
    return /^[\s]*[\[{]/.test(content) ? undefined : { message: content.slice(0, PREVIEW_LIMIT) };
  }
  if (!record(data)) return typeof data === 'string' && data ? { message: data.slice(0, PREVIEW_LIMIT) } : undefined;
  const local = getLocalSessionError(text(data.rawMessage) ?? '', text(data.category));
  const errorCode = local?.errorCode ?? text(data.errorCode);
  if (errorCode && errorCode.length <= CODE_LIMIT && Object.hasOwn(en, errorCode)) {
    const errorParams = !local && record(data.errorParams)
      ? Object.fromEntries(Object.entries(data.errorParams)
        .filter(([key, value]) => paramName(key) && (typeof value === 'string' || typeof value === 'number' && Number.isFinite(value)))
        .slice(0, PARAM_LIMIT)
        .map(([key, value]) => [key, typeof value === 'string' ? value.slice(0, PREVIEW_LIMIT) : value])) as Record<string, string | number>
      : undefined;
    return { errorCode, ...(errorParams && Object.keys(errorParams).length ? { errorParams } : {}) };
  }
  const message = text(data.userMessage) ?? text(data._formattedMessage) ?? text(data.rawMessage);
  return message ? { message: message.slice(0, PREVIEW_LIMIT) } : undefined;
}

export function isStreamSignalFailure(value: unknown): value is StreamSignalFailure {
  if (!record(value)) return false;
  if (value.errorCode !== undefined && (typeof value.errorCode !== 'string' || !value.errorCode || value.errorCode.length > CODE_LIMIT)) return false;
  if (value.message !== undefined && (typeof value.message !== 'string' || !value.message || value.message.length > PREVIEW_LIMIT)) return false;
  if (!value.errorCode && !value.message) return false;
  return value.errorParams === undefined || record(value.errorParams)
    && Object.keys(value.errorParams).length <= PARAM_LIMIT
    && Object.entries(value.errorParams).every(([key, item]) => paramName(key)
      && (typeof item === 'string' && item.length <= PREVIEW_LIMIT || typeof item === 'number' && Number.isFinite(item)));
}

/** Translate at delivery time, then limit the readable native/in-app summary. */
export function formatStreamSignalError(error: StreamSignalFailure | undefined, t: ChatErrorTranslator, fallback: string): string {
  const message = error?.errorCode && Object.hasOwn(en, error.errorCode)
    ? t(error.errorCode as Parameters<ChatErrorTranslator>[0], error.errorParams)
    : error?.message;
  return (typeof message === 'string' && message || fallback).slice(0, PREVIEW_LIMIT);
}
