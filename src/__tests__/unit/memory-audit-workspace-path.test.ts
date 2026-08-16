import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

test('workspace footprint paths use middle truncation and the shared Tooltip', () => {
  const source = readFileSync('src/components/memory/MemoryAuditList.tsx', 'utf8');

  assert.match(source, /function WorkspacePath/);
  assert.match(source, /path\.lastIndexOf\('\/'\)/);
  assert.match(source, /path\.lastIndexOf\('\\\\'\)/);
  assert.match(source, /className="flex max-w-2xs min-w-0 font-mono"/);
  assert.match(source, /className="min-w-0 flex-1 truncate"/);
  assert.match(source, /className="max-w-\[60%\] shrink-0 truncate"/);
  assert.match(source, /<TooltipContent side="bottom"/);
  assert.doesNotMatch(source, /title=\{event\.workspacePath\}/);
});
