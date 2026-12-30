import { NextRequest } from 'next/server';
import { updateCronExecution, getCronExecution, deleteCronExecution, markCronExecutionRead, archiveCronExecution } from '@/lib/db';
import { getCronService } from '@/lib/cron/cron-service';
import { cronAccountResponseHeaders, getVisibleCronTaskSnapshot } from '@/lib/cron/account-scope';
import { currentOwnerAccountId } from '@/lib/cron/owner-context';

async function getVisibleExecutionSnapshot(id: string) {
  const execution = getCronExecution(id);
  if (!execution) return { execution: null, accountKey: currentOwnerAccountId() };
  const { task, accountKey } = await getVisibleCronTaskSnapshot(execution.cron_task_id);
  return { execution: task ? execution : null, accountKey };
}

async function getVisibleExecution(id: string) {
  return (await getVisibleExecutionSnapshot(id)).execution;
}

export async function GET(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const { id } = await params;
    const { execution, accountKey } = await getVisibleExecutionSnapshot(id);
    if (!execution) {
      return Response.json(
        { error: 'CRON_EXECUTION_NOT_FOUND', code: 'CRON_EXECUTION_NOT_FOUND' },
        { status: 404, headers: cronAccountResponseHeaders(accountKey) },
      );
    }
    return Response.json({ execution }, { headers: cronAccountResponseHeaders(accountKey) });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unknown error';
    return Response.json({ error: message }, { status: 500 });
  }
}

export async function PATCH(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const { id } = await params;
    const body = await request.json();
    const { status, output, error, read, archived, cancel, claimEpoch, generationId } = body;

    const visibleExecution = await getVisibleExecution(id);
    if (!visibleExecution) {
      return Response.json({ error: 'Execution not found' }, { status: 404 });
    }

    if (cancel === true) {
      const service = getCronService();
      await service.start();
      const result = service.cancelExecution(id, {
        claimEpoch: typeof claimEpoch === 'number' ? claimEpoch : undefined,
        generationId: typeof generationId === 'string' ? generationId : undefined,
      });
      return Response.json({ cancelled: result.cancelled, execution: getCronExecution(id) });
    }

    if (read === true) markCronExecutionRead(id);
    if (archived === true) {
      markCronExecutionRead(id);
      archiveCronExecution(id);
    }

    if (status !== undefined || output !== undefined || error !== undefined) {
      updateCronExecution(id, {
        status,
        output,
        error: error ?? undefined,
      });
    }

    const execution = getCronExecution(id);
    return Response.json({ execution });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unknown error';
    return Response.json({ error: message }, { status: 500 });
  }
}

export async function DELETE(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const { id } = await params;
    const execution = await getVisibleExecution(id);
    if (!execution) {
      return Response.json({ error: 'Execution not found' }, { status: 404 });
    }
    deleteCronExecution(id);
    return Response.json({ success: true });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unknown error';
    return Response.json({ error: message }, { status: 500 });
  }
}
