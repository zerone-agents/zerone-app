import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { build } from 'esbuild';
import { NextRequest } from 'next/server';
import * as dbModule from '@/lib/db';
import * as continueClaimsModule from '@/lib/db/continue-claims';
import * as providerResolverModule from '@/lib/provider-resolver';
import * as skillResolverModule from '@/lib/skill-resolver';
import * as streamRegistryModule from '@/lib/stream-registry';
import {
  closeDb,
  createProvider,
  getDb,
  getSetting,
  setCurrentAccountKey,
  setDefaultProviderId,
  setProviderOptions,
  upsertProviderPreset,
} from '@/lib/db';
import { executeHeadless } from '@/lib/cron/headless-executor';
import {
  CRON_MODEL_UNAVAILABLE,
  CronModelUnavailableError,
} from '@/lib/cron/model-selection';
import { getStreamRegistry } from '@/lib/stream-registry';
import * as sessionsRoute from '@/app/api/chat/sessions/route';
import type { AgentRuntimeEvent, AgentStreamOptions, CronTask } from '@/types';

const nodeRequire = createRequire(import.meta.url);
const PROVIDER_ID = 'p1';
const PRESET_KEY = 'exec-preset-round6';
const originalDataDir = process.env.ZERONE_DATA_DIR;

let tmpDir: string | undefined;
let originalFetch: typeof fetch;
let streamChatHandler: (options: AgentStreamOptions) => ReadableStream<AgentRuntimeEvent>;
let chatPostPromise: Promise<(request: NextRequest) => Promise<Response>> | null = null;

async function loadChatPost(): Promise<(request: NextRequest) => Promise<Response>> {
  if (!chatPostPromise) {
    chatPostPromise = (async () => {
      const overrides: Record<string, unknown> = {
        '@/lib/agent-client': {
          streamChat: (options: AgentStreamOptions) => streamChatHandler(options),
        },
        '@/lib/db': dbModule,
        '@/lib/db/continue-claims': continueClaimsModule,
        '@/lib/provider-resolver': providerResolverModule,
        '@/lib/skill-resolver': skillResolverModule,
        '@/lib/stream-registry': streamRegistryModule,
        '@/lib/telegram-bot': {
          notifySessionStart: async () => {},
          notifySessionComplete: async () => {},
          notifySessionError: async () => {},
        },
        './_runtime-callbacks': { createRuntimeCallbacks: () => ({}) },
        './_stream-collector': {
          collectStreamResponse: (
            stream: ReadableStream<AgentRuntimeEvent>,
            _sessionId: string,
            _options: unknown,
            complete: () => void,
          ) => {
            const reader = stream.getReader();
            void (async () => {
              try {
                while (true) {
                  const { done } = await reader.read();
                  if (done) break;
                }
              } finally {
                reader.releaseLock();
                complete();
              }
            })();
          },
        },
      };
      const { outputFiles } = await build({
        entryPoints: ['src/app/api/chat/route.ts'],
        bundle: true,
        write: false,
        platform: 'node',
        format: 'cjs',
        external: ['next/server', '@zerone-agent/agent-sdk', ...Object.keys(overrides)],
        plugins: [{
          name: 'offline-cli-context',
          setup(builder) {
            builder.onResolve({ filter: /^@\/lib\/cli-tools-context$/ }, () => ({ path: 'context', namespace: 'offline' }));
            builder.onLoad({ filter: /.*/, namespace: 'offline' }, () => ({
              contents: "export async function buildCliToolsContext() { return 'Existing system instructions'; }",
            }));
          },
        }],
      });
      const loaded = { exports: {} as { POST: (request: NextRequest) => Promise<Response> } };
      new Function('module', 'exports', 'require', '__dirname', '__filename', outputFiles[0].text)(
        loaded,
        loaded.exports,
        (id: string) => id in overrides ? overrides[id] : nodeRequire(id),
        process.cwd(),
        path.join(process.cwd(), 'src/app/api/chat/route.ts'),
      );
      return loaded.exports.POST;
    })();
  }
  return chatPostPromise;
}

function seedCatalog(options: {
  includeRetiredModel?: boolean;
  retiredSelection?: string;
} = {}) {
  const models = [
    { modelId: 'first-model', selectionId: 'first-selection', displayName: 'First Model' },
    { modelId: 'm1', selectionId: 's1', displayName: 'M1 S1' },
    { modelId: 'm1', selectionId: 'variant', displayName: 'M1 Variant' },
    { modelId: 'm2', selectionId: 's2', displayName: 'M2 S2' },
    ...(options.includeRetiredModel === false ? [] : [{
      modelId: 'retired-model',
      selectionId: options.retiredSelection ?? 'retired-selection',
      displayName: 'Retired Model',
    }]),
  ];
  upsertProviderPreset({
    key: PRESET_KEY,
    name: 'Round 6 Provider',
    protocol: 'openai',
    auth_style: 'api_key',
    base_url: 'https://round6.invalid/v1',
    default_models_json: JSON.stringify(models),
    synced_at: new Date().toISOString(),
  });
}

function seedRound6Provider() {
  seedCatalog();
  createProvider({
    name: 'Round 6 Provider',
    protocol: 'openai',
    base_url: 'https://round6.invalid/v1',
    api_key: 'sk-test-round6',
    preset_key: PRESET_KEY,
    is_builtin: 0,
  });
  const inserted = getDb().prepare('SELECT id FROM api_providers WHERE name = ?').get('Round 6 Provider') as { id: string };
  getDb().prepare('UPDATE api_providers SET id = ? WHERE id = ?').run(PROVIDER_ID, inserted.id);
  setDefaultProviderId(PROVIDER_ID);
  setProviderOptions('__global__', {
    default_model: 'm2',
    default_model_selection_id: 's2',
    default_model_provider: PROVIDER_ID,
  });
}

function seedP2Provider(models: Array<{ modelId: string; selectionId: string; displayName?: string }>) {
  upsertProviderPreset({
    key: 'round7-p2-preset',
    name: 'Round 7 P2',
    protocol: 'openai',
    auth_style: 'api_key',
    base_url: 'https://round7-p2.invalid/v1',
    default_models_json: JSON.stringify(models.map((model) => ({
      displayName: model.displayName ?? model.modelId,
      ...model,
    }))),
    synced_at: new Date().toISOString(),
  });
  createProvider({
    name: 'Round 7 P2',
    protocol: 'openai',
    base_url: 'https://round7-p2.invalid/v1',
    api_key: 'sk-test-round7-p2',
    preset_key: 'round7-p2-preset',
    is_builtin: 0,
  });
  const inserted = getDb().prepare('SELECT id FROM api_providers WHERE name = ?').get('Round 7 P2') as { id: string };
  getDb().prepare('UPDATE api_providers SET id = ? WHERE id = ?').run('p2', inserted.id);
}

function readGlobalDefault() {
  return {
    model: getSetting('global_default_model'),
    selectionId: getSetting('global_default_model_selection_id'),
    providerId: getSetting('global_default_model_provider'),
  };
}

function makeTask(overrides: Partial<CronTask> = {}): CronTask {
  return {
    id: 'round6-task',
    name: 'Round 6 task',
    cron: '* * * * *',
    prompt: 'round 6 prompt',
    createdAt: Date.now(),
    ...overrides,
  } as CronTask;
}

function installFetchRouting() {
  const requests: Array<{ path: string; body: Record<string, unknown> }> = [];
  globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : (input as Request).url;
    const bodyText = typeof init?.body === 'string' ? init.body : undefined;
    const body = bodyText ? JSON.parse(bodyText) as Record<string, unknown> : {};
    const request = new NextRequest(url.replace('http://127.0.0.1:', 'http://localhost:'), {
      method: init?.method || 'POST',
      headers: new Headers(init?.headers),
      body: bodyText,
    });
    if (url.endsWith('/api/chat/sessions')) {
      requests.push({ path: 'sessions', body });
      return sessionsRoute.POST(request);
    }
    if (url.endsWith('/api/chat')) {
      requests.push({ path: 'chat', body });
      const post = await loadChatPost();
      return post(request);
    }
    throw new Error(`Unexpected fetch in round-6 test: ${url}`);
  }) as typeof fetch;
  return requests;
}

function completedStream(text: string): ReadableStream<AgentRuntimeEvent> {
  return new ReadableStream<AgentRuntimeEvent>({
    start(controller) {
      controller.enqueue({ type: 'text', data: text });
      controller.close();
    },
  });
}

async function waitFor(check: () => boolean, timeoutMs = 3000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!check()) {
    if (Date.now() > deadline) throw new Error('Timed out waiting for condition');
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

async function createSessionViaRoute(params: {
  providerId: string;
  model: string;
  selectionId: string;
  hidden?: boolean;
}): Promise<string> {
  const response = await sessionsRoute.POST(new NextRequest('http://localhost/api/chat/sessions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      title: 'Round 6 session',
      mode: 'code',
      working_directory: tmpDir,
      model: params.model,
      model_selection_id: params.selectionId,
      provider_id: params.providerId,
      hidden: params.hidden ?? true,
      permission_profile: 'full_access',
    }),
  }));
  assert.equal(response.status, 201, await response.clone().text());
  return ((await response.json()) as { session: { id: string } }).session.id;
}

async function postChat(body: Record<string, unknown>): Promise<Response> {
  const post = await loadChatPost();
  return post(new NextRequest('http://localhost/api/chat', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  }));
}

function generationRows(sessionId: string) {
  return getDb().prepare(
    `SELECT generation_id, bound_provider_id, bound_model, bound_model_selection_id
     FROM stream_generations WHERE session_id = ? ORDER BY started_at ASC`,
  ).all(sessionId) as Array<{
    generation_id: string;
    bound_provider_id: string | null;
    bound_model: string | null;
    bound_model_selection_id: string | null;
  }>;
}

function sessionRow(sessionId: string) {
  return getDb().prepare(
    `SELECT provider_id, model, model_selection_id, runtime_status
     FROM chat_sessions WHERE id = ?`,
  ).get(sessionId) as {
    provider_id: string;
    model: string;
    model_selection_id: string;
    runtime_status: string;
  };
}

describe('Cron execution model availability and ordinary-chat isolation (round 6)', () => {
  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zerone-cron-round6-'));
    process.env.ZERONE_DATA_DIR = tmpDir;
    closeDb();
    const db = getDb();
    db.exec("UPDATE sdk_store_control SET cutover_state='active'");
    seedRound6Provider();
    originalFetch = globalThis.fetch;
    streamChatHandler = () => completedStream('round6 done');
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    getStreamRegistry().dispose();
    closeDb();
    if (tmpDir) fs.rmSync(tmpDir, { recursive: true, force: true });
    tmpDir = undefined;
    if (originalDataDir === undefined) delete process.env.ZERONE_DATA_DIR;
    else process.env.ZERONE_DATA_DIR = originalDataDir;
  });

  it('rejects a bound retired model in /api/chat and fails headless without streamChat or generation binding', async () => {
    const sessionId = await createSessionViaRoute({
      providerId: 'p1',
      model: 'retired-model',
      selectionId: 'retired-selection',
    });
    seedCatalog({ includeRetiredModel: false });
    const captured: AgentStreamOptions[] = [];
    streamChatHandler = (options) => {
      captured.push(options);
      return completedStream('must not run');
    };
    const settingsBefore = readGlobalDefault();

    const response = await postChat({
      session_id: sessionId,
      content: 'cron body with retired model',
      mode: 'code',
      model: 'retired-model',
      provider_id: 'p1',
      model_selection_id: 'retired-selection',
      autoTrigger: true,
      cronRun: true,
    });
    assert.equal(response.status, 409);
    const responseBody = await response.json() as {
      code?: string;
      error?: string;
      started?: boolean;
      requested?: { providerId?: string | null; model?: string | null };
    };
    assert.equal(responseBody.code, CRON_MODEL_UNAVAILABLE);
    assert.equal(responseBody.started, false);
    assert.match(responseBody.error || '', /retired-model/);
    assert.match(responseBody.error || '', /first-model/);
    assert.equal(captured.length, 0);
    assert.equal(generationRows(sessionId).length, 0);
    assert.deepEqual({
      provider_id: sessionRow(sessionId).provider_id,
      model: sessionRow(sessionId).model,
      model_selection_id: sessionRow(sessionId).model_selection_id,
    }, { provider_id: 'p1', model: 'retired-model', model_selection_id: 'retired-selection' });
    assert.deepEqual(readGlobalDefault(), settingsBefore);

    const requests = installFetchRouting();
    const boundTask = makeTask({
      id: 'round6-retired-task',
      providerId: 'p1',
      model: 'retired-model',
      modelSelectionId: 'retired-selection',
    } as Partial<CronTask>);
    await assert.rejects(
      () => executeHeadless(boundTask, crypto.randomUUID(), new AbortController().signal),
      (error: unknown) => {
        assert.ok(error instanceof CronModelUnavailableError);
        assert.equal((error as CronModelUnavailableError).code, CRON_MODEL_UNAVAILABLE);
        assert.match((error as Error).message, /retired-model/);
        assert.match((error as Error).message, /first-model/);
        return true;
      },
    );
    assert.equal(requests.length, 0);
    assert.equal(captured.length, 0);
    assert.equal(generationRows(sessionId).length, 0);

    const executionId = crypto.randomUUID();
    getDb().prepare(
      `INSERT INTO cron_executions (id, cron_task_id, prompt, status, started_at)
       VALUES (?, 'round6-retired-task', 'round 6 prompt', 'pending', datetime('now'))`,
    ).run(executionId);
    await executeHeadless(boundTask, executionId);
    const execution = getDb().prepare(
      'SELECT status, error FROM cron_executions WHERE id = ?',
    ).get(executionId) as { status: string; error: string | null };
    assert.equal(execution.status, 'failed');
    assert.match(execution.error || '', /unavailable/i);
    assert.equal(requests.length, 0);
    assert.equal(captured.length, 0);
  });

  it('keeps confirmed global defaults through repeated Cron rejections and never falls back to the first catalog model', async () => {
    setProviderOptions('__global__', {
      default_model: 'retired-model',
      default_model_selection_id: 'retired-selection',
      default_model_provider: 'p1',
    });
    const sessionId = await createSessionViaRoute({
      providerId: 'p1',
      model: 'retired-model',
      selectionId: 'retired-selection',
    });
    seedCatalog({ includeRetiredModel: false });
    const settingsBefore = readGlobalDefault();
    assert.deepEqual(settingsBefore, {
      model: 'retired-model',
      selectionId: 'retired-selection',
      providerId: 'p1',
    });
    const captured: AgentStreamOptions[] = [];
    streamChatHandler = (options) => {
      captured.push(options);
      return completedStream('must not run');
    };

    const requestBody = {
      session_id: sessionId,
      content: 'cron body after catalog refresh',
      mode: 'code',
      model: 'retired-model',
      provider_id: 'p1',
      model_selection_id: 'retired-selection',
      autoTrigger: true,
      cronRun: true,
    };
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const response = await postChat(requestBody);
      assert.equal(response.status, 409);
      const body = await response.json() as { code?: string; error?: string; started?: boolean };
      assert.equal(body.code, CRON_MODEL_UNAVAILABLE);
      assert.equal(body.started, false);
      assert.match(body.error || '', /retired-model/);
      assert.deepEqual(readGlobalDefault(), settingsBefore);
      assert.equal(captured.length, 0);
      assert.equal(generationRows(sessionId).length, 0);
    }

    const requests = installFetchRouting();
    const unboundTask = makeTask({ id: 'round6-unbound-retired-task' });
    for (let attempt = 0; attempt < 2; attempt += 1) {
      await assert.rejects(
        () => executeHeadless(unboundTask, crypto.randomUUID(), new AbortController().signal),
        (error: unknown) => {
          assert.ok(error instanceof CronModelUnavailableError);
          assert.equal((error as CronModelUnavailableError).code, CRON_MODEL_UNAVAILABLE);
          assert.match((error as Error).message, /retired-model/);
          return true;
        },
      );
      assert.deepEqual(readGlobalDefault(), settingsBefore);
      assert.equal(requests.length, 0);
      assert.equal(captured.length, 0);
      assert.equal(generationRows(sessionId).length, 0);
    }
  });

  it('still executes a bound model when only its selection variant is missing from the catalog', async () => {
    seedCatalog({ includeRetiredModel: true, retiredSelection: 'other-selection' });
    const captured: AgentStreamOptions[] = [];
    streamChatHandler = (options) => {
      captured.push(options);
      return completedStream('variant missing but model present');
    };
    const requests = installFetchRouting();
    const boundTask = makeTask({
      id: 'round6-variant-task',
      providerId: 'p1',
      model: 'retired-model',
      modelSelectionId: 'retired-selection',
    } as Partial<CronTask>);

    const result = await executeHeadless(boundTask, crypto.randomUUID(), new AbortController().signal);

    assert.match(result.output, /variant missing but model present/);
    assert.equal(requests.length, 2);
    for (const request of requests) {
      assert.equal(request.body.provider_id, 'p1');
      assert.equal(request.body.model, 'retired-model');
      assert.equal(request.body.model_selection_id, 'retired-selection');
    }
    assert.equal(captured.length, 1);
    assert.equal(captured[0].provider?.id, 'p1');
    assert.equal(captured[0].providerId, 'p1');
    assert.equal(captured[0].model, 'retired-model');
    assert.equal(captured[0].modelSelectionId, 'retired-selection');
    const createdSessionId = (getDb().prepare(
      'SELECT id FROM chat_sessions WHERE hidden = 1 ORDER BY created_at DESC LIMIT 1',
    ).get() as { id: string }).id;
    assert.equal(sessionRow(createdSessionId).model_selection_id, 'retired-selection');
    const generations = generationRows(createdSessionId);
    assert.equal(generations.length, 1);
    assert.equal(generations[0].bound_provider_id, 'p1');
    assert.equal(generations[0].bound_model, 'retired-model');
    assert.equal(generations[0].bound_model_selection_id, 'retired-selection');
  });

  it('fails an unbound task when the confirmed global default model is missing from the catalog', async () => {
    setProviderOptions('__global__', {
      default_model: 'retired-model',
      default_model_selection_id: 'retired-selection',
      default_model_provider: 'p1',
    });
    seedCatalog({ includeRetiredModel: false });
    const settingsBefore = readGlobalDefault();
    const captured: AgentStreamOptions[] = [];
    streamChatHandler = (options) => {
      captured.push(options);
      return completedStream('must not run');
    };
    const requests = installFetchRouting();
    const task = makeTask({ id: 'round6-unbound-missing-default' });

    await assert.rejects(
      () => executeHeadless(task, crypto.randomUUID(), new AbortController().signal),
      (error: unknown) => {
        assert.ok(error instanceof CronModelUnavailableError);
        assert.equal((error as CronModelUnavailableError).code, CRON_MODEL_UNAVAILABLE);
        assert.match((error as Error).message, /global default/);
        assert.match((error as Error).message, /retired-model/);
        return true;
      },
    );
    assert.deepEqual(readGlobalDefault(), settingsBefore);
    assert.equal(requests.length, 0);
    assert.equal(captured.length, 0);
    assert.equal((getDb().prepare('SELECT COUNT(*) FROM chat_sessions').pluck().get() as number), 0);
    assert.equal((getDb().prepare('SELECT COUNT(*) FROM stream_generations').pluck().get() as number), 0);
  });

  it('ordinary chat ignores explicit model_selection_id and keeps streamChat, generation, bound and session selection identical', async () => {
    const originalNewSession = await loadChatPost();
    assert.ok(originalNewSession);
    const cases: Array<{ name: string; selection?: string }> = [
      { name: 'omitted' },
      { name: 'unknown' , selection: 'does-not-exist' },
      { name: 'same-model-variant', selection: 'variant' },
    ];
    for (const testCase of cases) {
      const sessionId = await createSessionViaRoute({
        providerId: 'p1',
        model: 'm1',
        selectionId: 's1',
        hidden: false,
      });
      const captured: AgentStreamOptions[] = [];
      streamChatHandler = (options) => {
        captured.push(options);
        return completedStream(`normal chat ${testCase.name}`);
      };
      const response = await postChat({
        session_id: sessionId,
        content: `ordinary chat ${testCase.name}`,
        mode: 'code',
        model: 'm1',
        provider_id: 'p1',
        ...(testCase.selection !== undefined ? { model_selection_id: testCase.selection } : {}),
        autoTrigger: false,
      });
      assert.equal(response.status, 200, `case ${testCase.name}: ${await response.clone().text()}`);
      const body = await response.json() as { sessionId: string; started: boolean; generationId: string };
      assert.equal(body.started, true);
      assert.equal(captured.length, 1);
      assert.equal(captured[0].provider?.id, 'p1');
      assert.equal(captured[0].providerId, 'p1');
      assert.equal(captured[0].model, 'm1');
      assert.equal(captured[0].modelSelectionId, 's1');
      const session = sessionRow(sessionId);
      assert.equal(session.model_selection_id, 's1');
      const generations = generationRows(sessionId);
      assert.equal(generations.length, 1);
      assert.equal(generations[0].generation_id, body.generationId);
      assert.equal(generations[0].bound_provider_id, 'p1');
      assert.equal(generations[0].bound_model, 'm1');
      assert.equal(generations[0].bound_model_selection_id, 's1');
      const terminal = await getStreamRegistry().waitForCompletion(sessionId, { generationId: body.generationId });
      assert.equal(terminal?.phase, 'completed');
      await waitFor(() => sessionRow(sessionId).runtime_status === 'idle');
    }
  });
  it('task with only providerId p2 resolves inside p2 instead of adopting cross-provider global default p1/m2/s2', async () => {
    seedP2Provider([{ modelId: 'm3', selectionId: 's4', displayName: 'P2 M3 S4' }]);
    const captured: AgentStreamOptions[] = [];
    streamChatHandler = (options) => {
      captured.push(options);
      return completedStream('p2 own model');
    };
    const requests = installFetchRouting();
    const settingsBefore = readGlobalDefault();
    assert.deepEqual(settingsBefore, { model: 'm2', selectionId: 's2', providerId: 'p1' });

    const task = makeTask({
      id: 'round7-cross-provider',
      providerId: 'p2',
    } as Partial<CronTask>);
    const result = await executeHeadless(task, crypto.randomUUID(), new AbortController().signal);

    assert.match(result.output, /p2 own model/);
    assert.equal(requests.length, 2);
    for (const request of requests) {
      assert.equal(request.body.provider_id, 'p2');
      assert.equal(request.body.model, 'm3');
      assert.equal(request.body.model_selection_id, 's4');
    }
    assert.equal(captured.length, 1);
    assert.equal(captured[0].provider?.id, 'p2');
    assert.equal(captured[0].providerId, 'p2');
    assert.equal(captured[0].model, 'm3');
    assert.equal(captured[0].modelSelectionId, 's4');
    const createdSessionId = (getDb().prepare(
      'SELECT id FROM chat_sessions WHERE hidden = 1 ORDER BY created_at DESC LIMIT 1',
    ).get() as { id: string }).id;
    const session = sessionRow(createdSessionId);
    assert.equal(session.provider_id, 'p2');
    assert.equal(session.model, 'm3');
    assert.equal(session.model_selection_id, 's4');
    const generations = generationRows(createdSessionId);
    assert.equal(generations.length, 1);
    assert.equal(generations[0].bound_provider_id, 'p2');
    assert.equal(generations[0].bound_model, 'm3');
    assert.equal(generations[0].bound_model_selection_id, 's4');
    assert.deepEqual(readGlobalDefault(), settingsBefore);
  });

  it('task with only providerId p2 keeps p2 when both providers expose the same model/selection', async () => {
    seedP2Provider([{ modelId: 'm2', selectionId: 's2', displayName: 'P2 M2 S2' }]);
    const captured: AgentStreamOptions[] = [];
    streamChatHandler = (options) => {
      captured.push(options);
      return completedStream('p2 same named model');
    };
    const requests = installFetchRouting();
    const task = makeTask({
      id: 'round7-cross-same-name',
      providerId: 'p2',
    } as Partial<CronTask>);
    const result = await executeHeadless(task, crypto.randomUUID(), new AbortController().signal);

    assert.match(result.output, /p2 same named model/);
    assert.equal(requests.length, 2);
    for (const request of requests) {
      assert.equal(request.body.provider_id, 'p2');
      assert.equal(request.body.model, 'm2');
      assert.equal(request.body.model_selection_id, 's2');
    }
    assert.equal(captured.length, 1);
    assert.equal(captured[0].provider?.id, 'p2');
    assert.equal(captured[0].providerId, 'p2');
    assert.equal(captured[0].model, 'm2');
    assert.equal(captured[0].modelSelectionId, 's2');
    const createdSessionId = (getDb().prepare(
      'SELECT id FROM chat_sessions WHERE hidden = 1 ORDER BY created_at DESC LIMIT 1',
    ).get() as { id: string }).id;
    assert.equal(sessionRow(createdSessionId).provider_id, 'p2');
    const generations = generationRows(createdSessionId);
    assert.equal(generations.length, 1);
    assert.equal(generations[0].bound_provider_id, 'p2');
    assert.equal(generations[0].bound_model, 'm2');
    assert.equal(generations[0].bound_model_selection_id, 's2');
  });

  it('task with only providerId p2 adopts a same-provider global default', async () => {
    seedP2Provider([
      { modelId: 'm2', selectionId: 's2', displayName: 'P2 M2 S2' },
      { modelId: 'm3', selectionId: 's4', displayName: 'P2 M3 S4' },
    ]);
    setProviderOptions('__global__', {
      default_model: 'm2',
      default_model_selection_id: 's2',
      default_model_provider: 'p2',
    });
    const captured: AgentStreamOptions[] = [];
    streamChatHandler = (options) => {
      captured.push(options);
      return completedStream('p2 same provider default');
    };
    const requests = installFetchRouting();
    const task = makeTask({
      id: 'round7-same-provider-default',
      providerId: 'p2',
    } as Partial<CronTask>);
    const result = await executeHeadless(task, crypto.randomUUID(), new AbortController().signal);

    assert.match(result.output, /p2 same provider default/);
    assert.equal(requests.length, 2);
    for (const request of requests) {
      assert.equal(request.body.provider_id, 'p2');
      assert.equal(request.body.model, 'm2');
      assert.equal(request.body.model_selection_id, 's2');
    }
    assert.equal(captured.length, 1);
    assert.equal(captured[0].providerId, 'p2');
    assert.equal(captured[0].model, 'm2');
    assert.equal(captured[0].modelSelectionId, 's2');
    const createdSessionId = (getDb().prepare(
      'SELECT id FROM chat_sessions WHERE hidden = 1 ORDER BY created_at DESC LIMIT 1',
    ).get() as { id: string }).id;
    const session = sessionRow(createdSessionId);
    assert.equal(session.provider_id, 'p2');
    assert.equal(session.model, 'm2');
    assert.equal(session.model_selection_id, 's2');
    const generations = generationRows(createdSessionId);
    assert.equal(generations.length, 1);
    assert.equal(generations[0].bound_provider_id, 'p2');
    assert.equal(generations[0].bound_model, 'm2');
    assert.equal(generations[0].bound_model_selection_id, 's2');
    assert.deepEqual(readGlobalDefault(), { model: 'm2', selectionId: 's2', providerId: 'p2' });
  });

  it('task with only providerId p2 resolves p2 own model without global default and fails explicitly when p2 is empty or gone', async () => {
    seedP2Provider([{ modelId: 'm3', selectionId: 's4', displayName: 'P2 M3 S4' }]);
    setProviderOptions('__global__', {
      default_model: '',
      default_model_selection_id: '',
      default_model_provider: '',
    });
    const captured: AgentStreamOptions[] = [];
    streamChatHandler = (options) => {
      captured.push(options);
      return completedStream('p2 no global default');
    };
    const requests = installFetchRouting();
    const task = makeTask({
      id: 'round7-no-global-default',
      providerId: 'p2',
    } as Partial<CronTask>);
    const result = await executeHeadless(task, crypto.randomUUID(), new AbortController().signal);
    assert.match(result.output, /p2 no global default/);
    assert.equal(requests.length, 2);
    for (const request of requests) {
      assert.equal(request.body.provider_id, 'p2');
      assert.equal(request.body.model, 'm3');
      assert.equal(request.body.model_selection_id, 's4');
    }
    assert.equal(captured.length, 1);
    assert.equal(captured[0].providerId, 'p2');
    assert.equal(captured[0].model, 'm3');
    assert.equal(captured[0].modelSelectionId, 's4');
    const createdSessionId = (getDb().prepare(
      'SELECT id FROM chat_sessions WHERE hidden = 1 ORDER BY created_at DESC LIMIT 1',
    ).get() as { id: string }).id;
    assert.deepEqual({
      provider_id: sessionRow(createdSessionId).provider_id,
      model: sessionRow(createdSessionId).model,
      model_selection_id: sessionRow(createdSessionId).model_selection_id,
    }, { provider_id: 'p2', model: 'm3', model_selection_id: 's4' });
    const generationCount = (getDb().prepare('SELECT COUNT(*) FROM stream_generations').pluck().get() as number);
    const capturedAfterSuccess = captured.length;
    const requestsAfterSuccess = requests.length;

    const emptyTask = makeTask({ id: 'round7-empty-p2', providerId: 'p2' } as Partial<CronTask>);
    upsertProviderPreset({
      key: 'round7-p2-preset',
      name: 'Round 7 P2',
      protocol: 'openai',
      auth_style: 'api_key',
      base_url: 'https://round7-p2.invalid/v1',
      default_models_json: '[]',
      synced_at: new Date().toISOString(),
    });
    await assert.rejects(
      () => executeHeadless(emptyTask, crypto.randomUUID(), new AbortController().signal),
      (error: unknown) => {
        assert.ok(error instanceof CronModelUnavailableError);
        assert.equal((error as CronModelUnavailableError).code, CRON_MODEL_UNAVAILABLE);
        assert.match((error as Error).message, /p2/);
        return true;
      },
    );
    assert.equal(captured.length, capturedAfterSuccess);
    assert.equal(requests.length, requestsAfterSuccess);
    assert.equal((getDb().prepare('SELECT COUNT(*) FROM stream_generations').pluck().get() as number), generationCount);

    getDb().prepare('DELETE FROM api_providers WHERE id = ?').run('p2');
    const missingTask = makeTask({ id: 'round7-missing-p2', providerId: 'p2' } as Partial<CronTask>);
    await assert.rejects(
      () => executeHeadless(missingTask, crypto.randomUUID(), new AbortController().signal),
      (error: unknown) => {
        assert.ok(error instanceof CronModelUnavailableError);
        assert.equal((error as CronModelUnavailableError).code, CRON_MODEL_UNAVAILABLE);
        assert.match((error as Error).message, /p2/);
        return true;
      },
    );
    assert.equal(captured.length, capturedAfterSuccess);
    assert.equal(requests.length, requestsAfterSuccess);
    assert.equal((getDb().prepare('SELECT COUNT(*) FROM stream_generations').pluck().get() as number), generationCount);
  });

  it('keeps a normal owner-session cronExec run on the existing session binding and generation', async () => {
    const sessionId = await createSessionViaRoute({
      providerId: 'p1',
      model: 'm1',
      selectionId: 's1',
      hidden: false,
    });
    const accountKey = JSON.stringify(['tenant-round7', 'user-round7']);
    setCurrentAccountKey(accountKey);
    const taskId = crypto.randomUUID();
    const executionId = crypto.randomUUID();
    const clientMessageId = `temp-${crypto.randomUUID()}`;
    const workspaceRow = getDb().prepare(
      'SELECT sdk_cwd, working_directory, workspace_directory FROM chat_sessions WHERE id = ?',
    ).get(sessionId) as { sdk_cwd?: string | null; working_directory?: string | null; workspace_directory?: string | null };
    const workspace = workspaceRow.sdk_cwd || workspaceRow.working_directory || workspaceRow.workspace_directory || '';
    getDb().prepare(`INSERT INTO cron_tasks
      (id, name, cron, prompt, created_at, enabled, owner_session_id, owner_account_id, owner_workspace)
      VALUES (?, 'Owner task', '* * * * *', 'owner prompt', ?, 1, ?, ?, ?)`)
      .run(taskId, Date.now(), sessionId, accountKey, workspace);
    getDb().prepare(`INSERT INTO cron_executions
      (id, cron_task_id, session_id, prompt, status, window_state, claim_epoch, input_client_message_id)
      VALUES (?, ?, ?, 'owner prompt', 'running', 'claimed', 1, ?)`)
      .run(executionId, taskId, sessionId, clientMessageId);
    const captured: AgentStreamOptions[] = [];
    streamChatHandler = (options) => {
      captured.push(options);
      return completedStream('owner session cron done');
    };
    const settingsBefore = readGlobalDefault();

    const response = await postChat({
      session_id: sessionId,
      content: '[Cron 定时任务 · Owner task]\nowner prompt',
      autoTrigger: true,
      cronExecution: {
        executionId,
        taskId,
        claimEpoch: 1,
        clientMessageId,
      },
    });
    assert.equal(response.status, 200, await response.clone().text());
    const body = await response.json() as { sessionId: string; started: boolean; generationId: string };
    assert.equal(body.sessionId, sessionId);
    assert.equal(body.started, true);
    assert.equal(captured.length, 1);
    assert.equal(captured[0].provider?.id, 'p1');
    assert.equal(captured[0].providerId, 'p1');
    assert.equal(captured[0].model, 'm1');
    assert.equal(captured[0].modelSelectionId, 's1');
    assert.equal((captured[0].cronOrigin as { executionId?: string } | undefined)?.executionId, executionId);
    const session = sessionRow(sessionId);
    assert.equal(session.provider_id, 'p1');
    assert.equal(session.model, 'm1');
    assert.equal(session.model_selection_id, 's1');
    const generations = generationRows(sessionId);
    assert.equal(generations.length, 1);
    assert.equal(generations[0].generation_id, body.generationId);
    assert.equal(generations[0].bound_provider_id, 'p1');
    assert.equal(generations[0].bound_model, 'm1');
    assert.equal(generations[0].bound_model_selection_id, 's1');
    const execution = getDb().prepare(
      'SELECT generation_id, claim_epoch, window_state FROM cron_executions WHERE id = ?',
    ).get(executionId) as { generation_id: string | null; claim_epoch: number; window_state: string | null };
    assert.equal(execution.generation_id, body.generationId);
    assert.equal(execution.claim_epoch, 1);
    assert.equal(execution.window_state, 'claimed');
    assert.deepEqual(readGlobalDefault(), settingsBefore);
    const terminal = await getStreamRegistry().waitForCompletion(sessionId, { generationId: body.generationId });
    assert.equal(terminal?.phase, 'completed');
    await waitFor(() => sessionRow(sessionId).runtime_status === 'idle');
  });

});
