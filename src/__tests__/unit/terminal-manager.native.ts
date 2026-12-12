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
    const first = waitForData(manager, id, '__PTY_READY__');
    manager.write(id, "printf '__PTY_READY__\\n'\n");
    assert.match(await first, /__PTY_READY__/);
    manager.resize(id, 120, 40);
    const second = waitForData(manager, id, '__SIZE_120_40__');
    manager.write(id, "node -e \"console.log('__SIZE_' + process.stdout.columns + '_' + process.stdout.rows + '__')\"\n");
    assert.match(await second, /__SIZE_120_40__/);
  } finally {
    manager.kill(id);
  }
});
