/**
 * Tests for src/lib/undo-trigger.ts
 *
 * Run with:
 *   ELECTRON_RUN_AS_NODE=1 ./node_modules/.bin/electron ./node_modules/tsx/dist/cli.mjs --test src/__tests__/unit/undo-trigger.test.ts
 */

import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';

const source = {sessionId:'sdk-1',branchId:'b1',messageId:'m1',recordId:'r1'};

const originalFetch = globalThis.fetch;

describe('triggerUndo', () => {
  const fetchCalls: Array<{ url: string; init: RequestInit }> = [];
  const onRollbackCalls: Array<{ promptToRestore: string | null | undefined }> = [];

  before(() => {
    globalThis.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.toString();
      fetchCalls.push({ url, init: init ?? {} });
      return {
        ok: true,
        status: 200,
        json: async () => ({ success: true, deletedCount: 2, promptToRestore: 'hello' }),
      } as Response;
    };
  });

  after(() => {
    globalThis.fetch = originalFetch;
  });

  it('does nothing when there is no last user SDK identity', async () => {
    const { triggerUndo } = await import('../../lib/undo-trigger');
    await triggerUndo('sess-1', () => null, () => {});
    assert.equal(fetchCalls.length, 0);
  });

  it('calls rollback with the last user SDK identity and invokes onRollback', async () => {
    const { triggerUndo } = await import('../../lib/undo-trigger');
    await triggerUndo(
      'sess-1',
      () => source,
      (promptToRestore) => {
        onRollbackCalls.push({ promptToRestore });
      },
    );

    assert.equal(fetchCalls.length, 1);
    assert.ok(fetchCalls[0].url.includes('/api/chat/rollback'));
    const body = JSON.parse(fetchCalls[0].init.body as string);
    assert.equal(body.sessionId, 'sess-1');
    assert.deepEqual(body.source, source);
    assert.equal(body.rowid, undefined);

    assert.equal(onRollbackCalls.length, 1);
    assert.equal(onRollbackCalls[0].promptToRestore, 'hello');
  });

  it('does not invoke onRollback when rollback fails', async () => {
    globalThis.fetch = async () =>
      ({
        ok: true,
        status: 200,
        json: async () => ({ success: false, error: 'busy' }),
      }) as Response;

    const { triggerUndo } = await import('../../lib/undo-trigger');
    let called = false;
    await triggerUndo('sess-1', () => source, () => {
      called = true;
    });

    assert.equal(called, false);
  });
});
