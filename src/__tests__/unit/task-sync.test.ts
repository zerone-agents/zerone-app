/**
 * Unit tests for SDK task sync debounce behavior.
 *
 * - syncSdkTasks: leading-edge flush + debounce for subsequent calls
 * - flushPendingTaskSyncs: immediately persists pending todos
 *
 * Run with:
 *   ELECTRON_RUN_AS_NODE=1 ./node_modules/.bin/electron ./node_modules/tsx/dist/cli.mjs --test src/__tests__/unit/task-sync.test.ts
 */

import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import path from 'path';
import os from 'os';
import fs from 'fs';

import {
  closeDb,
  createSession,
  getTasksBySession,
  syncSdkTasks,
  flushPendingTaskSyncs,
  expireTerminalSdkTasks,
} from '../../lib/db';
import { shouldApplyTodoFetchResult, shouldClearTodosOnNextTurn } from '../../lib/todo-panel-state';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zerone-task-sync-'));
process.env.ZERONE_DATA_DIR = tmpDir;

before(() => {
  closeDb();
});

after(() => {
  closeDb();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

function taskTitles(sessionId: string): string[] {
  return getTasksBySession(sessionId).map((t) => t.title);
}

function taskStatuses(sessionId: string): string[] {
  return getTasksBySession(sessionId).map((t) => t.status);
}

describe('syncSdkTasks', () => {
  it('clears a non-empty completed todo list on the next turn only', () => {
    assert.equal(shouldClearTodosOnNextTurn([]), false);
    assert.equal(shouldClearTodosOnNextTurn([{ status: 'completed' }]), true);
    assert.equal(shouldClearTodosOnNextTurn([
      { status: 'completed' },
      { status: 'pending' },
    ]), false);
    assert.equal(shouldClearTodosOnNextTurn([{ status: 'cancelled' }]), true);
    assert.equal(shouldClearTodosOnNextTurn([
      { status: 'completed' },
      { status: 'cancelled' },
    ]), true);
  });

  it('expires terminal SDK tasks at the next query boundary without deleting active tasks', () => {
    const terminalSession = createSession('task-sync-terminal-expiry');
    syncSdkTasks(terminalSession.id, [
      { id: '1', content: 'Done', status: 'completed' },
      { id: '2', content: 'Skipped', status: 'cancelled' },
    ]);

    assert.equal(expireTerminalSdkTasks(terminalSession.id), true);
    assert.deepEqual(getTasksBySession(terminalSession.id), []);

    const activeSession = createSession('task-sync-active-retained');
    syncSdkTasks(activeSession.id, [
      { id: '1', content: 'Done', status: 'completed' },
      { id: '2', content: 'Next', status: 'pending' },
    ]);

    assert.equal(expireTerminalSdkTasks(activeSession.id), false);
    assert.deepEqual(taskTitles(activeSession.id), ['Done', 'Next']);
  });

  it('cancels pending SDK task writes when terminal tasks expire', async () => {
    const session = createSession('task-sync-expiry-cancels-pending');
    syncSdkTasks(session.id, [{ id: '1', content: 'Done', status: 'completed' }]);
    syncSdkTasks(session.id, [{ id: '1', content: 'Done later', status: 'completed' }]);

    assert.equal(expireTerminalSdkTasks(session.id), true);
    await new Promise((resolve) => setTimeout(resolve, 700));

    assert.deepEqual(getTasksBySession(session.id), []);
  });

  it('uses the latest pending SDK state before deciding whether tasks expired', async () => {
    const becameActive = createSession('task-sync-expiry-latest-active');
    syncSdkTasks(becameActive.id, [{ id: '1', content: 'Old done state', status: 'completed' }]);
    syncSdkTasks(becameActive.id, [{ id: '1', content: 'New active state', status: 'in_progress' }]);

    assert.equal(expireTerminalSdkTasks(becameActive.id), false);
    assert.deepEqual(taskTitles(becameActive.id), ['New active state']);

    const becameTerminal = createSession('task-sync-expiry-latest-terminal');
    syncSdkTasks(becameTerminal.id, [{ id: '1', content: 'Old active state', status: 'in_progress' }]);
    syncSdkTasks(becameTerminal.id, [{ id: '1', content: 'New done state', status: 'completed' }]);

    assert.equal(expireTerminalSdkTasks(becameTerminal.id), true);
    assert.deepEqual(getTasksBySession(becameTerminal.id), []);
  });

  it('rejects task fetches started before a TodoList turn reset', () => {
    assert.equal(shouldApplyTodoFetchResult(3, 3), true);
    assert.equal(shouldApplyTodoFetchResult(3, 4), false);
  });

  it('flushes immediately on the first call', () => {
    const session = createSession('task-sync-leading');

    syncSdkTasks(session.id, [
      { id: '1', content: 'First todo', status: 'pending' },
    ]);

    assert.deepEqual(taskTitles(session.id), ['First todo']);
  });

  it('debounces subsequent calls within the window', async () => {
    const session = createSession('task-sync-debounce');

    syncSdkTasks(session.id, [
      { id: '1', content: 'First', status: 'pending' },
    ]);
    syncSdkTasks(session.id, [
      { id: '1', content: 'First updated', status: 'in_progress' },
      { id: '2', content: 'Second', status: 'pending' },
    ]);

    // First flush happened immediately, but the second burst is still pending
    assert.deepEqual(taskTitles(session.id), ['First']);

    // Wait for the debounce timer to fire
    await new Promise((resolve) => setTimeout(resolve, 700));

    assert.deepEqual(taskTitles(session.id), ['First updated', 'Second']);
    assert.deepEqual(taskStatuses(session.id), ['in_progress', 'pending']);
  });

  it('flushPendingTaskSyncs persists pending todos immediately', async () => {
    const session = createSession('task-sync-flush');

    syncSdkTasks(session.id, [
      { id: '1', content: 'A', status: 'pending' },
    ]);
    syncSdkTasks(session.id, [
      { id: '1', content: 'A updated', status: 'completed' },
      { id: '2', content: 'B', status: 'pending' },
    ]);

    assert.deepEqual(taskTitles(session.id), ['A']);

    flushPendingTaskSyncs();

    assert.deepEqual(taskTitles(session.id), ['A updated', 'B']);
    assert.deepEqual(taskStatuses(session.id), ['completed', 'pending']);

    // Make sure the debounce timer does not fire later and overwrite anything
    await new Promise((resolve) => setTimeout(resolve, 700));
    assert.deepEqual(taskTitles(session.id), ['A updated', 'B']);
  });

  it('restarts leading-edge behavior after pending syncs are flushed', async () => {
    const session = createSession('task-sync-restart');

    syncSdkTasks(session.id, [{ id: '1', content: 'One', status: 'pending' }]);
    flushPendingTaskSyncs();
    await new Promise((resolve) => setTimeout(resolve, 50));

    syncSdkTasks(session.id, [{ id: '1', content: 'Two', status: 'pending' }]);

    assert.deepEqual(taskTitles(session.id), ['Two']);

    // Wait for the debounce timer to fire before the test ends
    await new Promise((resolve) => setTimeout(resolve, 700));
  });
});
