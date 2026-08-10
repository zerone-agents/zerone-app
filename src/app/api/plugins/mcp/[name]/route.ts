import { NextRequest, NextResponse } from 'next/server';
import fs from 'fs';
import path from 'path';
import { getSetting, setSetting } from '@/lib/db';
import {
  getZeroneGlobalMcpPath,
  MCP_SERVER_ENABLED_SETTING_KEY,
  parseMcpServerEnabledState,
} from '@/lib/mcp-config';
import type { MCPServerConfig, ErrorResponse, SuccessResponse } from '@/types';

function readJsonFile(filePath: string): Record<string, unknown> {
  if (!fs.existsSync(filePath)) return {};
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf-8'));
  } catch {
    return {};
  }
}

function writeJsonFile(filePath: string, data: Record<string, unknown>): void {
  const dir = path.dirname(filePath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  fs.writeFileSync(filePath, JSON.stringify(data, null, 2), 'utf-8');
}

export async function DELETE(
  _request: NextRequest,
  { params }: { params: Promise<{ name: string }> }
): Promise<NextResponse<SuccessResponse | ErrorResponse>> {
  try {
    const { name } = await params;
    const serverName = decodeURIComponent(name);

    const globalPath = getZeroneGlobalMcpPath();
    const config = readJsonFile(globalPath);
    const globalServers = (config.mcpServers || {}) as Record<string, MCPServerConfig>;
    if (!globalServers[serverName]) {
      return NextResponse.json(
        { error: `MCP server "${serverName}" not found` },
        { status: 404 }
      );
    }

    delete globalServers[serverName];
    config.mcpServers = globalServers;
    writeJsonFile(globalPath, config);

    const enabledState = parseMcpServerEnabledState(getSetting(MCP_SERVER_ENABLED_SETTING_KEY));
    delete enabledState[serverName];
    setSetting(MCP_SERVER_ENABLED_SETTING_KEY, JSON.stringify(enabledState));

    return NextResponse.json({ success: true });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : 'Failed to delete MCP server' },
      { status: 500 }
    );
  }
}
