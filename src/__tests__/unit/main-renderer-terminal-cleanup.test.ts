import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import test from 'node:test';
import type { WebContents } from 'electron';

import { registerMainRendererTerminalCleanup } from '../../../electron/main-renderer-terminal-cleanup';

test('main renderer termination kills terminals without reacting to unrelated webContents events', () => {
  const webContents = new EventEmitter();
  const diagnostics: Array<{ event: string; details: Record<string, unknown> }> = [];
  let killed = 0;

  registerMainRendererTerminalCleanup(
    webContents as unknown as WebContents,
    { killAll: () => { killed++; } },
    (event, details) => { diagnostics.push({ event, details }); },
  );

  webContents.emit('did-start-loading');
  assert.equal(killed, 0);

  const details = { reason: 'crashed', exitCode: 2 };
  webContents.emit('render-process-gone', {}, details);
  assert.equal(killed, 1);
  assert.deepEqual(diagnostics, [{ event: 'main-window-render-process-gone', details: { details } }]);
});
