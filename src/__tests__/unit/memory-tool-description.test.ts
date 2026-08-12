import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { createMemoryTool } from '../../lib/memory/memory-tool';

describe('Memory tool writing guidance', () => {
  it('instructs the model to create concise, atomic records', () => {
    const tool = createMemoryTool({} as never);

    assert.match(tool.description, /one independently searchable idea/);
    assert.match(tool.description, /Split unrelated conclusions/);
    assert.match(tool.description, /Omit details that are cheap to rediscover from source code/);
  });
});
