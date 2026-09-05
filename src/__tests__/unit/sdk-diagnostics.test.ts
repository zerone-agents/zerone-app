import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createSdkDiagnostics } from '../../lib/agent-client/diagnostics';

test('SDK diagnostics preserve context and sanitized fields without logging raw causes or tool inputs', () => {
  const entries: unknown[] = [];
  const sink = createSdkDiagnostics({
    info: (...args) => { entries.push(args); },
    warn: (...args) => { entries.push(args); },
    error: (...args) => { entries.push(args); },
  }).child({ component: 'mcp' });
  sink.debug('tool input', { secret: 'never log' });
  sink.trace('tool trace');
  sink.warn('connection failed', { errorType: 'Error' }, new Error('credential'));
  sink.error('tool failed', { errorType: 'Error' }, new Error('credential'));
  assert.deepEqual(entries, [
    ['connection failed', { component: 'mcp', errorType: 'Error' }],
    ['tool failed', undefined, { component: 'mcp', errorType: 'Error' }],
  ]);
});
