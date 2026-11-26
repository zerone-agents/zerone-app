import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { FileAccessGrantRegistry } from '../../lib/file-access-grants';

describe('server-owned file access grants', () => {
  it('rejects forged, expired and revoked grants', () => {
    let now = 1000;
    const registry = new FileAccessGrantRegistry(() => now);
    const grant = registry.issue({ root: '/trusted/project', sessionId: 'session-a', ttlMs: 100 });
    assert.equal(registry.resolve('forged'), undefined);
    assert.equal(registry.resolve(grant)?.root, '/trusted/project');
    now = 1100;
    assert.equal(registry.resolve(grant), undefined);
    const second = registry.issue({ root: '/trusted/project', sessionId: 'session-a', ttlMs: 100 });
    registry.revokeSession('session-a');
    assert.equal(registry.resolve(second), undefined);
  });
  it('rejects a grant when checked against a different session', () => {
    const registry = new FileAccessGrantRegistry(() => 1000);
    const a = registry.issue({ root: '/trusted/a', sessionId: 'a', ttlMs: 100 });
    const b = registry.issue({ root: '/trusted/b', sessionId: 'b', ttlMs: 100 });
    assert.notEqual(a, b);
    assert.equal(registry.resolve(a, 'b'), undefined);
    assert.equal(registry.resolve(a, 'a')?.root, '/trusted/a');
    assert.equal(registry.resolve(b, 'b')?.root, '/trusted/b');
  });
  it('refuses filesystem roots, relative roots and invalid lifetimes', () => {
    const registry = new FileAccessGrantRegistry(() => 1000);
    for (const root of ['/', 'relative']) {
      assert.throws(() => registry.issue({ root, sessionId: 'a', ttlMs: 100 }));
    }
    for (const ttlMs of [0, -1, Infinity]) {
      assert.throws(() => registry.issue({ root: '/trusted/a', sessionId: 'a', ttlMs }));
    }
  });
});
