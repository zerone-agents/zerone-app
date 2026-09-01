import { AuthAdapterError } from './auth-adapter';

export type AuthHttpErrorContext = 'credential_login' | 'authenticated' | 'public';

export function classifyAuthHttpError(
  status: number,
  context: AuthHttpErrorContext,
): AuthAdapterError {
  if (status === 401 && context === 'credential_login') {
    return new AuthAdapterError('invalid_credentials');
  }
  if (status === 401 && context === 'authenticated') {
    return new AuthAdapterError('unauthorized');
  }
  if (status === 429 && context === 'credential_login') {
    return new AuthAdapterError('login_rate_limited');
  }
  if (status === 429 || status >= 500) {
    return new AuthAdapterError('temporarily_unavailable');
  }
  return new AuthAdapterError('protocol_error');
}
