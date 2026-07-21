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

  it('broadcasts a cron execution event only to cron topic subscribers', () => {
    const clientA = createMockWebSocket();
    const chatOnlyClient = createMockWebSocket();
    registeredClients.push(clientA, chatOnlyClient);
    registerClient(clientA);
    registerClient(chatOnlyClient);
    handleWebSocketMessage(clientA, { type: 'subscribe', topic: 'cron' });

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

    broadcastCronExecutionChanged(execution);

    assert.equal(received(clientA)[0]?.type, 'cron.execution.changed');
    assert.deepEqual(received(clientA)[0]?.payload, execution);
    assert.equal(received(chatOnlyClient).length, 0);
  });
});
