import crypto from 'crypto';
import type { CronStorage } from '../../../open-agent-sdk-typescript/src/cron/storage';
import type { CronTask } from '../../../open-agent-sdk-typescript/src/cron/types';

/**
 * In-memory CronStorage for dev mode.
 * Electron's main process can't load better-sqlite3 in dev mode
 * (ABI mismatch with system Node.js), so we use this Map-based fallback.
 */
export class MemoryCronStorage implements CronStorage {
  private tasks = new Map<string, CronTask>();

  async load(): Promise<CronTask[]> {
    return [...this.tasks.values()];
  }

  async save(tasks: CronTask[]): Promise<void> {
    this.tasks.clear();
    for (const task of tasks) {
      this.tasks.set(task.id, task);
    }
  }

  async add(task: Omit<CronTask, 'id' | 'createdAt'>): Promise<string> {
    const id = crypto.randomUUID();
    const createdAt = Date.now();
    this.tasks.set(id, { ...task, id, createdAt });
    return id;
  }

  async remove(ids: string[]): Promise<void> {
    for (const id of ids) {
      this.tasks.delete(id);
    }
  }

  async markFired(ids: string[], firedAt: number): Promise<void> {
    for (const id of ids) {
      const task = this.tasks.get(id);
      if (task) {
        this.tasks.set(id, { ...task, lastFiredAt: firedAt });
      }
    }
  }
}
