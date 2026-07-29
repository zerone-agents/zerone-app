import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import type { AgentDefinition } from '@zerone-agent/open-agent-sdk';
import { buildSubagentDefinitions } from '../../lib/agent-client/resolve-config';

describe('SDK 0.10 Subagent configuration', () => {
  const mainDefinition: AgentDefinition = {
    description: 'Main Agent',
    prompt: 'Main prompt',
    allowedTools: ['Read', 'Bash', 'Memory', 'Task'],
    allowedSkills: ['main-skill'],
    maxTurns: 50,
  };

  it('registers the Main Agent as the unnamed-task fallback', () => {
    const definitions = buildSubagentDefinitions({}, mainDefinition, 'main-agent');

    assert.equal(definitions?.['main-agent']?.prompt, 'Main prompt');
    assert.deepEqual(definitions?.['main-agent']?.allowedTools, mainDefinition.allowedTools);
    assert.deepEqual(definitions?.['main-agent']?.disallowedTools, [
      'Task',
      'MultiTask',
      'Memory',
      'MemorySearch',
      'SessionSearch',
    ]);
  });

  it('inherits the Main Agent allowlist when a Subagent omits one', () => {
    const definitions = buildSubagentDefinitions({
      researcher: {
        description: 'Researcher',
        prompt: 'Research carefully',
      },
    }, mainDefinition, 'main-agent');

    assert.deepEqual(definitions?.researcher.allowedTools, mainDefinition.allowedTools);
  });

  it('treats an empty Subagent allowlist as missing instead of granting every tool', () => {
    const definitions = buildSubagentDefinitions({
      researcher: {
        description: 'Researcher',
        prompt: 'Research carefully',
        allowedTools: [],
      },
    }, mainDefinition, 'main-agent');

    assert.deepEqual(definitions?.researcher.allowedTools, mainDefinition.allowedTools);
  });

  it('preserves an explicit Subagent allowlist and merges denied tools', () => {
    const definitions = buildSubagentDefinitions({
      reviewer: {
        description: 'Reviewer',
        prompt: 'Review carefully',
        allowedTools: ['Read', 'Grep'],
        disallowedTools: ['Bash'],
      },
    }, mainDefinition, 'main-agent');

    assert.deepEqual(definitions?.reviewer.allowedTools, ['Read', 'Grep']);
    assert.deepEqual(definitions?.reviewer.disallowedTools, [
      'Bash',
      'Task',
      'MultiTask',
      'Memory',
      'MemorySearch',
      'SessionSearch',
    ]);
  });
});
