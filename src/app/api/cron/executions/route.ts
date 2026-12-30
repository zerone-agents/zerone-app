import { NextRequest } from 'next/server';
import { getCronService } from '@/lib/cron/cron-service';
import { getCronUnreadCounts, markCronTaskExecutionsRead, getCronExecutionDates, archiveCronTaskExecutions } from '@/lib/db';
import {
  cronAccountResponseHeaders,
  getVisibleCronTaskSnapshot,
  listVisibleCronTasksSnapshot,
} from '@/lib/cron/account-scope';


export async function GET(request: NextRequest) {
  try {
    const { searchParams } = new URL(request.url);
    if (searchParams.get('unread') === 'true') {
      const { tasks, accountKey } = await listVisibleCronTasksSnapshot();
      const visibleTaskIds = new Set(tasks.map((task) => task.id));
      return Response.json(getCronUnreadCounts(visibleTaskIds), {
        headers: cronAccountResponseHeaders(accountKey),
      });
    }
    const cronTaskId = searchParams.get('cronTaskId');
    if (!cronTaskId) {
      return Response.json({ error: 'cronTaskId is required' }, { status: 400 });
    }
    const { task, accountKey } = await getVisibleCronTaskSnapshot(cronTaskId);
    if (!task) {
      return Response.json(
        { error: 'CRON_TASK_NOT_FOUND', code: 'CRON_TASK_NOT_FOUND' },
        { status: 404, headers: cronAccountResponseHeaders(accountKey) },
      );
    }
    if (searchParams.get('dateOptions') === 'true') {
      return Response.json({ dates: getCronExecutionDates(cronTaskId) }, {
        headers: cronAccountResponseHeaders(accountKey),
      });
    }
    const limit = parseInt(searchParams.get('limit') || '20', 10);
    const offset = parseInt(searchParams.get('offset') || '0', 10);
    const unreadOnly = searchParams.get('unreadOnly') === 'true';
    const date = searchParams.get('date') || undefined;
    const { executions, total } = getCronService().getExecutions(cronTaskId, limit, offset, unreadOnly, date);
    return Response.json({ executions, total }, { headers: cronAccountResponseHeaders(accountKey) });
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
    const { task, accountKey } = await getVisibleCronTaskSnapshot(cron_task_id);
    if (!task) {
      return Response.json(
        { error: 'CRON_TASK_NOT_FOUND', code: 'CRON_TASK_NOT_FOUND' },
        { status: 404, headers: cronAccountResponseHeaders(accountKey) },
      );
    }

    const executionId = await getCronService().fireNow(cron_task_id);
    return Response.json({ success: true, executionId }, {
      status: 201,
      headers: cronAccountResponseHeaders(accountKey),
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unknown error';
    return Response.json({ success: false, message }, { status: 500 });
  }
}

export async function PATCH(request: NextRequest) {
  const { cronTaskId, readAll, archiveAll } = await request.json();
  if (!cronTaskId || (readAll !== true && archiveAll !== true)) return Response.json({ error: 'cronTaskId and an action are required' }, { status: 400 });
  const { task, accountKey } = await getVisibleCronTaskSnapshot(cronTaskId);
  if (!task) {
    return Response.json(
      { error: 'CRON_TASK_NOT_FOUND', code: 'CRON_TASK_NOT_FOUND' },
      { status: 404, headers: cronAccountResponseHeaders(accountKey) },
    );
  }
  if (readAll === true) markCronTaskExecutionsRead(cronTaskId);
  if (archiveAll === true) archiveCronTaskExecutions(cronTaskId);
  return Response.json({ ok: true });
}
