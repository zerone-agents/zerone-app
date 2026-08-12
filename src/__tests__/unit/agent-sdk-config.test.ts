import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import type { AgentDefinition } from '@zerone-agent/agent-sdk';
import {
  buildSubagentDefinitions,
  canDelegateToSubagents,
  wrapMemorySnapshot,
} from '../../lib/agent-client/resolve-config';

describe('SDK memory prompt block', () => {
  it('wraps the complete memory snapshot without changing its content', () => {
    const snapshot = '<global_memory>\nUse TypeScript\n</global_memory>\n<user_profile>\nPrefer concise replies\n</user_profile>';

    assert.equal(wrapMemorySnapshot(snapshot), `<memories>\n${snapshot}\n</memories>`);
    assert.equal(wrapMemorySnapshot(''), '');
  });
});

describe('SDK Subagent delegation availability', () => {
  it('does not attach Subagents when an explicit tool list omits delegation tools', () => {
    assert.equal(canDelegateToSubagents(['Read', 'Bash'], true), false);
  });

  it('does not attach Subagents when an explicit tool list is empty', () => {
    assert.equal(canDelegateToSubagents([], true), false);
  });

  it('attaches Subagents when Task is available', () => {
    assert.equal(canDelegateToSubagents(['Read', 'Task'], true), true);
  });

  it('attaches Subagents when MultiTask is available', () => {
    assert.equal(canDelegateToSubagents(['MultiTask'], true), true);
  });

  it('preserves SDK defaults when no explicit tool configuration exists', () => {
    assert.equal(canDelegateToSubagents(undefined, false), true);
  });
});

describe('SDK Subagent configuration', () => {
  const mainDefinition: AgentDefinition = {
    description: 'Main Agent',
    prompt: 'Main prompt',
    allowedTools: ['Read', 'Bash', 'Memory', 'Task'],
    availableSkills: ['main-skill'],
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
