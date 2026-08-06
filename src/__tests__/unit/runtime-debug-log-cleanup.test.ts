import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const files = [
  'electron/main.ts',
  'src/app/api/agents/persist-configs/route.ts',
  'src/app/api/chat/_stream-collector.ts',
  'src/lib/agent-client.ts',
  'src/lib/agent-client/stream-handlers.ts',
  'src/lib/agent-sdk-capabilities.ts',
  'src/lib/mcp-config.ts',
  'src/lib/ws-server.ts',
];

const removedMarkers = [
  '[agents/persist-configs] Saved',
  '[power] prevent-app-suspension started',
  '[power] prevent-app-suspension stopped',
  'ws server subscribe missing runtime',
  '[collectStreamResponse] sessionId:',
  'Captured sdk_message_id',
  '[agent-client] system message:',
  '[agent-client] system init mcp tools',
  '[agent-client] Received result (fields):',
  '[mcp-config] merge result',
  '[mcp-load] final sdk servers',
  '[mcp-load] cached runtime status',
  '[mcp-load] refresh runtime status',
  'autoUpdater.getFeedURL',
  '[updater] Hourly check triggered',
  '[updater] Hourly auto-check enabled',
  'system prompt:',
  '[DreamAudit] 日志已保存',
  '[cron] Scheduler: firing task',
  '[cron] Scheduler: rescheduling task',
];

test('removes routine runtime diagnostics while retaining configuration warnings', () => {
  const source = files.map((file) => readFileSync(file, 'utf8')).join('\n');
  for (const marker of removedMarkers) {
    assert.doesNotMatch(source, new RegExp(marker.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  }
  assert.match(source, /\[mcp-config\] .*parse failed/);
  assert.match(source, /\[mcp-load\] server skipped/);
});

test('persists updater, dreaming, and cron lifecycle events as structured diagnostics', () => {
  const source = [
    'electron/updater.ts',
    'src/lib/dreaming/dream-engine.ts',
    'src/lib/cron/cron-scheduler.ts',
  ].map((file) => readFileSync(file, 'utf8')).join('\n');

  for (const event of [
    'updater.check-started',
    'updater.check-completed',
    'updater.check-failed',
    'dreaming.run-started',
    'dreaming.run-completed',
    'dreaming.run-failed',
    'cron.task-fired',
    'cron.task-submitted',
    'cron.task-submission-failed',
  ]) {
    assert.match(source, new RegExp(event.replace('.', '\\.')));
  }
});
