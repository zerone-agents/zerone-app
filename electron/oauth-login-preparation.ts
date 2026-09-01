import { AuthAdapterError } from './auth-adapter';

export interface PreparedOAuthAuthorization {
  authorizationUrl: string;
  state: string;
}

export async function prepareOAuthAuthorization(
  loginUrl: string,
  fetchImpl: typeof fetch = fetch,
): Promise<PreparedOAuthAuthorization> {
  const response = await fetchImpl(loginUrl, {
    redirect: 'manual',
    signal: AbortSignal.timeout(10_000),
  });
  if (response.status < 300 || response.status >= 400) {
    throw new AuthAdapterError(
      response.status === 429 || response.status >= 500
        ? 'temporarily_unavailable'
        : 'protocol_error',
    );
  }

  const location = response.headers.get('location');
  if (!location) throw new AuthAdapterError('protocol_error');

  let authorizationUrl: URL;
  try {
    authorizationUrl = new URL(location);
  } catch {
    throw new AuthAdapterError('protocol_error');
  }
  const state = authorizationUrl.searchParams.get('state') ?? '';
  if (
    authorizationUrl.protocol !== 'https:'
    || state.length === 0
    || state.length > 1024
  ) {
    throw new AuthAdapterError('protocol_error');
  }

  return { authorizationUrl: authorizationUrl.toString(), state };
}
