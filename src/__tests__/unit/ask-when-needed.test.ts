import assert from 'node:assert/strict';
import { test } from 'node:test';
import { needsConfirmation } from '../../lib/ask-when-needed';
import { restoreNewChatPermissionProfile } from '../../lib/new-chat-agent-config';
import { createCanUseToolHandler, SessionApprovedRegistry } from '../../lib/permission-policy';
import { createSession, getPermissionRequest } from '../../lib/db';
import { resolvePendingPermission } from '../../lib/permission-registry';
import type { PermissionProfile } from '../../types';

const cwd = process.cwd();

test('asks for sensitive names and Git control paths, including Windows paths', () => {
  for (const file_path of [
    '.env', 'config/.ENV.local', '.git/config', 'C:\\project\\.git\\HEAD',
    '.ssh/id_rsa', 'id_ed25519_work', 'id_ecdsa.bak', '.aws/credentials',
  ]) {
    assert.equal(needsConfirmation('Read', { file_path }, cwd), true, file_path);
  }
  for (const file_path of ['.env.example', '.env.sample', '.env.template', 'id_rsa.pub', '../docs/file', '.github/workflows/test.yml']) {
    assert.equal(needsConfirmation('Write', { file_path }, cwd), false, file_path);
  }
  assert.equal(needsConfirmation('ExitPlanMode', {}, cwd), true);
  assert.equal(needsConfirmation('AskUserQuestion', {}, cwd), false);
});

test('inspects dangerous operations in compound and nested shell commands', () => {
  for (const command of [
    'ls && sudo -u root /bin/rm -fr build', 'echo ok\nshutdown now',
    'env TEST=1 bash -lc "rm --force --recursive output"', 'systemctl reboot',
    'dd if=file of=/dev/sda', 'mkfs.ext4 /dev/sda', 'rm -rf /tmp/a ../other',
    'rm -rf /tmp/../other', 'cat "./.env.local"', 'echo hi > .git/config',
    'echo $(reboot)', 'echo "$(reboot)"', 'echo `reboot`', 'rm -rf "$TARGET"', 'sudo -n poweroff',
  ]) {
    assert.equal(needsConfirmation('Bash', { command }, cwd), true, command);
  }
  for (const command of [
    'npm run build && npm test', 'cat ../README.md', 'rm -rf /tmp/build /temp/foo',
    'echo "rm -rf build"', 'cat .env.example', 'echo "$HOME"', 'dd of=/dev/null', 'command -v reboot',
  ]) {
    assert.equal(needsConfirmation('Bash', { command }, cwd), false, command);
  }
});

test('re-reads the profile and keeps protected operations out of risk-level grants', async () => {
  const sessionId = createSession('ask-when-needed-test', '', '', cwd).id;
  let requestId = '';
  let profile: PermissionProfile = restoreNewChatPermissionProfile('relaxed');
  assert.equal(profile, 'relaxed');
  let requests = 0;
  const handler = createCanUseToolHandler({
    sessionId, workingDir: cwd, getPermissionProfile: () => profile,
    emitPermissionRequest: event => { requestId = event.permissionRequestId; requests++; },
  });
  SessionApprovedRegistry.approve(sessionId, 'high');
  try {
    assert.equal((await handler({ name: 'mcp__example__tool' }, {})).behavior, 'allow');
    assert.equal(requests, 0);
    for (const name of ['Read', 'ExitPlanMode', 'Bash']) {
      const pending = handler({ name }, name === 'Read' ? { file_path: '.env' } : { command: 'reboot' });
      assert.equal(getPermissionRequest(requestId)?.status, 'pending');
      assert.equal(resolvePendingPermission(requestId, { behavior: 'deny' }), true);
      assert.equal((await pending).behavior, 'deny');
    }
    SessionApprovedRegistry.clear(sessionId);
    const approved = handler({ name: 'Read' }, { file_path: '.env' });
    assert.equal(resolvePendingPermission(requestId, { behavior: 'allow_session' }), true);
    assert.equal((await approved).behavior, 'allow');
    assert.equal(SessionApprovedRegistry.get(sessionId).size, 0);
    profile = 'full_access';
    assert.equal((await handler({ name: 'Read' }, { file_path: '.env' })).behavior, 'allow');
    assert.equal(requests, 4);
  } finally {
    SessionApprovedRegistry.clear(sessionId);
  }
});

test('literal text is not a file access, but redirections and additional commands still are', () => {
  for (const command of [
    'echo .env', 'printf "%s" .env', 'git log --grep=.env', 'git log --grep .env',
    'git --no-pager log --grep=.env', 'git -C . log --grep=.env',
    'git --work-tree=. log --grep=.env',
    'git -C . -c color.ui=false --no-pager log --grep .env',
  ]) {
    assert.equal(needsConfirmation('Bash', { command }, cwd), false, command);
  }
  for (const command of [
    'echo value > .env', 'echo .env 2>> .env.local', 'echo .env < .env',
    'git log --grep=.env -- .env', 'git log --grep=.env --output=.env',
    'git --git-dir=.env log --grep=text', 'git -C . log --grep=.env -- .env', 'git -C .env log --grep=text',
    'git --no-pager show log --grep=.env', 'git -C log show --grep=.env',
    'echo .env && cat .env', 'echo "$(cat .env)"', 'echo .env | tee .env',
    'cat .env', 'echo value > .git/config',
  ]) {
    assert.equal(needsConfirmation('Bash', { command }, cwd), true, command);
  }
});
