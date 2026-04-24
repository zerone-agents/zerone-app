import type { CronStorage, CronTask } from '@zerone-agent/open-agent-sdk';
import { getDb } from '@/lib/db';

function ensureTable(db: ReturnType<typeof getDb>): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS cron_tasks (
      id TEXT PRIMARY KEY,
      cron TEXT NOT NULL,
      prompt TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      last_fired_at INTEGER,
      recurring INTEGER NOT NULL DEFAULT 1,
      permanent INTEGER NOT NULL DEFAULT 0
    )
  `);
}

/**
 * notifyCronChanged函数的作用是向服务器发送一个POST请求，通知系统cron任务已发生变化。这是一个最佳努力的通知机制，如果请求失败（例如服务器未启动或接口不可用），它不会抛出错误或阻止cron任务的修改操作。
 */
export async function notifyCronChanged(): Promise<void> {
  const port = process.env.SERVER_PORT || '3000';
  try {
    await fetch(`http://127.0.0.1:${port}/api/cron/notify`, {
      method: 'POST',
    });
  } catch {
    // Notification is best-effort; a missing endpoint must not block cron mutations.
  }
}

export function createSQLiteCronStorage(): CronStorage {
  return {
    /**
     * load函数的作用是从数据库中加载所有的cron任务，并将它们转换成CronTask类型的数组返回。
     * @returns 
     */
    async load(): Promise<CronTask[]> {
      const db = getDb();
      ensureTable(db); // Ensure the table exists
      const rows = db
        .prepare(
          `SELECT id, cron, prompt, created_at, last_fired_at, recurring, permanent
           FROM cron_tasks
           ORDER BY created_at ASC`
        )
        .all() as {
          id: string;
          cron: string;
          prompt: string;
          created_at: number;
          last_fired_at: number | null;
          recurring: number;
          permanent: number;
        }[];  // rows变量的作用是从数据库中查询所有的cron任务，并将结果存储在rows数组中。每个元素都是一个对象，包含了cron任务的id、cron表达式、提示信息、创建时间、上次触发时间、是否循环以及是否永久等属性。这个数组随后会被映射成CronTask类型的数组并返回。

      return rows.map((row) => ({
        id: row.id,
        cron: row.cron,
        prompt: row.prompt,
        createdAt: row.created_at,
        lastFiredAt: row.last_fired_at ?? undefined,
        recurring: row.recurring === 1,
        permanent: row.permanent === 1,
      }));
    },

    // 这个save函数的作用是将传入的CronTask数组保存到数据库中。
    // 它首先获取数据库连接并确保cron_tasks表存在。然后，它使用一个事务来执行全量替换操作：先删除表中所有现有的cron任务记录，然后逐条插入新的cron任务数据。每个CronTask对象的属性被映射到数据库表的相应字段中，布尔值被转换为整数（1或0）以适应数据库存储。
    async save(tasks: CronTask[]): Promise<void> {
      const db = getDb();
      ensureTable(db);
      // 全量替换：先删除所有，再插入
      db.prepare('DELETE FROM cron_tasks').run();
      const stmt = db.prepare(
        `INSERT INTO cron_tasks (id, cron, prompt, created_at, last_fired_at, recurring, permanent)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      );
      for (const task of tasks) {
        stmt.run(
          task.id,
          task.cron,
          task.prompt,
          task.createdAt,
          task.lastFiredAt ?? null,
          task.recurring ? 1 : 0,
          task.permanent ? 1 : 0
        );
      }
    },

    /**
     * 向数据库中添加一个新的cron任务。
     * 它接受一个不包含id和createdAt属性的CronTask对象作为参数，生成一个唯一的id和当前时间戳作为createdAt，然后将完整的cron任务数据插入到数据库表中。
     * 最后，它调用notifyCronChanged函数通知系统cron任务已发生变化，并返回新创建的cron任务的id。
     * @param task 
     * @returns 
     */
    async add(task: Omit<CronTask, 'id' | 'createdAt'>): Promise<string> {
      const db = getDb();
      ensureTable(db);
      const id = crypto.randomUUID();
      const createdAt = Date.now();

      db.prepare(
        `INSERT INTO cron_tasks (id, cron, prompt, created_at, last_fired_at, recurring, permanent)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      ).run(
        id,
        task.cron,
        task.prompt,
        createdAt,
        null,
        task.recurring ? 1 : 0,
        task.permanent ? 1 : 0
      );

      await notifyCronChanged();

      return id;
    },

    /**
     * remove函数的作用是从数据库中删除指定id的cron任务。
     * @param ids 
     * @returns 
     */
    async remove(ids: string[]): Promise<void> {
      if (ids.length === 0) return;
      const db = getDb();
      ensureTable(db);
      // better-sqlite3 不支持参数化 IN 子句，用占位符拼接
      const placeholders = ids.map(() => '?').join(',');
      db.prepare(`DELETE FROM cron_tasks WHERE id IN (${placeholders})`).run(...ids);

      await notifyCronChanged();
    },

    /**
     * markFired函数的作用是更新数据库中指定id的cron任务的last_fired_at字段，表示这些cron任务最近一次被触发的时间。
     * @param ids 
     * @param firedAt 
     * @returns 
     */
    async markFired(ids: string[], firedAt: number): Promise<void> {
      if (ids.length === 0) return;
      const db = getDb();
      ensureTable(db);
      const placeholders = ids.map(() => '?').join(',');
      db.prepare(`UPDATE cron_tasks SET last_fired_at = ? WHERE id IN (${placeholders})`).run(
        firedAt,
        ...ids
      );
    },
  };
}
