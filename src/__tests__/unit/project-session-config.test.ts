import assert from 'node:assert/strict';
import { test } from 'node:test';

import { buildProjectSessionRequest } from '../../lib/project-session-config';

test('creates a project session from the shared last conversation configuration', () => {
  assert.deepEqual(buildProjectSessionRequest({
    workingDirectory: '/workspace/project-a',
    lastConfig: {
      agentId: 'claude-code',
      providerId: 'glm-cn',
      modelSelectionId: 'glm-5.2',
      model: 'glm-5.2',
      effort: 'high',
      permissionProfile: 'full_access',
      updatedAt: '2026-08-06 10:00:00',
    },
    fallback: {
      agentId: 'general',
      providerId: 'fallback-provider',
      modelSelectionId: 'fallback-model',
      model: 'fallback-model',
    },
  }), {
    working_directory: '/workspace/project-a',
    agent_id: 'claude-code',
    provider_id: 'glm-cn',
    model_selection_id: 'glm-5.2',
    model: 'glm-5.2',
    effort: 'high',
    permission_profile: 'relaxed',
  });
});
