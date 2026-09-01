import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { parseLoginCommand } from '../../../electron/auth-ipc';

describe('auth login IPC validation', () => {
  it('trims username without modifying the password', () => {
    assert.deepEqual(parseLoginCommand({
      kind: 'password',
      username: ' alice ',
      password: ' secret ',
    }), {
      kind: 'password',
      username: 'alice',
      password: ' secret ',
    });
  });

  it('accepts only an exact browser command', () => {
    assert.deepEqual(parseLoginCommand({ kind: 'browser' }), { kind: 'browser' });
    assert.equal(parseLoginCommand({ kind: 'browser', url: 'https://evil.example' }), null);
  });

  it('rejects empty or oversized credentials and injected deployment fields', () => {
    assert.equal(parseLoginCommand({ kind: 'password', username: '', password: 'x' }), null);
    assert.equal(parseLoginCommand({ kind: 'password', username: 'x'.repeat(33), password: 'x' }), null);
    assert.equal(parseLoginCommand({ kind: 'password', username: 'alice', password: '' }), null);
    assert.equal(parseLoginCommand({ kind: 'password', username: 'alice', password: 'x'.repeat(4097) }), null);
    assert.equal(parseLoginCommand({
      kind: 'password',
      username: 'alice',
      password: 'secret',
      mode: 'casdoor',
    }), null);
  });
});
