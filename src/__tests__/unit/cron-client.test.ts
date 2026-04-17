import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';

// cron-client reads window.electronAPI at call time, so we mock it globally.
// The module uses optional chaining, so setting it to undefined simulates SSR.

const mockTasks = [
  { id: 'task-1', cron: '*/5 * * * *', prompt: 'hello', createdAt: 1704067200000, recurring: true },
  { id: 'task-2', cron: '0 9 * * *', prompt: 'morning', createdAt: 1704153600000, recurring: false },
];

function setupElectronAPI(overrides: Record<string, unknown> = {}) {
  // @ts-expect-error -- test mock
  globalThis.window = {};
  // @ts-expect-error -- partial mock for cron tests
  window.electronAPI = {
    cron: {
      list: async () => [...mockTasks],
      create: async () => 'new-id',
      delete: async () => {},
      onFire: () => () => {},
      ...overrides,
    },
  };
}

function setupNoElectronAPI() {
  // @ts-expect-error -- test mock: window exists but electronAPI is undefined (SSR)
  globalThis.window = {};
}

function teardownWindow() {
  // @ts-expect-error -- test cleanup
  delete globalThis.window;
}

// We import dynamically so the module re-evaluates with the current window mock.
// cron-client is a simple object with arrow functions that read window at call time,
// so a single import is fine as long as window is set before calling methods.

describe('cronClient IPC bridge', () => {
  let cronClient: typeof import('../../lib/cron-client').cronClient;

  beforeEach(async () => {
    // Dynamic import works because cronClient functions read window at call time
    const cronClientModule = await import('../../lib/cron-client');
    cronClient = cronClientModule.cronClient;
  });

  describe('list()', () => {
    it('returns tasks from electronAPI', async () => {
      setupElectronAPI();
      try {
        const result = await cronClient.list();
        assert.deepEqual(result, mockTasks);
      } finally {
        teardownWindow();
      }
    });

    it('returns empty array when electronAPI is undefined (SSR guard)', async () => {
      setupNoElectronAPI();
      try {
        const result = await cronClient.list();
        assert.deepEqual(result, []);
      } finally {
        teardownWindow();
      }
    });
  });

  describe('create()', () => {
    it('calls electronAPI.cron.create with params and returns id', async () => {
      let receivedParams: unknown = null;
      setupElectronAPI({
        create: async (params: unknown) => {
          receivedParams = params;
          return 'generated-id';
        },
      });
      try {
        const params = { cron: '0 * * * *', prompt: 'hourly check' };
        const id = await cronClient.create(params as Parameters<typeof cronClient.create>[0]);
        assert.equal(id, 'generated-id');
        assert.deepEqual(receivedParams, params);
      } finally {
        teardownWindow();
      }
    });

    it('returns empty string when electronAPI is undefined', async () => {
      setupNoElectronAPI();
      try {
        const id = await cronClient.create({ cron: '0 * * * *', prompt: 'test', recurring: true });
        assert.equal(id, '');
      } finally {
        teardownWindow();
      }
    });
  });

  describe('delete()', () => {
    it('calls electronAPI.cron.delete with the correct id', async () => {
      let receivedId: string | null = null;
      setupElectronAPI({
        delete: async (id: string) => {
          receivedId = id;
        },
      });
      try {
        await cronClient.delete('task-42');
        assert.equal(receivedId, 'task-42');
      } finally {
        teardownWindow();
      }
    });

    it('does not throw when electronAPI is undefined', async () => {
      setupNoElectronAPI();
      try {
        // Should resolve without error
        await cronClient.delete('task-42');
      } finally {
        teardownWindow();
      }
    });
  });

  describe('onFire()', () => {
    it('returns an unsubscribe function from electronAPI', () => {
      let unsubscribed = false;
      setupElectronAPI({
        onFire: () => () => {
          unsubscribed = true;
        },
      });
      try {
        const callback = () => {};
        const unsubscribe = cronClient.onFire(callback);
        assert.equal(typeof unsubscribe, 'function');
        unsubscribe();
        assert.equal(unsubscribed, true);
      } finally {
        teardownWindow();
      }
    });

    it('returns a no-op function when electronAPI is undefined', () => {
      setupNoElectronAPI();
      try {
        const callback = () => {};
        const unsubscribe = cronClient.onFire(callback);
        assert.equal(typeof unsubscribe, 'function');
        // Calling it should not throw
        unsubscribe();
      } finally {
        teardownWindow();
      }
    });
  });
});
