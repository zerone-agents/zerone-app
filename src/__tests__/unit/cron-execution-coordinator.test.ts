import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import Database from 'better-sqlite3';
import type { CronTask } from '@zerone-agent/agent-sdk';
import {
  claimCronExecution,
  closeDb,
  createCronExecution,
  createExecutionIfNotExists,
  createProvider,
  getCronExecution,
  getDb,
  markCronExecutionInterrupted,
  recoverInterruptedCronExecutions,
  setCronTaskValidationError,
  updateCronExecution,
  upsertProviderPreset,
} from '@/lib/db';
import {
  CronExecutionCoordinator,
  SYSTEM_SLEEP_INTERRUPTED_REASON,
  type CronHeadlessExecutor,
} from '@/lib/cron/execution-coordinator';
import { executeHeadless } from '@/lib/cron/headless-executor';
import { getStreamRegistry } from '@/lib/stream-registry';
import type { AgentRuntimeEvent } from '@/types';

let dataDir: string | undefined;

afterEach(() => {
  getStreamRegistry().dispose();
  closeDb();
  if (dataDir) {
    fs.rmSync(dataDir, { recursive: true, force: true });
    dataDir = undefined;
  }
});

function useTemporaryDatabase(): void {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zerone-cron-execution-'));
  process.env.ZERONE_DATA_DIR = dataDir;
}

function useTemporaryDatabaseWithProvider(): void {
  useTemporaryDatabase();
  upsertProviderPreset({
    key: 'coordinator-preset',
    name: 'Coordinator Provider',
    protocol: 'openai',
    auth_style: 'api_key',
    base_url: 'https://coordinator.invalid/v1',
    default_models_json: JSON.stringify([
      { modelId: 'model', selectionId: 'model', displayName: 'Model' },
    ]),
    synced_at: new Date().toISOString(),
  });
  createProvider({
    name: 'Coordinator Provider',
    protocol: 'openai',
    base_url: 'https://coordinator.invalid/v1',
    api_key: 'sk-test-coordinator',
    preset_key: 'coordinator-preset',
    is_builtin: 0,
  });
  const provider = getDb().prepare('SELECT id FROM api_providers WHERE name = ?').get('Coordinator Provider') as { id: string };
  getDb().prepare('UPDATE api_providers SET id = ? WHERE id = ?').run('provider', provider.id);
}

const task: CronTask = {
  id: 'task-1',
  cron: '* * * * *',
  prompt: 'run',
  createdAt: 0,
};

function deferredExecutor(): CronHeadlessExecutor & {
  calls: number;
  resolve: (result: { output: string }) => void;
} {
  let resolve!: (result: { output: string }) => void;
  const promise = new Promise<{ output: string }>((resolvePromise) => {
    resolve = resolvePromise;
  });
  const executor = (() => {
    executor.calls += 1;
    return promise;
  }) as unknown as CronHeadlessExecutor & {
    calls: number;
    resolve: (result: { output: string }) => void;
  };
  executor.calls = 0;
  executor.resolve = resolve;
  return executor;
}

const neverEndingExecutor: CronHeadlessExecutor = () => new Promise(() => {});

describe('cron execution coordination', () => {
  it('returns an immutable pending claim while execution runs, then waits for completion', async () => {
    useTemporaryDatabase();
    const executor = deferredExecutor();
    const coordinator = new CronExecutionCoordinator({ executor, publish: () => {} });
    const claim = await coordinator.enqueue(task, 1234);
    assert.equal(claim.status, 'pending');
    assert.equal(getCronExecution(claim.id)?.status, 'running');
    let completed = false;
    const completion = coordinator.waitForExecution(claim.id).then(() => { completed = true; });
    await Promise.resolve();
    assert.equal(completed, false);
    const skipped = await coordinator.enqueue(task, 1235);
    assert.equal(skipped.status, 'skipped');
    const duplicate = await coordinator.enqueue(task, 1234);
    assert.equal(duplicate.id, claim.id);
    executor.resolve({ output: 'done' });
    await completion;
    assert.equal(getCronExecution(claim.id)?.status, 'succeeded');
    assert.equal(claim.status, 'pending');
    await coordinator.stop({ drainMs: 0 });
  });
  it('persists manual enqueue without consuming a scheduled occurrence', async () => {
    useTemporaryDatabase();
    const coordinator = new CronExecutionCoordinator({ executor: async () => ({ output: 'done' }), publish: () => {} });
    const claim = await coordinator.enqueue(task, 1234, 'manual');
    assert.equal(claim.scheduled_fire_time, null);
    await coordinator.waitForExecution(claim.id);
    const next = await coordinator.enqueue(task, 1234, 'manual');
    assert.notEqual(next.id, claim.id);
    await coordinator.stop({ drainMs: 100 });
  });
  it('waits for the registered chat runtime after the API acknowledges startup', async () => {
    useTemporaryDatabaseWithProvider();
    const executionId = createCronExecution(task.id, null, task.prompt);
    const registry = getStreamRegistry();
    const originalFetch = globalThis.fetch;
    let runtimeController: ReadableStreamDefaultController<AgentRuntimeEvent> | undefined;
    let acknowledgeStarted!: () => void;
    const acknowledged = new Promise<void>((resolve) => {
      acknowledgeStarted = resolve;
    });

    globalThis.fetch = (async (input: string | URL | Request) => {
      const url = String(input);
      if (url.endsWith('/api/chat/sessions')) {
        return Response.json({ session: { id: 'headless-session-1' } });
      }

      registry.register(
        'headless-session-1',
        () => new ReadableStream<AgentRuntimeEvent>({
          start(controller) {
            runtimeController = controller;
          },
        }),
        { sdkSessionId: '' },
      );
      acknowledgeStarted();
      return Response.json({ sessionId: 'headless-session-1', started: true });
    }) as typeof fetch;

    let settled = false;
    const execution = executeHeadless(
      { ...task, model: 'model', providerId: 'provider' } as CronTask,
      executionId,
      new AbortController().signal,
    ).finally(() => {
      settled = true;
    });

    try {
      await acknowledged;
      await new Promise<void>((resolve) => setImmediate(resolve));
      assert.equal(settled, false, 'the immediate API response is not generation completion');

      runtimeController?.enqueue({ type: 'text', data: 'runtime output' });
      runtimeController?.close();

      const result = await execution;
      assert.match(result.output, /runtime output/);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('propagates coordinator abort to the registered chat runtime controller', async () => {
    useTemporaryDatabaseWithProvider();
    const executionId = createCronExecution(task.id, null, task.prompt);
    const registry = getStreamRegistry();
    const originalFetch = globalThis.fetch;
    const coordinatorController = new AbortController();
    let runtimeSignal: AbortSignal | undefined;
    let acknowledgeStarted!: () => void;
    const acknowledged = new Promise<void>((resolve) => {
      acknowledgeStarted = resolve;
    });

    globalThis.fetch = (async (input: string | URL | Request) => {
      const url = String(input);
      if (url.endsWith('/api/chat/sessions')) {
        return Response.json({ session: { id: 'headless-session-abort' } });
      }

      registry.register(
        'headless-session-abort',
        (runtimeController) => {
          runtimeSignal = runtimeController.signal;
          return new ReadableStream<AgentRuntimeEvent>({
            start(controller) {
              runtimeController.signal.addEventListener(
                'abort',
                () => controller.error(runtimeController.signal.reason),
                { once: true },
              );
            },
          });
        },
        { sdkSessionId: '' },
      );
      acknowledgeStarted();
      return Response.json({ sessionId: 'headless-session-abort', started: true });
    }) as typeof fetch;

    const execution = executeHeadless(
      { ...task, model: 'model', providerId: 'provider' } as CronTask,
      executionId,
      coordinatorController.signal,
    );

    try {
      await acknowledged;
      await new Promise<void>((resolve) => setImmediate(resolve));
      coordinatorController.abort(new Error('coordinator shutdown'));

      await assert.rejects(execution, /coordinator shutdown/);
      assert.equal(runtimeSignal?.aborted, true, 'the registry-owned runtime must be cancelled');
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('latches coordinator abort until chat registration and never starts the runtime', async () => {
    useTemporaryDatabaseWithProvider();
    const registry = getStreamRegistry();
    const originalFetch = globalThis.fetch;
    let chatRequested!: () => void;
    const chatRequestStarted = new Promise<void>((resolve) => {
      chatRequested = resolve;
    });
    let registrationFinished!: () => void;
    const registered = new Promise<void>((resolve) => {
      registrationFinished = resolve;
    });
    let runtimeStarted = false;

    globalThis.fetch = (async (
      input: string | URL | Request,
      init?: RequestInit,
    ) => {
      const url = String(input);
      if (url.endsWith('/api/chat/sessions')) {
        return Response.json({ session: { id: 'headless-session-pre-register-abort' } });
      }

      chatRequested();
      const signal = init?.signal;
      assert.ok(signal);
      return new Promise<Response>((_resolve, reject) => {
        const onAbort = () => {
          reject(signal.reason);
          setImmediate(() => {
            registry.register(
              'headless-session-pre-register-abort',
              (runtimeController) => {
                runtimeStarted = true;
                return new ReadableStream<AgentRuntimeEvent>({
                  start(controller) {
                    runtimeController.signal.addEventListener(
                      'abort',
                      () => controller.close(),
                      { once: true },
                    );
                  },
                });
              },
              { sdkSessionId: '' },
            );
            registrationFinished();
          });
        };
        signal.addEventListener('abort', onAbort, { once: true });
      });
    }) as typeof fetch;

    const coordinator = new CronExecutionCoordinator({
      executor: executeHeadless,
      publish: () => {},
    });

    try {
      const result = await coordinator.submit(
        { ...task, model: 'model', providerId: 'provider' } as CronTask,
        1000,
      );
      await chatRequestStarted;
      await coordinator.stop({ drainMs: 0 });
      await registered;
      await new Promise<void>((resolve) => setImmediate(resolve));
      const terminal = registry.getSnapshot('headless-session-pre-register-abort');

      assert.equal(getCronExecution(result.executionId)?.status, 'interrupted');
      assert.notEqual(getCronExecution(result.executionId)?.status, 'succeeded');
      assert.equal(runtimeStarted, false, 'cancellation must prevent the agent factory from running');
      assert.equal(terminal?.phase, 'stopped');
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('rejects failed and externally stopped chat runtime terminal states', async () => {
    useTemporaryDatabaseWithProvider();
    const registry = getStreamRegistry();
    const originalFetch = globalThis.fetch;

    try {
      for (const scenario of [
        { kind: 'failed', expected: /provider failed/ },
        { kind: 'stopped', expected: /stopped before completion/ },
      ] as const) {
        const sessionId = `headless-session-${scenario.kind}`;
        const executionId = createCronExecution(task.id, null, task.prompt);
        let streamController: ReadableStreamDefaultController<AgentRuntimeEvent> | undefined;
        let acknowledgeStarted!: () => void;
        const acknowledged = new Promise<void>((resolve) => {
          acknowledgeStarted = resolve;
        });

        globalThis.fetch = (async (input: string | URL | Request) => {
          const url = String(input);
          if (url.endsWith('/api/chat/sessions')) {
            return Response.json({ session: { id: sessionId } });
          }

          registry.register(
            sessionId,
            (runtimeController) => new ReadableStream<AgentRuntimeEvent>({
              start(controller) {
                streamController = controller;
                runtimeController.signal.addEventListener(
                  'abort',
                  () => scenario.kind === 'stopped'
                    ? controller.close()
                    : controller.error(runtimeController.signal.reason),
                  { once: true },
                );
              },
            }),
            { sdkSessionId: '' },
          );
          acknowledgeStarted();
          return Response.json({ sessionId, started: true });
        }) as typeof fetch;

        const execution = executeHeadless(
          { ...task, model: 'model', providerId: 'provider' } as CronTask,
          executionId,
          new AbortController().signal,
        );
        await acknowledged;
        await new Promise<void>((resolve) => setImmediate(resolve));

        if (scenario.kind === 'failed') {
          streamController?.enqueue({ type: 'error', data: 'provider failed' });
          streamController?.close();
        } else {
          registry.interrupt(sessionId);
        }

        await assert.rejects(execution, scenario.expected);
        registry.dispose();
      }
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('does not start a second executor for an active task', async () => {
    useTemporaryDatabase();
    const executor = deferredExecutor();
    const coordinator = new CronExecutionCoordinator({ executor, publish: () => {} });

    await coordinator.submit(task, 1000);
    const result = await coordinator.submit(task, 2000);

    assert.equal(result.status, 'skipped');
    assert.equal(executor.calls, 1);

    executor.resolve({ output: 'done' });
    await coordinator.stop({ drainMs: 100 });
  });

  it('aborts active executions and marks them interrupted after drain timeout', { timeout: 100 }, async () => {
    useTemporaryDatabase();
    const coordinator = new CronExecutionCoordinator({
      executor: neverEndingExecutor,
      publish: () => {},
    });

    await coordinator.submit(task, 1000);
    await coordinator.stop({ drainMs: 0 });

    assert.equal(lastExecution()?.status, 'interrupted');
  });

  it('interrupts active executions with the system sleep reason', async () => {
    useTemporaryDatabase();
    const coordinator = new CronExecutionCoordinator({
      executor: neverEndingExecutor,
      publish: () => {},
    });

    const result = await coordinator.submit(task, 1000);
    await coordinator.interruptForSystemSleep();

    const execution = getCronExecution(result.executionId);
    assert.equal(execution?.status, 'interrupted');
    assert.equal(execution?.error, SYSTEM_SLEEP_INTERRUPTED_REASON);
  });

  it('rejects submissions after coordinator shutdown begins', async () => {
    useTemporaryDatabase();
    const coordinator = new CronExecutionCoordinator({
      executor: async () => ({ output: 'done' }),
      publish: () => {},
    });

    await coordinator.stop({ drainMs: 0 });

    await assert.rejects(
      coordinator.submit(task, 1000),
      /no longer accepting submissions/i,
    );
  });

  it('aborts executions at the configured timeout and publishes timeout', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    try {
      useTemporaryDatabase();
      let resolveTimedOut!: () => void;
      const timedOut = new Promise<void>((resolve) => {
        resolveTimedOut = resolve;
      });
      const coordinator = new CronExecutionCoordinator({
        executor: neverEndingExecutor,
        executionTimeoutMs: 5,
        publish: (event) => {
          if (event.status === 'timeout') resolveTimedOut();
        },
      });

      const result = await coordinator.submit(task, 1000);
      t.mock.timers.tick(5);
      await timedOut;

      const execution = getCronExecution(result.executionId);
      assert.equal(execution?.status, 'timeout');
      assert.ok(execution?.completed_at);
      await coordinator.stop({ drainMs: 0 });
    } finally {
      t.mock.timers.reset();
    }
  });

  it('starts the executor and succeeds when pending event publication throws', async () => {
    useTemporaryDatabase();
    let calls = 0;
    const coordinator = new CronExecutionCoordinator({
      executor: async () => {
        calls += 1;
        return { output: 'done' };
      },
      publish: (event) => {
        if (event.status === 'pending') throw new Error('publisher unavailable');
      },
    });

    const result = await coordinator.submit(task, 1000);
    await coordinator.stop({ drainMs: 100 });

    assert.equal(calls, 1);
    assert.equal(getCronExecution(result.executionId)?.status, 'succeeded');
  });

  it('keeps a succeeded execution succeeded when success event publication throws', async () => {
    useTemporaryDatabase();
    const coordinator = new CronExecutionCoordinator({
      executor: async () => ({ output: 'done' }),
      publish: (event) => {
        if (event.status === 'succeeded') throw new Error('publisher unavailable');
      },
    });

    const result = await coordinator.submit(task, 1000);
    await coordinator.stop({ drainMs: 100 });

    assert.equal(getCronExecution(result.executionId)?.status, 'succeeded');
  });

  it('legacy executor moves execution to running with its session before completion', async () => {
    useTemporaryDatabaseWithProvider();
    const executionId = createCronExecution(task.id, null, task.prompt);
    getDb().exec(`
      CREATE TRIGGER require_running_session_update
      BEFORE UPDATE OF session_id ON cron_executions
      WHEN NEW.status != 'running'
      BEGIN
        SELECT RAISE(ABORT, 'session must be recorded while running');
      END;
    `);
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async (input: string | URL | Request) => {
      const url = String(input);
      if (url.endsWith('/api/chat/sessions')) {
        return new Response(JSON.stringify({ session: { id: 'session-1' } }), { status: 200 });
      }
      getStreamRegistry().register(
        'session-1',
        () => new ReadableStream<AgentRuntimeEvent>({
          start(controller) {
            controller.enqueue({ type: 'text', data: 'done' });
            controller.close();
          },
        }),
        { sdkSessionId: '' },
      );
      return Response.json({ sessionId: 'session-1', started: true });
    }) as typeof fetch;

    try {
      await executeHeadless(
        { ...task, model: 'model', providerId: 'provider' } as CronTask,
        executionId,
      );
    } finally {
      globalThis.fetch = originalFetch;
    }

    const execution = getCronExecution(executionId);
    assert.equal(execution?.session_id, 'session-1');
    assert.equal(execution?.status, 'succeeded');
  });

  it('claims one execution and records overlap as skipped atomically', () => {
    useTemporaryDatabase();

    const first = claimCronExecution({ cronTaskId: 'task-1', prompt: 'run', scheduledFireTime: 1000 });
    const second = claimCronExecution({ cronTaskId: 'task-1', prompt: 'run', scheduledFireTime: 2000 });

    assert.equal(first.kind, 'claimed');
    assert.equal(second.kind, 'skipped');
    assert.equal(getCronExecution(second.executionId)?.status, 'skipped');
    assert.equal(getCronExecution(second.executionId)?.skip_reason, 'task_already_running');
  });

  it('deduplicates the same scheduled fire and atomically records it as consumed', () => {
    useTemporaryDatabase();
    getDb().prepare(
      "INSERT INTO cron_tasks (id, cron, prompt, created_at) VALUES ('task-1', '* * * * *', 'run', 0)"
    ).run();

    const first = claimCronExecution({
      cronTaskId: 'task-1',
      prompt: 'run',
      scheduledFireTime: 1000,
    });
    const duplicate = claimCronExecution({
      cronTaskId: 'task-1',
      prompt: 'run',
      scheduledFireTime: 1000,
    });

    assert.equal(first.kind, 'claimed');
    assert.deepEqual(duplicate, {
      kind: 'duplicate',
      executionId: first.executionId,
      status: 'pending',
    });
    assert.equal(getCronExecutionsForTask('task-1').length, 1);
    const taskRow = getDb().prepare(
      'SELECT last_fired_at FROM cron_tasks WHERE id = ?'
    ).get('task-1') as { last_fired_at: number | null };
    assert.equal(taskRow.last_fired_at, 1000);
  });

  it('converts all pending and running executions to interrupted on startup', () => {
    useTemporaryDatabase();

    createExecutionIfNotExists('task-1', 'pending', 1000);
    createCronExecution('task-2', null, 'running');

    assert.equal(recoverInterruptedCronExecutions(), 2);
    assert.deepEqual(
      [getCronExecution(getCronExecutionsForTask('task-1')[0])?.status, getCronExecution(getCronExecutionsForTask('task-2')[0])?.status],
      ['interrupted', 'interrupted']
    );
  });

  it('marks a specific execution interrupted with its reason', () => {
    useTemporaryDatabase();
    const executionId = createCronExecution('task-1', null, 'run');

    markCronExecutionInterrupted(executionId, 'worker stopped');

    const execution = getCronExecution(executionId);
    assert.equal(execution?.status, 'interrupted');
    assert.equal(execution?.error, 'worker stopped');
    assert.ok(execution?.completed_at);
  });

  it('centralizes interrupted as a terminal execution update', () => {
    useTemporaryDatabase();
    const executionId = createCronExecution('task-1', null, 'run');

    updateCronExecution(executionId, {
      status: 'interrupted',
      error: 'runtime stopped',
    });

    const execution = getCronExecution(executionId);
    assert.equal(execution?.status, 'interrupted');
    assert.ok(execution?.completed_at);
  });

  it('persists a task validation error', () => {
    useTemporaryDatabase();
    getDb().prepare(
      "INSERT INTO cron_tasks (id, cron, prompt, created_at) VALUES ('task-1', '* * * * *', 'run', 0)"
    ).run();

    setCronTaskValidationError('task-1', 'cron expression is invalid');

    const task = getDb().prepare('SELECT validation_error FROM cron_tasks WHERE id = ?').get('task-1') as { validation_error: string };
    assert.equal(task.validation_error, 'cron expression is invalid');
  });

  it('upgrades legacy statuses and task columns without losing executions', () => {
    useTemporaryDatabase();
    const legacyDb = new Database(path.join(dataDir!, 'zerone.db'));
    legacyDb.exec(`
      CREATE TABLE cron_tasks (
        id TEXT PRIMARY KEY,
        cron TEXT NOT NULL,
        prompt TEXT NOT NULL,
        created_at INTEGER NOT NULL
      );
      CREATE TABLE cron_executions (
        id TEXT PRIMARY KEY,
        cron_task_id TEXT NOT NULL,
        session_id TEXT,
        prompt TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'running'
          CHECK(status IN ('pending','running','succeeded','failed','timeout','cancelled','orphaned','completed','stopped')),
        output TEXT,
        error TEXT,
        started_at TEXT NOT NULL DEFAULT (datetime('now')),
        completed_at TEXT,
        scheduled_fire_time INTEGER
      );
      INSERT INTO cron_executions (id, cron_task_id, prompt, status) VALUES
        ('completed', 'task-1', 'run', 'completed'),
        ('stopped', 'task-1', 'run', 'stopped'),
        ('cancelled', 'task-1', 'run', 'cancelled'),
        ('orphaned', 'task-1', 'run', 'orphaned');
    `);
    legacyDb.close();

    const statuses = getDb().prepare('SELECT status FROM cron_executions ORDER BY id').all() as Array<{ status: string }>;
    const taskColumns = getDb().prepare('PRAGMA table_info(cron_tasks)').all() as Array<{ name: string }>;
    const indexNames = getDb().prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'cron_executions'").all() as Array<{ name: string }>;
    const schema = getDb().prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'cron_executions'").get() as { sql: string };

    assert.deepEqual(statuses.map((row) => row.status), ['interrupted', 'succeeded', 'interrupted', 'interrupted']);
    assert.equal(taskColumns.some((column) => column.name === 'validation_error'), true);
    assert.equal(taskColumns.some((column) => column.name === 'next_run_at'), true);
    assert.deepEqual(indexNames.map((index) => index.name).sort(), ['idx_cron_exec_dedup', 'idx_cron_exec_started', 'idx_cron_exec_task', 'sqlite_autoindex_cron_executions_1']);
    assert.match(schema.sql.replace(/\s+/g, ''), /CHECK\(statusIN\('pending','running','succeeded','failed','skipped','interrupted','timeout'\)\)/);
  });
});

function getCronExecutionsForTask(cronTaskId: string): string[] {
  return (getDb().prepare('SELECT id FROM cron_executions WHERE cron_task_id = ? ORDER BY started_at ASC').all(cronTaskId) as Array<{ id: string }>)
    .map((row) => row.id);
}

function lastExecution() {
  return getDb().prepare(
    'SELECT * FROM cron_executions ORDER BY rowid DESC LIMIT 1'
  ).get() as { status: string } | undefined;
}
