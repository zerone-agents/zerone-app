import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { FileEditRefreshGuard } from '../../lib/file-edit-refresh';

describe('file edit refresh guard', () => {
  it('rejects a refresh started before the draft changed', () => {
    const guard = new FileEditRefreshGuard();
    const ticket = guard.begin();
    guard.invalidate();
    assert.equal(guard.isCurrent(ticket), false);
  });
  it('rejects older concurrent refreshes and refreshes from a previous file', () => {
    const guard = new FileEditRefreshGuard();
    const first = guard.begin();
    const second = guard.begin();
    assert.equal(guard.isCurrent(first), false);
    assert.equal(guard.isCurrent(second), true);
    guard.invalidate();
    assert.equal(guard.isCurrent(second), false);
  });
});
