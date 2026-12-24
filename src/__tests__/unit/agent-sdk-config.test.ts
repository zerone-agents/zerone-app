import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import type { AgentDefinition } from '@zerone-agent/agent-sdk';
import { SkillRegistry } from '@zerone-agent/agent-sdk';
import {
  buildSubagentDefinitions,
  canDelegateToSubagents,
  wrapMemorySnapshot,
  bindSkills,
} from '../../lib/agent-client/resolve-config';

describe('SDK memory prompt block', () => {
  it('wraps the complete memory snapshot without changing its content', () => {
    const snapshot = '<global_memory>\nUse TypeScript\n</global_memory>\n<user_profile>\nPrefer concise replies\n</user_profile>';

    assert.equal(wrapMemorySnapshot(snapshot), `<memories>\n${snapshot}\n</memories>`);
    assert.equal(wrapMemorySnapshot(''), '');
  });
});

describe('SDK Subagent delegation availability', () => {
  it('supports the SDK allow-side wildcard rules', () => {
    assert.equal(canDelegateToSubagents(['*'], true), true);
    assert.equal(canDelegateToSubagents(['Multi*'], true), true);
    assert.equal(canDelegateToSubagents(['Ta*'], true), true);
    assert.equal(canDelegateToSubagents(['Read*'], true), false);
    assert.equal(canDelegateToSubagents(['*Task'], true), false);
  });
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
  it('materializes each child skill selection without copying other child skills', () => {
    const registry = new SkillRegistry();
    for (const name of ['read', 'write']) {
      registry.register({ name, description: name, getPrompt: async () => [{ type: 'text', text: name }] });
    }
    const definitions: Record<string, AgentDefinition> = {
      reader: { description: '', prompt: '', availableSkills: ['read'] },
      disabled: { description: '', prompt: '', availableSkills: ['__zerone_no_enabled_skills__'] },
    };
    for (const definition of Object.values(definitions)) bindSkills(definition, registry.getUserInvocable());
    assert.deepEqual(definitions.reader.capabilities?.skills?.map((skill) => skill.name), ['read']);
    assert.deepEqual(definitions.disabled.capabilities?.skills, []);
    assert.equal(registry.getAll().length, 2);
  });
  const mainDefinition: AgentDefinition = {
    description: 'Main Agent',
    prompt: 'Main prompt',
    capabilities: { allowedTools: ['Read', 'Bash', 'Memory', 'Task'] },
    availableSkills: ['main-skill'],
    maxTurns: 50,
  };

  it('registers the Main Agent as the unnamed-task fallback', () => {
    const definitions = buildSubagentDefinitions({}, mainDefinition, 'main-agent');

    assert.equal(definitions?.['main-agent']?.prompt, 'Main prompt');
    assert.deepEqual(definitions?.['main-agent']?.capabilities?.allowedTools, mainDefinition.capabilities?.allowedTools);
    assert.deepEqual(definitions?.['main-agent']?.capabilities?.disallowedTools, [
      'Task',
      'MultiTask',
      'AskUserQuestion',
      'TodoWrite',
      'Memory',
      'MemorySearch',
      'SessionSearch',
    ]);
  });

  it('preserves original prompts and append instructions while restricting named and fallback children', () => {
    const parent: AgentDefinition = {
      ...mainDefinition,
      prompt: { type: 'preset', preset: 'default', append: 'Keep the parent preset addition.' },
      appendPrompt: 'Keep the parent appended instructions.',
    };
    const reviewer: AgentDefinition = {
      description: 'Reviewer',
      prompt: { type: 'preset', preset: 'default', append: 'Keep the reviewer preset addition.' },
      appendPrompt: 'Keep the reviewer appended instructions.',
    };
    const originals = structuredClone({ parent, reviewer });

    const definitions = buildSubagentDefinitions({ reviewer }, parent, 'main-agent');

    for (const [key, original] of [['reviewer', reviewer], ['main-agent', parent]] as const) {
      assert.deepEqual(definitions?.[key].prompt, original.prompt);
      assert.ok(definitions?.[key].appendPrompt?.startsWith(`${original.appendPrompt}\n\n`));
      assert.match(definitions?.[key].appendPrompt ?? '', /TodoWrite is not available to you/);
    }
    assert.deepEqual({ parent, reviewer }, originals, 'Child policy must not mutate caller-owned definitions');
  });

  it('inherits the Main Agent allowlist when a Subagent omits one', () => {
    const definitions = buildSubagentDefinitions({
      researcher: {
        description: 'Researcher',
        prompt: 'Research carefully',
      },
    }, mainDefinition, 'main-agent');

    assert.deepEqual(definitions?.researcher.capabilities?.allowedTools, mainDefinition.capabilities?.allowedTools);
  });

  it('treats an empty Subagent allowlist as missing instead of granting every tool', () => {
    const definitions = buildSubagentDefinitions({
      researcher: {
        description: 'Researcher',
        prompt: 'Research carefully',
        capabilities: { allowedTools: [] },
      },
    }, mainDefinition, 'main-agent');

    assert.deepEqual(definitions?.researcher.capabilities?.allowedTools, mainDefinition.capabilities?.allowedTools);
  });

  it('preserves an explicit Subagent allowlist and merges denied tools', () => {
    const definitions = buildSubagentDefinitions({
      reviewer: {
        description: 'Reviewer',
        prompt: 'Review carefully',
        capabilities: { allowedTools: ['Read', 'Grep'], disallowedTools: ['Bash'] },
      },
    }, mainDefinition, 'main-agent');

    assert.deepEqual(definitions?.reviewer.capabilities?.allowedTools, ['Read', 'Grep']);
    assert.deepEqual(definitions?.reviewer.capabilities?.disallowedTools, [
      'Bash',
      'Task',
      'MultiTask',
      'AskUserQuestion',
      'TodoWrite',
      'Memory',
      'MemorySearch',
      'SessionSearch',
    ]);
  });
});
