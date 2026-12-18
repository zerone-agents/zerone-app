import type { MCPServerConfig } from '@/types';

const SERVER_CONFIG_KEYS = new Set([
  'type', 'transport', 'command', 'args', 'env', 'url', 'headers', 'enabled', 'retryPolicy', 'stderr',
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function hasValidDeferred(server: Record<string, unknown> | MCPServerConfig): boolean {
  return server.deferred === undefined || typeof server.deferred === 'boolean';
}

export class InvalidDeferredError extends Error {}

/**
 * Parse the JSON tab's server-name-to-config map without coercing primitive
 * values into objects (for example, spreading the string "http").
 */
export function parseMcpServerMap(jsonText: string): Record<string, MCPServerConfig> {
  const parsed: unknown = JSON.parse(jsonText);
  if (!isRecord(parsed)) {
    throw new Error('MCP server configuration must be an object');
  }

  if (Object.keys(parsed).some((key) => SERVER_CONFIG_KEYS.has(key))) {
    throw new Error('MCP configuration must map server names to server configurations');
  }

  for (const server of Object.values(parsed)) {
    if (!isRecord(server)) {
      throw new Error('Each MCP server configuration must be an object');
    }
    if (!hasValidDeferred(server)) {
      throw new InvalidDeferredError('deferred must be a boolean');
    }
  }

  return parsed as Record<string, MCPServerConfig>;
}

export function isMcpServerMap(value: unknown): value is Record<string, MCPServerConfig> {
  if (!isRecord(value) || Object.keys(value).some((key) => SERVER_CONFIG_KEYS.has(key))) {
    return false;
  }
  return Object.values(value).every(server => isRecord(server) && hasValidDeferred(server));
}
