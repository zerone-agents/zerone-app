import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';

/**
 * useCronTasks is a React hook — we cannot render it with node:test alone.
 * Instead, we test its underlying logic by mocking cronClient and verifying
 * the behavioural contract (load/create/remove flow).
 *
 * The hook's logic is thin: it delegates to cronClient and manages state.
 * We verify:
 *  1. cronClient.list is called on load
 *  2. cronClient.create receives correct params and triggers reload
 *  3. cronClient.delete receives correct id and triggers reload
 *  4. Errors from cronClient are handled gracefully (logged, not thrown)
 */

// ── cronClient mock ─────────────────────────────────────────────
type CronTask = { id: string; cron: string; prompt: string; createdAt: string };
type CreateParams = { cron: string; prompt: string };

function createMockCronClient() {
  const state = {
    tasks: [] as CronTask[],
    createCalls: [] as CreateParams[],
    deleteCalls: [] as string[],
    listCalls: 0,
    shouldThrow: false,
    changedListener: null as (() => void) | null,
  };

  return {
    state,
    client: {
      list: async (): Promise<CronTask[]> => {
        state.listCalls++;
        if (state.shouldThrow) throw new Error('IPC error');
        return [...state.tasks];
      },
      create: async (params: CreateParams): Promise<string> => {
        state.createCalls.push(params);
        const id = `task-${state.createCalls.length}`;
        state.tasks.push({
          id,
          cron: params.cron,
          prompt: params.prompt,
          createdAt: new Date().toISOString(),
        });
        return id;
      },
      delete: async (id: string): Promise<void> => {
        state.deleteCalls.push(id);
        state.tasks = state.tasks.filter((t) => t.id !== id);
      },
      onFire: (cb: (task: CronTask) => void): (() => void) => {
        void cb;
        return () => {};
      },
      onChanged: (cb: () => void): (() => void) => {
        state.changedListener = cb;
        return () => {
          if (state.changedListener === cb) state.changedListener = null;
        };
      },
    },
  };
}

// ── Simulated hook logic (mirrors useCronTasks without React state) ──

async function simulateHookLifecycle(cronClient: ReturnType<typeof createMockCronClient>['client']) {
  // Simplified representation of hook state
  let tasks: CronTask[] = [];
  let loading = true;

  const load = async () => {
    try {
      const result = await cronClient.list();
      tasks = result;
    } catch {
      // hook logs error, does not rethrow
    } finally {
      loading = false;
    }
  };

  const create = async (params: CreateParams) => {
    const id = await cronClient.create(params);
    await load();
    return id;
  };

  const remove = async (id: string) => {
    await cronClient.delete(id);
    await load();
  };

  const unsubscribe = cronClient.onChanged(load);

  return { getTasks: () => tasks, getLoading: () => loading, load, create, remove, unsubscribe };
}

// ── Tests ────────────────────────────────────────────────────────

describe('useCronTasks hook logic', () => {
  let mock: ReturnType<typeof createMockCronClient>;

  beforeEach(() => {
    mock = createMockCronClient();
  });

  it('initial load returns empty array and sets loading to false', async () => {
    const hook = await simulateHookLifecycle(mock.client);
    await hook.load();

    assert.deepEqual(hook.getTasks(), []);
    assert.equal(hook.getLoading(), false);
    assert.equal(mock.state.listCalls, 1);
  });

  it('create calls cronClient.create with correct params and reloads', async () => {
    const hook = await simulateHookLifecycle(mock.client);
    await hook.load(); // initial load

    const id = await hook.create({ cron: '*/5 * * * *', prompt: 'check status' });

    assert.equal(id, 'task-1');
    assert.equal(mock.state.createCalls.length, 1);
    assert.deepEqual(mock.state.createCalls[0], { cron: '*/5 * * * *', prompt: 'check status' });
    // load is called twice: initial + after create
    assert.equal(mock.state.listCalls, 2);
    // tasks reflect the created task after reload
    assert.equal(hook.getTasks().length, 1);
    assert.equal(hook.getTasks()[0].id, 'task-1');
  });

  it('delete calls cronClient.delete with correct id and reloads', async () => {
    const hook = await simulateHookLifecycle(mock.client);
    await hook.load(); // initial load

    // Create a task first
    await hook.create({ cron: '0 9 * * *', prompt: 'morning report' });
    assert.equal(hook.getTasks().length, 1);

    // Delete it
    await hook.remove('task-1');

    assert.equal(mock.state.deleteCalls.length, 1);
    assert.equal(mock.state.deleteCalls[0], 'task-1');
    // load is called: initial + after create + after delete = 3
    assert.equal(mock.state.listCalls, 3);
    assert.equal(hook.getTasks().length, 0);
  });

  it('handles IPC errors gracefully during load', async () => {
    mock.state.shouldThrow = true;
    const hook = await simulateHookLifecycle(mock.client);

    // Should not throw, tasks remain empty
    await hook.load();

    assert.deepEqual(hook.getTasks(), []);
    assert.equal(hook.getLoading(), false);
  });

  it('create returns the new task id from cronClient', async () => {
    const hook = await simulateHookLifecycle(mock.client);
    await hook.load();

    const id1 = await hook.create({ cron: '*/10 * * * *', prompt: 'first' });
    const id2 = await hook.create({ cron: '0 * * * *', prompt: 'second' });

    assert.equal(id1, 'task-1');
    assert.equal(id2, 'task-2');
    assert.equal(hook.getTasks().length, 2);
  });

  it('delete of non-existent id does not throw and still reloads', async () => {
    const hook = await simulateHookLifecycle(mock.client);
    await hook.load();

    // Deleting a task that doesn't exist
    await hook.remove('non-existent');

    assert.equal(mock.state.deleteCalls[0], 'non-existent');
    assert.equal(mock.state.listCalls, 2); // initial + after delete
  });

  it('refreshes task state after a cron.task.changed event', async () => {
    const hook = await simulateHookLifecycle(mock.client);
    await hook.load();
    mock.state.tasks = [{
      id: 'task-from-server',
      cron: '0 9 * * *',
      prompt: 'fresh snapshot',
      createdAt: new Date().toISOString(),
    }];

    mock.state.changedListener?.();
    await Promise.resolve();
    await Promise.resolve();

    assert.equal(mock.state.listCalls, 2);
    assert.equal(hook.getTasks()[0]?.id, 'task-from-server');
    hook.unsubscribe();
  });
});
