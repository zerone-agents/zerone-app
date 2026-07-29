import { NextRequest, NextResponse } from 'next/server';
import fs from 'fs';
import path from 'path';
import os from 'os';
import { getZeroneProjectMcpPath } from '@/lib/mcp-config';
import { isMcpServerMap } from '@/lib/mcp-server-map';
import type {
  MCPServerConfig,
  MCPConfigResponse,
  ErrorResponse,
  SuccessResponse,
} from '@/types';

function getSettingsPath(): string {
  return path.join(os.homedir(), '.zerone', 'settings.json');
}

function readJsonFile(filePath: string): Record<string, unknown> {
  if (!fs.existsSync(filePath)) return {};
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf-8'));
  } catch {
    return {};
  }
}

function readSettings(): Record<string, unknown> {
  return readJsonFile(getSettingsPath());
}

function writeSettings(settings: Record<string, unknown>): void {
  const settingsPath = getSettingsPath();
  const dir = path.dirname(settingsPath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  fs.writeFileSync(settingsPath, JSON.stringify(settings, null, 2), 'utf-8');
}

export async function GET(): Promise<NextResponse<MCPConfigResponse | ErrorResponse>> {
  try {
    const settings = readSettings();
    const settingsServers = (settings.mcpServers || {}) as Record<string, MCPServerConfig>;

    const projectMcp = readJsonFile(getZeroneProjectMcpPath(process.cwd()));
    const projectServers = (projectMcp.mcpServers || {}) as Record<string, MCPServerConfig>;

    const mcpServers: Record<string, MCPServerConfig & { _source?: string }> = {};
    for (const [name, server] of Object.entries(settingsServers)) {
      mcpServers[name] = { ...server, _source: 'settings.json' };
    }
    for (const [name, server] of Object.entries(projectServers)) {
      mcpServers[name] = { ...server, _source: 'project' };
    }

    const settingsOverrides = (settings.mcpServerOverrides || {}) as Record<string, { enabled?: boolean }>;
    for (const [name, server] of Object.entries(mcpServers)) {
      if (server._source === 'project' && settingsOverrides[name]?.enabled !== undefined) {
        mcpServers[name] = { ...server, enabled: settingsOverrides[name].enabled };
      }
    }

    return NextResponse.json({ mcpServers });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : 'Failed to read MCP config' },
      { status: 500 }
    );
  }
}

export async function PUT(
  request: NextRequest
): Promise<NextResponse<SuccessResponse | ErrorResponse>> {
  try {
    const body = await request.json();
    const incoming = body.mcpServers as unknown;
    if (!isMcpServerMap(incoming)) {
      return NextResponse.json(
        { error: 'MCP configuration must map server names to server configurations' },
        { status: 400 },
      );
    }
    const incomingServers = incoming as Record<string, MCPServerConfig & { _source?: string }>;

    const forSettings: Record<string, MCPServerConfig> = {};
    let forProjectOverrides: Record<string, { enabled?: boolean }> | undefined;

    for (const [name, server] of Object.entries(incomingServers)) {
      const { _source, ...cleanServer } = server;
      if (_source === 'project') {
        if (cleanServer.enabled !== undefined) {
          if (!forProjectOverrides) forProjectOverrides = {};
          forProjectOverrides[name] = { enabled: cleanServer.enabled };
        }
      } else {
        forSettings[name] = cleanServer;
      }
    }

    const settings = readSettings();
    settings.mcpServers = forSettings;
    if (forProjectOverrides) {
      settings.mcpServerOverrides = forProjectOverrides;
    }
    writeSettings(settings);

    return NextResponse.json({ success: true });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : 'Failed to update MCP config' },
      { status: 500 }
    );
  }
}

export async function POST(
  request: NextRequest
): Promise<NextResponse<SuccessResponse | ErrorResponse>> {
  try {
    const body = await request.json();
    const { name, server } = body as { name: string; server: MCPServerConfig };

    const isRemote = server?.type === 'sse' || server?.type === 'http';
    if (!name || !server || (!isRemote && !server.command) || (isRemote && !server.url)) {
      return NextResponse.json(
        { error: isRemote ? 'Name and server URL are required' : 'Name and server command are required' },
        { status: 400 }
      );
    }

    const settings = readSettings();
    if (!settings.mcpServers) {
      settings.mcpServers = {};
    }

    const settingsServers = settings.mcpServers as Record<string, MCPServerConfig>;
    if (settingsServers[name]) {
      return NextResponse.json(
        { error: `MCP server "${name}" already exists` },
        { status: 409 }
      );
    }

    settingsServers[name] = server;
    writeSettings(settings);

    return NextResponse.json({ success: true });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : 'Failed to add MCP server' },
      { status: 500 }
    );
  }
}
