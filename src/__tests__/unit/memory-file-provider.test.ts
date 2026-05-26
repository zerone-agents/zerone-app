import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import path from 'path';
import fs from 'fs';
import os from 'os';

const baseDir = fs.mkdtempSync(path.join(os.tmpdir(), 'yione-memory-test-'));

let memoryProvider: import('../../lib/memory/file-provider').FileMemoryProvider;

/* eslint-disable @typescript-eslint/no-require-imports */
const { FileMemoryProvider } = require('../../lib/memory/file-provider') as typeof import('../../lib/memory/file-provider');

describe('FileMemoryProvider', () => {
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

    it('isolates agents by agentName', async () => {
      const result = await memoryProvider.add('other-agent', 'memory', '其他项目');
      assert.equal(result.ok, true);
    });

    it('auto-evicts oldest entries when over MEMORY_LIMIT', async () => {
      await memoryProvider.add('eviction-test-agent', 'memory', 'a'.repeat(1500));
      const result = await memoryProvider.add('eviction-test-agent', 'memory', 'b'.repeat(1500));
      assert.equal(result.ok, true);
      assert.match(result.message!, /自动移除/);
    });

    it('rejects single entry exceeding MEMORY_LIMIT', async () => {
      const result = await memoryProvider.add('test-agent', 'memory', 'x'.repeat(2500));
      assert.equal(result.ok, false);
      assert.match(result.message!, /超过容量上限/);
    });
  });

  describe('getAll', () => {
    it('returns all entries', async () => {
      const entries = await memoryProvider.getAll('test-agent', 'memory');
      assert.ok(entries.length >= 1);
      assert.equal(entries[0].content, '项目使用 React');
      assert.equal(entries[0].agentName, 'test-agent');
      assert.equal(entries[0].target, 'memory');
    });

    it('returns empty array for unknown agent', async () => {
      const entries = await memoryProvider.getAll('nonexistent', 'memory');
      assert.deepEqual(entries, []);
    });
  });

  describe('getStats', () => {
    it('returns stats with used/limit/percentage', async () => {
      const stats = await memoryProvider.getStats('test-agent', 'memory');
      assert.equal(typeof stats.used, 'number');
      assert.equal(stats.limit, 2200);
      assert.equal(typeof stats.percentage, 'number');
    });

    it('returns 0 used for unknown agent', async () => {
      const stats = await memoryProvider.getStats('nonexistent', 'user');
      assert.equal(stats.used, 0);
      assert.equal(stats.percentage, 0);
    });
  });

  describe('replace', () => {
    it('replaces matching content', async () => {
      const result = await memoryProvider.replace('test-agent', 'memory', '项目使用 React', '项目使用 Next.js');
      assert.equal(result.ok, true);
      assert.match(result.message!, /已替换/);
    });

    it('returns false for non-matching content', async () => {
      const result = await memoryProvider.replace('test-agent', 'memory', '不存在的条目', '新内容');
      assert.equal(result.ok, false);
      assert.match(result.message!, /未找到/);
    });
  });

  describe('remove', () => {
    it('removes matching entry', async () => {
      await memoryProvider.add('test-agent', 'memory', '待删除条目');
      const result = await memoryProvider.remove('test-agent', 'memory', '待删除条目');
      assert.equal(result.ok, true);
      assert.match(result.message!, /已删除/);
    });

    it('returns false for non-matching entry', async () => {
      const result = await memoryProvider.remove('test-agent', 'memory', '不存在的条目');
      assert.equal(result.ok, false);
      assert.match(result.message!, /未找到/);
    });
  });

  describe('renderSnapshot', () => {
    it('returns formatted snapshot', async () => {
      const result = await memoryProvider.renderSnapshot('test-agent');
      assert.match(result, /agent="test-agent"/);
      assert.match(result, /<memories>/);
      assert.match(result, /<working_memory/);
      assert.match(result, /<user_profile/);
      assert.match(result, /项目使用 Next\.js/);
      assert.match(result, /用户偏好简洁/);
    });
  });

  describe('search', () => {
    it('returns empty array when no matches', async () => {
      const results = await memoryProvider.search('nonexistentqueryxyz');
      assert.deepEqual(results, []);
    });
  });
});
