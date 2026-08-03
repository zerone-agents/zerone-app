import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { WebSocket } from 'ws';
import { cleanupClient, handleWebSocketMessage, registerClient } from '../../lib/ws-server';

const tempDirectories: string[] = [];

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function createMockWebSocket(): WebSocket & { sent: string[] } {
  const sent: string[] = [];
  return {
    readyState: 1,
    sent,
    send: (data: string) => sent.push(data),
    on: () => undefined,
    terminate: () => undefined,
    close: () => undefined,
  } as unknown as WebSocket & { sent: string[] };
}

afterEach(() => {
  for (const directory of tempDirectories.splice(0)) {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

describe('filesystem runtime subscriptions', () => {
  it('publishes changes and closes the watcher on unsubscribe', async () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'zerone-watch-'));
    tempDirectories.push(directory);
    const filePath = path.join(directory, 'preview.md');
    fs.writeFileSync(filePath, 'first');
    const ws = createMockWebSocket();
    registerClient(ws);

    handleWebSocketMessage(ws, {
      type: 'resource.subscribe',
      subscriptionId: 'watch-file',
      resource: 'filesystem',
      params: { kind: 'file', path: filePath, baseDir: directory },
    });
    await wait(30);
    assert.ok(ws.sent.some((message) => message.includes('resource.subscribed')));

    fs.writeFileSync(filePath, 'second');
    const changedAt = new Date(Date.now() + 1_000);
    fs.utimesSync(filePath, changedAt, changedAt);
    await wait(350);
    const changesBeforeUnsubscribe = ws.sent.filter((message) => message.includes('resource.event')).length;
    assert.equal(changesBeforeUnsubscribe, 1);

    handleWebSocketMessage(ws, { type: 'resource.unsubscribe', subscriptionId: 'watch-file' });
    fs.writeFileSync(filePath, 'third');
    await wait(300);
    assert.equal(
      ws.sent.filter((message) => message.includes('resource.event')).length,
      changesBeforeUnsubscribe,
    );
    cleanupClient(ws);
  });

  it('rejects filesystem-root subscriptions', async () => {
    const ws = createMockWebSocket();
    registerClient(ws);
    handleWebSocketMessage(ws, {
      type: 'resource.subscribe',
      subscriptionId: 'unsafe-watch',
      resource: 'filesystem',
      params: { kind: 'directory', path: path.parse(process.cwd()).root },
    });
    await wait(10);

    assert.ok(ws.sent.some((message) => message.includes('resource.error')));
    cleanupClient(ws);
  });
});
