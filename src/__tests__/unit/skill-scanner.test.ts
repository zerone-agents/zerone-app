import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import path from 'path';
import os from 'os';
import { getGlobalSkillsDir, scanSkillsDir } from '../../lib/skill-scanner';

it('uses the SDK global skills directory', () => {
  assert.equal(getGlobalSkillsDir(), path.join(os.homedir(), '.agents', 'skills'));
});

describe('scanSkillsDir', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'skill-test-'));

  const cleanup = () => {
    for (const entry of fs.readdirSync(tmpDir)) {
      fs.rmSync(path.join(tmpDir, entry), { recursive: true, force: true });
    }
  };

  it('includes skill with SKILL.md containing name', () => {
    cleanup();
    const skillDir = path.join(tmpDir, 'my-skill');
    fs.mkdirSync(skillDir);
    fs.writeFileSync(path.join(skillDir, 'SKILL.md'), '---\nname: my-skill\n---\nContent');
    const result = scanSkillsDir(tmpDir, 'global');
    assert.equal(result.length, 1);
    assert.equal(result[0].name, 'my-skill');
  });

  it('skips directory without SKILL.md', () => {
    cleanup();
    const skillDir = path.join(tmpDir, 'no-skill-md');
    fs.mkdirSync(skillDir);
    fs.writeFileSync(path.join(skillDir, 'README.md'), 'hello');
    const result = scanSkillsDir(tmpDir, 'global');
    assert.equal(result.length, 0);
  });

  it('skips directory with SKILL.md but no name field', () => {
    cleanup();
    const skillDir = path.join(tmpDir, 'no-name');
    fs.mkdirSync(skillDir);
    fs.writeFileSync(path.join(skillDir, 'SKILL.md'), '---\ndescription: "some desc"\n---\nContent');
    const result = scanSkillsDir(tmpDir, 'global');
    assert.equal(result.length, 0);
  });

  it('skips directory with SKILL.md with empty name', () => {
    cleanup();
    const skillDir = path.join(tmpDir, 'empty-name');
    fs.mkdirSync(skillDir);
    fs.writeFileSync(path.join(skillDir, 'SKILL.md'), '---\nname: ""\n---\nContent');
    const result = scanSkillsDir(tmpDir, 'global');
    assert.equal(result.length, 0);
  });

  it('skips non-directory entries', () => {
    cleanup();
    fs.writeFileSync(path.join(tmpDir, 'some-file.txt'), 'hello');
    const result = scanSkillsDir(tmpDir, 'global');
    assert.equal(result.length, 0);
  });

  it('includes a symlink to a skill directory', () => {
    cleanup();
    const targetRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'skill-target-'));
    const targetDir = path.join(targetRoot, 'skill-target');
    const symlinkDir = path.join(tmpDir, 'linked-skill');
    try {
      fs.mkdirSync(targetDir);
      fs.writeFileSync(path.join(targetDir, 'SKILL.md'), '---\nname: linked-skill\n---\nContent');
      fs.symlinkSync(targetDir, symlinkDir, 'dir');

      const result = scanSkillsDir(tmpDir, 'global');
      assert.deepEqual(result.map((skill) => skill.name), ['linked-skill']);
    } finally {
      fs.rmSync(targetRoot, { recursive: true, force: true });
    }
  });

  it('skips dot-prefixed directories', () => {
    cleanup();
    const dotDir = path.join(tmpDir, '.hidden');
    fs.mkdirSync(dotDir);
    fs.writeFileSync(path.join(dotDir, 'SKILL.md'), '---\nname: hidden\n---\nContent');
    const result = scanSkillsDir(tmpDir, 'global');
    assert.equal(result.length, 0);
  });

  it('warns once for all skipped directories', () => {
    cleanup();
    const warnings: string[] = [];
    const origWarn = console.warn;
    console.warn = (...args: unknown[]) => warnings.push(args.join(' '));

    try {
      const noMd = path.join(tmpDir, 'no-md');
      fs.mkdirSync(noMd);
      const noName = path.join(tmpDir, 'no-name2');
      fs.mkdirSync(noName);
      fs.writeFileSync(path.join(noName, 'SKILL.md'), '---\n---\nContent');
      const okSkill = path.join(tmpDir, 'ok-skill');
      fs.mkdirSync(okSkill);
      fs.writeFileSync(path.join(okSkill, 'SKILL.md'), '---\nname: ok-skill\n---\nContent');

      scanSkillsDir(tmpDir, 'global');

      assert.equal(warnings.length, 1);
      assert.ok(warnings[0].includes('no-md'));
      assert.ok(warnings[0].includes('no-name2'));
      assert.ok(!warnings[0].includes('ok-skill'));
    } finally {
      console.warn = origWarn;
    }
  });
});
