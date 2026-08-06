import assert from 'node:assert/strict';
import { test } from 'node:test';

import { resolveNewChatAgentConfig } from '../../lib/new-chat-agent-config';
import {
  resolveNewChatAgentPreference,
  resolveNewChatAgentUrlSelection,
} from '../../lib/agent-selection';
import type { LastConversationConfig, ProviderModelGroup, RemoteAgent } from '../../types';

const providerGroups: ProviderModelGroup[] = [{
  provider_id: 'provider-a',
  provider_name: 'Provider A',
  models: [{
    value: 'model-a',
    selectionId: 'model-a-1m',
    label: 'Model A (1M)',
    efforts: ['low', 'high'],
  }],
}];

const globalDefault = {
  providerId: 'provider-global',
  modelSelectionId: 'model-global',
  model: 'model-global',
};

function recent(overrides: Partial<LastConversationConfig> = {}): LastConversationConfig {
  return {
    agentId: 'agent-a',
    providerId: 'provider-a',
    modelSelectionId: 'model-a-1m',
    model: 'model-a',
    effort: 'high',
    permissionProfile: 'relaxed',
    updatedAt: '2026-08-04 12:00:00',
    ...overrides,
  };
}

test('restores a fully valid Agent model and permission configuration', () => {
  assert.deepEqual(resolveNewChatAgentConfig({
    lastUsed: recent(),
    providerGroups,
    globalDefault,
  }), {
    providerId: 'provider-a',
    modelSelectionId: 'model-a-1m',
    model: 'model-a',
    effort: 'high',
    permissionProfile: 'relaxed',
    usedLastModelConfig: true,
  });
});

test('reduces Full Access to Relaxed when restoring a new conversation', () => {
  const selection = resolveNewChatAgentConfig({
    lastUsed: recent({ permissionProfile: 'full_access' }),
    providerGroups,
    globalDefault,
  });

  assert.equal(selection.permissionProfile, 'relaxed');
  assert.equal(selection.usedLastModelConfig, true);
});

test('falls the whole model snapshot back when the catalogue selection is stale', () => {
  const selection = resolveNewChatAgentConfig({
    lastUsed: recent({ modelSelectionId: 'removed-selection', permissionProfile: 'relaxed' }),
    providerGroups,
    globalDefault,
  });

  assert.deepEqual(selection, {
    ...globalDefault,
    effort: undefined,
    permissionProfile: 'relaxed',
    usedLastModelConfig: false,
  });
});

test('keeps the model snapshot and ignores an unsupported reasoning effort', () => {
  const selection = resolveNewChatAgentConfig({
    lastUsed: recent({ effort: 'max' }),
    providerGroups,
    globalDefault,
  });

  assert.equal(selection.providerId, 'provider-a');
  assert.equal(selection.modelSelectionId, 'model-a-1m');
  assert.equal(selection.model, 'model-a');
  assert.equal(selection.effort, undefined);
  assert.equal(selection.permissionProfile, 'relaxed');
  assert.equal(selection.usedLastModelConfig, true);
});

test('uses global model and Default permission when the Agent has no record', () => {
  assert.deepEqual(resolveNewChatAgentConfig({
    providerGroups,
    globalDefault,
  }), {
    ...globalDefault,
    effort: undefined,
    permissionProfile: 'default',
    usedLastModelConfig: false,
  });
});

function agent(id: string, overrides: Partial<RemoteAgent> = {}): RemoteAgent {
  return {
    id,
    name: id,
    contentHash: '',
    config: {
      systemPrompt: '', allowedTools: [], permissionMode: 'auto', maxTurns: 1,
      defaultSkills: [], title: { zh: id }, description: { zh: '' },
      iconName: '', iconBgColor: '', iconColor: '',
    },
    subagents: [], tools: [], skills: [], enabled: true, isDefault: false,
    ...overrides,
  };
}

test('restores the last active Agent when no Agent was explicitly selected', () => {
  assert.equal(resolveNewChatAgentPreference(
    [agent('agent-a'), agent('agent-b')],
    { 'agent-a': true, 'agent-b': true },
    null,
    'agent-b',
  ), 'agent-b');
});

test('keeps an explicit Agent ahead of the last-used Agent', () => {
  assert.equal(resolveNewChatAgentPreference(
    [agent('agent-a'), agent('agent-b')],
    { 'agent-a': true, 'agent-b': true },
    'agent-a',
    'agent-b',
  ), 'agent-a');
});

test('ignores a last-used Agent that is inactive or disabled', () => {
  assert.equal(resolveNewChatAgentPreference(
    [agent('agent-a'), agent('agent-b', { enabled: false })],
    { 'agent-a': true, 'agent-b': true },
    null,
    'agent-b',
  ), null);
  assert.equal(resolveNewChatAgentPreference(
    [agent('agent-a'), agent('agent-b')],
    { 'agent-a': true, 'agent-b': false },
    null,
    'agent-b',
  ), null);
});

test('keeps the last-used Agent when the New Chat URL has no explicit Agent', () => {
  assert.equal(
    resolveNewChatAgentUrlSelection(null, 'claude-code'),
    'claude-code',
  );
});

test('keeps an explicit URL Agent ahead of the last-used Agent', () => {
  assert.equal(
    resolveNewChatAgentUrlSelection('codex', 'claude-code'),
    'codex',
  );
});
