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
    const { cron_task_id } = body;
    if (!cron_task_id) {
      return Response.json({ error: 'cron_task_id is required' }, { status: 400 });
    }

    const tasks = await getCronService().listTasks();
    const task = tasks.find(t => t.id === cron_task_id);
    if (!task) {
      return Response.json({ success: false, message: 'Task not found' });
    }
    if ((task as unknown as { enabled?: boolean }).enabled === false) {
      return Response.json({ success: false, message: '该定时任务已被禁用' });
    }

    await getCronService().fireNow(cron_task_id);
    return Response.json({ success: true }, { status: 201 });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unknown error';
    return Response.json({ error: message }, { status: 500 });
  }
}
