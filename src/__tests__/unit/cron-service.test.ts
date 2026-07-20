import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { CronTask } from '@zerone-agent/open-agent-sdk';
import type { WebSocket } from 'ws';
import {
  cleanupClient,
  handleWebSocketMessage,
  registerClient,
} from '../../lib/ws-server';

/* eslint-disable @typescript-eslint/no-require-imports */
const { CronService } = require('../../lib/cron/cron-service') as typeof import('../../lib/cron/cron-service');
const { CronRuntime } = require('../../lib/cron/cron-runtime') as typeof import('../../lib/cron/cron-runtime');

describe('CronService', () => {
  it('uses an injected runtime as its API facade', () => {
    const runtime = new CronRuntime();
    const service = new CronService(runtime);

    assert.equal(
      (service as unknown as { runtime?: unknown }).runtime,
      runtime,
    );
  });

  it('publishes task mutations through the runtime WebSocket', async () => {
    const task: CronTask = {
      id: 'task-1',
      cron: '* * * * *',
      prompt: 'run',
      createdAt: 1,
      recurring: true,
    };
    const runtime = {
      start: async () => undefined,
      storage: {
        add: async () => task.id,
        load: async () => [task],
      },
      wake: () => undefined,
    } as unknown as InstanceType<typeof CronRuntime>;
    const sent: string[] = [];
    const ws = {
      readyState: 1,
      send: (data: string) => sent.push(data),
      on: () => undefined,
      terminate: () => undefined,
      close: () => undefined,
    } as unknown as WebSocket;
    registerClient(ws);
    handleWebSocketMessage(ws, { type: 'subscribe', topic: 'cron' });

    try {
      const service = new CronService(runtime);
      await service.createTask({ cron: task.cron, prompt: task.prompt, recurring: true });

      assert.deepEqual(JSON.parse(sent[0]), {
        type: 'cron.task.changed',
        payload: task,
      });
    } finally {
      cleanupClient(ws);
    }
  });
});
