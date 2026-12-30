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
  setDefaultProviderId,
  setProviderOptions,
  upsertProviderPreset,
} from '@/lib/db';
import { executeHeadless } from '@/lib/cron/headless-executor';
import { getStreamRegistry } from '@/lib/stream-registry';
import * as sessionsRoute from '@/app/api/chat/sessions/route';
import type { AgentRuntimeEvent, AgentStreamOptions, CronTask } from '@/types';

const nodeRequire = createRequire(import.meta.url);
const PROVIDER_ID = 'p1';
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

function seedRound5Provider() {
  upsertProviderPreset({
    key: 'exec-preset-round5',
    name: 'Round 5 Provider',
    protocol: 'openai',
    auth_style: 'api_key',
    base_url: 'https://round5.invalid/v1',
    default_models_json: JSON.stringify([
      { modelId: 'm2', selectionId: 's2', displayName: 'Model 2' },
      { modelId: 'm1', selectionId: 's1', displayName: 'Model 1' },
    ]),
    synced_at: new Date().toISOString(),
  });
  createProvider({
    name: 'Round 5 Provider',
    protocol: 'openai',
    base_url: 'https://round5.invalid/v1',
    api_key: 'sk-test-round5',
    preset_key: 'exec-preset-round5',
    is_builtin: 0,
  });
  const inserted = getDb().prepare('SELECT id FROM api_providers WHERE name = ?').get('Round 5 Provider') as { id: string };
  getDb().prepare('UPDATE api_providers SET id = ? WHERE id = ?').run(PROVIDER_ID, inserted.id);
  setDefaultProviderId(PROVIDER_ID);
  setDefaultGlobalModel('m2', 's2');
}

function setDefaultGlobalModel(model: string, selectionId: string) {
  setProviderOptions('__global__', {
    default_model: model,
    default_model_selection_id: selectionId,
    default_model_provider: PROVIDER_ID,
  });
}

function makeTask(overrides: Partial<CronTask> = {}): CronTask {
  return {
    id: 'round5-task',
    name: 'Round 5 task',
    cron: '* * * * *',
    prompt: 'round 5 prompt',
    createdAt: Date.now(),
    ...overrides,
  } as CronTask;
}

function installFetchRouting(options: {
  afterSessions?: () => void | Promise<void>;
  beforeSessions?: () => void | Promise<void>;
}) {
  const requests: Array<{ path: string; body: Record<string, unknown> }> = [];
  globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : (input as Request).url;
    const bodyText = typeof init?.body === 'string' ? init.body : undefined;
    const body = bodyText ? JSON.parse(bodyText) as Record<string, unknown> : {};
    const nextUrl = url.replace('http://127.0.0.1:', 'http://localhost:');
    const request = new NextRequest(nextUrl, {
      method: init?.method || 'POST',
      headers: new Headers(init?.headers),
      body: bodyText,
    });
    if (url.endsWith('/api/chat/sessions')) {
      requests.push({ path: 'sessions', body });
      await options.beforeSessions?.();
      const response = await sessionsRoute.POST(request);
      await options.afterSessions?.();
      return response;
    }
    if (url.endsWith('/api/chat')) {
      requests.push({ path: 'chat', body });
      const post = await loadChatPost();
      return post(request);
    }
    throw new Error(`Unexpected fetch in round-5 test: ${url}`);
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

describe('Cron execution model triple consistency (round 5)', () => {
  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zerone-cron-round5-'));
    process.env.ZERONE_DATA_DIR = tmpDir;
    closeDb();
    const db = getDb();
    db.exec("UPDATE sdk_store_control SET cutover_state='active'");
    seedRound5Provider();
    originalFetch = globalThis.fetch;
    streamChatHandler = () => completedStream('cron done');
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

  it('uses the execution-start p1/m2/s2 triple for session create and send even after global default switches to m1/s1', async () => {
    const captured: AgentStreamOptions[] = [];
    streamChatHandler = (options) => {
      captured.push(options);
      return completedStream('cron done');
    };
    let switched = false;
    const requests = installFetchRouting({
      afterSessions: () => {
        if (!switched) {
          switched = true;
          setDefaultGlobalModel('m1', 's1');
        }
      },
    });

    const result = await executeHeadless(
      makeTask(),
      crypto.randomUUID(),
      new AbortController().signal,
    );

    assert.equal(switched, true);
    assert.equal(requests.length, 2);
    assert.deepEqual(requests.map((request) => request.path), ['sessions', 'chat']);
    for (const request of requests) {
      assert.equal(request.body.provider_id, 'p1');
      assert.equal(request.body.model, 'm2');
      assert.equal(request.body.model_selection_id, 's2');
    }
    assert.equal(captured.length, 1);
    assert.equal(captured[0].provider?.id, 'p1');
    assert.equal(captured[0].providerId, 'p1');
    assert.equal(captured[0].model, 'm2');
    assert.equal(captured[0].modelSelectionId, 's2');
    assert.notEqual(captured[0].modelSelectionId, 's1');
    assert.match(result.output, /cron done/);

    const sessionId = requests[0].body.session_id as string | undefined
      ?? (getDb().prepare('SELECT id FROM chat_sessions WHERE hidden = 1 ORDER BY created_at DESC LIMIT 1').get() as { id: string }).id;
    const session = getDb().prepare(
      'SELECT provider_id, model, model_selection_id FROM chat_sessions WHERE id = ?',
    ).get(sessionId) as { provider_id: string; model: string; model_selection_id: string };
    assert.deepEqual(session, { provider_id: 'p1', model: 'm2', model_selection_id: 's2' });
  });

  it('keeps a bound task on p1/m1/s1 even when the global default changes mid-execution', async () => {
    const captured: AgentStreamOptions[] = [];
    streamChatHandler = (options) => {
      captured.push(options);
      return completedStream('bound done');
    };
    const requests = installFetchRouting({
      afterSessions: () => { setDefaultGlobalModel('m2', 's2'); },
    });
    const boundTask = makeTask({
      model: 'm1',
      modelSelectionId: 's1',
      providerId: 'p1',
    } as Partial<CronTask>);

    const result = await executeHeadless(boundTask, crypto.randomUUID(), new AbortController().signal);

    assert.equal(requests.length, 2);
    assert.deepEqual(captured.map((options) => ({
      providerId: options.providerId,
      model: options.model,
      modelSelectionId: options.modelSelectionId,
    })), [{ providerId: 'p1', model: 'm1', modelSelectionId: 's1' }]);
    assert.match(result.output, /bound done/);
  });

  it('confirms the unbound global default before creating the hidden session', async () => {
    const captured: AgentStreamOptions[] = [];
    streamChatHandler = (options) => {
      captured.push(options);
      return completedStream('pre-confirmed done');
    };
    let switchedDuringCreate = false;
    const requests = installFetchRouting({
      beforeSessions: () => {
        // Change the default while /api/chat/sessions is starting. The session
        // create body was already resolved before the HTTP call was issued.
        if (!switchedDuringCreate) {
          switchedDuringCreate = true;
          setDefaultGlobalModel('m1', 's1');
        }
      },
    });

    const result = await executeHeadless(
      makeTask({ id: 'round5-preconfirmed' }),
      crypto.randomUUID(),
      new AbortController().signal,
    );

    assert.equal(switchedDuringCreate, true);
    assert.equal(requests.length, 2);
    assert.deepEqual(requests.map((request) => ({
      providerId: request.body.provider_id,
      model: request.body.model,
      modelSelectionId: request.body.model_selection_id,
    })), [
      { providerId: 'p1', model: 'm2', modelSelectionId: 's2' },
      { providerId: 'p1', model: 'm2', modelSelectionId: 's2' },
    ]);
    assert.deepEqual(captured.map((options) => ({
      providerId: options.providerId,
      model: options.model,
      modelSelectionId: options.modelSelectionId,
    })), [{ providerId: 'p1', model: 'm2', modelSelectionId: 's2' }]);
    assert.match(result.output, /pre-confirmed done/);
  });
});
