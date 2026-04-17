import crypto from 'crypto';
import type { ToolDefinition, ToolResult } from '@codeany/open-agent-sdk';
import { getDb } from '@/lib/db';
import { parseCronExpression } from '@/lib/cron-parser';

type CronCreateInput = {
  cron: string;
  prompt: string;
  recurring: boolean;
  delay_seconds?: number;
  durable?: boolean;
};

type CronDeleteInput = {
  id: string;
};

type CronTaskRow = {
  id: string;
  cron: string;
  prompt: string;
  created_at: number;
  last_fired_at: number | null;
  recurring: number;
  permanent: number;
};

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

function isCronCreateInput(input: unknown): input is CronCreateInput {
  if (!input || typeof input !== 'object') return false;
  const value = input as Record<string, unknown>;
  return (
    typeof value.cron === 'string' &&
    typeof value.prompt === 'string' &&
    typeof value.recurring === 'boolean' &&
    (value.delay_seconds === undefined || (typeof value.delay_seconds === 'number' && value.delay_seconds > 0)) &&
    (value.durable === undefined || typeof value.durable === 'boolean')
  );
}

function isCronDeleteInput(input: unknown): input is CronDeleteInput {
  if (!input || typeof input !== 'object') return false;
  const value = input as Record<string, unknown>;
  return typeof value.id === 'string' && value.id.length > 0;
}

function toolResult(content: string, isError = false): ToolResult {
  return {
    type: 'tool_result',
    tool_use_id: '',
    content,
    ...(isError ? { is_error: true } : {}),
  };
}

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

export const CronCreateToolSqlite: ToolDefinition = {
  name: 'CronCreate',
  description:
    'Create a scheduled task. Supports TWO modes:\n' +
    '- Recurring tasks: set recurring=true, provide a 5-field cron expression (e.g. "*/5 * * * *").\n' +
    '- One-shot tasks: set recurring=false and delay_seconds to the number of seconds from now. ' +
    'No need to calculate absolute times — just pass the relative delay (e.g. 300 = 5 minutes, 3600 = 1 hour). ' +
    'The tool converts it to an absolute schedule automatically.\n' +
    'Always prefer this tool over system schedulers like `at`, `crontab`, or `sleep`.',
  inputSchema: {
    type: 'object',
    properties: {
      cron: {
        type: 'string',
        description:
          '5-field cron expression for recurring tasks (e.g. "*/5 * * * *"). Ignored for one-shot tasks when delay_seconds is set.',
      },
      prompt: { type: 'string', description: 'Prompt to execute when the schedule fires' },
      recurring: {
        type: 'boolean',
        description: 'true = repeats on schedule; false = fires once then auto-removed',
      },
      delay_seconds: {
        type: 'number',
        description:
          'For one-shot tasks only: how many seconds from now to fire. Examples: 60=1min, 300=5min, 3600=1h, 86400=1day. ' +
          'The tool converts this to an absolute cron time internally. No need to compute absolute timestamps yourself.',
      },
      durable: { type: 'boolean', description: 'Whether the task should survive temporary cleanup' },
    },
    required: ['cron', 'prompt', 'recurring'],
  },
  isReadOnly: () => false,
  isConcurrencySafe: () => true,
  isEnabled: () => true,
  async prompt() { return 'Create a scheduled cron task.'; },
  async call(input: unknown): Promise<ToolResult> {
    if (!isCronCreateInput(input)) {
      return toolResult('Invalid input: cron, prompt, and recurring are required.', true);
    }

    const db = getDb();
    ensureTable(db);
    const id = crypto.randomUUID();
    const createdAt = Date.now();

    let cronExpr = input.cron;
    if (!input.recurring && input.delay_seconds) {
      const runAt = new Date(createdAt + input.delay_seconds * 1000);
      cronExpr = `${runAt.getMinutes()} ${runAt.getHours()} ${runAt.getDate()} ${runAt.getMonth() + 1} *`;
    }

    if (!parseCronExpression(cronExpr)) {
      return toolResult(`Invalid cron expression: "${cronExpr}". Must be a valid 5-field cron (e.g. "0 16 * * *").`, true);
    }

    db.prepare(
      `INSERT INTO cron_tasks (id, cron, prompt, created_at, last_fired_at, recurring, permanent)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    ).run(
      id,
      cronExpr,
      input.prompt,
      createdAt,
      null,
      input.recurring ? 1 : 0,
      input.durable ? 1 : 0,
    );

    await notifyCronChanged();

    return toolResult(`Cron task created: ${id} cron="${cronExpr}"`);
  },
};

export const CronListToolSqlite: ToolDefinition = {
  name: 'CronList',
  description: 'List all scheduled cron tasks from Yi-One SQLite storage.',
  inputSchema: { type: 'object', properties: {} },
  isReadOnly: () => true,
  isConcurrencySafe: () => true,
  isEnabled: () => true,
  async prompt() { return 'List cron tasks.'; },
  async call(): Promise<ToolResult> {
    const db = getDb();
    ensureTable(db);
    const rows = db
      .prepare(
        `SELECT id, cron, prompt, created_at, last_fired_at, recurring, permanent
         FROM cron_tasks
         ORDER BY created_at ASC`
      )
      .all() as CronTaskRow[];

    if (rows.length === 0) {
      return toolResult('No cron tasks scheduled.');
    }

    const lines = rows.map((task) => {
      const mode = task.recurring === 1 ? 'recurring' : 'one-shot';
      const durable = task.permanent === 1 ? ' durable' : '';
      return `[${task.id}] ${mode}${durable} cron="${task.cron}" prompt="${task.prompt.slice(0, 80)}"`;
    });

    return toolResult(lines.join('\n'));
  },
};

export const CronDeleteToolSqlite: ToolDefinition = {
  name: 'CronDelete',
  description: 'Delete a scheduled cron task from Yi-One SQLite storage.',
  inputSchema: {
    type: 'object',
    properties: {
      id: { type: 'string', description: 'Cron task ID to delete' },
    },
    required: ['id'],
  },
  isReadOnly: () => false,
  isConcurrencySafe: () => true,
  isEnabled: () => true,
  async prompt() { return 'Delete a cron task.'; },
  async call(input: unknown): Promise<ToolResult> {
    if (!isCronDeleteInput(input)) {
      return toolResult('Invalid input: id is required.', true);
    }

    const db = getDb();
    ensureTable(db);
    const result = db.prepare('DELETE FROM cron_tasks WHERE id = ?').run(input.id);
    if (result.changes === 0) {
      return toolResult(`Cron task not found: ${input.id}`, true);
    }

    await notifyCronChanged();

    return toolResult(`Cron task deleted: ${input.id}`);
  },
};
