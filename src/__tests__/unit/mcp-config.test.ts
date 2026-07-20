import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';

import {
  buildMcpSystemPromptBlock,
  getZeroneProjectMcpPath,
  getZeroneSettingsPath,
  loadMcpConfig,
  toSdkMcpConfig,
} from '../../lib/mcp-config';
import type { MCPServerConfig } from '../../types';

function makeTempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'zerone-mcp-test-'));
}

function writeJson(filePath: string, value: unknown): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify(value, null, 2), 'utf-8');
}

describe('mcp config loading', () => {
  it('uses homedir + .zerone/settings.json as the fixed settings path', () => {
    assert.equal(
      getZeroneSettingsPath('/tmp/example-home'),
      path.join('/tmp/example-home', '.zerone', 'settings.json'),
    );
  });

  it('uses project .zerone/mcp.json as the project MCP path', () => {
    assert.equal(
      getZeroneProjectMcpPath('/tmp/example-project'),
      path.join('/tmp/example-project', '.zerone', 'mcp.json'),
    );
  });

  it('loads settings servers as supplement and lets project override same-name servers', () => {
    const homeDir = makeTempDir();
    const projectDir = makeTempDir();
    writeJson(getZeroneProjectMcpPath(projectDir), {
      mcpServers: {
        shared: { command: 'project-shared' },
        projectOnly: { command: 'project-only' },
      },
    });
    writeJson(getZeroneSettingsPath(homeDir), {
      mcpServers: {
        shared: { command: 'settings-shared' },
        settingsOnly: { command: 'settings-only' },
      },
    });

    const loaded = loadMcpConfig({ homeDir, projectDir });

    assert.deepEqual(Object.keys(loaded.servers).sort(), ['projectOnly', 'settingsOnly', 'shared']);
    assert.equal(loaded.servers.shared.command, 'project-shared');
    assert.equal(loaded.sources.shared, 'project');
    assert.equal(loaded.sources.projectOnly, 'project');
    assert.equal(loaded.sources.settingsOnly, 'settings');
  });

  it('applies project overrides, filters disabled servers, and skips invalid configs', () => {
    const homeDir = makeTempDir();
    const projectDir = makeTempDir();
    writeJson(getZeroneProjectMcpPath(projectDir), {
      mcpServers: {
        disabledProject: { command: 'node' },
        invalidProject: { type: 'http' },
        enabledProject: { type: 'http', url: 'https://example.com/mcp' },
      },
    });
    writeJson(getZeroneSettingsPath(homeDir), {
      mcpServers: {
        disabledSettings: { command: 'node', enabled: false },
        invalidSettings: { type: 'stdio' },
      },
      mcpServerOverrides: {
        disabledProject: { enabled: false },
      },
    });

    const loaded = loadMcpConfig({ homeDir, projectDir });

    assert.deepEqual(Object.keys(loaded.servers), ['enabledProject']);
    assert.equal(loaded.servers.enabledProject.url, 'https://example.com/mcp');
  });

  it('resolves env placeholders without changing unrelated env values', () => {
    const homeDir = makeTempDir();
    const projectDir = makeTempDir();
    writeJson(getZeroneSettingsPath(homeDir), {
      mcpServers: {
        withEnv: {
          command: 'node',
          env: {
            API_KEY: '${api_key}',
            STATIC_VALUE: 'literal',
          },
        },
      },
    });

    const loaded = loadMcpConfig({
      homeDir,
      projectDir,
      resolveSetting: (key) => key === 'api_key' ? 'resolved-secret' : '',
    });

    assert.deepEqual(loaded.servers.withEnv.env, {
      API_KEY: 'resolved-secret',
      STATIC_VALUE: 'literal',
    });
  });
});

describe('toSdkMcpConfig', () => {
  it('converts stdio, SSE, and HTTP servers while omitting empty headers', () => {
    const input: Record<string, MCPServerConfig> = {
      stdioServer: {
        command: 'node',
        args: ['./server.js'],
        env: { API_KEY: 'secret' },
      },
      sseServer: {
        type: 'sse',
        url: 'http://localhost:8080/sse',
        headers: {},
      },
      httpServer: {
        type: 'http',
        url: 'https://api.example.com/mcp',
        headers: { Authorization: 'Bearer token' },
      },
    };

    const result = toSdkMcpConfig(input);

    assert.deepEqual(result.stdioServer, {
      command: 'node',
      args: ['./server.js'],
      env: { API_KEY: 'secret' },
    });
    assert.deepEqual(result.sseServer, {
      type: 'sse',
      url: 'http://localhost:8080/sse',
    });
    assert.deepEqual(result.httpServer, {
      type: 'http',
      url: 'https://api.example.com/mcp',
      headers: { Authorization: 'Bearer token' },
    });
  });

  it('skips invalid SDK configs', () => {
    const result = toSdkMcpConfig({
      brokenStdio: { type: 'stdio' },
      brokenSse: { type: 'sse' },
      brokenHttp: { type: 'http' },
    });

    assert.deepEqual(result, {});
  });
});

describe('buildMcpSystemPromptBlock', () => {
  it('describes loaded MCP servers and tool namespace', () => {
    const block = buildMcpSystemPromptBlock({
      settingsPath: '/Users/example/.zerone/settings.json',
      projectPath: '/repo/.zerone/mcp.json',
      servers: {
        filesystem: { command: 'node' },
      },
      sources: {
        filesystem: 'settings',
      },
    });

    assert.ok(block);
    assert.match(block, /\/Users\/example\/\.zerone\/settings\.json/);
    assert.match(block, /\/repo\/\.zerone\/mcp\.json/);
    assert.match(block, /filesystem/);
    assert.match(block, /Do not invent MCP tool names/);
    assert.match(block, /mcp__SERVER__TOOL/);
  });

  it('returns undefined when there are no enabled servers', () => {
    const block = buildMcpSystemPromptBlock({
      settingsPath: '/Users/example/.zerone/settings.json',
      projectPath: '/repo/.zerone/mcp.json',
      servers: {},
      sources: {},
    });

    assert.equal(block, undefined);
  });
});
