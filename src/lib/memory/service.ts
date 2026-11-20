import {
  createMemoryService,
  MemoryValidationError,
  type MemoryAccessPolicy,
  type MemoryInvocationContext,
  type MemoryService,
  type MemorySession,
} from '@zerone-agent/agent-sdk';
import { EventEmitter } from 'node:events';
import { MEMORY_AUDIT_EVENT_LIMIT, MEMORY_LIMIT, USER_LIMIT, WORKSPACE_MEMORY_LIMIT } from './format';
import { scheduleMemoryProjection } from './projection';
import { SqliteMemoryStorage, type PromotionSource, type PromotionOutcome } from './sqlite-storage';
import { weightedMemoryLength } from './length';

let service: MemoryService | null = null;
let startPromise: Promise<MemoryService> | null = null;
export const memoryEvents = new EventEmitter();

export async function resumeWorkspacePromotions() {
  const storage = new SqliteMemoryStorage();
  await storage.open();
  try {
    const outcomes = storage.resumePromotions();
    if (outcomes.some(({ status }) => status === 'completed')) scheduleMemoryProjection();
    return outcomes;
  } finally {
    await storage.close();
  }
}

export async function promoteWorkspaceMemory(
  source: PromotionSource,
  content: string,
): Promise<PromotionOutcome> {
  const storage = new SqliteMemoryStorage();
  await storage.open();
  try {
    const result = storage.commitPromotion(source, content);
    if (result.status === 'rejected') return result;
    try {
      return storage.cleanupPromotion(source);
    } finally {
      scheduleMemoryProjection();
    }
  } finally {
    await storage.close();
  }
}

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
  maxRecordChars?: number,
): MemoryService {
  return {
    start: () => source.start(),
    stop: () => source.stop(),
    admin: source.admin,
    bind: async (context, requestedPolicy) => {
      const session = await source.bind({
        ...context,
        ...(actor ? { actor } : {}),
        ...(workspace !== undefined ? { workspace: workspace ?? undefined } : {}),
      }, {
        ...requestedPolicy,
        writableScopes: policy.writableScopes?.filter((scope) =>
          requestedPolicy?.writableScopes ? requestedPolicy.writableScopes.includes(scope) : true),
      });
      const validate = (content: string | undefined) => {
        if (content === undefined || maxRecordChars === undefined || weightedMemoryLength(content) <= maxRecordChars) return;
        throw new MemoryValidationError([{
          code: 'content.exceeds_agent_record_limit',
          severity: 'error',
          message: `Memory content exceeds the Agent record limit (${maxRecordChars} weighted characters). Shorten it to only durable information with genuine future value. Remove activity logs, implementation details, and facts that are cheap to rediscover. If nothing essential remains, skip this memory operation.`,
        }]);
      };
      return {
        add: async (input) => { validate(input.content); return session.add(input); },
        search: (query) => session.search(query),
        replace: async (recordId, expectedRevision, changes) => {
          validate(changes.content);
          return session.replace(recordId, expectedRevision, changes);
        },
        remove: (recordId, expectedRevision) => session.remove(recordId, expectedRevision),
        renderContext: () => session.renderContext(),
      };
    },
  };
}
