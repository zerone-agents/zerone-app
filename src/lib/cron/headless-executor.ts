import type { CronTask } from '@zerone-agent/open-agent-sdk';
import { resolveProvider } from '@/lib/provider-resolver';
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

async function httpPost<T>(path: string, data: unknown, signal: AbortSignal): Promise<T> {
  const response = await fetch(`${getServerBaseUrl()}${path}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(data),
    signal,
  });

  if (!response.ok) {
    const errorText = await response.text();
    throw new Error(`HTTP ${response.status}: ${errorText}`);
  }

  return response.json() as Promise<T>;
}

async function resolveTaskModel(task: CronTask): Promise<{ model: string; providerId: string }> {
  type TaskWithModel = CronTask & { model?: string; providerId?: string };
  const tm = task as TaskWithModel;
  if (tm.model && tm.providerId) {
    return { model: tm.model, providerId: tm.providerId };
  }
  const resolved = resolveProvider({
    providerId: tm.providerId || undefined,
    model: tm.model || undefined,
  });
  return {
    model: resolved.model || 'sonnet',
    providerId: resolved.provider?.id || '',
  };
}

async function postMessageStream(
  task: CronTask,
  sessionId: string,
  signal: AbortSignal,
): Promise<string> {
  const { model } = await resolveTaskModel(task);
  const response = await fetch(`${getServerBaseUrl()}/api/chat`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      session_id: sessionId,
      content: task.prompt,
      mode: 'code',
      model,
      autoTrigger: true,
    }),
    signal,
  });

  if (!response.ok) {
    const errorText = await response.text();
    throw new Error(`HTTP ${response.status}: ${errorText}`);
  }

  // 消费 SSE stream，收集文本输出
  const chunks: string[] = [];
  if (response.body) {
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    try {
      while (true) {
        if (signal.aborted) throw signal.reason;
        const { done, value } = await reader.read();
        if (signal.aborted) throw signal.reason;
        if (done) break;
        const text = decoder.decode(value, { stream: true });
        for (const line of text.split('\n')) {
          if (line.startsWith('data: ')) {
            try {
              const event = JSON.parse(line.slice(6));
              if (event.type === 'text') {
                chunks.push(event.data);
              }
            } catch {
              // skip non-JSON lines
            }
          }
        }
      }
    } finally {
      reader.releaseLock();
    }
  }
  return chunks.join('');
}

async function createHiddenSession(task: CronTask, signal: AbortSignal): Promise<string> {
  const { model, providerId } = await resolveTaskModel(task);
  const data = await httpPost<SessionCreateResponse>('/api/chat/sessions', {
    title: `[Cron] ${task.prompt.slice(0, 40)}`,
    mode: 'code',
    working_directory: '/',
    model,
    provider_id: providerId,
    hidden: true,
    permission_profile: 'full_access',
    agent_id: task.agentId || undefined,
  }, signal);

  if (!data.session?.id) {
    throw new Error('Failed to create hidden session');
  }

  return data.session.id;
}

export function executeHeadless(task: CronTask, executionId: string): Promise<void>;
export function executeHeadless(
  task: CronTask,
  executionId: string,
  signal: AbortSignal,
): Promise<{ output: string }>;
export async function executeHeadless(
  task: CronTask,
  executionId: string,
  signal?: AbortSignal,
): Promise<void | { output: string }> {
  const legacyLifecycle = signal === undefined;
  const executionSignal = signal ?? new AbortController().signal;

  try {
    executionSignal.throwIfAborted();
    const sessionId = await createHiddenSession(task, executionSignal);

    updateCronExecution(
      executionId,
      legacyLifecycle
        ? { session_id: sessionId, status: 'running' }
        : { session_id: sessionId },
    );

    const output = await postMessageStream(task, sessionId, executionSignal);
    executionSignal.throwIfAborted();

    if (legacyLifecycle) {
      updateCronExecution(executionId, { status: 'succeeded', output });
    }
    console.log(`[cron:headless] Task ${task.id} completed, session=${sessionId}`);
    return legacyLifecycle ? undefined : { output };
  } catch (error) {
    if (!legacyLifecycle) throw error;

    console.error(`[cron:headless] Task ${task.id} failed:`, error);
    updateCronExecution(executionId, {
      status: 'failed',
      error: error instanceof Error ? error.message : String(error),
    });
  }
}
