import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { getSkillToolSummary } from '../../lib/tool-call-summary';

describe('getSkillToolSummary', () => {
  it('shows the selected skill name for Skill tool calls', () => {
    assert.equal(getSkillToolSummary('Skill', { skill: 'writing-plans' }), 'writing-plans');
  });

  it('falls back to the tool name when the skill argument is absent', () => {
    assert.equal(getSkillToolSummary('Skill', {}), 'Skill');
  });

  it('does not override summaries for other tools', () => {
    assert.equal(getSkillToolSummary('Read', { skill: 'writing-plans' }), null);
  });
});
