import { NextResponse } from 'next/server';
import { getCronService } from '@/lib/cron/cron-service';
import { getCronRuntime, validateCronTaskSchedule } from '@/lib/cron/cron-runtime';
import { setCronTaskValidationError, getSession } from '@/lib/db';
import { currentOwnerAccountId, effectiveSessionWorkspace } from '@/lib/cron/owner-context';
import {
  cronAccountResponseHeaders,
  getVisibleCronTaskSnapshot,
  isCurrentAccountCronTask,
  listVisibleCronTasksSnapshot,
} from '@/lib/cron/account-scope';
import {
  CRON_ACCOUNT_CONTEXT_HEADER,
  CRON_ACCOUNT_CONTEXT_MISMATCH,
  CRON_ACCOUNT_KEY_HEADER,
  CRON_ACCOUNT_SYNC_PENDING,
  CRON_TRUSTED_ACCOUNT_CONTEXT,
  decodeCronAccountHeader,
} from '@/lib/cron/account-visibility';

type TrustedCreateContext =
  | { ok: true; trusted: boolean; accountKey: string | null }
  | { ok: false; response: NextResponse };

function validateTrustedCreateContext(request: Request): TrustedCreateContext {
  if (request.headers.get(CRON_ACCOUNT_CONTEXT_HEADER) !== CRON_TRUSTED_ACCOUNT_CONTEXT) {
    return { ok: true, trusted: false, accountKey: null };
  }
  const decoded = decodeCronAccountHeader(request.headers.get(CRON_ACCOUNT_KEY_HEADER));
  const serverAccountKey = currentOwnerAccountId();
  const headers = cronAccountResponseHeaders(serverAccountKey);
  if (!decoded.present || !decoded.accountKey || !serverAccountKey) {
    return {
      ok: false,
      response: NextResponse.json(
        { error: CRON_ACCOUNT_SYNC_PENDING, code: CRON_ACCOUNT_SYNC_PENDING },
        { status: 409, headers },
      ),
    };
  }
  if (decoded.accountKey !== serverAccountKey) {
    return {
      ok: false,
      response: NextResponse.json(
        { error: CRON_ACCOUNT_CONTEXT_MISMATCH, code: CRON_ACCOUNT_CONTEXT_MISMATCH },
        { status: 409, headers },
      ),
    };
  }
  return { ok: true, trusted: true, accountKey: serverAccountKey };
}

// GET /api/cron — list tasks visible to the trusted current account
export async function GET() {
  const { tasks, accountKey } = await listVisibleCronTasksSnapshot();
  return NextResponse.json(tasks, { headers: cronAccountResponseHeaders(accountKey) });
}

// POST /api/cron — create a task
export async function POST(request: Request) {
  const body = await request.json();
  const { cron, prompt, agentId, name, model, modelSelectionId, providerId } = body;

  if (Object.prototype.hasOwnProperty.call(body, 'recurring')) {
    return NextResponse.json({ error: 'recurring is no longer supported' }, { status: 400 });
  }

  if (typeof cron !== 'string' || typeof prompt !== 'string') {
    return NextResponse.json({ error: 'cron and prompt required' }, { status: 400 });
  }

  const validationError = validateCronTaskSchedule(cron);
  if (validationError) {
    return NextResponse.json({ error: validationError }, { status: 400 });
  }

  const trustedContext = validateTrustedCreateContext(request);
  if (!trustedContext.ok) return trustedContext.response;

  let ownerFields: { ownerSessionId?: string; ownerAccountId: string; ownerWorkspace?: string } | undefined;
  const requestedSessionId = typeof body.session_id === 'string' ? body.session_id
    : typeof body.ownerSessionId === 'string' ? body.ownerSessionId : undefined;
  if (requestedSessionId) {
    const session = getSession(requestedSessionId);
    if (!session || session.status === 'archived') {
      return NextResponse.json({ error: 'Owner session not found or archived' }, { status: 400 });
    }
    const workspace = effectiveSessionWorkspace(session);
    if (!workspace) {
      return NextResponse.json({ error: 'Owner session workspace is required' }, { status: 400 });
    }
    const accountId = trustedContext.trusted ? trustedContext.accountKey : currentOwnerAccountId();
    if (!accountId) {
      return NextResponse.json(
        { error: CRON_ACCOUNT_SYNC_PENDING, code: CRON_ACCOUNT_SYNC_PENDING },
        { status: 400, headers: cronAccountResponseHeaders(null) },
      );
    }
    ownerFields = {
      ownerSessionId: session.id,
      ownerAccountId: accountId,
      ownerWorkspace: workspace,
    };
  } else {
    // Independent manual tasks bind the trusted signed-in account for visibility,
    // without binding a chat session or workspace. Legacy rows are never migrated.
    const accountId = trustedContext.trusted ? trustedContext.accountKey : currentOwnerAccountId();
    if (accountId) ownerFields = { ownerAccountId: accountId };
  }

  const id = await getCronService().createTask({
    name,
    cron,
    prompt,
    agentId,
    model,
    modelSelectionId,
    providerId,
    oneShot: body.oneShot === true,
    ...ownerFields,
  });

  console.log('[cron] API POST /api/cron — created task', id, cron, agentId ? `for agent: ${agentId}` : '');
  const responseAccountKey = ownerFields?.ownerAccountId ?? currentOwnerAccountId();
  return NextResponse.json({ id }, { headers: cronAccountResponseHeaders(responseAccountKey) });
}

export async function PATCH(request: Request) {
  const body = await request.json();
  const { id, name, prompt, enabled, cron, agentId, model, modelSelectionId, providerId } = body;

  if (!id) {
    return NextResponse.json({ error: 'id is required' }, { status: 400 });
  }

  if (Object.prototype.hasOwnProperty.call(body, 'recurring')) {
    return NextResponse.json({ error: 'recurring is no longer supported' }, { status: 400 });
  }

  const hasScheduleOrTaskUpdate = [
    'cron',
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

  // Use storage.load() rather than service.getTask() so an invalid PATCH never
  // starts the runtime/scheduler and mutates next_run_at before validation.
  const currentTask = (await getCronRuntime().storage.load()).find((task) => task.id === id);
  const accountKey = currentOwnerAccountId();
  if (!currentTask || !isCurrentAccountCronTask(currentTask)) {
    return NextResponse.json(
      { error: 'CRON_TASK_NOT_FOUND', code: 'CRON_TASK_NOT_FOUND' },
      { status: 404, headers: cronAccountResponseHeaders(accountKey) },
    );
  }
  let clearValidationError = false;
  if (currentTask) {
    const effectiveCron = typeof cron === 'string' ? cron : currentTask.cron;
    const validationError = validateCronTaskSchedule(effectiveCron);
    if (validationError) {
      return NextResponse.json({ error: validationError }, { status: 400 });
    }
    clearValidationError = true;
  }

  if (typeof enabled === 'boolean') {
    await getCronService().toggleTask(id, enabled);
    console.log('[cron] API PATCH — toggled task', id, enabled ? 'enabled' : 'disabled');
  } else {
    await getCronService().updateTask(id, { name, prompt, cron, agentId, model, modelSelectionId, providerId });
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

  const { task, accountKey } = await getVisibleCronTaskSnapshot(id);
  const existingTask = task ?? (await getCronService().getTask(id));
  if (existingTask && !task) {
    return NextResponse.json(
      { error: 'CRON_TASK_NOT_FOUND', code: 'CRON_TASK_NOT_FOUND' },
      { status: 404, headers: cronAccountResponseHeaders(accountKey) },
    );
  }

  await getCronService().deleteTask(id);

  console.log('[cron] API DELETE /api/cron — deleted task', id);
  return NextResponse.json({ ok: true }, { headers: cronAccountResponseHeaders(currentOwnerAccountId()) });
}
