import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { addAgentSkill } from '../../lib/db';
import { resolveAvailableSkills } from '../../lib/agent-client/resolve-config';
import { DISABLED_SKILL_SENTINEL, resolveSkills } from '../../lib/skill-resolver';

test('resolves a project skill from a directory symlink', () => {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'project-skill-'));
  const targetRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'project-skill-target-'));
  try {
    const target = path.join(targetRoot, 'agentuse-share');
    const skillsDir = path.join(workspace, '.zerone', 'skills');
    fs.mkdirSync(target);
    fs.mkdirSync(skillsDir, { recursive: true });
    fs.writeFileSync(path.join(target, 'SKILL.md'), '---\nname: agentuse-share\n---\nContent');
    fs.symlinkSync(target, path.join(skillsDir, 'agentuse-share'), 'dir');

    const skill = resolveSkills({ cwd: workspace }).find((candidate) => candidate.name === 'agentuse-share');
    assert.equal(skill?.source, 'project');
  } finally {
    fs.rmSync(workspace, { recursive: true, force: true });
    fs.rmSync(targetRoot, { recursive: true, force: true });
  }
});

test('leaves project-skill visibility to the SDK when the agent has no database record for them', () => {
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
