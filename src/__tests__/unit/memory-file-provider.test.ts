import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import path from 'path';
import fs from 'fs';
import os from 'os';

const baseDir = fs.mkdtempSync(path.join(os.tmpdir(), 'yione-memory-test-'));

let memoryProvider: import('../../lib/memory/file-provider').FileMemoryProvider;

/* eslint-disable @typescript-eslint/no-require-imports */
const { FileMemoryProvider } = require('../../lib/memory/file-provider') as typeof import('../../lib/memory/file-provider');

describe('FileMemoryProvider (global memory)', () => {
  before(() => {
    memoryProvider = new FileMemoryProvider(baseDir);
  });

  after(() => {
    try {
      const { closeDb } = require('../../lib/db') as typeof import('../../lib/db');
      closeDb();
    } catch { /* no db to close */ }
    try {
      fs.rmSync(baseDir, { recursive: true, force: true });
    } catch { /* Windows EPERM race, ignore */ }
  });

  describe('add', () => {
    it('adds a new entry to memory', async () => {
      const result = await memoryProvider.add('test-agent', 'memory', '项目使用 React');
      assert.equal(result.ok, true);
      assert.match(result.message, /已添加到/);
    });

    it('adds a new entry to user', async () => {
      const result = await memoryProvider.add('test-agent', 'user', '用户偏好简洁');
      assert.equal(result.ok, true);
      assert.match(result.message, /已添加到/);
    });

    it('rejects duplicate entries', async () => {
      const result = await memoryProvider.add('test-agent', 'memory', '项目使用 React');
      assert.equal(result.ok, false);
      assert.match(result.message!, /已存在/);
    });

    it('rejects credential leaks', async () => {
      const result = await memoryProvider.add('test-agent', 'memory', 'API key: sk-proj-ABCDEF1234567890abcdef1234567890abcdef');
      assert.equal(result.ok, false);
      assert.match(result.message!, /凭证泄露/);
    });

    it('shares memory across all agents (single global store)', async () => {
      const result = await memoryProvider.add('other-agent', 'memory', '其他项目');
      assert.equal(result.ok, true);
      const allFromOther = await memoryProvider.getAll('other-agent', 'memory');
      const allFromTest = await memoryProvider.getAll('test-agent', 'memory');
      assert.equal(allFromOther.length, allFromTest.length);
    });

    it('auto-evicts oldest entries when over MEMORY_LIMIT', async () => {
      await memoryProvider.add('eviction-test', 'memory', 'a'.repeat(12000));
      const result = await memoryProvider.add('eviction-test', 'memory', 'b'.repeat(12000));
      assert.equal(result.ok, true);
      assert.match(result.message!, /自动移除/);
    });

    it('rejects single entry exceeding MEMORY_LIMIT', async () => {
      const result = await memoryProvider.add('test-agent', 'memory', 'x'.repeat(25000));
      assert.equal(result.ok, false);
      assert.match(result.message!, /超过容量上限/);
    });
  });

  describe('getAll', () => {
    it('returns entries for any agent name (global)', async () => {
      const entries = await memoryProvider.getAll('test-agent', 'memory');
      assert.ok(entries.length >= 1);
      assert.equal(entries[0].agentName, 'global');
    });
  });

  describe('getStats', () => {
    it('returns stats with used/limit/percentage', async () => {
      const stats = await memoryProvider.getStats('test-agent', 'memory');
      assert.equal(typeof stats.used, 'number');
      assert.equal(stats.limit, 22000);
      assert.equal(typeof stats.percentage, 'number');
    });
  });

  describe('replace', () => {
    it('replaces matching content (works on globally-stored entries)', async () => {
      await memoryProvider.add('test-agent', 'memory', 'unique-replace-target');
      const result = await memoryProvider.replace('test-agent', 'memory', 'unique-replace-target', 'replaced-content');
      assert.equal(result.ok, true);
      assert.match(result.message!, /已替换/);
    });

    it('returns false for non-matching content', async () => {
      const result = await memoryProvider.replace('test-agent', 'memory', '不存在的条目xyz', '新内容');
      assert.equal(result.ok, false);
      assert.match(result.message!, /未找到/);
    });
  });

  describe('remove', () => {
    it('removes matching entry (works on globally-stored entries)', async () => {
      await memoryProvider.add('test-agent', 'memory', 'unique-remove-target');
      const result = await memoryProvider.remove('test-agent', 'memory', 'unique-remove-target');
      assert.equal(result.ok, true);
      assert.match(result.message!, /已删除/);
    });

    it('returns false for non-matching entry', async () => {
      const result = await memoryProvider.remove('test-agent', 'memory', '不存在的条目xyz');
      assert.equal(result.ok, false);
      assert.match(result.message!, /未找到/);
    });
  });

  describe('renderSnapshot', () => {
    it('returns formatted snapshot with new tag names', async () => {
      const result = await memoryProvider.renderSnapshot('test-agent');
      assert.match(result, /<memories>/);
      assert.match(result, /<global_memory/);
      assert.match(result, /<user_profile/);
      assert.doesNotMatch(result, /agent="/);
    });
  });

  describe('search', () => {
    it('returns empty array when no matches', async () => {
      const results = await memoryProvider.search('nonexistentqueryxyz');
      assert.deepEqual(results, []);
    });
  });
});
