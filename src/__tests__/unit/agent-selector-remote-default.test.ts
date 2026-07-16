import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const source = readFileSync(new URL('../../components/chat/AgentSelectorDropdown.tsx', import.meta.url), 'utf8');

test('uses the remote catalog for the selector default instead of a local fallback', () => {
  assert.match(source, /getRemoteDefaultAgent/);
  assert.match(source, /resolveRemoteAgentId/);
  assert.doesNotMatch(source, /chat\.yiAssistant/);
  assert.doesNotMatch(source, /a\.id === 'general'/);
  assert.doesNotMatch(source, /getCachedAgents/);
});
