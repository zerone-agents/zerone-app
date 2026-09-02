import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { createMemoryTool, MEMORY_TOOL_MAX_WEIGHTED_CHARACTERS } from '../../lib/memory/memory-tool';

describe('Memory tool writing guidance', () => {
  it('instructs the model to create concise, atomic records', () => {
    const tool = createMemoryTool({} as never);

    assert.match(tool.description, /one independently searchable idea/);
    assert.match(tool.description, /Split unrelated conclusions/);
    assert.match(tool.description, /Omit details that are cheap to rediscover from source code/);
    assert.match(tool.description, new RegExp(`${MEMORY_TOOL_MAX_WEIGHTED_CHARACTERS} weighted characters`));
    assert.equal(MEMORY_TOOL_MAX_WEIGHTED_CHARACTERS, 500);
    assert.match(tool.description, /If a useful conclusion cannot fit concisely, omit the record/);
  });
});
