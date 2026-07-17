import assert from 'node:assert/strict';
import test from 'node:test';
import { DISABLED_SKILL_SENTINEL, toAllowedSkills } from '../../lib/skill-resolver';

test('uses a non-empty deny-all sentinel when an agent enables no skills', () => {
  assert.deepEqual(toAllowedSkills([]), [DISABLED_SKILL_SENTINEL]);
});

test('preserves the enabled skill names as the SDK allowlist', () => {
  assert.deepEqual(toAllowedSkills(['research', 'spreadsheet']), ['research', 'spreadsheet']);
});
