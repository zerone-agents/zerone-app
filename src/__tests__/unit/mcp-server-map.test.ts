import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { InvalidDeferredError, isMcpServerMap, parseMcpServerMap } from '@/lib/mcp-server-map';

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

it('checks deferred consistently in the JSON editor and API', () => {
  for (const deferred of [true, false, undefined]) {
    const map = { example: { command: 'test', deferred } };
    assert.equal(isMcpServerMap(map), true);
    assert.equal(parseMcpServerMap(JSON.stringify(map)).example.deferred, deferred);
  }
  for (const deferred of ['false', 'true', null, 0, 1, {}]) {
    const map = { example: { command: 'test', deferred } };
    assert.equal(isMcpServerMap(map), false);
    assert.throws(() => parseMcpServerMap(JSON.stringify(map)), InvalidDeferredError);
  }
});
