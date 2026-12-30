import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { decideAutomaticShutdown } from '../../../electron/shutdown-auto-decision';
import { ShutdownCoordinator } from '../../../electron/shutdown-coordinator';

const root = process.cwd();
const mainSource = readFileSync(join(root, 'electron/main.ts'), 'utf8');

const eligibleA = {
  processId: 'p1', sessionId: 's-a', generationId: 'g-a',
  eligibleForAutoResume: true, blockReason: null,
};
const unsafeB = {
  processId: 'p1', sessionId: 's-b', generationId: 'g-b',
  eligibleForAutoResume: false, blockReason: 'USER_CANCELLED',
};
const pendingC = {
  processId: 'p1', sessionId: 's-c', generationId: 'g-c',
  eligibleForAutoResume: false, blockReason: 'PENDING_PERMISSION',
};

test('CEO policy: all eligible safe tasks approved by default, unsafe ones never approved or vetoed', () => {
  const decision = decideAutomaticShutdown([eligibleA, unsafeB, pendingC]);
  assert.equal(decision.action, 'confirm');
  assert.equal(decision.allowAutoResume, true);
  assert.deepEqual(decision.approvedKeys, [
    { processId: 'p1', sessionId: 's-a', generationId: 'g-a' },
  ]);
  // A veto is a user decision; automatic safety classification must not fake one.
  assert.deepEqual(decision.vetoedKeys, []);
});

test('CEO policy: empty candidate list still confirms immediately with auto-resume armed', () => {
  const decision = decideAutomaticShutdown([]);
  assert.equal(decision.action, 'confirm');
  assert.equal(decision.allowAutoResume, true);
  assert.deepEqual(decision.approvedKeys, []);
});

test('CEO policy: coordinated restart completes without any confirmation UI or wait', async () => {
  const sentPayloads: Array<{
    approvedGenerationKeys?: unknown;
    vetoedGenerationKeys?: unknown;
    allowAutoResume?: boolean;
  }> = [];
  let restarts = 0;
  let servicesStopped = 0;
  const coordinator = new ShutdownCoordinator({
    createId: () => 'sd-no-confirm',
    getAppVersion: () => '2.5.1',
    confirmShutdown: async () => decideAutomaticShutdown([eligibleA, unsafeB]),
    confirmProceedWithoutAutoResume: async () => 'proceed',
    sendShutdownRequest: async (payload) => {
      sentPayloads.push(payload);
      return { drained: true, intentPersisted: true };
    },
    sendShutdownAbort: async () => { throw new Error('must not abort'); },
    stopServices: async () => { servicesStopped += 1; },
    onEnterExiting: () => {},
    executeQuit: () => {},
    executeRestart: () => { restarts += 1; },
    executeUpdateInstall: () => {},
  });

  const outcome = await coordinator.requestShutdown({ source: 'app:restart', intent: 'restart' });
  assert.equal(outcome.intent, 'restart');
  assert.ok(!outcome.aborted);
  assert.equal(restarts, 1);
  assert.equal(servicesStopped, 1);
  assert.equal(sentPayloads.length, 1);
  const sentPayload = sentPayloads[0];
  assert.deepEqual(sentPayload.approvedGenerationKeys, [
    { processId: 'p1', sessionId: 's-a', generationId: 'g-a' },
  ]);
  assert.deepEqual(sentPayload.vetoedGenerationKeys, []);
  assert.equal(sentPayload.allowAutoResume, true);
});

test('main process exit paths never open or wait on the shutdown prompt broker', () => {
  const confirmBlock = mainSource.slice(
    mainSource.indexOf('confirmShutdown: async'),
    mainSource.indexOf('sendShutdownRequest:'),
  );
  assert.ok(confirmBlock.includes('decideAutomaticShutdownForAccount({'));
  assert.ok(confirmBlock.includes('getAccountKey: getTrustedAccountKey'));
  assert.ok(confirmBlock.includes('fetchCandidates: fetchShutdownCandidates'));
  assert.ok(!confirmBlock.includes('shutdownPromptBroker.requestConfirm'), 'no confirm dialog on exit');
  assert.ok(!confirmBlock.includes('shutdownPromptBroker.requestProceed'), 'no proceed dialog on exit');
  assert.ok(!confirmBlock.includes('mainWindow.show()'), 'exit must not raise a window for confirmation');
  assert.ok(confirmBlock.includes("confirmProceedWithoutAutoResume: async () => 'proceed'"));
  // All four entry points still go through the single coordinated shutdown.
  assert.match(mainSource, /source: 'tray\.quit', intent: 'quit'/);
  assert.match(mainSource, /source: 'app:restart', intent: 'restart'/);
  assert.match(mainSource, /source: 'updater:install', intent: 'update_install'/);
  assert.match(mainSource, /source: 'before-quit', intent: 'quit'/);
});
