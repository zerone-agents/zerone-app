import { defineTool } from '@zerone-agent/agent-sdk';
import type { FileMemoryProvider } from './file-provider';
import type { MemoryTarget } from './types';
import { memoryImportanceValue, type MemoryImportanceLevel } from './importance';

export const MEMORY_TOOL_MAX_WEIGHTED_CHARACTERS = 300;

function toolError(message: string) {
  return { data: message, is_error: true as const };
}

function providerResult(result: { ok: boolean; message: string }) {
  return result.ok ? result.message : toolError(result.message);
}

function weightedCharacterCount(value: string): number {
  return Array.from(value).reduce((total, character) => total + (/^[\x00-\x7F]$/.test(character) ? 1 : 2), 0);
}

function validateRecordLength(content: string) {
  const length = weightedCharacterCount(content);
  if (length <= MEMORY_TOOL_MAX_WEIGHTED_CHARACTERS) return null;
  return toolError(
    `Memory content is ${length} weighted characters, exceeding the limit of ${MEMORY_TOOL_MAX_WEIGHTED_CHARACTERS}. `
    + 'Shorten it to only durable information with genuine reuse value. Remove activity logs, implementation details, and facts that are cheap to rediscover. If nothing essential remains, skip this memory operation.',
  );
}

export function createMemoryTool(provider: FileMemoryProvider, options?: { allowedTargets?: MemoryTarget[]; allowExplicitWorkspace?: boolean }) {
  const explicitWorkspaceHelp = options?.allowExplicitWorkspace
    ? '\n  - Dreaming must provide working_directory when adding workspace memory, and may use only an absolute workspace path listed in the current snapshot.'
    : '';
  return defineTool({
    name: 'Memory',
    description: `Manage durable memory across conversations. Changes persist immediately.

Scopes: memory = cross-project facts; user = user preferences; workspace = knowledge bound to the current working directory. Write workspace only when the session has a workspace directory.${explicitWorkspaceHelp}

For replace and remove, first call MemorySearch with the record's content. Use its returned id as record_id and its returned revision as expected_revision. On a revision conflict, search again; never overwrite silently.

Memory writing guidelines:
- Store durable conclusions that will affect future decisions, not a compressed activity log or code audit.
- Keep each record focused on one independently searchable idea. Split unrelated conclusions, implementation constraints, and troubleshooting lessons into separate records.
- Lead with the conclusion. Include only the minimum context needed to understand and retrieve it later.
- Omit details that are cheap to rediscover from source code, such as line numbers, exhaustive file paths, full call chains, and temporary implementation status.
- Use replace for a related or conflicting record rather than adding a duplicate.
- Each add or replacement is limited to ${MEMORY_TOOL_MAX_WEIGHTED_CHARACTERS} weighted characters. ASCII characters count as 1; other Unicode characters count as 2. If a useful conclusion cannot fit concisely, omit the record.

Prefer three concise records such as "SubAgent bindings automatically mount Task and MultiTask", "Built-in tools use IsDefault=false", and "Search the full service layer for binding side effects" over one long record containing all implementation details.`,
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['add', 'replace', 'remove'], description: 'Operation to perform. add requires target, content, and importance; replace requires record_id, expected_revision, new_text, and importance; remove requires record_id and expected_revision.' },
        target: { type: 'string', enum: ['memory', 'user', 'workspace'], description: 'Required for add. memory stores cross-project facts; user stores user preferences; workspace stores knowledge bound to the current working directory.' },
        content: { type: 'string', description: 'Required for add. Record one concise, independently searchable conclusion. Used as a backwards-compatible replacement value when new_text is absent.' },
        record_id: { type: 'string', description: 'Required for replace and remove. Obtain it from MemorySearch.' },
        expected_revision: { type: 'number', description: 'Required for replace and remove. Obtain it from MemorySearch.' },
        importance: { type: 'string', enum: ['low', 'medium', 'high', 'never_forget'], description: 'Required for add and replace. Fixed retention priority; never_forget currently has no special protection behavior.' },
        new_text: { type: 'string', description: 'Required for replace. The complete concise content that replaces the existing record.' },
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
          {
            const content = typeof input.content === 'string' ? input.content : '';
            const lengthError = validateRecordLength(content);
            if (lengthError) return lengthError;
          }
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
          const replacement = input.new_text ?? input.content ?? '';
          const lengthError = validateRecordLength(replacement);
          if (lengthError) return lengthError;
          return providerResult(provider.updateRecord(input.record_id, input.expected_revision, replacement, importance));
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
