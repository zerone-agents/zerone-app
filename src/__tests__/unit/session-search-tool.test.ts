import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { createSessionSearchTool } from '../../lib/memory/session-search-tool';

describe('SessionSearch tool loading', () => {
  it('is deferred by default with an English catalog description', () => {
    const tool = createSessionSearchTool({} as never);

    assert.equal(tool.deferred, true);
    assert.equal(tool.shortDescription, 'Search and browse previous conversation history');
  });

  it('can remain eager for the memory summary agent', () => {
    const tool = createSessionSearchTool({} as never, { deferred: false });

    assert.equal(tool.deferred, false);
  });
});
