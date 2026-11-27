import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import path from 'path';
import fs from 'fs';
import os from 'os';

process.env.ZERONE_DISABLE_MEMORY_FOOTPRINTS = 'true';

const baseDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zerone-memory-test-'));

let memoryProvider: import('../../lib/memory/file-provider').FileMemoryProvider;

/* eslint-disable @typescript-eslint/no-require-imports */
const { FileMemoryProvider } = require('../../lib/memory/file-provider') as typeof import('../../lib/memory/file-provider');
const { MemoryStore } = require('../../lib/memory/store') as typeof import('../../lib/memory/store');
const { memoryEvents } = require('../../lib/memory/service') as typeof import('../../lib/memory/service');

describe('FileMemoryProvider (global memory)', () => {
  before(() => {
    memoryProvider = new FileMemoryProvider(baseDir);
  });

  after(() => {
    try {
      fs.rmSync(baseDir, { recursive: true, force: true });
    } catch { /* Windows EPERM race, ignore */ }
  });

  describe('add', () => {
    it('adds a new entry to memory', async () => {
      const result = await memoryProvider.add('memory', '项目使用 React');
      assert.equal(result.ok, true);
      assert.match(result.message, /^Memory record added\. id=.+ revision=1 scope=global$/);
    });

    it('adds a new entry to user', async () => {
      const result = await memoryProvider.add('user', '用户偏好简洁');
      assert.equal(result.ok, true);
      assert.match(result.message, /^Memory record added\. id=.+ revision=1 scope=user$/);
    });

    it('rejects duplicate content through SDK validation', async () => {
      const result = await memoryProvider.add('memory', '项目使用 React');
      assert.equal(result.ok, false);
      assert.match(result.message, /identical record/i);
      const entries = await memoryProvider.getAll('memory');
      assert.equal(entries.filter((entry) => entry.content === '项目使用 React').length, 1);
    });

    it('shares memory across all agents (single global store)', async () => {
      const result = await memoryProvider.add('memory', '其他项目');
      assert.equal(result.ok, true);
      const all1 = await memoryProvider.getAll('memory');
      const all2 = await memoryProvider.getAll('memory');
      assert.equal(all1.length, all2.length);
    });

    it('emits the SDK post-commit event for Dreaming-style global additions', async () => {
      let changes = 0;
      const onChange = () => { changes += 1; };
      memoryEvents.on('memory-changed', onChange);
      try {
        const provider = new FileMemoryProvider(undefined, { footprintSource: 'dreaming' });
        assert.equal((await provider.add('memory', 'dreaming event fact', 50)).ok, true);
        assert.equal(changes, 1);
      } finally {
        memoryEvents.off('memory-changed', onChange);
      }
    });

    it('archives lower-importance entries when over MEMORY_LIMIT', async () => {
      const lowerImportanceContent = `low-${'a'.repeat(11996)}`;
      const higherImportanceContent = `high-${'b'.repeat(11995)}`;
      await memoryProvider.add('memory', lowerImportanceContent, 25);
      const result = await memoryProvider.add('memory', higherImportanceContent, 100);
      assert.equal(result.ok, true);
      const records = new MemoryStore().list('global', undefined, 'all');
      assert.equal(records.find((record) => record.content === lowerImportanceContent)?.status, 'archived');
      assert.equal(records.find((record) => record.content === higherImportanceContent)?.status, 'active');
    });

    it('rejects single entry exceeding MEMORY_LIMIT', async () => {
      const result = await memoryProvider.add('memory', 'x'.repeat(25000));
      assert.equal(result.ok, false);
      assert.match(result.message!, /exceeds the global budget \(22000\)/);
    });
  });

  describe('getAll', () => {
    it('returns entries', async () => {
      const entries = await memoryProvider.getAll('memory');
      assert.ok(entries.length >= 1);
      assert.equal(entries[0].agentName, 'global');
    });
  });

  describe('getStats', () => {
    it('returns stats with used/limit/percentage', async () => {
      const stats = await memoryProvider.getStats('memory');
      assert.equal(typeof stats.used, 'number');
      assert.equal(stats.limit, 22000);
      assert.equal(typeof stats.percentage, 'number');
    });

    it('reports used capacity in weighted characters', async () => {
      const provider = new FileMemoryProvider();
      const before = await provider.getStats('memory');
      await provider.add('memory', 'abc中文');
      const stats = await provider.getStats('memory');

      assert.equal(stats.used - before.used, 7);
    });
  });

  describe('replace', () => {
    it('replaces matching content', async () => {
      await memoryProvider.add('memory', 'unique-replace-target');
      const result = await memoryProvider.replace('memory', 'unique-replace-target', 'replaced-content');
      assert.equal(result.ok, true);
      assert.match(result.message!, /replaced/);
    });

    it('merges related preferences via replace to avoid duplicates', async () => {
      await memoryProvider.add('user', '用户喜欢轻松随和的聊天口吻');
      const result = await memoryProvider.replace(
        'user',
        '用户喜欢轻松随和的聊天口吻',
        '用户喜欢轻松随和的聊天口吻，做事严谨负责',
      );
      assert.equal(result.ok, true);
      const entries = await memoryProvider.getAll('user');
      assert.ok(entries.some((e) => e.content === '用户喜欢轻松随和的聊天口吻，做事严谨负责'));
      assert.ok(!entries.some((e) => e.content === '用户喜欢轻松随和的聊天口吻'));
    });

    it('returns false for non-matching content', async () => {
      const result = await memoryProvider.replace('memory', '不存在的条目xyz', '新内容');
      assert.equal(result.ok, false);
      assert.equal(result.message, 'No matching memory record found.');
    });
  });

  describe('remove', () => {
    it('removes matching entry', async () => {
      await memoryProvider.add('memory', 'unique-remove-target');
      const result = await memoryProvider.remove('memory', 'unique-remove-target');
      assert.equal(result.ok, true);
      assert.match(result.message!, /removed/);
    });

    it('returns false for non-matching entry', async () => {
      const result = await memoryProvider.remove('memory', '不存在的条目xyz');
      assert.equal(result.ok, false);
      assert.equal(result.message, 'No matching memory record found.');
    });
  });

  describe('renderSnapshot', () => {
    it('returns XML prompt sections separated by one newline without record metadata', async () => {
      const result = await memoryProvider.renderSnapshot();
      assert.match(result, /^<global_memory>/m);
      assert.match(result, /<user_profile>/);
      assert.match(result, /<\/global_memory>\n<user_profile>/);
      assert.match(result, /\[Updated: \d{4}-\d{2}-\d{2}\]/);
      assert.doesNotMatch(result, /id=/);
      assert.doesNotMatch(result, /revision=/);
    });
  });

  describe('search', () => {
    it('returns empty array when no matches', async () => {
      const { getDb } = await import('../../lib/db');
      getDb().exec("UPDATE sdk_store_control SET cutover_state='active'");
      const results = await memoryProvider.search('nonexistentqueryxyz');
      assert.deepEqual(results, []);
    });
  });
});
