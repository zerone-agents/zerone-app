import type { CronTask } from '@zerone-agent/agent-sdk';
import { resolveProvider } from '@/lib/provider-resolver';
import { getDefaultProviderId, getSetting, updateCronExecution } from '@/lib/db';
import { getStreamRegistry } from '@/lib/stream-registry';
import { CronModelUnavailableError } from '@/lib/cron/model-selection';

type SessionCreateResponse = {
  session?: {
    id: string;
  };
};

type ChatStartResponse = {
  sessionId?: string;
  started?: boolean;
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

function normalizeModelTarget(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function assertCronTargetAvailable(params: {
  providerId: string;
  model: string;
  modelSelectionId?: string;
  source: 'bound task' | 'global default';
}): void {
  const resolved = resolveProvider({
    providerId: params.providerId,
    model: params.model,
    skipFallback: true,
    preserveInvalidGlobalDefault: true,
  });
  const providerMatches = resolved.provider?.id === params.providerId;
  const modelMatches = resolved.availableModels.some((candidate) => candidate.modelId === params.model);
  if (!providerMatches || !modelMatches) {
    const requested = `${params.providerId}/${params.model}${params.modelSelectionId ? `/${params.modelSelectionId}` : ''}`;
    const actual = `${resolved.provider?.id || 'none'}/${resolved.model || 'none'}`;
    throw new CronModelUnavailableError(
      `Cron ${params.source} model target ${requested} is unavailable in the current provider catalog (resolved ${actual})`,
    );
  }
}

export async function resolveTaskModel(task: CronTask): Promise<{ model: string; modelSelectionId?: string; providerId: string }> {
  type TaskWithModel = CronTask & { model?: string; modelSelectionId?: string; providerId?: string };
  const tm = task as TaskWithModel;
  const taskProviderId = normalizeModelTarget(tm.providerId);
  const taskModel = normalizeModelTarget(tm.model);
  const taskSelectionId = normalizeModelTarget(tm.modelSelectionId) || undefined;

  if (taskProviderId && taskModel) {
    assertCronTargetAvailable({
      providerId: taskProviderId,
      model: taskModel,
      modelSelectionId: taskSelectionId,
      source: 'bound task',
    });
    return { model: taskModel, modelSelectionId: taskSelectionId, providerId: taskProviderId };
  }

  const globalProviderId = normalizeModelTarget(getSetting('global_default_model_provider'));
  const globalModel = normalizeModelTarget(getSetting('global_default_model'));
  const globalSelectionId = normalizeModelTarget(getSetting('global_default_model_selection_id')) || undefined;

  if (taskProviderId) {
    // The task explicitly chose a provider. Resolve its model only inside that
    // provider's own catalog; a cross-provider global default must never leak
    // the execution to a provider the user did not select.
    if (globalModel && globalProviderId === taskProviderId) {
      assertCronTargetAvailable({
        providerId: taskProviderId,
        model: globalModel,
        modelSelectionId: globalSelectionId,
        source: 'global default',
      });
      let modelSelectionId = globalSelectionId;
      if (!modelSelectionId) {
        const resolved = resolveProvider({
          providerId: taskProviderId,
          model: globalModel,
          skipFallback: true,
          preserveInvalidGlobalDefault: true,
        });
        const matches = resolved.availableModels.filter((candidate) => candidate.modelId === globalModel);
        if (matches.length === 1) {
          modelSelectionId = matches[0].selectionId || matches[0].modelId;
        }
      }
      return { model: globalModel, modelSelectionId, providerId: taskProviderId };
    }

    const resolved = resolveProvider({
      providerId: taskProviderId,
      skipFallback: true,
      preserveInvalidGlobalDefault: true,
    });
    const providerMatches = Boolean(resolved.provider) && resolved.provider?.id === taskProviderId;
    const model = normalizeModelTarget(resolved.model);
    const modelAvailable = Boolean(model)
      && resolved.availableModels.some((candidate) => candidate.modelId === model);
    if (!providerMatches || !modelAvailable) {
      const reason = !providerMatches
        ? `Cron bound task provider ${taskProviderId} is unavailable in the current provider catalog`
        : `Cron bound task provider ${taskProviderId} has no available model in the current provider catalog`;
      throw new CronModelUnavailableError(reason);
    }
    let modelSelectionId: string | undefined;
    const matches = resolved.availableModels.filter((candidate) => candidate.modelId === model);
    if (matches.length === 1) {
      modelSelectionId = matches[0].selectionId || matches[0].modelId;
    }
    return { model, modelSelectionId, providerId: taskProviderId };
  }

  if (taskModel) {
    const targetProviderId = taskProviderId || globalProviderId || normalizeModelTarget(getDefaultProviderId());
    if (!targetProviderId) {
      throw new CronModelUnavailableError(
        `Cron bound task model target ${taskModel} is unavailable: no provider is configured`,
      );
    }
    assertCronTargetAvailable({
      providerId: targetProviderId,
      model: taskModel,
      modelSelectionId: taskSelectionId,
      source: 'bound task',
    });
    return { model: taskModel, modelSelectionId: taskSelectionId, providerId: targetProviderId };
  }

  if (globalModel) {
    const targetProviderId = globalProviderId || normalizeModelTarget(getDefaultProviderId());
    if (!targetProviderId) {
      throw new CronModelUnavailableError(
        `Cron global default model target ${globalModel} is unavailable: no provider is configured`,
      );
    }
    assertCronTargetAvailable({
      providerId: targetProviderId,
      model: globalModel,
      modelSelectionId: globalSelectionId,
      source: 'global default',
    });
    let modelSelectionId = globalSelectionId;
    if (!modelSelectionId) {
      const resolved = resolveProvider({
        providerId: targetProviderId,
        model: globalModel,
        skipFallback: true,
        preserveInvalidGlobalDefault: true,
      });
      const matches = resolved.availableModels.filter((candidate) => candidate.modelId === globalModel);
      if (matches.length === 1) {
        modelSelectionId = matches[0].selectionId || matches[0].modelId;
      }
    }
    return { model: globalModel, modelSelectionId, providerId: targetProviderId };
  }

  const resolved = resolveProvider({
    providerId: taskProviderId || undefined,
    model: taskModel || undefined,
    preserveInvalidGlobalDefault: true,
  });
  let modelSelectionId: string | undefined;
  if (resolved.provider && resolved.model) {
    const matches = resolved.availableModels.filter((candidate) => candidate.modelId === resolved.model);
    if (matches.length === 1) {
      modelSelectionId = matches[0].selectionId || matches[0].modelId;
    }
  }
  return {
    model: normalizeModelTarget(resolved.model) || 'sonnet',
    modelSelectionId,
    providerId: resolved.provider?.id || '',
  };
}

type ResolvedTaskModel = Awaited<ReturnType<typeof resolveTaskModel>>;

async function postMessageAndWait(
  task: CronTask,
  sessionId: string,
  modelConfig: ResolvedTaskModel,
  signal: AbortSignal,
): Promise<string> {
  const registry = getStreamRegistry();
  const interruptRuntime = () => registry.interruptOrLatch(sessionId, signal.reason);

  // Do not arm a latch until the request is about to start. A signal that was
  // already aborted cannot have reached /api/chat, so there is no registration
  // to hand cancellation off to.
  signal.throwIfAborted();
  signal.addEventListener('abort', interruptRuntime, { once: true });

  try {
    const response = await fetch(`${getServerBaseUrl()}/api/chat`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        session_id: sessionId,
        content: task.prompt,
        mode: 'code',
        model: modelConfig.model,
        provider_id: modelConfig.providerId || undefined,
        model_selection_id: modelConfig.modelSelectionId || undefined,
        autoTrigger: true,
        cronRun: true,
      }),
      signal,
    });

    if (!response.ok) {
      const errorText = await response.text();
      throw new Error(`HTTP ${response.status}: ${errorText}`);
    }

    const started = await response.json() as ChatStartResponse;
    if (!started.started || started.sessionId !== sessionId) {
      throw new Error('Chat API did not acknowledge the requested session runtime');
    }

    const terminal = await registry.waitForCompletion(sessionId, { signal });
    if (!terminal) {
      throw new Error(`Chat runtime was not registered for session ${sessionId}`);
    }
    signal.throwIfAborted();

    if (terminal.phase === 'error' || terminal.error) {
      throw new Error(terminal.error || 'Chat runtime failed');
    }
    if (terminal.phase === 'stopped') {
      throw new Error('Chat runtime stopped before completion');
    }
    if (terminal.phase !== 'completed') {
      throw new Error(`Unexpected chat runtime phase: ${terminal.phase}`);
    }

    return terminal.finalMessageContent ?? terminal.streamingContent ?? '';
  } finally {
    signal.removeEventListener('abort', interruptRuntime);
  }
}

async function createHiddenSession(
  task: CronTask,
  modelConfig: ResolvedTaskModel,
  signal: AbortSignal,
): Promise<string> {
  const { model, modelSelectionId, providerId } = modelConfig;
  const data = await httpPost<SessionCreateResponse>('/api/chat/sessions', {
    title: `[Cron] ${task.prompt.slice(0, 40)}`,
    mode: 'code',
    working_directory: '',
    model,
    model_selection_id: modelSelectionId,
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
    // Resolve the execution's model triple once. Session creation and the
    // message send must observe the same provider/model/selection identity even
    // if global defaults change while the execution is starting.
    const modelConfig = await resolveTaskModel(task);
    const sessionId = await createHiddenSession(task, modelConfig, executionSignal);

    updateCronExecution(
      executionId,
      legacyLifecycle
        ? { session_id: sessionId, status: 'running' }
        : { session_id: sessionId },
    );

    const output = await postMessageAndWait(task, sessionId, modelConfig, executionSignal);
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
