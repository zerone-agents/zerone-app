import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  parseTerminalCreatePayload,
  parseTerminalId,
  parseTerminalResizePayload,
  parseTerminalWritePayload,
} from '../../../electron/terminal-ipc-validation';

test('terminal create payload accepts a complete request', () => {
  assert.deepEqual(parseTerminalCreatePayload({ id: 'term-1', cwd: '/repo', cols: 80, rows: 24 }), {
    id: 'term-1',
    cwd: '/repo',
    cols: 80,
    rows: 24,
  });
});

test('terminal create payload rejects missing, empty, and invalid dimensions', () => {
  assert.throws(() => parseTerminalCreatePayload(null), /identity or working directory/);
  assert.throws(() => parseTerminalCreatePayload({ id: '', cwd: '/repo', cols: 80, rows: 24 }), /identity or working directory/);
  assert.throws(() => parseTerminalCreatePayload({ id: 'term-1', cwd: '/repo', cols: 0, rows: 24 }), /dimensions/);
  assert.throws(() => parseTerminalCreatePayload({ id: 'term-1', cwd: '/repo', cols: 80.5, rows: 24 }), /dimensions/);
});

test('terminal write payload accepts strings and rejects malformed input without throwing', () => {
  assert.deepEqual(parseTerminalWritePayload({ id: 'term-1', data: 'ls\n' }), { id: 'term-1', data: 'ls\n' });
  assert.equal(parseTerminalWritePayload(null), undefined);
  assert.equal(parseTerminalWritePayload({ id: 'term-1' }), undefined);
  assert.equal(parseTerminalWritePayload({ id: 'term-1', data: 42 }), undefined);
});

test('terminal resize payload validates identity and dimensions', () => {
  assert.deepEqual(parseTerminalResizePayload({ id: 'term-1', cols: 120, rows: 40 }), {
    id: 'term-1',
    cols: 120,
    rows: 40,
  });
  assert.throws(() => parseTerminalResizePayload({ id: '', cols: 120, rows: 40 }), /identity/);
  assert.throws(() => parseTerminalResizePayload({ id: 'term-1', cols: 120, rows: -1 }), /dimensions/);
});

test('terminal kill payload requires a non-empty identity', () => {
  assert.equal(parseTerminalId('term-1'), 'term-1');
  assert.throws(() => parseTerminalId(null), /identity/);
  assert.throws(() => parseTerminalId(''), /identity/);
});
