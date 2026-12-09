import { randomUUID } from 'node:crypto';
import type Database from 'better-sqlite3';
import { createAgent, type AgentOptions, type Agent, type SDKToolResultMessage, type SDKResultMessage } from '@zerone-agent/agent-sdk';
import { SessionCloseTimeoutError, WriteCoordinator, type SessionStore } from '@zerone-agent/agent-sdk/store';
import { getDb } from '../db/connection';
import { assertSessionStoreReady } from './cutover';
import { createSQLiteSessionStore } from './sqlite-store';
import { acquireRootLease, releaseRootLease, renewRootLease } from './leases';
import { createOperationJournal } from './journal';
import { recordProducerStart, recordProducerEnd, sealGeneration, finalizeBackgroundGeneration } from './generation';
import type { GenerationKey, SessionBinding } from './types';
import { trackRuntimeCreation } from './lifecycle';
import { prepareAppSessionAccess } from './first-access';
import { withSessionMetadata } from '../sync/v2/metadata';
import { runtimeOwner } from '../db/runtime-owner';

type CloseableAgent = { close(): Promise<void> };
export interface SessionRuntime {
  /** Writers have stopped and the root lease has been released, even if persistence failed. */
  readonly isStopped: boolean;
  readonly store: SessionStore;
  readonly coordinator: WriteCoordinator;
  readonly agentOptions: Pick<AgentOptions, 'sessionId' | 'resume' | 'store' | 'coordinator' | 'ownership' | 'enableFileRevert' | 'snapshotEngine'>;
  attach(agent: CloseableAgent): void;
  /** Track the entire query drain, not merely receipt of the SDK result event. */
  run<T>(work: () => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

export interface SessionRuntimeOptions {
  db?: Database.Database;
}

export type BackgroundScope = { kind: 'chat'; appSessionId: string } | { kind: 'system'; name: 'dreaming' };

/** Background callers must await durable close before reporting their result. */
export async function runBackgroundAgent(
  scope: BackgroundScope,
  agentOptions: AgentOptions,
  prompt: string,
  queryOptions: Parameters<Agent['prompt']>[1],
  options: SessionRuntimeOptions = {},
): Promise<Awaited<ReturnType<Agent['prompt']>> & { toolResults: SDKToolResultMessage['result'][] }> {
  const runtime = await createBackgroundSessionRuntime(scope, options);
  try {
    const agent = createAgent({ ...agentOptions, ...runtime.agentOptions });
    runtime.attach(agent);
    return await runtime.run(async () => {
      const toolResults: SDKToolResultMessage['result'][] = [];
      let final: SDKResultMessage | undefined;
      let text = '';
      const startedAt = performance.now();
      for await (const event of agent.query(prompt, {
        ...queryOptions, enableFileRevert: false, snapshotEngine: undefined,
      })) {
        if (event.type === 'assistant') {
          const fragments = event.message.content.filter(block => block.type === 'text').map(block => block.text);
          if (fragments.length) text = fragments.join('');
        }
        if (event.type === 'tool_result') toolResults.push(event.result);
        if (event.type === 'result') final = event;
      }
      return {
        text: final?.result ?? text,
        usage: final?.usage ?? { input_tokens: 0, output_tokens: 0 },
        num_turns: final?.num_turns ?? 0,
        duration_ms: final?.duration_ms ?? Math.round(performance.now() - startedAt),
        messages: agent.getMessageLog(),
        toolResults,
        is_error: !final || final.is_error === true || final.subtype !== 'success' || final.truncated === true,
        errors: final?.errors,
      };
    });
  } finally {
    await runtime.close();
  }
}

export async function createBackgroundSessionRuntime(scope: BackgroundScope, options: SessionRuntimeOptions = {}): Promise<SessionRuntime> {
  const db = options.db ?? getDb();
  assertSessionStoreReady(db);
  const appSessionId = scope.kind === 'chat' ? scope.appSessionId : `system:${scope.name}`;
  if (scope.kind === 'system') {
    if (scope.name !== 'dreaming') throw new Error('unknown system scope');
    if (db.prepare('SELECT 1 FROM chat_sessions WHERE id=?').get(appSessionId)) throw new Error('system scope collides with chat');
    db.prepare('INSERT OR IGNORE INTO sdk_system_scopes VALUES (?,?)').run(appSessionId, Date.now());
  }
  const sessionId = randomUUID();
  const key = { appSessionId, generationId: randomUUID() };
  return trackRuntimeCreation(() => createRuntime({ appSessionId, sessionId, rootSessionId: sessionId }, key, { db }, scope.kind, true));
}

export async function createAppSessionRuntime(appSessionId: string, generationId: string, options: SessionRuntimeOptions = {}): Promise<SessionRuntime> {
  const db = options.db ?? getDb();
  return trackRuntimeCreation(async () => {
    await prepareAppSessionAccess(db, appSessionId);
    return createRuntime(appBinding(db,appSessionId), { appSessionId, generationId }, { db }, 'chat', false);
  });
}

/** Explicit App operation: same main root, independently settled non-stream run. */
export async function createAppOperationRuntime(appSessionId: string, options: SessionRuntimeOptions = {}): Promise<SessionRuntime> {
  const db = options.db ?? getDb();
  return trackRuntimeCreation(async () => {
    await prepareAppSessionAccess(db, appSessionId);
    return createRuntime(appBinding(db,appSessionId), { appSessionId,generationId:randomUUID() }, { db }, 'chat', true);
  });
}

function appBinding(db: Database.Database, appSessionId: string): SessionBinding {
  if(db.prepare('SELECT 1 FROM sdk_deleted_scopes WHERE app_scope_id=?').get(appSessionId)) throw new Error('App scope is being deleted');
  assertSessionStoreReady(db);
  const sessionId = withSessionMetadata(db, appSessionId, () => {
    const row = db.prepare('SELECT sdk_session_id FROM chat_sessions WHERE id=?').get(appSessionId) as { sdk_session_id: string } | undefined;
    if (!row) throw new Error('runtime App scope does not exist');
    if (row.sdk_session_id) return row.sdk_session_id;
    const id = randomUUID();
    db.prepare('UPDATE chat_sessions SET sdk_session_id=? WHERE id=?').run(id, appSessionId);
    return id;
  });
  return { appSessionId, sessionId, rootSessionId: sessionId };
}

/** One root, one generation, one immutable authorization identity. */
export async function createSessionRuntime(
  input: SessionBinding,
  generation: GenerationKey,
  options: SessionRuntimeOptions = {},
): Promise<SessionRuntime> {
  return trackRuntimeCreation(() => createRuntime(input, generation, options, 'chat', false));
}

async function createRuntime(
  input: SessionBinding,
  generation: GenerationKey,
  options: SessionRuntimeOptions,
  scopeKind: 'chat' | 'system',
  background: boolean,
): Promise<SessionRuntime> {
  const db = options.db ?? getDb();
  const binding = structuredClone(input);
  const key = structuredClone(generation);
  assertSessionStoreReady(db);
  if (binding.appSessionId !== key.appSessionId || binding.sessionId !== binding.rootSessionId) {
    throw new Error('runtime requires an explicit root binding in its App scope');
  }
  const producerId = randomUUID();
  const lease = db.transaction(() => {
    const scopeExists = scopeKind === 'chat'
      ? db.prepare('SELECT 1 FROM chat_sessions WHERE id=?').get(binding.appSessionId)
      : db.prepare('SELECT 1 FROM sdk_system_scopes WHERE scope_id=?').get(binding.appSessionId);
    if (!scopeExists) {
      throw new Error('runtime App scope does not exist');
    }
    const prior = db.prepare('SELECT app_session_id,root_session_id FROM sdk_session_bindings WHERE session_id=?')
      .get(binding.sessionId) as { app_session_id: string; root_session_id: string } | undefined;
    if (prior && (prior.app_session_id !== binding.appSessionId || prior.root_session_id !== binding.rootSessionId)) {
      throw new Error('runtime binding is immutable');
    }
    db.prepare('INSERT OR IGNORE INTO sdk_session_bindings VALUES (?,?,?)')
      .run(binding.sessionId, binding.appSessionId, binding.rootSessionId);
    const acquired = acquireRootLease(db, binding.rootSessionId, runtimeOwner(randomUUID()), 300_000, Date.now);
    recordProducerStart(db, key, producerId);
    if (background) db.prepare('INSERT INTO sdk_background_generations (scope_id,generation_id) VALUES (?,?)').run(key.appSessionId,key.generationId);
    return acquired;
  }).immediate();
  const store = createSQLiteSessionStore(db, {
    now: Date.now, authorization: 'required', receiptRetentionMs: Infinity,
  });
  const coordinator = new WriteCoordinator({
    store, journal: createOperationJournal(db, key), fencing: { identity: structuredClone(lease.auth) },
  });
  let leaseFailure: unknown;
  const timer = setInterval(() => {
    try { renewRootLease(db, lease, 300_000, Date.now); }
    catch (error) { leaseFailure = error; clearInterval(timer); }
  }, 60_000);
  timer.unref();
  let agent: CloseableAgent | undefined;
  let closing: Promise<void> | undefined;
  let stopped = false;
  const running = new Set<Promise<unknown>>();

  try {
    await coordinator.execute(binding.sessionId, { kind: 'register', ownership: { rootSessionId: binding.rootSessionId } });
    const state = await store.loadSession(binding.sessionId);
    return {
      get isStopped() { return stopped; },
      store,
      coordinator,
      agentOptions: {
        // App rollback is conversation-only. Disable both automatic snapshots
        // and caller-supplied engines without touching existing snapshot data.
        enableFileRevert: false,
        snapshotEngine: undefined,
        sessionId: binding.sessionId,
        ...(state?.branches.length ? { resume: binding.sessionId } : {}),
        store, coordinator, ownership: { rootSessionId: binding.rootSessionId },
      },
      attach(value) {
        if (agent || closing) throw new Error('runtime Agent already attached or closing');
        agent = value;
      },
      async run(work) {
        if (closing) throw new Error('runtime closing');
        if (leaseFailure) throw leaseFailure;
        const task = Promise.resolve().then(work);
        running.add(task);
        try { return await task; }
        finally { running.delete(task); }
      },
      close() {
        closing ??= (async () => {
          // Query finalizers can still checkpoint or finish child agents.
          await Promise.allSettled([...running]);
          let settled = true;
          try {
            try { await agent?.close(); }
            catch (error) {
              if (!(error instanceof SessionCloseTimeoutError)) throw error;
              if (!error.completion) {
                // Without a completion handle we cannot prove writes have stopped.
                settled = false;
                throw error;
              }
              const completion = await error.completion;
              if (completion.status === 'failed') throw completion.error;
            }
            if (leaseFailure) throw leaseFailure;
            recordProducerEnd(db, key, producerId);
            sealGeneration(db, key);
            if (background) {
              db.prepare('UPDATE sdk_background_generations SET terminal_at=? WHERE scope_id=? AND generation_id=?').run(Date.now(),key.appSessionId,key.generationId);
              finalizeBackgroundGeneration(db,key);
            }
          } finally {
            if (settled) {
              clearInterval(timer);
              recordProducerEnd(db, key, producerId);
              releaseRootLease(db, lease);
              stopped = true;
            }
          }
        })();
        return closing;
      },
    };
  } catch (error) {
    clearInterval(timer);
    recordProducerEnd(db, key, producerId);
    releaseRootLease(db, lease);
    throw error;
  }
}
