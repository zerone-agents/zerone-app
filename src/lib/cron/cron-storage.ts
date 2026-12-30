import crypto from 'crypto';
import type { CronTask } from '@zerone-agent/agent-sdk';
import { getDb } from '@/lib/db';
import { ensureCronOwnerColumns } from './owner-schema';

export type OwnerCronTask = CronTask & {
  name?: string;
  model?: string;
  modelSelectionId?: string;
  providerId?: string;
  enabled?: boolean;
  validationError?: string | null;
  nextRunAt?: number | null;
  ownerSessionId?: string | null;
  ownerCreatedGenerationId?: string | null;
  ownerAccountId?: string | null;
  ownerWorkspace?: string | null;
  ownerPauseReason?: string | null;
  lastEnqueuedFireAt?: number | null;
  oneShot?: boolean;
};

type NewCronTask = Omit<OwnerCronTask, 'id' | 'createdAt'>;

type CronTaskRow = {
  id: string;
  name: string | null;
  cron: string;
  prompt: string;
  created_at: number;
  last_fired_at: number | null;
  agent_id: string | null;
  model_id: string | null;
  model_selection_id: string | null;
  provider_id: string | null;
  enabled: number;
  validation_error: string | null;
  next_run_at: number | null;
  owner_session_id: string | null;
  owner_created_generation_id: string | null;
  owner_account_id: string | null;
  owner_workspace: string | null;
  owner_pause_reason: string | null;
  last_enqueued_fire_at: number | null;
  one_shot: number;
};

const SELECT_COLUMNS = `id, name, cron, prompt, created_at, last_fired_at, agent_id, model_id, model_selection_id, provider_id, enabled, validation_error, next_run_at,
  owner_session_id, owner_created_generation_id, owner_account_id, owner_workspace, owner_pause_reason, last_enqueued_fire_at, one_shot`;

function ensureTable(): void {
  const db = getDb();
  db.exec(`
    CREATE TABLE IF NOT EXISTS cron_tasks (
      id TEXT PRIMARY KEY,
      cron TEXT NOT NULL,
      prompt TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      last_fired_at INTEGER,
      agent_id TEXT
    )
  `);

  for (const statement of [
    'ALTER TABLE cron_tasks ADD COLUMN agent_id TEXT',
    'ALTER TABLE cron_tasks ADD COLUMN name TEXT',
    'ALTER TABLE cron_tasks ADD COLUMN enabled INTEGER NOT NULL DEFAULT 1',
    'ALTER TABLE cron_tasks ADD COLUMN model_id TEXT',
    'ALTER TABLE cron_tasks ADD COLUMN model_selection_id TEXT',
    'ALTER TABLE cron_tasks ADD COLUMN provider_id TEXT',
    'ALTER TABLE cron_tasks ADD COLUMN validation_error TEXT',
    'ALTER TABLE cron_tasks ADD COLUMN next_run_at INTEGER',
  ]) {
    try {
      db.exec(statement);
    } catch { /* column already present */ }
  }
  ensureCronOwnerColumns(db);

  // Legacy one-shot tasks used recurring=0. Cron is now recurring-only, so
  // remove those rows instead of reinterpreting their date-shaped cron as an
  // annual task after upgrade. (Owner-window tasks use one_shot, never recurring.)
  try {
    db.exec('DELETE FROM cron_executions WHERE cron_task_id IN (SELECT id FROM cron_tasks WHERE recurring = 0)');
  } catch { }
  try {
    db.exec('DELETE FROM cron_tasks WHERE recurring = 0');
  } catch { }
}

function toTask(row: CronTaskRow): OwnerCronTask {
  return {
    id: row.id,
    name: row.name ?? undefined,
    cron: row.cron,
    prompt: row.prompt,
    createdAt: row.created_at,
    lastFiredAt: row.last_fired_at ?? undefined,
    agentId: row.agent_id ?? undefined,
    model: row.model_id ?? undefined,
    modelSelectionId: row.model_selection_id ?? undefined,
    providerId: row.provider_id ?? undefined,
    enabled: row.enabled !== 0,
    validationError: row.validation_error,
    nextRunAt: row.next_run_at,
    ownerSessionId: row.owner_session_id ?? null,
    ownerCreatedGenerationId: row.owner_created_generation_id ?? null,
    ownerAccountId: row.owner_account_id ?? null,
    ownerWorkspace: row.owner_workspace ?? null,
    ownerPauseReason: row.owner_pause_reason ?? null,
    lastEnqueuedFireAt: row.last_enqueued_fire_at ?? null,
    oneShot: row.one_shot === 1,
  };
}

export class SqliteCronStorage {
  async load(): Promise<OwnerCronTask[]> {
    const db = getDb();
    ensureTable();
    const rows = db
      .prepare(`SELECT ${SELECT_COLUMNS} FROM cron_tasks ORDER BY created_at ASC`)
      .all() as CronTaskRow[];

    return rows.map(toTask);
  }

  async save(tasks: CronTask[]): Promise<void> {
    const db = getDb();
    ensureTable();
    const insert = db.prepare(`
      INSERT INTO cron_tasks (
        id, name, cron, prompt, created_at, last_fired_at, agent_id, model_id, model_selection_id, provider_id, enabled, validation_error, next_run_at,
        owner_session_id, owner_created_generation_id, owner_account_id, owner_workspace, owner_pause_reason, last_enqueued_fire_at, one_shot
      ) VALUES (
        @id, @name, @cron, @prompt, @createdAt, @lastFiredAt, @agentId, @model, @modelSelectionId, @providerId, @enabled, @validationError, @nextRunAt,
        @ownerSessionId, @ownerCreatedGenerationId, @ownerAccountId, @ownerWorkspace, @ownerPauseReason, @lastEnqueuedFireAt, @oneShot
      )
    `);

    const saveTasks = db.transaction((nextTasks: CronTask[]) => {
      db.prepare('DELETE FROM cron_tasks').run();
      for (const item of nextTasks) {
        const task = item as OwnerCronTask;
        insert.run({
          id: task.id,
          name: task.name ?? null,
          cron: task.cron,
          prompt: task.prompt,
          createdAt: task.createdAt,
          lastFiredAt: task.lastFiredAt ?? null,
          agentId: task.agentId ?? null,
          model: task.model ?? null,
          modelSelectionId: task.modelSelectionId ?? null,
          providerId: task.providerId ?? null,
          enabled: task.enabled !== false ? 1 : 0,
          validationError: task.validationError ?? null,
          nextRunAt: task.nextRunAt ?? null,
          ownerSessionId: task.ownerSessionId ?? null,
          ownerCreatedGenerationId: task.ownerCreatedGenerationId ?? null,
          ownerAccountId: task.ownerAccountId ?? null,
          ownerWorkspace: task.ownerWorkspace ?? null,
          ownerPauseReason: task.ownerPauseReason ?? null,
          lastEnqueuedFireAt: task.lastEnqueuedFireAt ?? null,
          oneShot: task.oneShot ? 1 : 0,
        });
      }
    });

    saveTasks(tasks);
  }

  async add(task: NewCronTask): Promise<string> {
    const db = getDb();
    ensureTable();
    const id = crypto.randomUUID();
    const createdAt = Date.now();

    db
      .prepare(
        `INSERT INTO cron_tasks (
          id, name, cron, prompt, created_at, last_fired_at, agent_id, model_id, model_selection_id, provider_id, enabled, one_shot,
          owner_session_id, owner_created_generation_id, owner_account_id, owner_workspace
        )
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        id,
        task.name ?? null,
        task.cron,
        task.prompt,
        createdAt,
        task.lastFiredAt ?? null,
        task.agentId ?? null,
        task.model ?? null,
        task.modelSelectionId ?? null,
        task.providerId ?? null,
        task.enabled !== false ? 1 : 0,
        task.oneShot ? 1 : 0,
        task.ownerSessionId ?? null,
        task.ownerCreatedGenerationId ?? null,
        task.ownerAccountId ?? null,
        task.ownerWorkspace ?? null,
      );

    return id;
  }

  async remove(ids: string[]): Promise<void> {
    if (ids.length === 0) return;

    const db = getDb();
    ensureTable();
    const removeExecutions = db.prepare('DELETE FROM cron_executions WHERE cron_task_id = ?');
    const removeTask = db.prepare('DELETE FROM cron_tasks WHERE id = ?');
    const removeTasks = db.transaction((taskIds: string[]) => {
      for (const id of taskIds) {
        removeExecutions.run(id);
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

  async update(id: string, updates: { name?: string; prompt?: string; cron?: string; agentId?: string; model?: string; modelSelectionId?: string; providerId?: string }): Promise<void> {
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
