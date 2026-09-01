import type { LoginCommand } from './auth-types';

export interface TokenPair {
  accessToken: string;
  refreshToken: string;
  expiresIn: number;
}

export type AuthAdapterErrorCode =
  | 'cancelled'
  | 'invalid_credentials'
  | 'login_rate_limited'
  | 'unauthorized'
  | 'temporarily_unavailable'
  | 'protocol_error';

export class AuthAdapterError extends Error {
  constructor(readonly code: AuthAdapterErrorCode, options?: { cause?: unknown }) {
    super(code);
    this.name = 'AuthAdapterError';
    if (options && 'cause' in options) {
      (this as Error & { cause?: unknown }).cause = options.cause;
    }
  }
}

export interface AuthAdapter {
  readonly presentationKind: 'password' | 'browser';
  login(command: LoginCommand): Promise<TokenPair>;
  refresh(refreshToken: string): Promise<TokenPair>;
  logout(tokens: { accessToken: string; refreshToken: string }): Promise<void>;
}
