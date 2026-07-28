import fs from 'fs';
import os from 'os';
import path from 'path';
import type {
  McpHttpConfig,
  McpServerConfig as SdkMcpServerConfig,
  McpSseConfig,
  McpStdioConfig,
} from '@zerone-agent/open-agent-sdk';
import type { MCPServerConfig } from '@/types';

type McpSource = 'settings' | 'project';

interface RawConfigRead {
  path: string;
  exists: boolean;
  parsed: boolean;
  data: Record<string, unknown>;
}

export interface LoadedMcpConfig {
  settingsPath: string;
  projectPath: string;
  servers: Record<string, MCPServerConfig>;
  sources: Record<string, McpSource>;
}

export interface LoadMcpConfigOptions {
  homeDir?: string;
  projectDir: string;
  resolveSetting?: (key: string) => string | undefined;
}

export function getZeroneSettingsPath(homeDir = os.homedir()): string {
  return path.join(homeDir, '.zerone', 'settings.json');
}

export function getZeroneProjectMcpPath(projectDir: string): string {
  return path.join(projectDir, '.zerone', 'mcp.json');
}

function readJsonFile(filePath: string, label: 'settings' | 'project'): RawConfigRead {
  const exists = fs.existsSync(filePath);
  if (!exists) {
    return { path: filePath, exists, parsed: false, data: {} };
  }

  try {
    const data = JSON.parse(fs.readFileSync(filePath, 'utf-8')) as Record<string, unknown>;
    return { path: filePath, exists, parsed: true, data };
  } catch (error) {
    console.warn(`[mcp-config] ${label} parse failed`, {
      path: filePath,
      error: error instanceof Error ? error.message : String(error),
    });
    return { path: filePath, exists, parsed: false, data: {} };
  }
}

function getServerTransport(server: MCPServerConfig): string {
  return server.type || 'stdio';
}

function isValidServer(name: string, server: MCPServerConfig): boolean {
  const transport = getServerTransport(server);
  if (transport === 'stdio') {
    if (!server.command) {
      console.warn('[mcp-config] invalid server skipped', { name, transport, reason: 'missing command' });
      return false;
    }
    return true;
  }
  if (transport === 'sse' || transport === 'http') {
    if (!server.url) {
      console.warn('[mcp-config] invalid server skipped', { name, transport, reason: 'missing url' });
      return false;
    }
    return true;
  }
  console.warn('[mcp-config] invalid server skipped', { name, transport, reason: 'unknown transport' });
  return false;
}

function resolveEnvPlaceholders(
  server: MCPServerConfig,
  resolveSetting?: (key: string) => string | undefined,
): MCPServerConfig {
  if (!server.env) return server;

  const env: Record<string, string> = {};
  for (const [envKey, value] of Object.entries(server.env)) {
    if (typeof value === 'string' && value.startsWith('${') && value.endsWith('}')) {
      const settingKey = value.slice(2, -1);
      env[envKey] = resolveSetting?.(settingKey) || '';
    } else {
      env[envKey] = value;
    }
  }

  return { ...server, env };
}

export function loadMcpConfig(options: LoadMcpConfigOptions): LoadedMcpConfig {
  const settingsPath = getZeroneSettingsPath(options.homeDir);
  const projectPath = getZeroneProjectMcpPath(options.projectDir);
  const settings = readJsonFile(settingsPath, 'settings');
  const project = readJsonFile(projectPath, 'project');

  const projectServers = (project.data.mcpServers || {}) as Record<string, MCPServerConfig>;
  const settingsServers = (settings.data.mcpServers || {}) as Record<string, MCPServerConfig>;
  const settingsOverrides = (settings.data.mcpServerOverrides || {}) as Record<string, { enabled?: boolean }>;
  const merged: Record<string, MCPServerConfig> = {};
  const sources: Record<string, McpSource> = {};

  for (const [name, server] of Object.entries(settingsServers)) {
    merged[name] = server;
    sources[name] = 'settings';
  }

  for (const [name, server] of Object.entries(projectServers)) {
    const override = settingsOverrides[name];
    const mergedServer = override?.enabled !== undefined ? { ...server, enabled: override.enabled } : server;
    merged[name] = mergedServer;
    sources[name] = 'project';
  }

  for (const [name, server] of Object.entries(merged)) {
    if (server.enabled === false) {
      delete merged[name];
      delete sources[name];
      continue;
    }
    if (!isValidServer(name, server)) {
      delete merged[name];
      delete sources[name];
      continue;
    }
    merged[name] = resolveEnvPlaceholders(server, options.resolveSetting);
  }

  return {
    settingsPath,
    projectPath,
    servers: merged,
    sources,
  };
}

export function toSdkMcpConfig(
  servers: Record<string, MCPServerConfig>,
): Record<string, SdkMcpServerConfig> {
  const result: Record<string, SdkMcpServerConfig> = {};
  for (const [name, config] of Object.entries(servers)) {
    const transport = config.type || 'stdio';

    switch (transport) {
      case 'sse': {
        if (!config.url) {
          console.warn('[mcp-load] server skipped', { name, transport, reason: 'missing url' });
          continue;
        }
        const sseConfig: McpSseConfig = {
          type: 'sse',
          url: config.url,
        };
        if (config.headers && Object.keys(config.headers).length > 0) {
          sseConfig.headers = config.headers;
        }
        if (config.retryPolicy) {
          sseConfig.retryPolicy = config.retryPolicy;
        }
        result[name] = sseConfig;
        break;
      }

      case 'http': {
        if (!config.url) {
          console.warn('[mcp-load] server skipped', { name, transport, reason: 'missing url' });
          continue;
        }
        const httpConfig: McpHttpConfig = {
          type: 'http',
          url: config.url,
        };
        if (config.headers && Object.keys(config.headers).length > 0) {
          httpConfig.headers = config.headers;
        }
        if (config.retryPolicy) {
          httpConfig.retryPolicy = config.retryPolicy;
        }
        result[name] = httpConfig;
        break;
      }

      case 'stdio': {
        if (!config.command) {
          console.warn('[mcp-load] server skipped', { name, transport, reason: 'missing command' });
          continue;
        }
        const stdioConfig: McpStdioConfig = {
          command: config.command,
          args: config.args,
          env: config.env,
        };
        if (config.retryPolicy) {
          stdioConfig.retryPolicy = config.retryPolicy;
        }
        result[name] = stdioConfig;
        break;
      }

      default:
        console.warn('[mcp-load] server skipped', { name, transport, reason: 'unknown transport' });
    }
  }

  return result;
}

export function buildMcpSystemPromptBlock(config: LoadedMcpConfig): string | undefined {
  const entries = Object.entries(config.servers);
  if (entries.length === 0) return undefined;

  const serverLines = entries
    .map(([name, server]) => `- ${name} (${config.sources[name] || 'unknown'}, ${getServerTransport(server)})`)
    .join('\n');

  return [
    '<mcp_servers>',
    'Zerone has loaded these MCP servers for this run.',
    `User settings path: ${config.settingsPath}`,
    `Project supplement path: ${config.projectPath}`,
    'Only call MCP tools that are present in the available tool schema for this turn. Do not invent MCP tool names from this server list.',
    'MCP tool names, when connected, use the SDK-provided namespace format mcp__SERVER__TOOL.',
    serverLines,
    '</mcp_servers>',
  ].join('\n');
}
