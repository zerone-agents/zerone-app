import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TerminalManager } from '../../../electron/terminal-manager';

function waitForData(manager: TerminalManager, id: string, marker: string): Promise<string> {
  return new Promise((resolve, reject) => {
    let output = '';
    const timeout = setTimeout(() => reject(new Error(`Timed out waiting for ${marker}: ${output}`)), 10_000);
    const unsubscribe = manager.setOnData((nextId, data) => {
      if (nextId !== id) return;
      output += data;
      if (output.includes(marker)) {
        clearTimeout(timeout);
        unsubscribe();
        resolve(output);
      }
    });
  });
}

test('real PTY supports output, input, and resize', async () => {
  const manager = new TerminalManager();
  assert.equal(manager.getCapabilities().available, true);
  const id = 'native-smoke';
  manager.create(id, { cwd: process.cwd(), cols: 80, rows: 24 });
  try {
    const readyMarker = ['__PTY', '_READY', '__'].join('');
    const readyCommand = `node -e "console.log('__PTY' + '_READY' + '__')"\n`;
    assert.equal(readyCommand.includes(readyMarker), false);
    const first = waitForData(manager, id, readyMarker);
    manager.write(id, readyCommand);
    assert.ok((await first).includes(readyMarker), 'PTY did not produce the Node command output');
    manager.resize(id, 120, 40);
    const sizeMarker = ['__SIZE', '_120', '_40', '__'].join('');
    const sizeCommand = `node -e "console.log('__SIZE_' + process.stdout.columns + '_' + process.stdout.rows + '__')"\n`;
    assert.equal(sizeCommand.includes(sizeMarker), false);
    const second = waitForData(manager, id, sizeMarker);
    manager.write(id, sizeCommand);
    assert.ok((await second).includes(sizeMarker), 'PTY did not report the resized dimensions');
  } finally {
    manager.kill(id);
  }
});
