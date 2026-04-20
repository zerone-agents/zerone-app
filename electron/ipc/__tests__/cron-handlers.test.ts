import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import Module from 'node:module';
import type { CronStorage } from '../../../../open-agent-sdk-typescript/src/cron/storage';
import type { CronTask } from '../../../../open-agent-sdk-typescript/src/cron/types';

type IpcHandler = (event: unknown, ...args: unknown[]) => unknown;

/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */
const originalLoad = (Module as any)._load;
let handlers: Map<string, IpcHandler>;

describe('registerCronIpcHandlers', () => {
  beforeEach(() => {
    handlers = new Map();
    (Module as any)._load = function loadWithElectronMock(
      request: string,
      parent: NodeJS.Module | null,
      isMain: boolean
    ) {
      if (request === 'electron') {
        return {
          ipcMain: {
            handle: (channel: string, handler: IpcHandler) => {
              handlers.set(channel, handler);
            },
          },
        };
      }

      return originalLoad.apply(this, [request, parent, isMain]);
    };

    delete require.cache[require.resolve('../cron-handlers')];
  });

  afterEach(() => {
    (Module as any)._load = originalLoad;
    delete require.cache[require.resolve('../cron-handlers')];
  });

  it('cron:list returns tasks from storage', async () => {
    const tasks = [task({ id: 'task-1' }), task({ id: 'task-2' })];
    const storage = createStorage({ tasks });
    const { registerCronIpcHandlers } = require('../cron-handlers') as typeof import('../cron-handlers');

    registerCronIpcHandlers(storage);

    const result = await handlers.get('cron:list')?.({});
    assert.deepEqual(result, tasks);
    assert.equal(storage.calls.load, 1);
  });

  it('cron:create calls storage.add with params', async () => {
    const params = {
      cron: '*/10 * * * *',
      prompt: 'create a report',
      recurring: true,
      permanent: false,
    };
    const storage = createStorage({ addResult: 'new-task-id' });
    const { registerCronIpcHandlers } = require('../cron-handlers') as typeof import('../cron-handlers');

    registerCronIpcHandlers(storage);

    const result = await handlers.get('cron:create')?.({}, params);
    assert.equal(result, 'new-task-id');
    assert.deepEqual(storage.calls.add, [params]);
  });

  it('cron:create for recurring task preserves recurring flag', async () => {
    const params = {
      cron: '0 8 * * *',
      prompt: 'daily news',
      recurring: true,
      permanent: false,
    };
    const storage = createStorage({ addResult: 'recurring-id' });
    const { registerCronIpcHandlers } = require('../cron-handlers') as typeof import('../cron-handlers');

    registerCronIpcHandlers(storage);

    const result = await handlers.get('cron:create')?.({}, params);
    assert.equal(result, 'recurring-id');
    assert.deepEqual(storage.calls.add, [params]);
    assert.equal(storage.calls.add[0]?.recurring, true);
  });

  it('cron:create for one-shot task preserves recurring=false', async () => {
    const params = {
      cron: '40 8 17 4 *',
      prompt: 'single reminder',
      recurring: false,
      permanent: false,
    };
    const storage = createStorage({ addResult: 'oneshot-id' });
    const { registerCronIpcHandlers } = require('../cron-handlers') as typeof import('../cron-handlers');

    registerCronIpcHandlers(storage);

    const result = await handlers.get('cron:create')?.({}, params);
    assert.equal(result, 'oneshot-id');
    assert.deepEqual(storage.calls.add, [params]);
    assert.equal(storage.calls.add[0]?.recurring, false);
  });

  it('cron:delete calls storage.remove with the task ID', async () => {
    const storage = createStorage();
    const { registerCronIpcHandlers } = require('../cron-handlers') as typeof import('../cron-handlers');

    registerCronIpcHandlers(storage);

    await handlers.get('cron:delete')?.({}, 'task-to-delete');
    assert.deepEqual(storage.calls.remove, [['task-to-delete']]);
  });

  it('cron:delete removes a recurring task', async () => {
    const storage = createStorage();
    const { registerCronIpcHandlers } = require('../cron-handlers') as typeof import('../cron-handlers');

    registerCronIpcHandlers(storage);

    await handlers.get('cron:delete')?.({}, 'recurring-task');
    assert.deepEqual(storage.calls.remove, [['recurring-task']]);
  });

  it('cron:delete removes a one-shot task', async () => {
    const storage = createStorage();
    const { registerCronIpcHandlers } = require('../cron-handlers') as typeof import('../cron-handlers');

    registerCronIpcHandlers(storage);

    await handlers.get('cron:delete')?.({}, 'oneshot-task');
    assert.deepEqual(storage.calls.remove, [['oneshot-task']]);
  });
});

function createStorage(options: { tasks?: CronTask[]; addResult?: string } = {}): CronStorage & {
  calls: {
    load: number;
    add: Array<Omit<CronTask, 'id' | 'createdAt'>>;
    remove: string[][];
    markFired: Array<{ ids: string[]; firedAt: number }>;
    save: CronTask[][];
  };
} {
  const calls = {
    load: 0,
    add: [] as Array<Omit<CronTask, 'id' | 'createdAt'>>,
    remove: [] as string[][],
    markFired: [] as Array<{ ids: string[]; firedAt: number }>,
    save: [] as CronTask[][],
  };

  return {
    calls,
    load: async () => {
      calls.load++;
      return options.tasks ?? [];
    },
    save: async (tasks: CronTask[]) => {
      calls.save.push(tasks);
    },
    add: async (cronTask: Omit<CronTask, 'id' | 'createdAt'>) => {
      calls.add.push(cronTask);
      return options.addResult ?? 'created-id';
    },
    remove: async (ids: string[]) => {
      calls.remove.push(ids);
    },
    markFired: async (ids: string[], firedAt: number) => {
      calls.markFired.push({ ids, firedAt });
    },
  };
}

function task(overrides: Partial<CronTask> = {}): CronTask {
  return {
    id: 'task',
    cron: '* * * * *',
    prompt: 'prompt',
    createdAt: 1,
    recurring: true,
    permanent: false,
    ...overrides,
  };
}
