import { defineTool } from '@zerone-agent/agent-sdk';
import type { FileMemoryProvider } from './file-provider';
import type { MemoryTarget } from './types';
import { memoryImportanceValue, type MemoryImportanceLevel } from './importance';

function toolError(message: string) {
  return { data: message, is_error: true as const };
}

function providerResult(result: { ok: boolean; message: string }) {
  return result.ok ? result.message : toolError(result.message);
}

export function createMemoryTool(provider: FileMemoryProvider, options?: { allowedTargets?: MemoryTarget[]; allowExplicitWorkspace?: boolean }) {
  const explicitWorkspaceHelp = options?.allowExplicitWorkspace
    ? '\n  - Dreaming must provide working_directory when adding workspace memory, and may use only an absolute workspace path listed in the current snapshot.'
    : '';
  return defineTool({
    name: 'Memory',
    description: `Manage durable memory across conversations. Changes persist immediately.

Scopes: memory = cross-project facts; user = user preferences; workspace = knowledge bound to the current working directory. Write workspace only when the session has a workspace directory.${explicitWorkspaceHelp}

Operations:
- add: requires target, content, and importance.
- replace: requires record_id, expected_revision, new_text, and importance.
- remove: requires record_id and expected_revision.

importance must be one of: low, medium, high, never_forget. These are fixed retention priorities; never_forget currently has no special protection behavior.

For replace and remove, first call MemorySearch with the record's content. Use its returned id as record_id and its returned revision as expected_revision. On a revision conflict, search again; never overwrite silently.

Store only durable, useful facts. Use replace for a related or conflicting record rather than adding a duplicate.

Examples:
- {"action":"add","target":"user","content":"The user prefers TypeScript","importance":"high"}
- {"query":"obsolete deployment configuration"} then {"action":"remove","record_id":"...","expected_revision":3}`,
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['add', 'replace', 'remove'], description: 'The memory operation to perform.' },
        target: { type: 'string', enum: ['memory', 'user', 'workspace'], description: 'Required for add: the memory scope to write.' },
        content: { type: 'string', description: 'Required for add. Used as a backwards-compatible replacement value when new_text is absent.' },
        record_id: { type: 'string', description: 'Required for replace and remove. Obtain it from MemorySearch.' },
        expected_revision: { type: 'number', description: 'Required for replace and remove. Obtain it from MemorySearch.' },
        importance: { type: 'string', enum: ['low', 'medium', 'high', 'never_forget'], description: 'Required for add and replace. Fixed retention priority.' },
        new_text: { type: 'string', description: 'Required replacement content for replace.' },
        ...(options?.allowExplicitWorkspace ? { working_directory: { type: 'string', description: 'Required for Dreaming workspace additions; must be an allowed absolute workspace path.' } } : {}),
      },
      required: ['action'],
    },
    isReadOnly: false,
    isConcurrencySafe: false,
    async call(input) {
      const target = input.target as MemoryTarget | undefined;
      const importanceLevel = input.importance as MemoryImportanceLevel | undefined;
      const importance = importanceLevel && ['low', 'medium', 'high', 'never_forget'].includes(importanceLevel)
        ? memoryImportanceValue(importanceLevel)
        : undefined;
      if (options?.allowedTargets?.length && target && !options.allowedTargets.includes(target)) {
        return toolError(`This tool may only operate on the following targets: ${options.allowedTargets.join(', ')}.`);
      }
      switch (input.action) {
        case 'add':
          if (!target) return toolError('add requires target.');
          if (importance === undefined) return toolError('add requires importance.');
          if (target === 'workspace' && options?.allowExplicitWorkspace) {
            if (typeof input.working_directory !== 'string' || !input.working_directory.trim()) {
              return toolError('Dreaming add with target=workspace requires working_directory.');
            }
            return providerResult(await provider.addToWorkspace(
              input.working_directory,
              typeof input.content === 'string' ? input.content : '',
              importance,
            ));
          }
          return providerResult(await provider.add(target, typeof input.content === 'string' ? input.content : '', importance));
        case 'replace': {
          if (typeof input.record_id !== 'string' || typeof input.expected_revision !== 'number') return toolError('replace requires record_id and expected_revision.');
          if (importance === undefined) return toolError('replace requires importance.');
          return providerResult(provider.updateRecord(input.record_id, input.expected_revision, input.new_text ?? input.content ?? '', importance));
        }
        case 'remove':
          if (typeof input.record_id !== 'string' || typeof input.expected_revision !== 'number') return toolError('remove requires record_id and expected_revision.');
          return providerResult(provider.removeRecord(input.record_id, input.expected_revision));
        default:
          return toolError(`Unknown action: ${input.action}`);
      }
    },
  });
}
