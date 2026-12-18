import fs from 'fs';
import os from 'os';
import path from 'path';
import type {
  McpHttpConfig,
  McpServerConfig as SdkMcpServerConfig,
  McpSseConfig,
  McpStdioConfig,
} from '@zerone-agent/agent-sdk';
import type { MCPServerConfig } from '@/types';
import { ensureMcpConfigExample, getMcpConfigExamplePath } from './mcp-config-example';

type McpSource = 'global' | 'project';

interface RawConfigRead {
  path: string;
  exists: boolean;
  parsed: boolean;
  data: Record<string, unknown>;
}

export interface LoadedMcpConfig {
  globalPath: string;
  projectPath: string;
  servers: Record<string, MCPServerConfig>;
  sources: Record<string, McpSource>;
}

export interface LoadMcpConfigOptions {
  homeDir?: string;
  projectDir: string;
  resolveSetting?: (key: string) => string | undefined;
}

export const MCP_SERVER_ENABLED_SETTING_KEY = 'mcp_server_enabled';

export function getZeroneGlobalMcpPath(homeDir = os.homedir()): string {
  return path.join(homeDir, '.zerone', 'mcp.json');
}

export function getZeroneProjectMcpPath(projectDir: string): string {
  return path.join(projectDir, '.zerone', 'mcp.json');
}

function readJsonFile(filePath: string, label: 'global' | 'project'): RawConfigRead {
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
  return server.type || server.transport || (server.command ? 'stdio' : server.url ? 'streamable_http' : 'stdio');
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
  if (transport === 'sse' || transport === 'http' || transport === 'streamable_http' || transport === 'streamable-http') {
    if (!server.url) {
      console.warn('[mcp-config] invalid server skipped', { name, transport, reason: 'missing url' });
      return false;
    }
    return true;
  }
  console.warn('[mcp-config] invalid server skipped', { name, transport, reason: 'unknown transport' });
  return false;
}

export function loadMcpConfig(options: LoadMcpConfigOptions): LoadedMcpConfig {
  try {
    ensureMcpConfigExample(options.homeDir);
  } catch (error) {
    console.warn('[mcp-config] failed to install configuration example', {
      path: getMcpConfigExamplePath(options.homeDir),
      error: error instanceof Error ? error.message : String(error),
    });
  }

  const globalPath = getZeroneGlobalMcpPath(options.homeDir);
  const projectPath = getZeroneProjectMcpPath(options.projectDir);
  const global = readJsonFile(globalPath, 'global');
  const project = readJsonFile(projectPath, 'project');

  const projectServers = (project.data.mcpServers || {}) as Record<string, MCPServerConfig>;
  const globalServers = (global.data.mcpServers || {}) as Record<string, MCPServerConfig>;
  const enabledState = parseMcpServerEnabledState(
    options.resolveSetting?.(MCP_SERVER_ENABLED_SETTING_KEY),
  );
  const merged: Record<string, MCPServerConfig> = {};
  const sources: Record<string, McpSource> = {};

  for (const [name, server] of Object.entries(globalServers)) {
    merged[name] = server;
    sources[name] = 'global';
  }

  for (const [name, server] of Object.entries(projectServers)) {
    merged[name] = server;
    sources[name] = 'project';
  }

  for (const [name, server] of Object.entries(merged)) {
    if (sources[name] === 'global' && enabledState[name] === false) {
      delete merged[name];
      delete sources[name];
      continue;
    }
    if (!isValidServer(name, server)) {
      delete merged[name];
      delete sources[name];
      continue;
    }
  }

  return {
    globalPath,
    projectPath,
    servers: merged,
    sources,
  };
}

export function parseMcpServerEnabledState(raw: string | undefined): Record<string, boolean> {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    return Object.fromEntries(
      Object.entries(parsed).filter((entry): entry is [string, boolean] => typeof entry[1] === 'boolean'),
    );
  } catch {
    return {};
  }
}

export function toSdkMcpConfig(
  servers: Record<string, MCPServerConfig>,
): Record<string, SdkMcpServerConfig> {
  const result: Record<string, SdkMcpServerConfig> = {};
  for (const [name, config] of Object.entries(servers)) {
    const transport = getServerTransport(config);

    const loading = typeof config.deferred === 'boolean' ? { deferred: config.deferred } : {};
    switch (transport) {
      case 'sse': {
        if (!config.url) {
          console.warn('[mcp-load] server skipped', { name, transport, reason: 'missing url' });
          continue;
        }
        const sseConfig: McpSseConfig = {
          ...loading,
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

      case 'http':
      case 'streamable_http':
      case 'streamable-http': {
        if (!config.url) {
          console.warn('[mcp-load] server skipped', { name, transport, reason: 'missing url' });
          continue;
        }
        const httpConfig: McpHttpConfig = {
          ...loading,
          type: transport,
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
          ...loading,
          command: config.command,
          args: config.args,
          env: config.env,
          ...(config.stderr === 'inherit' || config.stderr === 'ignore' ? { stderr: config.stderr } : {}),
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

export function buildMcpConfigurationPromptBlock(config: LoadedMcpConfig): string {
  return [
    '<mcp_configuration>',
    'Use these instructions only when the user asks to add, edit, remove, or troubleshoot MCP configuration.',
    `Global MCP file: ${config.globalPath}`,
    `Project MCP file: ${config.projectPath}`,
    `MCP configuration example: ${config.globalPath}.example. Read it for stdio, SSE, and Streamable HTTP examples when useful.`,
    'Streamable HTTP accepts type streamable_http, streamable-http, or http; prefer streamable_http for new configuration.',
    'Prefer the project file for workspace-specific servers. Modify the global file only when the user wants the server available across workspaces.',
    'Both files are JSON objects with an mcpServers map keyed by server name.',
    'Project server definitions override global definitions with the same name. Project servers are always loaded.',
    '</mcp_configuration>',
  ].join('\n');
}
