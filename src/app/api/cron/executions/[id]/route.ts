import { NextRequest } from 'next/server';
import { updateCronExecution, getCronExecution, deleteCronExecution, markCronExecutionRead, archiveCronExecution } from '@/lib/db';
import { getCronService } from '@/lib/cron/cron-service';
import { getVisibleCronTask } from '@/lib/cron/account-scope';

async function getVisibleExecution(id: string) {
  const execution = getCronExecution(id);
  if (!execution) return null;
  const task = await getVisibleCronTask(execution.cron_task_id);
  return task ? execution : null;
}

export async function GET(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const { id } = await params;
    const execution = await getVisibleExecution(id);
    if (!execution) {
      return Response.json({ error: 'Execution not found' }, { status: 404 });
    }
    return Response.json({ execution });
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
