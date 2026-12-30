import { NextRequest } from 'next/server';
import { getCronService } from '@/lib/cron/cron-service';
import { getCronUnreadCounts, markCronTaskExecutionsRead, getCronExecutionDates, archiveCronTaskExecutions } from '@/lib/db';
import { getVisibleCronTask, isCurrentAccountCronTask, listVisibleCronTasks } from '@/lib/cron/account-scope';


export async function GET(request: NextRequest) {
  try {
    const { searchParams } = new URL(request.url);
    if (searchParams.get('unread') === 'true') {
      const visibleTaskIds = new Set((await listVisibleCronTasks()).map((task) => task.id));
      return Response.json(getCronUnreadCounts(visibleTaskIds));
    }
    const cronTaskId = searchParams.get('cronTaskId');
    if (!cronTaskId) {
      return Response.json({ error: 'cronTaskId is required' }, { status: 400 });
    }
    const task = await getVisibleCronTask(cronTaskId);
    if (!task) return Response.json({ error: 'Task not found' }, { status: 404 });
    if (searchParams.get('dateOptions') === 'true') return Response.json({ dates: getCronExecutionDates(cronTaskId) });
    const limit = parseInt(searchParams.get('limit') || '20', 10);
    const offset = parseInt(searchParams.get('offset') || '0', 10);
    const unreadOnly = searchParams.get('unreadOnly') === 'true';
    const date = searchParams.get('date') || undefined;
    const { executions, total } = getCronService().getExecutions(cronTaskId, limit, offset, unreadOnly, date);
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
    const task = await getCronService().getTask(cron_task_id);
    if (task && !isCurrentAccountCronTask(task)) {
      return Response.json({ error: 'Task not found' }, { status: 404 });
    }

    const executionId = await getCronService().fireNow(cron_task_id);
    return Response.json({ success: true, executionId }, { status: 201 });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unknown error';
    return Response.json({ success: false, message }, { status: 500 });
  }
}

export async function PATCH(request: NextRequest) {
  const { cronTaskId, readAll, archiveAll } = await request.json();
  if (!cronTaskId || (readAll !== true && archiveAll !== true)) return Response.json({ error: 'cronTaskId and an action are required' }, { status: 400 });
  const task = await getVisibleCronTask(cronTaskId);
  if (!task) return Response.json({ error: 'Task not found' }, { status: 404 });
  if (readAll === true) markCronTaskExecutionsRead(cronTaskId);
  if (archiveAll === true) archiveCronTaskExecutions(cronTaskId);
  return Response.json({ ok: true });
}
