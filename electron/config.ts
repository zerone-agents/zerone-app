/**
 * Authentication configuration for OAuth 2.0 + Casdoor integration.
 * Values can be overridden via environment variables.
 */

export interface AuthConfig {
  backendUrl: string;
  tenant: string;
  tokenExpiresIn: number;
  refreshThresholdMs: number;
  networkTimeoutMs: number;
  loginWindowWidth: number;
  loginWindowHeight: number;
}

const AUTH_CONFIG: AuthConfig = {
  backendUrl: process.env.AUTH_BACKEND_URL || 'http://192.168.100.100:8080',
  tenant: process.env.AUTH_TENANT || 'default-tenant',
  tokenExpiresIn: 3600,
  refreshThresholdMs: 5 * 60 * 1000,
  networkTimeoutMs: 10000,
  loginWindowWidth: 480,
  loginWindowHeight: 640,
};

export function getAuthConfig(): AuthConfig {
  return { ...AUTH_CONFIG };
}

export function getBackendUrl(): string {
  return AUTH_CONFIG.backendUrl;
}

export function getTenant(): string {
  return AUTH_CONFIG.tenant;
}

export function getLoginWindowUrl(): string {
  return `${AUTH_CONFIG.backendUrl}/api/v1/auth/login?redirect_uri=${encodeURIComponent('/api/v1/auth/callback')}&tenant=${encodeURIComponent(AUTH_CONFIG.tenant)}`;
}
