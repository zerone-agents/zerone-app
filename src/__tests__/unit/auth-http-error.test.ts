import assert from 'node:assert/strict';
import test from 'node:test';
import type { AuthAdapterErrorCode } from '../../../electron/auth-adapter';
import {
  classifyAuthHttpError,
  type AuthHttpErrorContext,
} from '../../../electron/auth-http-error';

test('classifies auth HTTP failures by operation context', () => {
  const cases: Array<{
    status: number;
    context: AuthHttpErrorContext;
    code: AuthAdapterErrorCode;
  }> = [
    { status: 401, context: 'credential_login', code: 'invalid_credentials' },
    { status: 429, context: 'credential_login', code: 'login_rate_limited' },
    { status: 401, context: 'authenticated', code: 'unauthorized' },
    { status: 429, context: 'authenticated', code: 'temporarily_unavailable' },
    { status: 401, context: 'public', code: 'protocol_error' },
    { status: 429, context: 'public', code: 'temporarily_unavailable' },
    { status: 500, context: 'credential_login', code: 'temporarily_unavailable' },
    { status: 503, context: 'authenticated', code: 'temporarily_unavailable' },
    { status: 502, context: 'public', code: 'temporarily_unavailable' },
    { status: 400, context: 'credential_login', code: 'protocol_error' },
    { status: 404, context: 'authenticated', code: 'protocol_error' },
    { status: 418, context: 'public', code: 'protocol_error' },
  ];

  for (const scenario of cases) {
    assert.equal(
      classifyAuthHttpError(scenario.status, scenario.context).code,
      scenario.code,
      `${scenario.context} ${scenario.status}`,
    );
  }
});
