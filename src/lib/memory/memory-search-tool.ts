import { defineTool } from '@zerone-agent/agent-sdk';
import type { FileMemoryProvider } from './file-provider';

export function createMemorySearchTool(provider: FileMemoryProvider) {
  return defineTool({
    name: 'MemorySearch',
    description: `Search active and archived memory records accessible to the current session. Before Memory.replace or Memory.remove, search for the target record to obtain its current identifier and revision.

Input:
- query: text to search for.
- limit: optional maximum result count; defaults to 10.

Each result:
[id=<record_id> revision=<expected_revision> scope=<global|user|workspace> status=<active|archived>] <content>

For Memory.replace or Memory.remove:
- result id -> record_id
- result revision -> expected_revision`,
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Required text to search for in memory records.' },
        limit: { type: 'number', description: 'Maximum number of records to return. Defaults to 10.' },
      },
      required: ['query'],
    },
    isReadOnly: true,
    isConcurrencySafe: true,
    async call(input) {
      const records = provider.searchMemory(input.query, input.limit ?? 10);
      if (!records.length) return 'No matching memory records found.';
      return records.map((record) => `[id=${record.id} revision=${record.revision} scope=${record.scope} status=${record.status}] ${record.content}`).join('\n---\n');
    },
  });
}
