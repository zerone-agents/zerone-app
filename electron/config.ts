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
  oauthDomains: string[];
}

const AUTH_CONFIG: AuthConfig = {
  backendUrl: process.env.AUTH_BACKEND_URL || 'https://oauth.yioneai.cn:8443',
  tenant: process.env.AUTH_TENANT || 'default-tenant',
  tokenExpiresIn: 3600,
  refreshThresholdMs: 5 * 60 * 1000,
  networkTimeoutMs: 10000,
  oauthDomains: process.env.AUTH_OAUTH_DOMAINS
    ? process.env.AUTH_OAUTH_DOMAINS.split(',').map(d => d.trim())
    : ['oauth.yioneai.cn', 'oauth.yioneai.cn:8443', 'casdoor.yioneai.cn', 'casdoor.yioneai.cn:8443', 'github.com'],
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

export function getLoginWindowUrl(redirectUri?: string): string {
  const uri = redirectUri || '/auth/callback';
  return `${AUTH_CONFIG.backendUrl}/auth/login?redirect_uri=${encodeURIComponent(uri)}&tenant=${encodeURIComponent(AUTH_CONFIG.tenant)}`;
}
