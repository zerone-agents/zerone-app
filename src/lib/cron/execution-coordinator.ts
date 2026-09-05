import type { CronTask } from '@zerone-agent/agent-sdk';
import { claimCronExecution, getCronExecution, updateCronExecution } from '@/lib/db';
import type { CronExecution, CronExecutionStatus } from '@/types';
import { SYSTEM_SLEEP_INTERRUPTED_REASON } from './execution-reasons';

export type CronHeadlessExecutor = (
  task: CronTask,
  executionId: string,
  signal: AbortSignal,
) => Promise<{ output: string }>;

export type CronExecutionResult = {
  executionId: string;
  status: CronExecutionStatus;
};

export type CronExecutionEvent = CronExecutionResult & {
  cronTaskId: string;
  scheduledFireTime: number;
  name: string | null;
  prompt: string;
  output?: string;
  error?: string;
};

type ActiveExecution = {
  executionId: string;
  controller: AbortController;
  completion: Promise<void>;
};

type CronExecutionCoordinatorOptions = {
  executor: CronHeadlessExecutor;
  publish: (event: CronExecutionEvent) => void;
  executionTimeoutMs?: number;
};

const INTERRUPTED_REASON = 'Cron execution interrupted during shutdown';
export { SYSTEM_SLEEP_INTERRUPTED_REASON } from './execution-reasons';
const DEFAULT_EXECUTION_TIMEOUT_MS = 10 * 60 * 1_000;

class CronExecutionTimeoutError extends Error {
  constructor(timeoutMs: number) {
    super(`Cron execution timed out after ${timeoutMs}ms`);
    this.name = 'CronExecutionTimeoutError';
  }
}

export class CronExecutionCoordinator {
  private readonly executor: CronHeadlessExecutor;
  private readonly publish: (event: CronExecutionEvent) => void;
  private readonly executionTimeoutMs: number;
  private readonly active = new Map<string, ActiveExecution>();
  private accepting = true;

  constructor(options: CronExecutionCoordinatorOptions) {
    this.executor = options.executor;
    this.publish = options.publish;
    this.executionTimeoutMs = options.executionTimeoutMs ?? DEFAULT_EXECUTION_TIMEOUT_MS;
  }

  async submit(task: CronTask, scheduledFireTime: number): Promise<CronExecutionResult> {
    const execution = await this.enqueue(task, scheduledFireTime);
    return { executionId: execution.id, status: execution.status };
  }

  async enqueue(task: CronTask, scheduledFireTime: number, trigger: 'scheduled' | 'manual' = 'scheduled'): Promise<CronExecution> {
    if (!this.accepting) {
      throw new Error('Cron execution coordinator is no longer accepting submissions');
    }

    const claim = claimCronExecution({
      cronTaskId: task.id,
      prompt: task.prompt,
      scheduledFireTime: trigger === 'manual' ? null : scheduledFireTime,
    });
    const execution = getCronExecution(claim.executionId);
    if (!execution) throw new Error(`Cron execution ${claim.executionId} was not persisted`);
    const snapshot = { ...execution };

    if (claim.kind === 'duplicate') {
      return snapshot;
    }

    if (claim.kind === 'skipped') {
      this.publishEvent(task, claim.executionId, scheduledFireTime, 'skipped');
      return snapshot;
    }

    const controller = new AbortController();
    const activeExecution: ActiveExecution = {
      executionId: claim.executionId,
      controller,
      completion: Promise.resolve(),
    };
    this.active.set(task.id, activeExecution);
    activeExecution.completion = this.execute(
      task,
      claim.executionId,
      scheduledFireTime,
      controller,
    );
    void activeExecution.completion.catch(() => {});

    return snapshot;
  }

  async waitForExecution(executionId: string): Promise<void> {
    const active = [...this.active.values()].find((execution) => execution.executionId === executionId);
    await active?.completion;
  }

  async stop(options: { drainMs: number }): Promise<void> {
    this.accepting = false;
    const draining = [...this.active.values()];
    if (draining.length === 0) return;

    if (options.drainMs > 0) {
      await waitForDrain(draining.map((execution) => execution.completion), options.drainMs);
    }

    const remaining = [...this.active.values()];
    if (remaining.length === 0) return;

    for (const execution of remaining) {
      execution.controller.abort(new Error(INTERRUPTED_REASON));
    }
    await Promise.allSettled(remaining.map((execution) => execution.completion));
  }

  async interruptForSystemSleep(): Promise<void> {
    const active = [...this.active.values()];
    for (const execution of active) {
      execution.controller.abort(new Error(SYSTEM_SLEEP_INTERRUPTED_REASON));
    }
    await Promise.allSettled(active.map((execution) => execution.completion));
  }

  private async execute(
    task: CronTask,
    executionId: string,
    scheduledFireTime: number,
    controller: AbortController,
  ): Promise<void> {
    let executionTimeout: ReturnType<typeof setTimeout> | undefined;
    try {
      this.publishEvent(task, executionId, scheduledFireTime, 'pending');
      updateCronExecution(executionId, { status: 'running' });

      let output: string;
      try {
        executionTimeout = setTimeout(() => {
          controller.abort(new CronExecutionTimeoutError(this.executionTimeoutMs));
        }, this.executionTimeoutMs);
        executionTimeout.unref?.();
        ({ output } = await executeWithAbort(
          this.executor,
          task,
          executionId,
          controller.signal,
        ));
        if (controller.signal.aborted) {
          throw controller.signal.reason;
        }
      } catch (error) {
        const status: CronExecutionStatus = controller.signal.reason instanceof CronExecutionTimeoutError
          ? 'timeout'
          : controller.signal.aborted
            ? 'interrupted'
            : 'failed';
        const message = error instanceof Error ? error.message : String(error);
        updateCronExecution(executionId, { status, error: message });
        this.publishEvent(task, executionId, scheduledFireTime, status, { error: message });
        return;
      }

      updateCronExecution(executionId, { status: 'succeeded', output });
      this.publishEvent(task, executionId, scheduledFireTime, 'succeeded', { output });
    } finally {
      if (executionTimeout) clearTimeout(executionTimeout);
      const activeExecution = this.active.get(task.id);
      if (activeExecution?.executionId === executionId) {
        this.active.delete(task.id);
      }
    }
  }

  private publishEvent(
    task: CronTask,
    executionId: string,
    scheduledFireTime: number,
    status: CronExecutionStatus,
    details: { output?: string; error?: string } = {},
  ): void {
    try {
      this.publish({
        cronTaskId: task.id,
        executionId,
        status,
        scheduledFireTime,
        name: (task as CronTask & { name?: string }).name ?? null,
        prompt: task.prompt,
        ...details,
      });
    } catch {
      // Lifecycle events are observational and must not affect execution state.
    }
  }
}

async function waitForDrain(completions: Promise<void>[], drainMs: number): Promise<void> {
  let timeout: ReturnType<typeof setTimeout> | undefined;
  const drainTimeout = new Promise<void>((resolve) => {
    timeout = setTimeout(resolve, drainMs);
  });

  try {
    await Promise.race([Promise.allSettled(completions), drainTimeout]);
  } finally {
    if (timeout) clearTimeout(timeout);
  }
}

async function executeWithAbort(
  executor: CronHeadlessExecutor,
  task: CronTask,
  executionId: string,
  signal: AbortSignal,
): Promise<{ output: string }> {
  signal.throwIfAborted();
  let handleAbort!: () => void;
  const aborted = new Promise<never>((_resolve, reject) => {
    handleAbort = () => reject(signal.reason);
    signal.addEventListener('abort', handleAbort, { once: true });
  });

  try {
    return await Promise.race([executor(task, executionId, signal), aborted]);
  } finally {
    signal.removeEventListener('abort', handleAbort);
  }
}
