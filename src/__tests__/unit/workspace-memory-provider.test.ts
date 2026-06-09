import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import path from 'path';
import fs from 'fs';
import os from 'os';

/* eslint-disable @typescript-eslint/no-require-imports */
const { WorkspaceMemoryProvider } = require('../../lib/memory/workspace-provider') as typeof import('../../lib/memory/workspace-provider');
const { WORKSPACE_MEMORY_LIMIT } = require('../../lib/memory/format') as typeof import('../../lib/memory/format');

describe('WorkspaceMemoryProvider (markdown, agent-agnostic)', () => {
  const workspaceDir = path.join(os.tmpdir(), 'yione-ws-test');
  let provider: import('../../lib/memory/workspace-provider').WorkspaceMemoryProvider;

  before(() => {
    provider = new WorkspaceMemoryProvider();
    try {
      fs.rmSync(path.join(os.homedir(), '.yione', 'memories', '.workspaces'), { recursive: true, force: true });
    } catch { /* ignore */ }
  });

  after(() => {
    try {
      fs.rmSync(path.join(os.homedir(), '.yione', 'memories', '.workspaces'), { recursive: true, force: true });
    } catch { /* ignore */ }
  });

  describe('add', () => {
    it('adds a new entry to workspace memory', async () => {
      const result = await provider.add(workspaceDir, 'global', '项目使用 React');
      assert.equal(result.ok, true);
      assert.match(result.message, /已添加到工作区记忆/);
    });

    it('rejects empty content', async () => {
      const result = await provider.add(workspaceDir, 'global', '   ');
      assert.equal(result.ok, false);
      assert.match(result.message, /内容不能为空/);
    });

    it('rejects credential leaks', async () => {
      const result = await provider.add(workspaceDir, 'global', 'API key: sk-proj-ABCDEF1234567890abcdef1234567890abcdef');
      assert.equal(result.ok, false);
      assert.match(result.message, /凭证泄露/);
    });

    it('persists entries in markdown format under .workspaces', async () => {
      await provider.add(workspaceDir, 'global', '其他项目信息');
      const mdFiles = fs.readdirSync(path.join(os.homedir(), '.yione', 'memories', '.workspaces'))
        .filter((f) => f.endsWith('.md'));
      assert.ok(mdFiles.length >= 1);
      const content = fs.readFileSync(
        path.join(os.homedir(), '.yione', 'memories', '.workspaces', mdFiles[0]),
        'utf-8',
      );
      assert.ok(content.includes('- '));
    });

    it('auto-evicts oldest entries when over WORKSPACE_MEMORY_LIMIT', async () => {
      const bigDir = path.join(os.tmpdir(), 'yione-ws-test-big');
      const bigProvider = new WorkspaceMemoryProvider();
      await bigProvider.add(bigDir, 'global', 'a'.repeat(6000));
      const result = await bigProvider.add(bigDir, 'global', 'b'.repeat(6000));
      assert.equal(result.ok, true);
      assert.match(result.message, /自动移除/);
      const stats = bigProvider.getStats(bigDir);
      assert.ok(stats.used <= WORKSPACE_MEMORY_LIMIT);
    });
  });

  describe('readAll', () => {
    it('returns all entries as string array (no agentId)', () => {
      const entries = provider.readAll(workspaceDir);
      assert.ok(Array.isArray(entries));
      assert.ok(entries.length >= 2);
      assert.ok(typeof entries[0] === 'string');
    });
  });

  describe('replace', () => {
    it('replaces matching content', async () => {
      const result = await provider.replace(workspaceDir, 'global', '项目使用 React', '项目使用 Next.js');
      assert.equal(result.ok, true);
      assert.match(result.message, /已替换/);
      const entries = provider.readAll(workspaceDir);
      assert.ok(entries.includes('项目使用 Next.js'));
    });

    it('returns false for non-matching content', async () => {
      const result = await provider.replace(workspaceDir, 'global', '不存在的条目', '新内容');
      assert.equal(result.ok, false);
      assert.match(result.message, /未找到/);
    });
  });

  describe('remove', () => {
    it('removes matching entry', async () => {
      await provider.add(workspaceDir, 'global', '待删除条目');
      const result = await provider.remove(workspaceDir, 'global', '待删除条目');
      assert.equal(result.ok, true);
      assert.match(result.message, /已删除/);
      const entries = provider.readAll(workspaceDir);
      assert.ok(!entries.includes('待删除条目'));
    });
  });

  describe('removeByContents', () => {
    it('removes entries by exact content match', async () => {
      const dir = path.join(os.tmpdir(), 'yione-ws-test-rbc');
      const p = new WorkspaceMemoryProvider();
      await p.add(dir, 'global', '条目一');
      await p.add(dir, 'global', '条目二');
      const removed = await p.removeByContents(dir, ['条目一']);
      assert.equal(removed, 1);
      const entries = p.readAll(dir);
      assert.ok(!entries.includes('条目一'));
      assert.ok(entries.includes('条目二'));
    });
  });

  describe('renderAllSnapshot', () => {
    it('renders entries as markdown bullet list (no time/agent prefix)', () => {
      const snapshot = provider.renderAllSnapshot(workspaceDir);
      assert.ok(snapshot.startsWith('- '));
      assert.doesNotMatch(snapshot, /^\[/);
    });

    it('returns empty string when no entries', () => {
      const snapshot = provider.renderAllSnapshot(path.join(os.tmpdir(), 'nonexistent-ws'));
      assert.equal(snapshot, '');
    });
  });

  describe('getStats', () => {
    it('returns stats with used/limit/percentage/entryCount', () => {
      const stats = provider.getStats(workspaceDir);
      assert.equal(typeof stats.used, 'number');
      assert.equal(stats.limit, WORKSPACE_MEMORY_LIMIT);
      assert.equal(typeof stats.percentage, 'number');
      assert.equal(typeof stats.entryCount, 'number');
    });
  });

  describe('findAgentWorkspaces', () => {
    it('finds all workspaces with entries', () => {
      const workspaces = provider.findAgentWorkspaces('global');
      assert.ok(workspaces.length >= 1);
      assert.ok(workspaces.some((w) => w.entries.length > 0));
    });
  });

  describe('promoteEntries', () => {
    it('removes promoted entries from workspace', async () => {
      const dir = path.join(os.tmpdir(), 'yione-ws-test-promote');
      const p = new WorkspaceMemoryProvider();
      await p.add(dir, 'global', '晋升条目');
      const removed = await p.promoteEntries(dir, ['晋升条目']);
      assert.equal(removed, 1);
      const entries = p.readAll(dir);
      assert.ok(!entries.includes('晋升条目'));
    });
  });
});
