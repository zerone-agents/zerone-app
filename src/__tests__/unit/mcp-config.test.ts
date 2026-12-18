import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';

import {
  buildMcpConfigurationPromptBlock,
  getZeroneGlobalMcpPath,
  getZeroneProjectMcpPath,
  loadMcpConfig,
  toSdkMcpConfig,
} from '../../lib/mcp-config';
import { getMcpConfigExamplePath } from '../../lib/mcp-config-example';
import type { MCPServerConfig } from '../../types';

function makeTempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'zerone-mcp-test-'));
}

function writeJson(filePath: string, value: unknown): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify(value, null, 2), 'utf-8');
}

describe('mcp config loading', () => {
  it('uses homedir + .zerone/mcp.json as the global MCP path', () => {
    assert.equal(
      getZeroneGlobalMcpPath('/tmp/example-home'),
      path.join('/tmp/example-home', '.zerone', 'mcp.json'),
    );
  });

  it('uses project .zerone/mcp.json as the project MCP path', () => {
    assert.equal(
      getZeroneProjectMcpPath('/tmp/example-project'),
      path.join('/tmp/example-project', '.zerone', 'mcp.json'),
    );
  });

  it('installs the managed global MCP configuration example', () => {
    const homeDir = makeTempDir();
    const projectDir = makeTempDir();

    loadMcpConfig({ homeDir, projectDir });

    const examplePath = getMcpConfigExamplePath(homeDir);
    const example = JSON.parse(fs.readFileSync(examplePath, 'utf-8')) as {
      mcpServers: Record<string, MCPServerConfig>;
    };
    assert.equal(example.mcpServers.local_example.command, 'npx');
    assert.equal(example.mcpServers.sse_example.type, 'sse');
    assert.equal(example.mcpServers.http_example.type, 'streamable_http');
  });

  it('does not read MCP servers from legacy settings.json', () => {
    const homeDir = makeTempDir();
    const projectDir = makeTempDir();
    writeJson(path.join(homeDir, '.zerone', 'settings.json'), {
      mcpServers: {
        legacy: { command: 'legacy-server' },
      },
    });

    const loaded = loadMcpConfig({ homeDir, projectDir });

    assert.deepEqual(loaded.servers, {});
  });

  it('loads global servers as supplement and lets project override same-name servers', () => {
    const homeDir = makeTempDir();
    const projectDir = makeTempDir();
    writeJson(getZeroneProjectMcpPath(projectDir), {
      mcpServers: {
        shared: { command: 'project-shared' },
        projectOnly: { command: 'project-only' },
      },
    });
    writeJson(getZeroneGlobalMcpPath(homeDir), {
      mcpServers: {
        shared: { command: 'global-shared' },
        globalOnly: { command: 'global-only' },
      },
    });

    const loaded = loadMcpConfig({ homeDir, projectDir });

    assert.deepEqual(Object.keys(loaded.servers).sort(), ['globalOnly', 'projectOnly', 'shared']);
    assert.equal(loaded.servers.shared.command, 'project-shared');
    assert.equal(loaded.sources.shared, 'project');
    assert.equal(loaded.sources.projectOnly, 'project');
    assert.equal(loaded.sources.globalOnly, 'global');
  });

  it('always loads valid project servers and only filters globally disabled servers', () => {
    const homeDir = makeTempDir();
    const projectDir = makeTempDir();
    writeJson(getZeroneProjectMcpPath(projectDir), {
      mcpServers: {
        projectWithDisabledFlag: { command: 'node', enabled: false },
        invalidProject: { type: 'http' },
        enabledProject: { type: 'http', url: 'https://example.com/mcp' },
      },
    });
    writeJson(getZeroneGlobalMcpPath(homeDir), {
      mcpServers: {
        disabledGlobal: { command: 'node', enabled: true },
        invalidGlobal: { type: 'stdio' },
      },
    });

    const loaded = loadMcpConfig({
      homeDir,
      projectDir,
      resolveSetting: (key) => key === 'mcp_server_enabled'
        ? JSON.stringify({ disabledGlobal: false })
        : undefined,
    });

    assert.deepEqual(Object.keys(loaded.servers), ['projectWithDisabledFlag', 'enabledProject']);
    assert.equal(loaded.servers.projectWithDisabledFlag.command, 'node');
    assert.equal(loaded.servers.enabledProject.url, 'https://example.com/mcp');
  });

  it('applies SQLite enabled state only to global servers', () => {
    const homeDir = makeTempDir();
    const projectDir = makeTempDir();
    writeJson(getZeroneGlobalMcpPath(homeDir), {
      mcpServers: {
        globalDisabled: { command: 'global' },
        shared: { command: 'global-shared' },
      },
    });
    writeJson(getZeroneProjectMcpPath(projectDir), {
      mcpServers: {
        shared: { command: 'project-shared' },
      },
    });

    const loaded = loadMcpConfig({
      homeDir,
      projectDir,
      resolveSetting: (key) => key === 'mcp_server_enabled'
        ? JSON.stringify({ globalDisabled: false, shared: false })
        : undefined,
    });

    assert.deepEqual(Object.keys(loaded.servers), ['shared']);
    assert.equal(loaded.servers.shared.command, 'project-shared');
    assert.equal(loaded.sources.shared, 'project');
  });

  it('preserves env values without applying Zerone-specific placeholder expansion', () => {
    const homeDir = makeTempDir();
    const projectDir = makeTempDir();
    writeJson(getZeroneGlobalMcpPath(homeDir), {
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
      resolveSetting: (key) => key === 'api_key' ? 'resolved-secret' : undefined,
    });

    assert.deepEqual(loaded.servers.withEnv.env, {
      API_KEY: '${api_key}',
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
      streamableHttpServer: {
        type: 'streamable_http',
        url: 'https://api.example.com/streamable-mcp',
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
    assert.deepEqual(result.streamableHttpServer, {
      type: 'streamable_http',
      url: 'https://api.example.com/streamable-mcp',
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

describe('buildMcpConfigurationPromptBlock', () => {
  it('preserves the SDK stdio stderr policy', () => {
    assert.deepEqual(toSdkMcpConfig({ quiet: { command: 'node', stderr: 'ignore' } }).quiet,
      { command: 'node', args: undefined, env: undefined, stderr: 'ignore' });
    assert.deepEqual(toSdkMcpConfig({ loud: { command: 'node', stderr: 'inherit' } }).loud,
      { command: 'node', args: undefined, env: undefined, stderr: 'inherit' });
  });
  it('instructs the model how to modify global and project MCP files', () => {
    const block = buildMcpConfigurationPromptBlock({
      globalPath: '/Users/example/.zerone/mcp.json',
      projectPath: '/repo/.zerone/mcp.json',
      servers: {
        filesystem: { command: 'node' },
      },
      sources: {
        filesystem: 'global',
      },
    });

    assert.ok(block);
    assert.match(block, /\/Users\/example\/\.zerone\/mcp\.json/);
    assert.match(block, /\/repo\/\.zerone\/mcp\.json/);
    assert.match(block, /\/Users\/example\/\.zerone\/mcp\.json\.example/);
    assert.match(block, /workspace-specific servers/);
    assert.match(block, /stdio, SSE, and Streamable HTTP examples/);
    assert.match(block, /mcpServers map keyed by server name/);
    assert.match(block, /accepts type streamable_http, streamable-http, or http; prefer streamable_http/);
    assert.match(block, /Project server definitions override global definitions/);
  });

  it('is present even when no MCP servers are currently configured', () => {
    const block = buildMcpConfigurationPromptBlock({
      globalPath: '/Users/example/.zerone/mcp.json',
      projectPath: '/repo/.zerone/mcp.json',
      servers: {},
      sources: {},
    });

    assert.match(block, /<mcp_configuration>/);
    assert.match(block, /Project MCP file: \/repo\/\.zerone\/mcp\.json/);
  });
});

describe('MCP tool loading', () => {
  it('preserves explicit booleans for every transport and leaves the SDK default unset', () => {
    for (const type of ['stdio', 'sse', 'http', 'streamable_http', 'streamable-http'] as const) {
      const server = type === 'stdio' ? { command: 'example' } : { type, url: 'https://example.org/mcp' };
      const sdk = toSdkMcpConfig({
        eager: { ...server, deferred: false },
        lazy: { ...server, deferred: true },
        inherited: server,
      });
      assert.equal(sdk.eager.deferred, false);
      assert.equal(sdk.lazy.deferred, true);
      assert.equal(Object.hasOwn(sdk.inherited, 'deferred'), false);
    }
  });

  it('keeps project overrides, disabled servers and malformed file values independent', (t) => {
    const homeDir = makeTempDir();
    t.after(() => fs.rmSync(homeDir, { recursive: true, force: true }));
    const projectDir = path.join(homeDir, 'project');
    writeJson(getZeroneGlobalMcpPath(homeDir), { mcpServers: {
      shared: { command: 'global', deferred: true },
      disabled: { command: 'hidden', deferred: false },
      invalid: { command: 'invalid', deferred: 'false' },
    } });
    writeJson(getZeroneProjectMcpPath(projectDir), { mcpServers: {
      shared: { command: 'project', deferred: false },
    } });
    const { servers } = loadMcpConfig({ homeDir, projectDir, resolveSetting: () => '{"disabled":false}' });
    const sdk = toSdkMcpConfig(servers);
    assert.equal(sdk.shared.deferred, false);
    assert.equal(sdk.disabled, undefined);
    assert.equal(Object.hasOwn(sdk.invalid, 'deferred'), false);
  });
});
