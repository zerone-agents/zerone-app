import { NextRequest } from 'next/server';
import { getCronService } from '@/lib/cron/cron-service';
import { createCronExecution } from '@/lib/db';

export async function GET(request: NextRequest) {
  try {
    const { searchParams } = new URL(request.url);
    const cronTaskId = searchParams.get('cronTaskId');
    if (!cronTaskId) {
      return Response.json({ error: 'cronTaskId is required' }, { status: 400 });
    }
    const limit = parseInt(searchParams.get('limit') || '20', 10);
    const offset = parseInt(searchParams.get('offset') || '0', 10);
    const executions = getCronService().getExecutions(cronTaskId, limit, offset);
    return Response.json({ executions });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unknown error';
    return Response.json({ error: message }, { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  try {
    const body = await request.json();
    const { cron_task_id, session_id, prompt } = body;
    if (!cron_task_id || !prompt) {
      return Response.json({ error: 'cron_task_id and prompt are required' }, { status: 400 });
    }
    const id = createCronExecution(cron_task_id, session_id ?? null, prompt);
    return Response.json({ execution: { id, cron_task_id, session_id, prompt, status: 'running' } }, { status: 201 });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unknown error';
    return Response.json({ error: message }, { status: 500 });
  }
}
