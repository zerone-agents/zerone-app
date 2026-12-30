import type { CronService as SdkCronService, CreateCronTaskInput } from '@zerone-agent/agent-sdk';
import { CronService, getCronService } from './cron-service';
import { getSdkCronService } from './cron-service';
import type { OwnerBindingContext } from './owner-context';

/**
 * Per-run Cron service facade. Ownership comes from the closure captured when
 * this chat turn's agent options are built — never from a mutable singleton
 * "current session", tool args, or model-provided parameters.
 */
export function createSessionBoundCronService(
  context: OwnerBindingContext,
  base: SdkCronService = getSdkCronService(),
  service: Pick<CronService, 'createTask' | 'getTask'> = getCronService(),
): SdkCronService {
  return {
    ...base,
    async create(input: CreateCronTaskInput) {
      if (!context.allowCreate || !context.sessionId) {
        throw new Error('Cron runs cannot create recursive Cron tasks');
      }
      if (!context.workspace) {
        throw new Error('Cannot bind Cron task: owning session workspace is unknown');
      }
      if (!context.accountId) {
        throw new Error('Cannot bind Cron task: signed-in account is unavailable');
      }
      // storage.add persists the ownership columns in the same INSERT before
      // CronService.createTask wakes the scheduler.
      const id = await service.createTask({
        name: input.name,
        cron: input.cron,
        prompt: input.prompt,
        agentId: input.agentId,
        ownerSessionId: context.sessionId,
        ownerCreatedGenerationId: context.generationId || null,
        ownerAccountId: context.accountId,
        ownerWorkspace: context.workspace,
      });
      const task = await service.getTask(id);
      if (!task) throw new Error(`Cron task ${id} was not persisted`);
      return task;
    },
  };
}
