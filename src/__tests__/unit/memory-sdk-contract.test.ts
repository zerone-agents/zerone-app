import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { MemorySearchTool, MemoryTool, createMemoryService } from '@zerone-agent/agent-sdk';

describe('Agent SDK memory contract', () => {
  it('ships the service factory and built-in tools used by the App', () => {
    assert.equal(typeof createMemoryService, 'function');
    assert.equal(MemoryTool.name, 'Memory');
    assert.equal(MemorySearchTool.name, 'MemorySearch');
  });
});
