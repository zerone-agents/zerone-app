import { NextRequest, NextResponse } from 'next/server';
import fs from 'fs';
import path from 'path';
import { getSetting, setSetting } from '@/lib/db';
import {
  getZeroneGlobalMcpPath,
  MCP_SERVER_ENABLED_SETTING_KEY,
  parseMcpServerEnabledState,
} from '@/lib/mcp-config';
import { hasValidDeferred, isMcpServerMap } from '@/lib/mcp-server-map';
import type {
  MCPServerConfig,
  MCPConfigResponse,
  ErrorResponse,
  SuccessResponse,
} from '@/types';

function readJsonFile(filePath: string): Record<string, unknown> {
  if (!fs.existsSync(filePath)) return {};
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf-8'));
  } catch {
    return {};
  }
}

function readGlobalConfig(): Record<string, unknown> {
  return readJsonFile(getZeroneGlobalMcpPath());
}

function writeGlobalConfig(config: Record<string, unknown>): void {
  const globalPath = getZeroneGlobalMcpPath();
  const dir = path.dirname(globalPath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  fs.writeFileSync(globalPath, JSON.stringify(config, null, 2), 'utf-8');
}

function withoutEnabled(server: MCPServerConfig): MCPServerConfig {
  const definition = { ...server };
  delete definition.enabled;
  return definition;
}

function persistEnabledState(servers: Record<string, MCPServerConfig>): void {
  const previous = parseMcpServerEnabledState(getSetting(MCP_SERVER_ENABLED_SETTING_KEY));
  const next: Record<string, boolean> = {};
  for (const [name, server] of Object.entries(servers)) {
    const enabled = server.enabled ?? previous[name];
    if (enabled !== undefined) next[name] = enabled;
  }
  setSetting(MCP_SERVER_ENABLED_SETTING_KEY, JSON.stringify(next));
}

export async function GET(): Promise<NextResponse<MCPConfigResponse | ErrorResponse>> {
  try {
    const config = readGlobalConfig();
    const definitions = (config.mcpServers || {}) as Record<string, MCPServerConfig>;
    const enabledState = parseMcpServerEnabledState(getSetting(MCP_SERVER_ENABLED_SETTING_KEY));
    const mcpServers = Object.fromEntries(
      Object.entries(definitions).map(([name, server]) => [
        name,
        enabledState[name] === undefined ? withoutEnabled(server) : { ...withoutEnabled(server), enabled: enabledState[name] },
      ]),
    );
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
    const incomingServers = incoming as Record<string, MCPServerConfig>;
    persistEnabledState(incomingServers);
    const config = readGlobalConfig();
    config.mcpServers = Object.fromEntries(
      Object.entries(incomingServers).map(([name, server]) => [name, withoutEnabled(server)]),
    );
    writeGlobalConfig(config);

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

    if (server && !hasValidDeferred(server)) {
      return NextResponse.json({ error: 'deferred must be a boolean' }, { status: 400 });
    }

    const transport = server?.type || server?.transport;
    const isRemote = transport === 'sse'
      || transport === 'http'
      || transport === 'streamable_http'
      || transport === 'streamable-http';
    if (!name || !server || (!isRemote && !server.command) || (isRemote && !server.url)) {
      return NextResponse.json(
        { error: isRemote ? 'Name and server URL are required' : 'Name and server command are required' },
        { status: 400 }
      );
    }

    const config = readGlobalConfig();
    if (!config.mcpServers) {
      config.mcpServers = {};
    }

    const globalServers = config.mcpServers as Record<string, MCPServerConfig>;
    if (globalServers[name]) {
      return NextResponse.json(
        { error: `MCP server "${name}" already exists` },
        { status: 409 }
      );
    }

    globalServers[name] = withoutEnabled(server);
    writeGlobalConfig(config);

    return NextResponse.json({ success: true });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : 'Failed to add MCP server' },
      { status: 500 }
    );
  }
}
