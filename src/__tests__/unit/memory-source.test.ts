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
const { FileMemoryProvider } = require('../../lib/memory/file-provider') as typeof import('../../lib/memory/file-provider');
const { listMemoryFootprints } = require('../../lib/db/memory-footprints') as typeof import('../../lib/db/memory-footprints');
const { closeDb } = require('../../lib/db') as typeof import('../../lib/db');

describe('Memory footprint source tracking', () => {
  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zerone-memory-source-test-'));
    process.env.ZERONE_DATA_DIR = tmpDir;
    process.env.ZERONE_MEMORIES_DIR = path.join(tmpDir, 'memories');
    cleanupDirs.push(tmpDir);
    fs.mkdirSync(path.join(tmpDir, 'memories'), { recursive: true });
  });

  afterEach(() => {
    closeDb();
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

  it('records session source for global memory add', async () => {
    const provider = new FileMemoryProvider(path.join(tmpDir, 'memories'), { footprintSource: 'session' });
    await provider.add('memory', 'session-source-test-entry');

    const footprints = listMemoryFootprints({ target: 'memory', limit: 10 });
    const match = footprints.find((f) => f.content === 'session-source-test-entry');
    assert.ok(match, 'footprint not found');
    assert.equal(match.source, 'session');
  });

  it('records summary source for user memory replace', async () => {
    const provider = new FileMemoryProvider(path.join(tmpDir, 'memories'), { footprintSource: 'summary' });
    await provider.add('user', 'summary-old-entry');
    await provider.replace('user', 'summary-old-entry', 'summary-new-entry');

    const footprints = listMemoryFootprints({ target: 'user', action: 'replace', limit: 10 });
    const match = footprints.find((f) => f.content === 'summary-new-entry');
    assert.ok(match, 'replace footprint not found');
    assert.equal(match.source, 'summary');
  });

  it('records dreaming source for workspace memory add', async () => {
    const workspaceDir = path.join(tmpDir, 'workspace-example');
    fs.mkdirSync(workspaceDir, { recursive: true });

    const provider = new FileMemoryProvider(path.join(tmpDir, 'memories'), { footprintSource: 'dreaming' });
    provider.setWorkspaceDir(workspaceDir);
    await provider.add('workspace', 'dreaming-workspace-entry');

    const footprints = listMemoryFootprints({ target: 'workspace', limit: 10 });
    const match = footprints.find((f) => f.content === 'dreaming-workspace-entry');
    assert.ok(match, 'workspace footprint not found');
    assert.equal(match.source, 'dreaming');
  });
});
