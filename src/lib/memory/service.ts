import {
  createMemoryService,
  type MemoryAccessPolicy,
  type MemoryInvocationContext,
  type MemoryService,
  type MemorySession,
} from '@zerone-agent/agent-sdk';
import { EventEmitter } from 'node:events';
import { MEMORY_AUDIT_EVENT_LIMIT, MEMORY_LIMIT, USER_LIMIT, WORKSPACE_MEMORY_LIMIT } from './format';
import { scheduleMemoryProjection } from './projection';
import { SqliteMemoryStorage } from './sqlite-storage';

let service: MemoryService | null = null;
let startPromise: Promise<MemoryService> | null = null;
export const memoryEvents = new EventEmitter();

export function getMemoryService(): Promise<MemoryService> {
  if (service) return Promise.resolve(service);
  if (startPromise) return startPromise;
  const next = createMemoryService({
    storage: new SqliteMemoryStorage(),
    budgets: {
      globalChars: MEMORY_LIMIT,
      userChars: USER_LIMIT,
      workspaceChars: WORKSPACE_MEMORY_LIMIT,
      auditRetention: MEMORY_AUDIT_EVENT_LIMIT,
    },
    events: ({ result }) => {
      scheduleMemoryProjection();
      const audit = result.audit.find((event) => event.recordId === result.record?.id) ?? result.audit[0];
      if (!audit) return;
      const target = audit.scope === 'global' ? 'memory' : audit.scope;
      const action = audit.operation === 'create' ? 'add' : audit.operation === 'update' ? 'replace' : 'remove';
      memoryEvents.emit('memory-changed', {
        agentName: 'global', target, action,
        summary: result.record?.content ?? audit.beforeContent ?? audit.recordId,
      });
    },
  });
  startPromise = next.start().then(() => {
    service = next;
    return next;
  }).finally(() => {
    startPromise = null;
  });
  return startPromise;
}

export async function bindMemorySession(
  context: MemoryInvocationContext,
  policy?: MemoryAccessPolicy,
): Promise<MemorySession> {
  return (await getMemoryService()).bind(context, policy);
}

export async function stopMemoryService(): Promise<void> {
  const current = service ?? (startPromise ? await startPromise : null);
  service = null;
  startPromise = null;
  await current?.stop();
}

export function restrictMemoryService(
  source: MemoryService,
  policy: MemoryAccessPolicy,
  actor?: MemoryInvocationContext['actor'],
  workspace?: string | null,
): MemoryService {
  return {
    start: () => source.start(),
    stop: () => source.stop(),
    admin: source.admin,
    bind: (context, requestedPolicy) => source.bind(
      {
        ...context,
        ...(actor ? { actor } : {}),
        ...(workspace !== undefined ? { workspace: workspace ?? undefined } : {}),
      },
      {
        ...requestedPolicy,
        writableScopes: policy.writableScopes?.filter((scope) =>
          requestedPolicy?.writableScopes ? requestedPolicy.writableScopes.includes(scope) : true),
      },
    ),
  };
}
