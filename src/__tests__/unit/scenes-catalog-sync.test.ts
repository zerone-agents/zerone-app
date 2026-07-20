import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import path from 'path';
import os from 'os';
import fs from 'fs';

let tmpDir: string;
const cleanupDirs: string[] = [];

process.on('exit', () => {
  for (const dir of cleanupDirs) {
    try {
      if (fs.existsSync(dir)) fs.rmSync(dir, { recursive: true, force: true });
    } catch { /* ignore */ }
  }
});

tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zerone-scenes-sync-test-'));
process.env.ZERONE_DATA_DIR = tmpDir;
cleanupDirs.push(tmpDir);

import { closeDb, getAllScenes } from '../../lib/db';
import { replaceScenes, getCachedScenes, clearScenesCache } from '../../lib/scenes-catalog-sync';
import type { RemoteScene } from '../../types';

const scene = (overrides: Partial<RemoteScene> = {}): RemoteScene => ({
  id: 's1',
  title: '代码审查',
  titleEn: 'Code Review',
  prompt: '审查代码',
  promptEn: 'Review code',
  agent: 'general',
  enabled: true,
  ...overrides,
});

describe('ScenesCatalogSync', () => {
  beforeEach(() => {
    closeDb();
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zerone-scenes-sync-test-'));
    process.env.ZERONE_DATA_DIR = tmpDir;
    cleanupDirs.push(tmpDir);
    clearScenesCache();
  });

  afterEach(() => {
    closeDb();
  });

  it('writes remote scenes to cache', () => {
    replaceScenes([scene()]);
    const rows = getAllScenes();
    assert.equal(rows.length, 1);
    assert.equal(rows[0].title, '代码审查');
    assert.equal(rows[0].title_en, 'Code Review');
  });

  it('reduces scenes when remote reduces', () => {
    replaceScenes([scene({ id: 'a' }), scene({ id: 'b' })]);
    assert.equal(getCachedScenes().length, 2);

    clearScenesCache();
    replaceScenes([scene({ id: 'a' })]);
    assert.equal(getCachedScenes().length, 1);
    assert.equal(getCachedScenes()[0].id, 'a');
  });

  it('handles empty remote list (clears cache)', () => {
    replaceScenes([scene()]);
    clearScenesCache();
    replaceScenes([]);
    assert.equal(getCachedScenes().length, 0);
  });

  it('respects enabled=false', () => {
    replaceScenes([scene({ id: 'a', enabled: true }), scene({ id: 'b', enabled: false })]);
    const cached = getCachedScenes();
    assert.equal(cached.length, 2);
    const enabled = cached.filter(s => s.enabled);
    assert.equal(enabled.length, 1);
    assert.equal(enabled[0].id, 'a');
  });

  it('cleanup', () => {
    closeDb();
    if (fs.existsSync(tmpDir)) fs.rmSync(tmpDir, { recursive: true, force: true });
  });
});
