import { getDeploymentConfig } from './deployment-config';

export interface AuthConfig {
  backendUrl: string;
  agentsApiUrl: string;
  tenant: string;
  mode: 'builtin' | 'casdoor';
  tokenExpiresIn: number;
  refreshThresholdMs: number;
  networkTimeoutMs: number;
}

export function getAuthConfig(): AuthConfig {
  const deployment = getDeploymentConfig();
  return {
    backendUrl: deployment.auth.baseUrl,
    agentsApiUrl: deployment.hubUrl,
    tenant: deployment.auth.mode === 'casdoor' ? deployment.auth.tenant : '',
    mode: deployment.auth.mode,
    tokenExpiresIn: 3600,
    refreshThresholdMs: 5 * 60 * 1000,
    networkTimeoutMs: 10000,
  };
}

export function getBackendUrl(): string {
  return getAuthConfig().backendUrl;
}

export function getAgentsApiUrl(): string {
  return getAuthConfig().agentsApiUrl;
}

export function getTenant(): string {
  return getAuthConfig().tenant;
}

export function getLoginWindowUrl(): string {
  const config = getAuthConfig();
  if (config.mode !== 'casdoor') {
    throw new Error('Browser login is only available for Casdoor deployments');
  }
  return `${config.backendUrl}/auth/login?tenant=${encodeURIComponent(config.tenant)}`;
}
