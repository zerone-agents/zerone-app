import crypto from 'crypto';
import type Database from 'better-sqlite3';
import type { CronStorage, CronTask } from '@zerone-agent/open-agent-sdk';

type CronTaskRow = {
  id: string;
  cron: string;
  prompt: string;
  created_at: number;
  last_fired_at: number | null;
  recurring: number;
  permanent: number;
  agent_id: string | null;
};

export class SqliteCronStorage implements CronStorage {
  constructor(private readonly db: Database.Database) {
    this.db.exec(`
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

    // Migration: Add agent_id column if it doesn't exist
    try {
      this.db.exec('ALTER TABLE cron_tasks ADD COLUMN agent_id TEXT');
    } catch {}
  }

  async load(): Promise<CronTask[]> {
    const rows = this.db
      .prepare(
        `SELECT id, cron, prompt, created_at, last_fired_at, recurring, permanent, agent_id
         FROM cron_tasks
         ORDER BY created_at ASC`
      )
      .all() as CronTaskRow[];

    return rows.map(row => ({
      id: row.id,
      cron: row.cron,
      prompt: row.prompt,
      createdAt: row.created_at,
      lastFiredAt: row.last_fired_at ?? undefined,
      recurring: row.recurring === 1,
      permanent: row.permanent === 1,
      agentId: row.agent_id ?? undefined,
    }));
  }

  async save(tasks: CronTask[]): Promise<void> {
    const insert = this.db.prepare(`
      INSERT INTO cron_tasks (id, cron, prompt, created_at, last_fired_at, recurring, permanent, agent_id)
      VALUES (@id, @cron, @prompt, @createdAt, @lastFiredAt, @recurring, @permanent, @agentId)
    `);

    const saveTasks = this.db.transaction((nextTasks: CronTask[]) => {
      this.db.prepare('DELETE FROM cron_tasks').run();
      for (const task of nextTasks) {
        insert.run({
          id: task.id,
          cron: task.cron,
          prompt: task.prompt,
          createdAt: task.createdAt,
          lastFiredAt: task.lastFiredAt ?? null,
          recurring: task.recurring ? 1 : 0,
          permanent: task.permanent ? 1 : 0,
          agentId: task.agentId ?? null,
        });
      }
    });

    saveTasks(tasks);
  }

  async add(task: Omit<CronTask, 'id' | 'createdAt'>): Promise<string> {
    const id = crypto.randomUUID();
    const createdAt = Date.now();

    this.db
      .prepare(
        `INSERT INTO cron_tasks (id, cron, prompt, created_at, last_fired_at, recurring, permanent, agent_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        id,
        task.cron,
        task.prompt,
        createdAt,
        task.lastFiredAt ?? null,
        task.recurring ? 1 : 0,
        task.permanent ? 1 : 0,
        task.agentId ?? null,
      );

    return id;
  }

  async remove(ids: string[]): Promise<void> {
    if (ids.length === 0) return;

    const removeTask = this.db.prepare('DELETE FROM cron_tasks WHERE id = ?');
    const removeTasks = this.db.transaction((taskIds: string[]) => {
      for (const id of taskIds) {
        removeTask.run(id);
      }
    });

    removeTasks(ids);
  }

  async markFired(ids: string[], firedAt: number): Promise<void> {
    if (ids.length === 0) return;

    const updateTask = this.db.prepare(
      'UPDATE cron_tasks SET last_fired_at = ? WHERE id = ?'
    );
    const updateTasks = this.db.transaction((taskIds: string[]) => {
      for (const id of taskIds) {
        updateTask.run(firedAt, id);
      }
    });

    updateTasks(ids);
  }
}
