import fs from 'fs';
import os from 'os';
import path from 'path';

export const MCP_CONFIG_EXAMPLE = {
  mcpServers: {
    local_example: {
      deferred: false,
      command: 'npx',
      args: ['-y', '@example/mcp-server'],
      env: {
        EXAMPLE_API_KEY: 'replace-me',
      },
    },
    sse_example: {
      deferred: true,
      type: 'sse',
      url: 'https://example.com/sse',
      headers: {
        Authorization: 'Bearer replace-me',
      },
    },
    http_example: {
      type: 'streamable_http',
      url: 'https://example.com/mcp',
      headers: {
        Authorization: 'Bearer replace-me',
      },
    },
  },
} as const;

export function getMcpConfigExamplePath(homeDir = os.homedir()): string {
  return path.join(homeDir, '.zerone', 'mcp.json.example');
}

export function ensureMcpConfigExample(homeDir = os.homedir()): string {
  const examplePath = getMcpConfigExamplePath(homeDir);
  const content = `${JSON.stringify(MCP_CONFIG_EXAMPLE, null, 2)}\n`;

  fs.mkdirSync(path.dirname(examplePath), { recursive: true });
  if (!fs.existsSync(examplePath) || fs.readFileSync(examplePath, 'utf-8') !== content) {
    fs.writeFileSync(examplePath, content, 'utf-8');
  }

  return examplePath;
}
