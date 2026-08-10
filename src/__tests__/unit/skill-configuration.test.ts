import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  buildSkillConfigurationPromptBlock,
  ensureSkillExample,
  getSkillExamplePath,
} from '../../lib/skill-configuration';

describe('skill configuration guidance', () => {
  it('installs a managed SKILL.md example', () => {
    const homeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zerone-skill-example-'));

    const examplePath = ensureSkillExample(homeDir);

    assert.equal(examplePath, getSkillExamplePath(homeDir));
    assert.match(fs.readFileSync(examplePath, 'utf-8'), /name: example-skill/);
    assert.match(fs.readFileSync(examplePath, 'utf-8'), /description:/);
  });

  it('describes user and project installation locations', () => {
    const block = buildSkillConfigurationPromptBlock('/repo', '/Users/example');

    assert.match(block, /<skill_configuration>/);
    assert.match(block, /\/Users\/example\/\.agents\/skills/);
    assert.match(block, /\/repo\/\.agents\/skills/);
    assert.match(block, /\/Users\/example\/\.agents\/SKILL\.md\.example/);
    assert.match(block, /SKILL_DIRECTORY\/SKILL_NAME\/SKILL\.md/);
  });
});
