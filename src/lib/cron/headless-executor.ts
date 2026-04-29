import type { CronTask } from '@zerone-agent/open-agent-sdk';
import { updateCronExecution } from '@/lib/db';

type SessionCreateResponse = {
  session?: {
    id: string;
  };
};

function getServerBaseUrl(): string {
  const port = process.env.PORT || process.env.SERVER_PORT || '3000';
  return `http://127.0.0.1:${port}`;
}

async function httpPost<T>(path: string, data: unknown): Promise<T> {
  const response = await fetch(`${getServerBaseUrl()}${path}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(data),
  });

  if (!response.ok) {
    const errorText = await response.text();
    throw new Error(`HTTP ${response.status}: ${errorText}`);
  }

  return response.json() as Promise<T>;
}

async function postMessageStream(task: CronTask, sessionId: string): Promise<void> {
  const response = await fetch(`${getServerBaseUrl()}/api/chat`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      session_id: sessionId,
      content: task.prompt,
      mode: 'code',
      model: 'sonnet',
      autoTrigger: true,
    }),
  });

  if (!response.ok) {
    const errorText = await response.text();
    throw new Error(`HTTP ${response.status}: ${errorText}`);
  }

  // 消费完整 SSE stream，保持 HTTP 连接直到 agent 执行完成
  if (response.body) {
    const reader = response.body.getReader();
    try {
      while (true) {
        const { done } = await reader.read();
        if (done) break;
      }
    } finally {
      reader.releaseLock();
    }
  }
}

async function createHiddenSession(task: CronTask): Promise<string> {
  const data = await httpPost<SessionCreateResponse>('/api/chat/sessions', {
    title: `[Cron] ${task.prompt.slice(0, 40)}`,
    mode: 'code',
    working_directory: '/',
    model: 'sonnet',
    hidden: true,
    permission_profile: 'full_access',
    agent_id: task.agentId || undefined,
  });

  if (!data.session?.id) {
    throw new Error('Failed to create hidden session');
  }

  return data.session.id;
}

export async function executeHeadless(
  task: CronTask,
  executionId: string
): Promise<void> {
  try {
    const sessionId = await createHiddenSession(task);

    updateCronExecution(executionId, {
      session_id: sessionId,
      status: 'running',
    });

    await postMessageStream(task, sessionId);

    updateCronExecution(executionId, { status: 'succeeded' });
    console.log(`[cron:headless] Task ${task.id} completed, session=${sessionId}`);
  } catch (error) {
    console.error(`[cron:headless] Task ${task.id} failed:`, error);
    updateCronExecution(executionId, {
      status: 'failed',
      error: error instanceof Error ? error.message : String(error),
    });
  }
}
