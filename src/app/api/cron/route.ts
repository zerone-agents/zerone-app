import { NextResponse } from 'next/server';
import { parseCronExpression } from '@/lib/cron-parser';
import { getCronService } from '@/lib/cron/cron-service';

// GET /api/cron — list all tasks
export async function GET() {
  const tasks = await getCronService().listTasks();
  return NextResponse.json(tasks);
}

// POST /api/cron — create a task
export async function POST(request: Request) {
  const body = await request.json();
  const { cron, prompt, recurring, permanent, agentId, name } = body;

  if (typeof cron !== 'string' || typeof prompt !== 'string' || typeof recurring !== 'boolean') {
    return NextResponse.json({ error: 'cron, prompt, recurring required' }, { status: 400 });
  }

  const isOneShot = cron === '@once' && !recurring;
  if (!isOneShot && !parseCronExpression(cron)) {
    return NextResponse.json({ error: `Invalid cron expression: "${cron}". Must be a valid 5-field cron.` }, { status: 400 });
  }
  if (isOneShot && recurring) {
    return NextResponse.json({ error: 'Recurring tasks require a valid cron expression.' }, { status: 400 });
  }

  // Validate agentId if provided
  if (agentId && !['bid', 'legal', 'policy', 'hr', 'finance', 'business'].includes(agentId)) {
    return NextResponse.json({ error: `Invalid agentId: "${agentId}". Must be one of: bid, legal, policy, hr, finance, business` }, { status: 400 });
  }

  const id = await getCronService().createTask({
    name,
    cron,
    prompt,
    recurring,
    permanent,
    agentId,
  });

  console.log('[cron] API POST /api/cron — created task', id, cron, recurring ? 'recurring' : 'one-shot', agentId ? `for agent: ${agentId}` : '');
  return NextResponse.json({ id });
}

// PATCH /api/cron — update a task by id
export async function PATCH(request: Request) {
  const body = await request.json();
  const { id, name, prompt } = body;

  if (!id) {
    return NextResponse.json({ error: 'id is required' }, { status: 400 });
  }

  await getCronService().updateTask(id, { name, prompt });

  console.log('[cron] API PATCH /api/cron — updated task', id);
  return NextResponse.json({ ok: true });
}
export async function DELETE(request: Request) {
  const { searchParams } = new URL(request.url);
  const id = searchParams.get('id');
  if (!id) {
    return NextResponse.json({ error: 'id query param required' }, { status: 400 });
  }

  await getCronService().deleteTask(id);

  console.log('[cron] API DELETE /api/cron — deleted task', id);
  return NextResponse.json({ ok: true });
}

// PATCH /api/cron — toggle task enabled/disabled
export async function PATCH(request: Request) {
  const body = await request.json();
  const { id, enabled } = body;

  if (typeof id !== 'string' || typeof enabled !== 'boolean') {
    return NextResponse.json({ error: 'id (string) and enabled (boolean) required' }, { status: 400 });
  }

  await getCronService().toggleTask(id, enabled);

  console.log('[cron] API PATCH /api/cron — toggled task', id, enabled ? 'enabled' : 'disabled');
  return NextResponse.json({ ok: true });
}
