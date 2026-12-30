import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import type { WebSocket } from 'ws';
import {
  broadcastCronExecutionChanged,
  cleanupClient,
  handleWebSocketMessage,
  registerClient,
} from '../../lib/ws-server';
import type { CronExecution } from '../../types';
import { getDb } from '../../lib/db/connection';
import { StreamGenerationStore } from '../../lib/db/stream-generations';

function createMockWebSocket(): WebSocket {
  const sent: string[] = [];
  return {
    readyState: 1,
    send: (data: string) => sent.push(data),
    on: () => undefined,
    terminate: () => undefined,
    close: () => undefined,
    _sent: sent,
  } as unknown as WebSocket;
}

function received(ws: WebSocket): Array<Record<string, unknown>> {
  return (ws as unknown as { _sent: string[] })._sent.map((message) => JSON.parse(message));
}

describe('runtime websocket', () => {
  const registeredClients: WebSocket[] = [];

  afterEach(() => {
    for (const ws of registeredClients) cleanupClient(ws);
    registeredClients.length = 0;
  });

  it('routes control inventories without enabling legacy snapshots and cleans up on disconnect', () => {
    const db = getDb();
    db.prepare("INSERT OR IGNORE INTO chat_sessions(id) VALUES ('control-route')").run();
    const store = new StreamGenerationStore(db);
    const ws = createMockWebSocket();
    registeredClients.push(ws);
    registerClient(ws);
    handleWebSocketMessage(ws, { type: 'stream.control-subscribe', protocolVersion: 2, sessionIds: ['control-route'] });
    store.registerStreamGeneration('control-route', 'a', 1);
    handleWebSocketMessage(ws, { type: 'subscribe', sessionId: 'control-route' });
    store.markGenerationTerminal('control-route', 'a', 10);
    assert.deepEqual(received(ws).map(m => m.inventoryRevision), [0, 1, 2]);
    cleanupClient(ws);
    store.registerStreamGeneration('control-route', 'b', 2);
    assert.equal(received(ws).length, 3);

    const fresh = createMockWebSocket();
    registeredClients.push(fresh);
    registerClient(fresh);
    handleWebSocketMessage(fresh, { type: 'subscribe', sessionId: 'control-route' });
    assert.deepEqual(received(fresh), [], 'removed protocol cannot activate a snapshot subscription');
    handleWebSocketMessage(fresh, { type: 'stream.control-subscribe', protocolVersion: 2, sessionIds: ['control-route'] });
    assert.deepEqual(received(fresh).map(message => message.type), ['stream.generation-inventory']);
    assert.equal(received(fresh)[0].inventoryRevision, 3);
  });

  it('broadcasts a cron execution event only to cron topic subscribers', () => {
    const clientA = createMockWebSocket();
    const chatOnlyClient = createMockWebSocket();
    registeredClients.push(clientA, chatOnlyClient);
    registerClient(clientA);
    registerClient(chatOnlyClient);
    handleWebSocketMessage(clientA, { type: 'subscribe', topic: 'cron' });
    // Neither direction may mix potentially unbounded topic traffic into a control connection.
    handleWebSocketMessage(clientA, { type: 'stream.control-subscribe', protocolVersion: 2, sessionIds: [] });
    handleWebSocketMessage(chatOnlyClient, { type: 'stream.control-subscribe', protocolVersion: 2, sessionIds: [] });
    handleWebSocketMessage(chatOnlyClient, { type: 'subscribe', topic: 'cron' });

    const execution: CronExecution = {
      id: 'execution-1',
      cron_task_id: 'task-1',
      session_id: 'session-1',
      prompt: 'Run the task',
      status: 'running',
      output: null,
      error: null,
      skip_reason: null,
      started_at: '2026-07-20T00:00:00.000Z',
      completed_at: null,
      scheduled_fire_time: 1_774_137_600_000,
    };

    // Self-initialize the cron table row so broadcast ownership checks are deterministic.
    const db = getDb();
    db.prepare(`INSERT OR IGNORE INTO cron_tasks (id, cron, prompt, created_at) VALUES ('task-1', '* * * * *', 'Run the task', ?)`)
      .run(Date.now());
    broadcastCronExecutionChanged(execution);

    assert.equal(received(clientA)[0]?.type, 'cron.execution.changed');
    assert.deepEqual(received(clientA)[0]?.payload, execution);
    assert.equal(received(chatOnlyClient).length, 0);

    // Missing task rows and ownership-query failures are skipped, never broadcast unfiltered.
    const beforeMissing = received(clientA).length;
    broadcastCronExecutionChanged({ ...execution, id: 'missing-execution', cron_task_id: 'missing-task' });
    assert.equal(received(clientA).length, beforeMissing);

    db.exec('ALTER TABLE cron_tasks RENAME TO cron_tasks_broadcast_test_backup');
    try {
      broadcastCronExecutionChanged(execution);
      assert.equal(received(clientA).length, beforeMissing);
    } finally {
      db.exec('ALTER TABLE cron_tasks_broadcast_test_backup RENAME TO cron_tasks');
    }
  });
});
