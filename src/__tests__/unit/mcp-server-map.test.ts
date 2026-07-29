import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { parseMcpServerMap } from '@/lib/mcp-server-map';

describe('parseMcpServerMap', () => {
  it('rejects a single server config instead of spreading its string properties', () => {
    assert.throws(
      () => parseMcpServerMap('{"type":"http","url":"https://example.com/mcp"}'),
      /map server names to server configurations/,
    );
  });

  it('keeps string values intact in a named server configuration', () => {
    assert.deepEqual(
      parseMcpServerMap('{"pharma":{"type":"http","url":"https://example.com/mcp"}}'),
      { pharma: { type: 'http', url: 'https://example.com/mcp' } },
    );
  });
});
