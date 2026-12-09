import assert from 'node:assert/strict';
import { test } from 'node:test';
import { classifyError, classifyPersistenceError, serializeClassifiedError } from '../../lib/error-classifier';
import { formatChatError } from '../../lib/chat-error-display';
import { translate } from '../../i18n';

test('session runtime conflicts are local errors, not provider configuration failures', () => {
  const result = classifyError({ error: new Error('session runtime already registered'), providerName: 'Test Provider' });
  assert.equal(result.category, 'SESSION_RUNTIME_ERROR');
  assert.equal(result.providerName, undefined);
  assert.doesNotMatch(result.actionHint, /Provider Doctor|automatically reset|new conversation/i);
});

test('lease expiry is classified as local persistence failure', () => {
  const result = classifyError({ error: new Error('WriteNotAuthorizedError: fencing: lease expired or identity mismatch'), providerName: 'Test Provider' });
  assert.equal(result.category, 'SESSION_PERSISTENCE_ERROR');
  assert.equal(result.providerName, undefined);
  assert.match(result.rawMessage, /lease expired/);
});

test('unexpected persistence failures retain diagnostics without suggesting provider configuration', () => {
  const error = new Error('Checkpoint failed', { cause: new Error('disk unavailable') });
  const payload = serializeClassifiedError(classifyPersistenceError(error));
  const display = formatChatError(payload);
  assert.match(display, /could not be fully saved/);
  assert.match(display, /Checkpoint failed/);
  assert.match(display, /disk unavailable/);
  assert.doesNotMatch(display, /Provider Doctor|automatically reset/);
});

test('old persistence JSON is displayed as localized text with the original diagnostic', () => {
  const rawMessage = 'WriteNotAuthorizedError: fencing: lease expired or identity mismatch';
  const payload = JSON.stringify({ rawMessage, category: 'persistence' });
  const english = formatChatError(payload);
  const chinese = formatChatError(payload, (key, values) => translate('zh', key, values));
  assert.match(english, /could not be fully saved/);
  assert.match(chinese, /本次回复未能完整保存/);
  assert.match(chinese, /原始错误/);
  assert.ok(english.includes(rawMessage));
  assert.ok(chinese.includes(rawMessage));
  assert.doesNotMatch(english, /"rawMessage"|Provider Doctor/);
});

test('old provider-shaped JSON for a local runtime conflict loses misleading provider advice', () => {
  const payload = JSON.stringify({
    category: 'UNKNOWN',
    userMessage: 'An unexpected error occurred (Provider: Example).',
    actionHint: 'Run Provider Doctor.',
    rawMessage: 'session runtime already registered',
    _formattedMessage: 'An unexpected error occurred. Run Provider Doctor.',
  });
  const display = formatChatError(payload);
  assert.match(display, /previous conversation run/);
  assert.match(display, /session runtime already registered/);
  assert.doesNotMatch(display, /Provider Doctor|Provider: Example|"category"/);
});

test('provider errors keep their message, action, and diagnostic details without JSON', () => {
  const display = formatChatError(JSON.stringify({
    category: 'AUTH_REJECTED', userMessage: 'Authentication failed.', actionHint: 'Check the key.',
    details: 'HTTP 401', rawMessage: 'authentication_error',
  }));
  assert.match(display, /Authentication failed/);
  assert.match(display, /Check the key/);
  assert.match(display, /HTTP 401/);
  assert.match(display, /authentication_error/);
  assert.match(display, /Run Provider Diagnostics/);
  assert.doesNotMatch(display, /"userMessage"/);
});

test('legacy error codes still translate with their parameters', () => {
  const payload = JSON.stringify({ errorCode: 'chat.error.responseInterrupted', errorParams: { attempt: 2 } });
  let translatedParams: Record<string, string | number> | undefined;
  const display = formatChatError(payload, (key, values) => {
    translatedParams = values;
    return translate('zh', key, values);
  });
  assert.equal(display, translate('zh', 'chat.error.responseInterrupted'));
  assert.deepEqual(translatedParams, { attempt: 2 });
});

test('plain text, formatted legacy errors, and malformed payloads remain readable', () => {
  assert.equal(formatChatError('Socket disconnected'), 'Socket disconnected');
  assert.equal(formatChatError('{unfinished JSON'), '{unfinished JSON');
  assert.equal(formatChatError('null'), 'null');
  assert.equal(formatChatError(JSON.stringify({ _formattedMessage: 'An existing formatted error.' })), 'An existing formatted error.');
  assert.equal(formatChatError(JSON.stringify({ category: 'UNKNOWN', rawMessage: 'Original failure' })), 'Original failure');
});
