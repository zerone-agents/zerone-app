import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import path from 'path';
import fs from 'fs';
import os from 'os';

/* eslint-disable @typescript-eslint/no-require-imports */
const { runMemoryMigration, getMigrationMarkerPath } = require('../../lib/memory/migration') as typeof import('../../lib/memory/migration');

describe('Memory migration', () => {
  let tmpRoot: string;
  let originalEnv: NodeJS.ProcessEnv;
  const cleanupDirs: string[] = [];

  before(() => {
    originalEnv = { ...process.env };
  });

  after(() => {
    process.env = originalEnv;
    for (const dir of cleanupDirs) {
      try {
        if (fs.existsSync(dir)) {
          fs.rmSync(dir, { recursive: true, force: true });
        }
      } catch { /* ignore */ }
    }
  });

  function freshMemoriesDir(): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zerone-mem-mig-'));
    cleanupDirs.push(dir);
    return dir;
  }

  function setHome(dir: string): void {
    process.env.HOME = dir;
    process.env.USERPROFILE = dir;
    process.env.HOMEDRIVE = '';
    process.env.HOMEPATH = '';
  }

  it('skips when migration marker exists', () => {
    tmpRoot = freshMemoriesDir();
    setHome(tmpRoot);
    const memoriesDir = path.join(tmpRoot, '.zerone', 'memories');
    fs.mkdirSync(memoriesDir, { recursive: true });
    fs.writeFileSync(getMigrationMarkerPath(), new Date().toISOString(), 'utf-8');

    const result = runMemoryMigration();
    assert.equal(result.skipped, true);
  });

  it('merges per-agent MEMORY.md and USER.md into global files', () => {
    tmpRoot = freshMemoriesDir();
    setHome(tmpRoot);
    const memoriesDir = path.join(tmpRoot, '.zerone', 'memories');
    fs.mkdirSync(memoriesDir, { recursive: true });

    const agent1Dir = path.join(memoriesDir, 'translator');
    const agent2Dir = path.join(memoriesDir, 'code-reviewer');
    fs.mkdirSync(agent1Dir, { recursive: true });
    fs.mkdirSync(agent2Dir, { recursive: true });
    fs.writeFileSync(path.join(agent1Dir, 'MEMORY.md'), '- translator fact\n- shared fact', 'utf-8');
    fs.writeFileSync(path.join(agent1Dir, 'USER.md'), '- translator user pref', 'utf-8');
    fs.writeFileSync(path.join(agent2Dir, 'MEMORY.md'), '- code fact\n- shared fact', 'utf-8');
    fs.writeFileSync(path.join(agent2Dir, 'USER.md'), '- reviewer user pref', 'utf-8');

    const result = runMemoryMigration();

    assert.equal(result.skipped, false);
    assert.equal(result.agentsMerged, 2);
    assert.equal(result.errors.length, 0);

    const globalMemory = fs.readFileSync(path.join(memoriesDir, 'MEMORY.md'), 'utf-8');
    const globalUser = fs.readFileSync(path.join(memoriesDir, 'USER.md'), 'utf-8');

    assert.match(globalMemory, /translator fact/);
    assert.match(globalMemory, /code fact/);
    assert.match(globalMemory, /shared fact/);
    assert.match(globalUser, /translator user pref/);
    assert.match(globalUser, /reviewer user pref/);

    const sharedCount = (globalMemory.match(/shared fact/g) ?? []).length;
    assert.equal(sharedCount, 1, 'shared fact should be deduped');

    assert.equal(fs.existsSync(agent1Dir), false, 'old agent dir should be removed');
    assert.equal(fs.existsSync(agent2Dir), false, 'old agent dir should be removed');
    assert.ok(fs.existsSync(getMigrationMarkerPath()), 'migration marker should be written');
  });

  it('converts workspace JSONL files to markdown', () => {
    tmpRoot = freshMemoriesDir();
    setHome(tmpRoot);
    const memoriesDir = path.join(tmpRoot, '.zerone', 'memories');
    const wsDir = path.join(memoriesDir, '.workspaces');
    fs.mkdirSync(wsDir, { recursive: true });

    const jsonlFile = path.join(wsDir, 'myproject.jsonl');
    fs.writeFileSync(jsonlFile, [
      JSON.stringify({ time: '2026-06-08T10:00:00Z', agentId: 'main', content: 'fact one' }),
      JSON.stringify({ time: '2026-06-08T10:01:00Z', agentId: 'translator', content: 'fact two' }),
      JSON.stringify({ time: '2026-06-08T10:02:00Z', agentId: 'main', content: 'fact one' }),
      '',
    ].join('\n'), 'utf-8');

    const result = runMemoryMigration();

    assert.equal(result.workspacesConverted, 1);
    assert.equal(result.workspaceEntriesConverted, 2);

    const mdFile = path.join(wsDir, 'myproject.md');
    assert.ok(fs.existsSync(mdFile));
    const content = fs.readFileSync(mdFile, 'utf-8');
    assert.match(content, /^- fact one/m);
    assert.match(content, /^- fact two/m);
    const oneCount = (content.match(/fact one/g) ?? []).length;
    assert.equal(oneCount, 1, 'duplicate should be deduped');

    assert.equal(fs.existsSync(jsonlFile), false, 'old jsonl should be removed');
  });

  it('writes a backup directory', () => {
    tmpRoot = freshMemoriesDir();
    setHome(tmpRoot);
    const memoriesDir = path.join(tmpRoot, '.zerone', 'memories');
    fs.mkdirSync(memoriesDir, { recursive: true });

    const agentDir = path.join(memoriesDir, 'main');
    fs.mkdirSync(agentDir, { recursive: true });
    fs.writeFileSync(path.join(agentDir, 'MEMORY.md'), '- hello', 'utf-8');

    const result = runMemoryMigration();
    assert.ok(result.backupDir);
    assert.ok(fs.existsSync(result.backupDir));
    assert.ok(fs.existsSync(path.join(result.backupDir, 'main', 'MEMORY.md')));
  });
});
