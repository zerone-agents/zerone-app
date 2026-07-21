import crypto from 'crypto';
import type { CronStorage, CronTask } from '@zerone-agent/open-agent-sdk';
import { getDb } from '@/lib/db';

type CronTaskWithName = CronTask & { name?: string; modelSelectionId?: string };

type CronTaskRow = {
  id: string;
  name: string | null;
  cron: string;
  prompt: string;
  created_at: number;
  last_fired_at: number | null;
  recurring: number;
  permanent: number;
  agent_id: string | null;
  model_id: string | null;
  model_selection_id: string | null;
  provider_id: string | null;
  enabled: number;
  validation_error: string | null;
  next_run_at: number | null;
};

function ensureTable(): void {
  const db = getDb();
  db.exec(`
    CREATE TABLE IF NOT EXISTS cron_tasks (
      id TEXT PRIMARY KEY,
      cron TEXT NOT NULL,
      prompt TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      last_fired_at INTEGER,
      recurring INTEGER NOT NULL DEFAULT 1,
      permanent INTEGER NOT NULL DEFAULT 0,
      agent_id TEXT
    )
  `);

  try {
    db.exec('ALTER TABLE cron_tasks ADD COLUMN agent_id TEXT');
  } catch { }

  try {
    db.exec('ALTER TABLE cron_tasks ADD COLUMN name TEXT');
  } catch { }

  try {
    db.exec('ALTER TABLE cron_tasks ADD COLUMN enabled INTEGER NOT NULL DEFAULT 1');
  } catch { }

  try {
    db.exec('ALTER TABLE cron_tasks ADD COLUMN model_id TEXT');
  } catch { }

  try {
    db.exec('ALTER TABLE cron_tasks ADD COLUMN model_selection_id TEXT');
  } catch { }

  try {
    db.exec('ALTER TABLE cron_tasks ADD COLUMN provider_id TEXT');
  } catch { }

  try {
    db.exec('ALTER TABLE cron_tasks ADD COLUMN validation_error TEXT');
  } catch { }

  try {
    db.exec('ALTER TABLE cron_tasks ADD COLUMN next_run_at INTEGER');
  } catch { }
}

export class SqliteCronStorage implements CronStorage {
  async load(): Promise<CronTask[]> {
    const db = getDb();
    ensureTable();
    const rows = db
      .prepare(
        `SELECT id, name, cron, prompt, created_at, last_fired_at, recurring, permanent, agent_id, model_id, model_selection_id, provider_id, enabled, validation_error, next_run_at
         FROM cron_tasks
         ORDER BY created_at ASC`
      )
      .all() as CronTaskRow[];

    return rows.map((row) => ({
      id: row.id,
      name: row.name ?? undefined,
      cron: row.cron,
      prompt: row.prompt,
      createdAt: row.created_at,
      lastFiredAt: row.last_fired_at ?? undefined,
      recurring: row.recurring === 1,
      permanent: row.permanent === 1,
      agentId: row.agent_id ?? undefined,
      model: row.model_id ?? undefined,
      modelSelectionId: row.model_selection_id ?? undefined,
      providerId: row.provider_id ?? undefined,
      enabled: row.enabled !== 0,
      validationError: row.validation_error,
      nextRunAt: row.next_run_at,
    }));
  }

  async save(tasks: CronTask[]): Promise<void> {
    const db = getDb();
    ensureTable();
    const insert = db.prepare(`
      INSERT INTO cron_tasks (id, name, cron, prompt, created_at, last_fired_at, recurring, permanent, agent_id, model_id, model_selection_id, provider_id, enabled, validation_error, next_run_at)
      VALUES (@id, @name, @cron, @prompt, @createdAt, @lastFiredAt, @recurring, @permanent, @agentId, @model, @modelSelectionId, @providerId, @enabled, @validationError, @nextRunAt)
    `);

    const saveTasks = db.transaction((nextTasks: CronTask[]) => {
      db.prepare('DELETE FROM cron_tasks').run();
      for (const task of nextTasks) {
        insert.run({
          id: task.id,
          name: (task as CronTaskWithName).name ?? null,
          cron: task.cron,
          prompt: task.prompt,
          createdAt: task.createdAt,
          lastFiredAt: task.lastFiredAt ?? null,
          recurring: task.recurring ? 1 : 0,
          permanent: task.permanent ? 1 : 0,
          agentId: task.agentId ?? null,
          model: (task as CronTask & { model?: string }).model ?? null,
          modelSelectionId: (task as CronTaskWithName).modelSelectionId ?? null,
          providerId: (task as CronTask & { providerId?: string }).providerId ?? null,
          enabled: (task as CronTask & { enabled?: boolean }).enabled !== false ? 1 : 0,
          validationError: (task as CronTask & { validationError?: string | null }).validationError ?? null,
          nextRunAt: (task as CronTask & { nextRunAt?: number | null }).nextRunAt ?? null,
        });
      }
    });

    saveTasks(tasks);
  }

  async add(task: Omit<CronTask, 'id' | 'createdAt'>): Promise<string> {
    const db = getDb();
    ensureTable();
    const id = crypto.randomUUID();
    const createdAt = Date.now();

    db
      .prepare(
        `INSERT INTO cron_tasks (id, name, cron, prompt, created_at, last_fired_at, recurring, permanent, agent_id, model_id, model_selection_id, provider_id, enabled)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        id,
        (task as CronTaskWithName).name ?? null,
        task.cron,
        task.prompt,
        createdAt,
        task.lastFiredAt ?? null,
        task.recurring ? 1 : 0,
        task.permanent ? 1 : 0,
        task.agentId ?? null,
        (task as CronTask & { model?: string }).model ?? null,
        (task as CronTaskWithName).modelSelectionId ?? null,
        (task as CronTask & { providerId?: string }).providerId ?? null,
        (task as CronTask & { enabled?: boolean }).enabled !== false ? 1 : 0,
      );

    return id;
  }

  async remove(ids: string[]): Promise<void> {
    if (ids.length === 0) return;

    const db = getDb();
    ensureTable();
    const removeTask = db.prepare('DELETE FROM cron_tasks WHERE id = ?');
    const removeTasks = db.transaction((taskIds: string[]) => {
      for (const id of taskIds) {
        removeTask.run(id);
      }
    });

    removeTasks(ids);
  }

  async markFired(ids: string[], firedAt: number): Promise<void> {
    if (ids.length === 0) return;

    const db = getDb();
    ensureTable();
    const updateTask = db.prepare(
      'UPDATE cron_tasks SET last_fired_at = ? WHERE id = ?'
    );
    const updateTasks = db.transaction((taskIds: string[]) => {
      for (const id of taskIds) {
        updateTask.run(firedAt, id);
      }
    });

    updateTasks(ids);
  }

  async setNextRunAt(id: string, nextRunAt: number | null): Promise<void> {
    const db = getDb();
    ensureTable();
    db.prepare('UPDATE cron_tasks SET next_run_at = ? WHERE id = ?').run(nextRunAt, id);
  }

  async setEnabled(id: string, enabled: boolean): Promise<void> {
    const db = getDb();
    ensureTable();
    db.prepare('UPDATE cron_tasks SET enabled = ? WHERE id = ?').run(enabled ? 1 : 0, id);
  }

  async update(id: string, updates: { name?: string; prompt?: string; cron?: string; agentId?: string; recurring?: boolean; model?: string; modelSelectionId?: string; providerId?: string }): Promise<void> {
    const db = getDb();
    ensureTable();

    const fields: string[] = [];
    const values: (string | number | null)[] = [];

    if (updates.name !== undefined) {
      fields.push('name = ?');
      values.push(updates.name);
    }
    if (updates.prompt !== undefined) {
      fields.push('prompt = ?');
      values.push(updates.prompt);
    }
    if (updates.cron !== undefined) {
      fields.push('cron = ?');
      values.push(updates.cron);
    }
    if (updates.agentId !== undefined) {
      fields.push('agent_id = ?');
      values.push(updates.agentId ?? null);
    }
    if (updates.recurring !== undefined) {
      fields.push('recurring = ?');
      values.push(updates.recurring ? 1 : 0);
    }
    if (updates.model !== undefined) {
      fields.push('model_id = ?');
      values.push(updates.model ?? null);
    }
    if (updates.modelSelectionId !== undefined) {
      fields.push('model_selection_id = ?');
      values.push(updates.modelSelectionId ?? null);
    }
    if (updates.providerId !== undefined) {
      fields.push('provider_id = ?');
      values.push(updates.providerId ?? null);
    }

    if (fields.length === 0) return;

    values.push(id);
    db.prepare(`UPDATE cron_tasks SET ${fields.join(', ')} WHERE id = ?`).run(...values);
  }
}
