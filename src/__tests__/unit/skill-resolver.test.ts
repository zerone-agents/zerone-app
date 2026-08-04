import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { addAgentSkill } from '../../lib/db';
import { resolveAvailableSkills } from '../../lib/agent-client/resolve-config';
import { DISABLED_SKILL_SENTINEL, resolveSkills } from '../../lib/skill-resolver';

test('recursively resolves a user skill through the SDK filesystem loader', async () => {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'user-skill-'));
  try {
    const skillDir = path.join(workspace, 'team', 'agentuse-share');
    fs.mkdirSync(skillDir, { recursive: true });
    fs.writeFileSync(path.join(skillDir, 'SKILL.md'), '---\nname: agentuse-share\ndescription: Share an agent\n---\nContent');

    const skill = (await resolveSkills({ extraUserSkillDirs: [workspace] }))
      .find((candidate) => candidate.name === 'agentuse-share');
    assert.equal(skill?.source, 'zerone');
  } finally {
    fs.rmSync(workspace, { recursive: true, force: true });
  }
});

test('constructs availableSkills only from enabled database records', () => {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'project-skill-allowlist-'));
  try {
    const skillDir = path.join(workspace, '.zerone', 'skills', 'agentuse-share');
    fs.mkdirSync(skillDir, { recursive: true });
    fs.writeFileSync(path.join(skillDir, 'SKILL.md'), '---\nname: agentuse-share\n---\nContent');
    addAgentSkill('allowlist-test-agent', 'unrelated-skill', false);

    assert.deepEqual(resolveAvailableSkills('allowlist-test-agent', workspace), [DISABLED_SKILL_SENTINEL]);
  } finally {
    fs.rmSync(workspace, { recursive: true, force: true });
  }
});
