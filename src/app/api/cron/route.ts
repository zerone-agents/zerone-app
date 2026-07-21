import { NextResponse } from 'next/server';
import { getCronService } from '@/lib/cron/cron-service';
import { getCronRuntime, validateCronTaskSchedule } from '@/lib/cron/cron-runtime';
import { setCronTaskValidationError } from '@/lib/db';

// GET /api/cron — list all tasks
export async function GET() {
  const tasks = await getCronService().listTasks();
  return NextResponse.json(tasks);
}

// POST /api/cron — create a task
export async function POST(request: Request) {
  const body = await request.json();
  const { cron, prompt, recurring, permanent, agentId, name, model, modelSelectionId, providerId } = body;

  if (typeof cron !== 'string' || typeof prompt !== 'string' || typeof recurring !== 'boolean') {
    return NextResponse.json({ error: 'cron, prompt, recurring required' }, { status: 400 });
  }

  const validationError = validateCronTaskSchedule(cron, recurring);
  if (validationError) {
    return NextResponse.json({ error: validationError }, { status: 400 });
  }

  const id = await getCronService().createTask({
    name,
    cron,
    prompt,
    recurring,
    permanent,
    agentId,
    model,
    modelSelectionId,
    providerId,
  });

  console.log('[cron] API POST /api/cron — created task', id, cron, recurring ? 'recurring' : 'one-shot', agentId ? `for agent: ${agentId}` : '');
  return NextResponse.json({ id });
}

export async function PATCH(request: Request) {
  const body = await request.json();
  const { id, name, prompt, enabled, cron, agentId, recurring, model, modelSelectionId, providerId } = body;

  if (!id) {
    return NextResponse.json({ error: 'id is required' }, { status: 400 });
  }

  const hasScheduleOrTaskUpdate = [
    'cron',
    'recurring',
    'name',
    'prompt',
    'agentId',
    'model',
    'modelSelectionId',
    'providerId',
  ].some((field) => Object.prototype.hasOwnProperty.call(body, field));
  if (Object.prototype.hasOwnProperty.call(body, 'enabled') && hasScheduleOrTaskUpdate) {
    return NextResponse.json(
      { error: 'enabled cannot be updated with schedule or task fields' },
      { status: 400 },
    );
  }

  const currentTask = (await getCronRuntime().storage.load()).find((task) => task.id === id);
  let clearValidationError = false;
  if (currentTask) {
    const effectiveCron = typeof cron === 'string' ? cron : currentTask.cron;
    const effectiveRecurring = typeof recurring === 'boolean' ? recurring : currentTask.recurring;
    const validationError = validateCronTaskSchedule(effectiveCron, effectiveRecurring);
    if (validationError) {
      return NextResponse.json({ error: validationError }, { status: 400 });
    }
    clearValidationError = true;
  }

  if (typeof enabled === 'boolean') {
    await getCronService().toggleTask(id, enabled);
    console.log('[cron] API PATCH — toggled task', id, enabled ? 'enabled' : 'disabled');
  } else {
    await getCronService().updateTask(id, { name, prompt, cron, agentId, recurring, model, modelSelectionId, providerId });
    console.log('[cron] API PATCH — updated task', id);
  }
  if (clearValidationError) setCronTaskValidationError(id, null);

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
