import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const instrumentation = readFileSync('src/instrumentation.ts', 'utf8');
const memorySummary = readFileSync('src/lib/memory/summary.ts', 'utf8');
const dreamScheduler = readFileSync('src/lib/dreaming/dream-scheduler.ts', 'utf8');

test('keeps background lifecycle events structured and removes routine debug output', () => {
  assert.match(instrumentation, /diagnosticLog\.info\('cron-scheduler-started'\)/);
  assert.match(instrumentation, /diagnosticLog\.info\('memory-summary-scheduler-started'\)/);
  assert.match(instrumentation, /diagnosticLog\.info\('dream-scheduler-started'\)/);
  assert.doesNotMatch(instrumentation, /WebSocket server listening/);
  assert.doesNotMatch(memorySummary, /console\.log\(TAG, 'tick'/);
  assert.doesNotMatch(memorySummary, /console\.log\(TAG, 'prompt'/);
  assert.doesNotMatch(memorySummary, /console\.log\(TAG, 'summarized'/);
  assert.doesNotMatch(dreamScheduler, /时间检查|下次运行时间|运行状态检查/);
});
