import { NextRequest } from 'next/server';
import { getCronService } from '@/lib/cron/cron-service';


export async function GET(request: NextRequest) {
  try {
    const { searchParams } = new URL(request.url);
    const cronTaskId = searchParams.get('cronTaskId');
    if (!cronTaskId) {
      return Response.json({ error: 'cronTaskId is required' }, { status: 400 });
    }
    const limit = parseInt(searchParams.get('limit') || '20', 10);
    const offset = parseInt(searchParams.get('offset') || '0', 10);
    const { executions, total } = getCronService().getExecutions(cronTaskId, limit, offset);
    return Response.json({ executions, total });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unknown error';
    return Response.json({ error: message }, { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  try {
    const body = await request.json();
    const { cron_task_id } = body;
    if (!cron_task_id) {
      return Response.json({ error: 'cron_task_id is required' }, { status: 400 });
    }

    const executionId = await getCronService().fireNow(cron_task_id);
    return Response.json({ success: true, executionId }, { status: 201 });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unknown error';
    return Response.json({ success: false, message }, { status: 500 });
  }
}
