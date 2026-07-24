import { NextRequest } from 'next/server';
import { updateCronExecution, getCronExecution, deleteCronExecution, markCronExecutionRead, archiveCronExecution } from '@/lib/db';

export async function GET(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const { id } = await params;
    const execution = getCronExecution(id);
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
    const { status, output, error, read, archived } = body;

    if (read === true) markCronExecutionRead(id);
    if (archived === true) {
      markCronExecutionRead(id);
      archiveCronExecution(id);
    }

    updateCronExecution(id, {
      status,
      output,
      error: error ?? undefined,
    });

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
    const execution = getCronExecution(id);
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
