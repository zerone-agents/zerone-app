import assert from 'node:assert/strict';
import { test } from 'node:test';
import { getActivatedDefaultAgent, getRemoteDefaultAgent, resolveRemoteAgentId } from '../../lib/agent-selection';
import type { RemoteAgent } from '../../types';

const agents: RemoteAgent[] = [
  {
    id: 'general',
    name: 'general',
    contentHash: 'general-hash',
    config: {
      systemPrompt: '',
      allowedTools: [],
      permissionMode: 'auto',
      maxTurns: 50,
      defaultSkills: [],
      title: { zh: '办公助手' },
      description: { zh: '' },
      iconName: '',
      iconBgColor: '',
      iconColor: '',
    },
    subagents: [],
    tools: [],
    skills: [],
    enabled: true,
    isDefault: true,
  },
  {
    id: 'research',
    name: 'research',
    contentHash: 'research-hash',
    config: {
      systemPrompt: '',
      allowedTools: [],
      permissionMode: 'auto',
      maxTurns: 50,
      defaultSkills: [],
      title: { zh: '研究助手' },
      description: { zh: '' },
      iconName: '',
      iconBgColor: '',
      iconColor: '',
    },
    subagents: [],
    tools: [],
    skills: [],
    enabled: true,
    isDefault: false,
  },
];

test('resolves legacy and missing selections to the remote default agent', () => {
  assert.equal(getRemoteDefaultAgent(agents)?.id, 'general');
  assert.equal(resolveRemoteAgentId(agents, 'research'), 'research');
  assert.equal(resolveRemoteAgentId(agents, null), 'general');
  assert.equal(resolveRemoteAgentId(agents, ''), 'general');
  assert.equal(resolveRemoteAgentId(agents, 'missing-agent'), 'general');
});

test('prefers the activated remote default agent for new Cron tasks', () => {
  assert.equal(getActivatedDefaultAgent(agents, { general: true, research: true })?.id, 'general');
  assert.equal(getActivatedDefaultAgent(agents, { general: false, research: true }), null);
});
