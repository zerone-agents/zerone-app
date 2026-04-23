import type { CronTask, ChatSession, CronExecution } from '../../src/types/index';

/**
 * Execute a cron task without a renderer window.
 * Calls the local Next.js API directly via HTTP.
 */
export async function executeCronHeadless(
  task: CronTask,
  serverPort: number | null
): Promise<void> {
  if (!serverPort) {
    console.error('[cron:headless] No server port available');
    return;
  }

  try {
    // Step 1: Create a hidden chat session
    const session = await httpPost(serverPort, '/api/chat/sessions', {
      title: `[Cron] ${task.prompt.slice(0, 40)}`,
      mode: 'code',
      working_directory: '/',
      model: 'sonnet',
      hidden: true,
      permission_profile: 'full_access',
      agent_id: task.agentId || undefined,
    });

    if (!session?.id) {
      console.error('[cron:headless] Failed to create session');
      return;
    }

    // Step 2: Create execution record
    const execution = await httpPost(serverPort, '/api/cron/executions', {
      cron_task_id: task.id,
      session_id: session.id,
      prompt: task.prompt,
      status: 'running',
    });

    // Step 3: Trigger stream execution
    await httpPost(serverPort, `/api/chat/sessions/${session.id}/messages`, {
      content: task.prompt,
      mode: 'code',
      model: 'sonnet',
      autoTrigger: true,
    });

    console.log(`[cron:headless] Task ${task.id} started, session=${session.id}`);
  } catch (err) {
    console.error(`[cron:headless] Task ${task.id} failed:`, err);
  }
}

/**
 * Helper function to make HTTP POST requests to the Next.js server
 */
async function httpPost<T>(port: number, path: string, data: any): Promise<T> {
  const url = `http://127.0.0.1:${port}${path}`;
  const response = await fetch(url, {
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

  return response.json();
}