import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import path from 'path';
import fs from 'fs';
import os from 'os';

/* eslint-disable @typescript-eslint/no-require-imports */
const { WorkspaceMemoryProvider } = require('../../lib/memory/workspace-provider') as typeof import('../../lib/memory/workspace-provider');
const { WORKSPACE_MEMORY_LIMIT } = require('../../lib/memory/format') as typeof import('../../lib/memory/format');

describe('WorkspaceMemoryProvider', () => {
  const workspaceDir = path.join(os.tmpdir(), 'yione-ws-test');
  let provider: import('../../lib/memory/workspace-provider').WorkspaceMemoryProvider;

  before(() => {
    provider = new WorkspaceMemoryProvider();
    // Ensure clean state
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
      const result = await provider.add(workspaceDir, 'agent-a', '项目使用 React');
      assert.equal(result.ok, true);
      assert.match(result.message, /已添加到工作区记忆/);
    });

    it('rejects empty content', async () => {
      const result = await provider.add(workspaceDir, 'agent-a', '   ');
      assert.equal(result.ok, false);
      assert.match(result.message, /内容不能为空/);
    });

    it('rejects credential leaks', async () => {
      const result = await provider.add(workspaceDir, 'agent-a', 'API key: sk-proj-ABCDEF1234567890abcdef1234567890abcdef');
      assert.equal(result.ok, false);
      assert.match(result.message, /凭证泄露/);
    });

    it('isolates agents by agentId', async () => {
      const result = await provider.add(workspaceDir, 'agent-b', '其他项目信息');
      assert.equal(result.ok, true);
      const all = provider.readAll(workspaceDir);
      assert.equal(all.filter(e => e.agentId === 'agent-b').length, 1);
    });

    it('auto-evicts oldest entries when over WORKSPACE_MEMORY_LIMIT', async () => {
      const bigDir = path.join(os.tmpdir(), 'yione-ws-test-big');
      const bigProvider = new WorkspaceMemoryProvider();
      await bigProvider.add(bigDir, 'agent-c', 'a'.repeat(6000));
      const result = await bigProvider.add(bigDir, 'agent-c', 'b'.repeat(6000));
      assert.equal(result.ok, true);
      assert.match(result.message, /自动移除/);
      const stats = bigProvider.getStats(bigDir);
      assert.ok(stats.used <= WORKSPACE_MEMORY_LIMIT);
    });
  });

  describe('readByAgent', () => {
    it('returns only entries for specified agent', () => {
      const entries = provider.readByAgent(workspaceDir, 'agent-a');
      assert.ok(entries.length >= 1);
      assert.ok(entries.every(e => e.agentId === 'agent-a'));
    });
  });

  describe('readAll', () => {
    it('returns all entries across agents', () => {
      const entries = provider.readAll(workspaceDir);
      assert.ok(entries.length >= 2);
      assert.ok(entries.some(e => e.agentId === 'agent-a'));
      assert.ok(entries.some(e => e.agentId === 'agent-b'));
    });
  });

  describe('replace', () => {
    it('replaces matching content', async () => {
      const result = await provider.replace(workspaceDir, 'agent-a', '项目使用 React', '项目使用 Next.js');
      assert.equal(result.ok, true);
      assert.match(result.message, /已替换/);
      const entries = provider.readByAgent(workspaceDir, 'agent-a');
      assert.ok(entries.some(e => e.content === '项目使用 Next.js'));
    });

    it('returns false for non-matching content', async () => {
      const result = await provider.replace(workspaceDir, 'agent-a', '不存在的条目', '新内容');
      assert.equal(result.ok, false);
      assert.match(result.message, /未找到/);
    });
  });

  describe('remove', () => {
    it('removes matching entry', async () => {
      await provider.add(workspaceDir, 'agent-a', '待删除条目');
      const result = await provider.remove(workspaceDir, 'agent-a', '待删除条目');
      assert.equal(result.ok, true);
      assert.match(result.message, /已删除/);
      const entries = provider.readByAgent(workspaceDir, 'agent-a');
      assert.ok(!entries.some(e => e.content === '待删除条目'));
    });
  });

  describe('removeByContents', () => {
    it('removes entries by exact content match', async () => {
      const dir = path.join(os.tmpdir(), 'yione-ws-test-rbc');
      const p = new WorkspaceMemoryProvider();
      await p.add(dir, 'agent-x', '条目一');
      await p.add(dir, 'agent-x', '条目二');
      const removed = await p.removeByContents(dir, ['条目一']);
      assert.equal(removed, 1);
      const entries = p.readAll(dir);
      assert.ok(!entries.some(e => e.content === '条目一'));
      assert.ok(entries.some(e => e.content === '条目二'));
    });
  });

  describe('renderAllSnapshot', () => {
    it('renders entries in markdown list format', () => {
      const snapshot = provider.renderAllSnapshot(workspaceDir);
      assert.ok(snapshot.includes('['));
      assert.ok(snapshot.includes('agent-a') || snapshot.includes('agent-b'));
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
    it('finds workspaces containing agent entries', () => {
      const workspaces = provider.findAgentWorkspaces('agent-a');
      assert.ok(workspaces.length >= 1);
      assert.ok(workspaces.some(w => w.entries.length > 0));
    });

    it('returns empty array for unknown agent', () => {
      const workspaces = provider.findAgentWorkspaces('nonexistent-agent');
      assert.deepEqual(workspaces, []);
    });
  });

  describe('promoteEntries', () => {
    it('removes promoted entries from workspace', async () => {
      const dir = path.join(os.tmpdir(), 'yione-ws-test-promote');
      const p = new WorkspaceMemoryProvider();
      await p.add(dir, 'agent-z', '晋升条目');
      const removed = await p.promoteEntries(dir, ['晋升条目']);
      assert.equal(removed, 1);
      const entries = p.readAll(dir);
      assert.ok(!entries.some(e => e.content === '晋升条目'));
    });
  });
});
