import { NextRequest, NextResponse } from 'next/server';
import { createTask } from '@/lib/db';
import { readAppTasks } from '@/lib/session-store/app-todos';
import type { TasksResponse, TaskResponse, ErrorResponse, CreateTaskRequest } from '@/types';

export async function GET(request: NextRequest) {
  const { searchParams } = request.nextUrl;
  const sessionId = searchParams.get('session_id');

  if (!sessionId) {
    return NextResponse.json<ErrorResponse>(
      { error: 'Missing session_id parameter' },
      { status: 400 }
    );
  }

  try {
    const tasks = await readAppTasks(sessionId);
    return NextResponse.json<TasksResponse>({ tasks });
  } catch (error) {
    return NextResponse.json<ErrorResponse>(
      { error: error instanceof Error ? error.message : 'Failed to get tasks' },
      { status: 500 }
    );
  }
}

export async function POST(request: NextRequest) {
  try {
    const body: CreateTaskRequest = await request.json();

    if (!body.session_id || !body.title) {
      return NextResponse.json<ErrorResponse>(
        { error: 'Missing session_id or title' },
        { status: 400 }
      );
    }

    const task = createTask(body.session_id, body.title, body.description);
    return NextResponse.json<TaskResponse>({ task }, { status: 201 });
  } catch (error) {
    return NextResponse.json<ErrorResponse>(
      { error: error instanceof Error ? error.message : 'Failed to create task' },
      { status: 500 }
    );
  }
}

/** Legacy mirror writes are forbidden; SDK TodoWrite owns this state. */
export async function PUT() {
  return NextResponse.json<ErrorResponse>({error:'SDK todo mirror synchronization has been removed'}, {status:410});
}
