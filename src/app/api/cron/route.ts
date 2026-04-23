import { NextResponse } from 'next/server';
import { getDb } from '@/lib/db';
import { parseCronExpression } from '@/lib/cron-parser';

// ── Inline cron table bootstrap (shared with SqliteCronStorage) ──

function ensureTable(db: ReturnType<typeof getDb>) {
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

  // Migration: Add agent_id column if it doesn't exist
  try {
    db.exec('ALTER TABLE cron_tasks ADD COLUMN agent_id TEXT');
  } catch {}
}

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

function rowToTask(row: CronTaskRow) {
  return {
    id: row.id,
    cron: row.cron,
    prompt: row.prompt,
    createdAt: row.created_at,
    lastFiredAt: row.last_fired_at ?? undefined,
    recurring: row.recurring === 1,
    permanent: row.permanent === 1,
    agentId: row.agent_id ?? undefined,
  };
}

// GET /api/cron — list all tasks
export async function GET() {
  const db = getDb();
  ensureTable(db);
  const rows = db
    .prepare(
      `SELECT id, cron, prompt, created_at, last_fired_at, recurring, permanent, agent_id
       FROM cron_tasks ORDER BY created_at ASC`
    )
    .all() as CronTaskRow[];
  return NextResponse.json(rows.map(rowToTask));
}

// POST /api/cron — create a task
export async function POST(request: Request) {
  const body = await request.json();
  const { cron, prompt, recurring, permanent, agentId } = body;

  if (typeof cron !== 'string' || typeof prompt !== 'string' || typeof recurring !== 'boolean') {
    return NextResponse.json({ error: 'cron, prompt, recurring required' }, { status: 400 });
  }

  if (!parseCronExpression(cron)) {
    return NextResponse.json({ error: `Invalid cron expression: "${cron}". Must be a valid 5-field cron.` }, { status: 400 });
  }

  // Validate agentId if provided
  if (agentId && !['bid', 'legal', 'policy', 'hr', 'finance', 'business'].includes(agentId)) {
    return NextResponse.json({ error: `Invalid agentId: "${agentId}". Must be one of: bid, legal, policy, hr, finance, business` }, { status: 400 });
  }

  const db = getDb();
  ensureTable(db);
  const id = crypto.randomUUID();
  const createdAt = Date.now();

  db.prepare(
    `INSERT INTO cron_tasks (id, cron, prompt, created_at, last_fired_at, recurring, permanent, agent_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(id, cron, prompt, createdAt, null, recurring ? 1 : 0, permanent ? 1 : 0, agentId ?? null);

  console.log('[cron] API POST /api/cron — created task', id, cron, recurring ? 'recurring' : 'one-shot', agentId ? `for agent: ${agentId}` : '');
  return NextResponse.json({ id });
}

// DELETE /api/cron — delete a task by id (query param)
export async function DELETE(request: Request) {
  const { searchParams } = new URL(request.url);
  const id = searchParams.get('id');
  if (!id) {
    return NextResponse.json({ error: 'id query param required' }, { status: 400 });
  }

  const db = getDb();
  ensureTable(db);
  db.prepare('DELETE FROM cron_tasks WHERE id = ?').run(id);

  console.log('[cron] API DELETE /api/cron — deleted task', id);
  return NextResponse.json({ ok: true });
}
