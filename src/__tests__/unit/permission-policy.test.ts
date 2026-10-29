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
  inspectRelaxedBashPaths,
  createCanUseToolHandler,
  shouldAutoApproveTool,
  SessionApprovedRegistry,
  TOOL_RISK_LEVELS,
} from '../../lib/permission-policy';
import {
  registerPendingPermission,
  rejectPendingPermissionsForSession,
} from '../../lib/permission-registry';

describe('permission-policy', () => {
  describe('relaxed Bash path exceptions', () => {
    const workspace = process.cwd();
    it('accepts the requested directories and their descendants', () => {
      for (const target of ['/tmp', '~/.zerone/test', '~/.agents/test']) {
        assert.deepEqual(inspectRelaxedBashPaths(`ls ${target}`, workspace), { trusted: true, outsidePath: null });
      }
    });
    it('checks every operand and directory boundaries', () => {
      assert.equal(inspectRelaxedBashPaths('cp /tmp/a /etc/passwd', workspace)?.outsidePath, '/etc/passwd');
      assert.equal(inspectRelaxedBashPaths('ls /tmp-other', workspace)?.trusted, false);
      const homeIsInTmp = fs.realpathSync(os.homedir()).startsWith(fs.realpathSync('/tmp') + path.sep);
      assert.equal(inspectRelaxedBashPaths('ls ~/.agents-other', workspace)?.trusted, homeIsInTmp);
    });
    it('does not grant exceptions to dynamic or complex shell syntax', () => {
      for (const command of ['ls /tmp/$NAME', 'ls /tmp/a; rm /etc/x', 'cat /tmp/*', 'python /tmp/x.py', 'ls "/tmp/a b"']) {
        assert.equal(inspectRelaxedBashPaths(command, workspace), null);
      }
    });
    it('rejects symlinks to outside paths and dangling symlinks', () => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'permission-symlink-'));
      try {
        fs.symlinkSync('/etc', path.join(dir, 'outside'));
        fs.symlinkSync('/nonexistent-outside-permission-test', path.join(dir, 'dangling'));
        assert.equal(inspectRelaxedBashPaths(`ls ${dir}/outside/passwd`, workspace)?.trusted, false);
        assert.equal(inspectRelaxedBashPaths(`ls ${dir}/dangling/file`, workspace), null);
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    });
    it('integrates with the handler for allowed and mixed paths', async () => {
      let requests = 0;
      const sessionId = 'relaxed-path-handler-test';
      const handler = createCanUseToolHandler({ sessionId, workingDir: workspace, getPermissionProfile: () => 'relaxed', emitPermissionRequest: () => { requests++; } });
      assert.equal((await handler({ name: 'Bash' }, { command: 'ls /tmp' })).behavior, 'allow');
      assert.equal(requests, 0);
      const pending = handler({ name: 'Bash' }, { command: 'cp /tmp/file /etc/file' });
      assert.equal(requests, 1);
      rejectPendingPermissionsForSession(sessionId);
      assert.equal((await pending).behavior, 'deny');
    });
  });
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
  });

  describe('shouldAutoApproveTool', () => {
    it('gives default the previous relaxed low and medium risk policy', () => {
      assert.equal(shouldAutoApproveTool('default', 'Read', 'low', false), true);
      assert.equal(shouldAutoApproveTool('default', 'Edit', 'medium', false), true);
      assert.equal(shouldAutoApproveTool('default', 'Write', 'high', false), false);
    });

    it('auto-approves built-in tools other than Bash in relaxed mode', () => {
      assert.equal(shouldAutoApproveTool('relaxed', 'Write', 'high', false), true);
      assert.equal(shouldAutoApproveTool('relaxed', 'Task', 'high', false), true);
    });

    it('does not treat app-specific tools as SDK built-ins', () => {
      assert.equal(shouldAutoApproveTool('relaxed', 'RemoteTrigger', 'high', false), false);
    });

    it('keeps Bash risk handling unchanged in relaxed mode', () => {
      assert.equal(shouldAutoApproveTool('relaxed', 'Bash', 'low', false), true);
      assert.equal(shouldAutoApproveTool('relaxed', 'Bash', 'medium', false), true);
      assert.equal(shouldAutoApproveTool('relaxed', 'Bash', 'high', false), false);
    });

    it('requires approval for paths outside cwd in default and relaxed modes', () => {
      assert.equal(shouldAutoApproveTool('default', 'Read', 'low', true), false);
      assert.equal(shouldAutoApproveTool('relaxed', 'Write', 'high', true), false);
      assert.equal(shouldAutoApproveTool('relaxed', 'Bash', 'low', true), false);
    });

    it('keeps full access unrestricted outside cwd', () => {
      assert.equal(shouldAutoApproveTool('full_access', 'Write', 'high', true), true);
      assert.equal(shouldAutoApproveTool('full_access', 'Bash', 'high', true), true);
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
