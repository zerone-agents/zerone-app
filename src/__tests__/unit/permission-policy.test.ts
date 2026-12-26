import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import path from 'path';
import os from 'os';
import fs from 'fs';
import { getAllBaseTools } from '@zerone-agent/agent-sdk';
import {
  getRiskLevel,
  extractPathFromInput,
  isPathInWorkspace,
  shouldAutoApproveTool,
  SessionApprovedRegistry,
  TOOL_RISK_LEVELS,
} from '../../lib/permission-policy';
import {
  registerPendingPermission,
  rejectPendingPermissionsForSession,
} from '../../lib/permission-registry';

describe('permission-policy', () => {
  describe('pending permission registry', () => {
    it('rejects only pending permissions belonging to the purged session', async () => {
      assert.equal(typeof rejectPendingPermissionsForSession, 'function');
      const first = registerPendingPermission('purge-permission-a', 'session-a', { command: 'a' });
      const second = registerPendingPermission('purge-permission-b', 'session-b', { command: 'b' });

      assert.equal(rejectPendingPermissionsForSession('session-a'), 1);
      assert.deepEqual(await first, { behavior: 'deny', message: 'Session permanently deleted' });

      assert.equal(rejectPendingPermissionsForSession('session-b'), 1);
      assert.deepEqual(await second, { behavior: 'deny', message: 'Session permanently deleted' });
    });
  });

  describe('getRiskLevel', () => {
    it('keeps the SDK risk table aligned with the installed SDK tool registry', () => {
      const sdkTools = getAllBaseTools().map((tool) => tool.name).sort();
      const classifiedTools = Object.values(TOOL_RISK_LEVELS).flat().sort();
      assert.deepEqual(classifiedTools, sdkTools);
    });

    it('returns "high" for high-risk tools', () => {
      for (const tool of TOOL_RISK_LEVELS.high) {
        assert.equal(getRiskLevel(tool), 'high', `${tool} should be high risk`);
      }
    });

    it('returns "medium" for medium-risk tools', () => {
      for (const tool of TOOL_RISK_LEVELS.medium) {
        assert.equal(getRiskLevel(tool), 'medium', `${tool} should be medium risk`);
      }
    });

    it('returns "low" for low-risk tools', () => {
      for (const tool of TOOL_RISK_LEVELS.low) {
        assert.equal(getRiskLevel(tool), 'low', `${tool} should be low risk`);
      }
    });

    it('uses a conservative risk level for unknown and MCP tools', () => {
      assert.equal(getRiskLevel('UnknownTool'), 'high');
      assert.equal(getRiskLevel('SomeRandomTool'), 'high');
      assert.equal(getRiskLevel('mcp__server__tool'), 'high');
    });

    it('classifies app-provided memory tools explicitly', () => {
      assert.equal(getRiskLevel('Memory'), 'medium');
      assert.equal(getRiskLevel('MemorySearch'), 'low');
      assert.equal(getRiskLevel('SessionSearch'), 'low');
    });

    it('returns "medium" for Bash with mapped commands', () => {
      assert.equal(getRiskLevel('Bash', { command: 'git status' }), 'medium');
      assert.equal(getRiskLevel('Bash', { command: 'python script.py' }), 'medium');
      assert.equal(getRiskLevel('Bash', { command: 'python3 -m pip install' }), 'medium');
      assert.equal(getRiskLevel('Bash', { command: 'node server.js' }), 'medium');
      assert.equal(getRiskLevel('Bash', { command: 'bun run dev' }), 'medium');
      assert.equal(getRiskLevel('Bash', { command: 'npm install' }), 'medium');
      assert.equal(getRiskLevel('Bash', { command: 'npx tsx test.ts' }), 'medium');
      assert.equal(getRiskLevel('Bash', { command: 'gh pr create' }), 'medium');
      assert.equal(getRiskLevel('Bash', { command: 'officecli --help' }), 'medium');
      assert.equal(getRiskLevel('Bash', { command: 'go test ./...' }), 'medium');
      assert.equal(getRiskLevel('Bash', { command: 'gofmt -w main.go' }), 'medium');
      assert.equal(getRiskLevel('Bash', { command: 'zhub pr list' }), 'medium');
    });

    it('returns "high" for Bash with other commands', () => {
      assert.equal(getRiskLevel('Bash', { command: 'rm -rf /' }), 'high');
      assert.equal(getRiskLevel('Bash', { command: 'curl https://example.com' }), 'high');
      assert.equal(getRiskLevel('Bash', { command: 'chmod 777 /etc/passwd' }), 'high');
    });

    it('returns "high" for Bash without input', () => {
      assert.equal(getRiskLevel('Bash'), 'high');
      assert.equal(getRiskLevel('Bash', undefined), 'high');
      assert.equal(getRiskLevel('Bash', {}), 'high');
    });

    it('ignores shell field when evaluating Bash command risk', () => {
      assert.equal(getRiskLevel('Bash', { command: 'git status', shell: 'powershell' }), 'medium');
      assert.equal(getRiskLevel('Bash', { command: 'ls .\\', shell: 'pwsh' }), 'low');
      assert.equal(getRiskLevel('Bash', { command: 'Remove-Item .\\foo', shell: 'powershell' }), 'high');
      assert.equal(getRiskLevel('Bash', { command: 'curl https://example.com', shell: 'zsh' }), 'high');
    });

    it('returns "low" for newly added read-only Bash commands', () => {
      for (const cmd of [
        'tail -8 /tmp/notice-sync.log',
        'head -n 20 README.md',
        'cat package.json',
        'echo hello',
        'wc -l src/index.ts',
        'stat /tmp/a.log',
        'grep foo bar.txt',
        'rg pattern src/',
        'cut -d: -f1 file.txt',
        'uniq -c file.txt',
        'tr a-z A-Z',
        'cd /tmp',
      ]) {
        assert.equal(getRiskLevel('Bash', { command: cmd }), 'low', `${cmd} should be low risk`);
      }
    });

    it('evaluates compound Bash commands by highest-risk segment', () => {
      assert.equal(
        getRiskLevel('Bash', { command: "tail -8 /tmp/notice-sync.log; echo '--- 本地库列 ---'; cd /tmp" }),
        'low',
      );
      assert.equal(getRiskLevel('Bash', { command: 'cd /tmp && git status' }), 'medium');
      assert.equal(getRiskLevel('Bash', { command: 'tail -8 /tmp/notice-sync.log; rm -rf /' }), 'high');
      assert.equal(getRiskLevel('Bash', { command: 'cat /tmp/a.log | curl https://example.com' }), 'high');
      assert.equal(getRiskLevel('Bash', { command: 'tail -8 /tmp/a.log || chmod 777 /etc/passwd' }), 'high');
      assert.equal(getRiskLevel('Bash', { command: 'tail -8 /tmp/a.log\nrm -rf /tmp/x' }), 'high');
    });

    it('escalates Bash output redirection and command substitution to "high"', () => {
      assert.equal(getRiskLevel('Bash', { command: 'echo hi > /tmp/out.txt' }), 'high');
      assert.equal(getRiskLevel('Bash', { command: 'cat a.txt >> b.txt' }), 'high');
      assert.equal(getRiskLevel('Bash', { command: 'echo $(rm -rf /)' }), 'high');
      assert.equal(getRiskLevel('Bash', { command: 'echo `whoami`' }), 'high');
      assert.equal(getRiskLevel('Bash', { command: 'echo "$(rm -rf /)"' }), 'high');
      assert.equal(getRiskLevel('Bash', { command: 'tail -8 /tmp/a.log 2>&1' }), 'low');
      assert.equal(getRiskLevel('Bash', { command: "echo 'a; rm -rf /'" }), 'low');
      assert.equal(getRiskLevel('Bash', { command: "echo '$(rm -rf /)'" }), 'low');
    });
  });

  describe('shouldAutoApproveTool', () => {
    const cwd = process.cwd();
    it('keeps default risk and workspace checks', () => {
      assert.equal(shouldAutoApproveTool('default', 'Read', {}, cwd), true);
      assert.equal(shouldAutoApproveTool('default', 'Edit', {}, cwd), true);
      assert.equal(shouldAutoApproveTool('default', 'Write', {}, cwd), false);
      assert.equal(shouldAutoApproveTool('default', 'Read', { path: '../docs' }, cwd), false);
    });

    it('allows routine calls in relaxed mode even outside the workspace', () => {
      for (const command of ['ls /tmp', 'cat ~/.agents/info', 'cat ~/.zerone/info', 'cp /tmp/a ../b', 'npm test && npm run build']) {
        assert.equal(shouldAutoApproveTool('relaxed', 'Bash', { command }, cwd), true, command);
      }
      for (const tool of ['Task', 'RemoteTrigger', 'Write']) {
        assert.equal(shouldAutoApproveTool('relaxed', tool, { path: '../docs' }, cwd), true);
      }
    });

    it('asks about sensitive paths even under formerly trusted directories and via symlinks', () => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'permission-symlink-'));
      try {
        fs.writeFileSync(path.join(dir, '.env'), '');
        fs.symlinkSync(path.join(dir, '.env'), path.join(dir, 'alias'));
        assert.equal(shouldAutoApproveTool('relaxed', 'Read', { file_path: 'alias' }, dir), false);
        assert.equal(shouldAutoApproveTool('relaxed', 'Bash', { command: 'cat /tmp/.env' }, dir), false);
        assert.equal(shouldAutoApproveTool('relaxed', 'Bash', { command: 'ls /tmp && reboot' }, dir), false);
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    });

    it('keeps full access unrestricted outside cwd', () => {
      assert.equal(shouldAutoApproveTool('full_access', 'Write', { path: '../.env' }, cwd), true);
      assert.equal(shouldAutoApproveTool('full_access', 'Bash', { command: 'reboot' }, cwd), true);
    });
  });

  describe('extractPathFromInput', () => {
    it('extracts file_path from input', () => {
      const result = extractPathFromInput('Read', { file_path: '/home/user/file.txt' });
      assert.equal(result, '/home/user/file.txt');
    });

    it('extracts path from input', () => {
      const result = extractPathFromInput('Glob', { path: '/home/user/src' });
      assert.equal(result, '/home/user/src');
    });

    it('prioritizes file_path over path', () => {
      const result = extractPathFromInput('Read', {
        file_path: '/first/path',
        path: '/second/path',
      });
      assert.equal(result, '/first/path');
    });

    it('extracts path from Bash command with ~/ prefix', () => {
      const result = extractPathFromInput('Bash', {
        command: 'cat ~/Documents/file.txt',
      });
      assert.ok(result?.startsWith('~/') || result?.startsWith('/'), 'Should extract path');
    });

    it('extracts path from Bash command with ./ prefix', () => {
      const result = extractPathFromInput('Bash', {
        command: 'ls ./src',
      });
      assert.equal(result, './src');
    });

    it('extracts path from Bash command with / prefix', () => {
      const result = extractPathFromInput('Bash', {
        command: 'ls /usr/local/bin',
      });
      assert.equal(result, '/usr/local/bin');
    });

    it('extracts PowerShell-style relative path with .\\ prefix', () => {
      const result = extractPathFromInput('Bash', {
        command: 'Get-Content .\\config.txt',
      });
      assert.equal(result, '.\\config.txt');
    });

    it('extracts Windows-style absolute path with drive letter', () => {
      const result = extractPathFromInput('Bash', {
        command: 'Remove-Item C:\\temp\\foo',
      });
      assert.equal(result, 'C:\\temp\\foo');
    });

    it('extracts path from Bash command with .\\ after quote', () => {
      const result = extractPathFromInput('Bash', {
        command: 'cat ".\\Documents\\file.txt"',
      });
      assert.equal(result, '.\\Documents\\file.txt');
    });

    it('returns null when no path found', () => {
      assert.equal(extractPathFromInput('Read', {}), null);
      assert.equal(extractPathFromInput('Read', { other_field: 'value' }), null);
      assert.equal(extractPathFromInput('Bash', { command: 'echo hello' }), null);
    });

    it('returns null for non-string path values', () => {
      assert.equal(extractPathFromInput('Read', { file_path: 123 }), null);
      assert.equal(extractPathFromInput('Read', { path: null }), null);
      assert.equal(extractPathFromInput('Read', { file_path: undefined }), null);
    });
  });

  describe('isPathInWorkspace', () => {
    const workingDir = '/home/user/project';

    it('returns true for path inside workspace', () => {
      assert.equal(isPathInWorkspace('/home/user/project/src', workingDir), true);
      assert.equal(isPathInWorkspace('/home/user/project/src/index.ts', workingDir), true);
    });

    it('returns true for path equal to workspace', () => {
      assert.equal(isPathInWorkspace('/home/user/project', workingDir), true);
    });

    it('returns false for path outside workspace', () => {
      assert.equal(isPathInWorkspace('/home/user/other', workingDir), false);
      assert.equal(isPathInWorkspace('/etc/passwd', workingDir), false);
    });

    it('returns false for path that starts with workspace but is outside', () => {
      assert.equal(isPathInWorkspace('/home/user/project-other', workingDir), false);
    });

    it('handles relative paths', () => {
      assert.equal(isPathInWorkspace('./src', workingDir), true);
      assert.equal(isPathInWorkspace('src/index.ts', workingDir), true);
    });

    it('handles ~ (home directory) expansion', () => {
      const homeDir = os.homedir();
      const workspaceInHome = path.join(homeDir, 'project');
      assert.equal(isPathInWorkspace('~/project/src', workspaceInHome), true);
      assert.equal(isPathInWorkspace('~/other', workspaceInHome), false);
    });

    it('returns false for empty inputs', () => {
      assert.equal(isPathInWorkspace('', workingDir), false);
      assert.equal(isPathInWorkspace('/some/path', ''), false);
      assert.equal(isPathInWorkspace('', ''), false);
    });

    it('treats application directories outside cwd as outside the workspace', () => {
      const homeDir = os.homedir();
      const agentsDir = path.join(homeDir, '.agents');
      assert.equal(isPathInWorkspace('~/.agents', workingDir), false);
      assert.equal(isPathInWorkspace('~/.agents/sessions', workingDir), false);
      assert.equal(isPathInWorkspace(path.join(agentsDir, 'config.json'), workingDir), false);
      assert.equal(isPathInWorkspace('~/.zerone', workingDir), false);
      assert.equal(isPathInWorkspace('~/.openagent/config.json', workingDir), false);
    });

    it('returns true for system temporary directories and rejects traversal/prefix tricks', () => {
      assert.equal(isPathInWorkspace('/tmp', workingDir), true);
      assert.equal(isPathInWorkspace('/tmp/notice-sync.log', workingDir), true);
      assert.equal(isPathInWorkspace('/private/tmp/notice-sync.log', workingDir), true);
      assert.equal(isPathInWorkspace(path.join(os.tmpdir(), 'notice-sync.log'), workingDir), true);
      assert.equal(isPathInWorkspace('/tmp/../etc/passwd', workingDir), false);
      assert.equal(isPathInWorkspace('/tmp-other/notice-sync.log', workingDir), false);
      assert.equal(isPathInWorkspace('/tmp/other/secret', '/tmp/sandbox'), false);
    });
  });

  describe('SessionApprovedRegistry', () => {
    const testSessionId = 'test-session-123';

    beforeEach(() => {
      SessionApprovedRegistry.clear(testSessionId);
    });

    afterEach(() => {
      SessionApprovedRegistry.clear(testSessionId);
    });

    it('starts with no approvals', () => {
      assert.equal(SessionApprovedRegistry.isApproved(testSessionId, 'high'), false);
      assert.equal(SessionApprovedRegistry.isApproved(testSessionId, 'medium'), false);
      assert.equal(SessionApprovedRegistry.isApproved(testSessionId, 'low'), false);
    });

    it('approve adds risk level', () => {
      SessionApprovedRegistry.approve(testSessionId, 'high');
      assert.equal(SessionApprovedRegistry.isApproved(testSessionId, 'high'), true);
      assert.equal(SessionApprovedRegistry.isApproved(testSessionId, 'medium'), false);
    });

    it('supports multiple risk levels', () => {
      SessionApprovedRegistry.approve(testSessionId, 'high');
      SessionApprovedRegistry.approve(testSessionId, 'low');
      assert.equal(SessionApprovedRegistry.isApproved(testSessionId, 'high'), true);
      assert.equal(SessionApprovedRegistry.isApproved(testSessionId, 'low'), true);
      assert.equal(SessionApprovedRegistry.isApproved(testSessionId, 'medium'), false);
    });

    it('clear removes all approvals', () => {
      SessionApprovedRegistry.approve(testSessionId, 'high');
      SessionApprovedRegistry.approve(testSessionId, 'low');
      SessionApprovedRegistry.clear(testSessionId);
      assert.equal(SessionApprovedRegistry.isApproved(testSessionId, 'high'), false);
      assert.equal(SessionApprovedRegistry.isApproved(testSessionId, 'low'), false);
    });

    it('isolates approvals between sessions', () => {
      const session1 = 'session-1';
      const session2 = 'session-2';

      SessionApprovedRegistry.approve(session1, 'high');
      assert.equal(SessionApprovedRegistry.isApproved(session1, 'high'), true);
      assert.equal(SessionApprovedRegistry.isApproved(session2, 'high'), false);

      SessionApprovedRegistry.clear(session1);
      SessionApprovedRegistry.clear(session2);
    });

    it('get returns same set for same session', () => {
      const set1 = SessionApprovedRegistry.get(testSessionId);
      set1.add('high');
      const set2 = SessionApprovedRegistry.get(testSessionId);
      assert.equal(set2.has('high'), true, 'Set should persist across get calls');
    });
  });
});
