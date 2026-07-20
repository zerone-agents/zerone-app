import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import path from 'path';
import fs from 'fs';
import os from 'os';

let tmpDir: string;
const originalDataDir = process.env.ZERONE_DATA_DIR;
const originalMemoriesDir = process.env.ZERONE_MEMORIES_DIR;
const cleanupDirs: string[] = [];

process.on('exit', () => {
  for (const dir of cleanupDirs) {
    try {
      if (fs.existsSync(dir)) {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    } catch { /* ignore on exit */ }
  }
});

/* eslint-disable @typescript-eslint/no-require-imports */
const {
  escapeWorkspacePath,
  getWorkspaceMemoryPath,
} = require('../../lib/memory-scanner') as typeof import('../../lib/memory-scanner');

describe('escapeWorkspacePath', () => {
  it('flattens Windows absolute paths', () => {
    assert.equal(escapeWorkspacePath('C:\\Users\\foo\\project'), 'C_Users_foo_project.md');
    assert.equal(escapeWorkspacePath('C:/Users/foo/project'), 'C_Users_foo_project.md');
  });

  it('flattens macOS and Linux absolute paths', () => {
    assert.equal(escapeWorkspacePath('/Users/foo/project'), 'Users_foo_project.md');
    assert.equal(escapeWorkspacePath('/home/user/project'), 'home_user_project.md');
  });

  it('flattens UNC paths', () => {
    assert.equal(escapeWorkspacePath('\\\\server\\share\\project'), 'server_share_project.md');
    assert.equal(escapeWorkspacePath('//server/share/project'), 'server_share_project.md');
  });

  it('normalizes relative paths', () => {
    assert.equal(escapeWorkspacePath('./project'), 'project.md');
    assert.equal(escapeWorkspacePath('project/subdir'), 'project_subdir.md');
  });

  it('normalizes dot segments', () => {
    assert.equal(escapeWorkspacePath('/foo/bar/../baz'), 'foo_baz.md');
    assert.equal(escapeWorkspacePath('/foo/./bar'), 'foo_bar.md');
  });

  it('escapes Windows reserved characters', () => {
    assert.equal(escapeWorkspacePath('/foo<bar>baz'), 'foo_bar_baz.md');
    assert.equal(escapeWorkspacePath('/foo:bar'), 'foo_bar.md');
    assert.equal(escapeWorkspacePath('/foo|bar?baz*qux'), 'foo_bar_baz_qux.md');
  });

  it('strips trailing dots', () => {
    assert.equal(escapeWorkspacePath('/foo/bar.'), 'foo_bar.md');
  });

  it('handles drive-only and leading separator edge cases', () => {
    assert.equal(escapeWorkspacePath('C:\\'), 'C.md');
    assert.equal(escapeWorkspacePath('\\'), '_.md');
    assert.equal(escapeWorkspacePath('/'), '_.md');
  });
});

describe('getWorkspaceMemoryPath', () => {
  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zerone-scanner-test-'));
    process.env.ZERONE_DATA_DIR = tmpDir;
    process.env.ZERONE_MEMORIES_DIR = path.join(tmpDir, 'memories');
    cleanupDirs.push(tmpDir);
    fs.mkdirSync(path.join(tmpDir, 'memories'), { recursive: true });
  });

  afterEach(() => {
    if (originalDataDir === undefined) {
      delete process.env.ZERONE_DATA_DIR;
    } else {
      process.env.ZERONE_DATA_DIR = originalDataDir;
    }
    if (originalMemoriesDir === undefined) {
      delete process.env.ZERONE_MEMORIES_DIR;
    } else {
      process.env.ZERONE_MEMORIES_DIR = originalMemoriesDir;
    }
  });

  it('places the file flat under .workspaces', () => {
    const p = getWorkspaceMemoryPath('/Users/foo/project');
    assert.equal(p, path.join(tmpDir, 'memories', '.workspaces', 'Users_foo_project.md'));
  });

  it('does not create nested directories from Mac paths', () => {
    const p = getWorkspaceMemoryPath('/Volumes/data/workspace');
    assert.equal(p, path.join(tmpDir, 'memories', '.workspaces', 'Volumes_data_workspace.md'));
  });
});
