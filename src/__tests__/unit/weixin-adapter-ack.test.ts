import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';

let tmpDir: string;
const originalDataDir = process.env.ZERONE_DATA_DIR;
const cleanupDirs: string[] = [];

process.on('exit', () => {
  for (const dir of cleanupDirs) {
    try {
      if (fs.existsSync(dir)) {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    } catch { /* ignore on exit */ }
  }
});

let WeixinAdapter: typeof import('../../lib/bridge/adapters/weixin-adapter').WeixinAdapter;
let getChannelOffset: typeof import('../../lib/db').getChannelOffset;
let closeDb: typeof import('../../lib/db').closeDb;

interface PendingCursorEntry {
  offsetKey: string;
  cursor: string;
  remaining: number;
  sealed: boolean;
}

interface TestWeixinAdapter {
  pendingCursors: Map<number, PendingCursorEntry>;
  processMessage(accountId: string, account: Record<string, string>, message: Record<string, unknown>, updateId?: number): Promise<void>;
  consumeOne(): Promise<{ updateId: number } | null>;
  acknowledgeUpdate(updateId: number): void;
  maybeCommitPendingCursor(updateId: number): void;
}

before(async () => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zerone-weixin-ack-test-'));
  process.env.ZERONE_DATA_DIR = tmpDir;
  cleanupDirs.push(tmpDir);
  ({ WeixinAdapter } = await import('../../lib/bridge/adapters/weixin-adapter'));
  ({ getChannelOffset, closeDb } = await import('../../lib/db'));
});

after(() => {
  closeDb();
  if (originalDataDir === undefined) {
    delete process.env.ZERONE_DATA_DIR;
  } else {
    process.env.ZERONE_DATA_DIR = originalDataDir;
  }
});

describe('WeixinAdapter deferred cursor ack', () => {
  it('attaches batch updateId to enqueued inbound messages', async () => {
    const adapter = new WeixinAdapter() as unknown as TestWeixinAdapter;
    adapter.pendingCursors.set(42, {
      offsetKey: 'weixin:acc-1',
      cursor: 'cursor-42',
      remaining: 0,
      sealed: false,
    });

    await adapter.processMessage(
      'acc-1',
      {
        botToken: 'token',
        ilinkBotId: 'acc-1',
        baseUrl: 'https://example.test',
        cdnBaseUrl: 'https://cdn.example.test',
      },
      {
        from_user_id: 'peer-1',
        message_id: 'msg-1',
        item_list: [{ type: 1, text_item: { text: 'hello' } }],
      },
      42,
    );

    const inbound = await adapter.consumeOne();
    assert.ok(inbound);
    assert.equal(inbound?.updateId, 42);
    assert.equal(adapter.pendingCursors.get(42)?.remaining, 1);
  });

  it('commits cursor only after final acknowledgeUpdate', () => {
    const adapter = new WeixinAdapter() as unknown as TestWeixinAdapter;

    adapter.pendingCursors.set(7, {
      offsetKey: 'weixin:acc-7',
      cursor: 'cursor-7',
      remaining: 2,
      sealed: true,
    });

    adapter.acknowledgeUpdate(7);
    assert.equal(getChannelOffset('weixin:acc-7'), '0');

    adapter.acknowledgeUpdate(7);
    assert.equal(getChannelOffset('weixin:acc-7'), 'cursor-7');
  });

  it('does not commit cursor before the batch is sealed', () => {
    const adapter = new WeixinAdapter() as unknown as TestWeixinAdapter;

    adapter.pendingCursors.set(8, {
      offsetKey: 'weixin:acc-8',
      cursor: 'cursor-8',
      remaining: 1,
      sealed: false,
    });

    adapter.acknowledgeUpdate(8);
    assert.equal(getChannelOffset('weixin:acc-8'), '0');

    adapter.pendingCursors.get(8)!.sealed = true;
    adapter.maybeCommitPendingCursor(8);
    assert.equal(getChannelOffset('weixin:acc-8'), 'cursor-8');
  });
});
