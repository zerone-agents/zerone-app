import assert from 'node:assert/strict';
import test from 'node:test';
import type { BaseChannelAdapter } from '../../lib/bridge/channel-adapter';
import { handleCommand } from '../../lib/bridge/bridge-manager/handle-command';
import { forwardPermissionRequest } from '../../lib/bridge/permission-broker';
import { createSession } from '../../lib/db';
import { createCanUseToolHandler, SessionApprovedRegistry } from '../../lib/permission-policy';
import { rejectPendingPermissionsForSession } from '../../lib/permission-registry';

for (const profile of ['relaxed', 'default'] as const) {
  test(`manual IM session grant reports the effective scope for ${profile}`, async t => {
    const sessionId = createSession('bridge permissions', '', '', process.cwd(), 'code', '', profile).id;
    t.after(() => {
      rejectPendingPermissionsForSession(sessionId);
      SessionApprovedRegistry.clear(sessionId);
    });
    const address = { channelType: 'qq', chatId: 'test-chat' };
    let id = '';
    const handler = createCanUseToolHandler({
      sessionId, workingDir: process.cwd(), getPermissionProfile: () => profile,
      emitPermissionRequest: event => { id = event.permissionRequestId; },
    });
    const pending = handler({ name: 'Write' }, { file_path: '.env' });
    assert.ok(id);
    const replies: string[] = [];
    const adapter = {
      channelType: address.channelType,
      async send(message: { text: string }) { replies.push(message.text); return { ok: true, messageId: 'prompt' }; },
    } as unknown as BaseChannelAdapter;
    await forwardPermissionRequest({
      adapter, address, sessionId, permissionRequestId: id, toolName: 'Write', toolInput: { file_path: '.env' },
    });
    assert.equal(replies[0].includes('/perm allow_session'), profile === 'default');
    const text = '/perm allow_session ' + id;
    await handleCommand(adapter, { address, text, messageId: 'test', timestamp: Date.now() }, text);
    assert.match(replies[1], profile === 'relaxed' ? /this (request|operation) only/i : /session/i);
    assert.equal((await pending).behavior, 'allow');
    assert.equal(SessionApprovedRegistry.isApproved(sessionId, 'high'), profile === 'default');
  });
}
