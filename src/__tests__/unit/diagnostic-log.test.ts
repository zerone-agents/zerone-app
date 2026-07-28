import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, test } from 'node:test';
import { createDiagnosticLogger } from '@/lib/diagnostic-log';

const tempDirs: string[] = [];

function createTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zerone-diagnostic-log-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('writes JSON Lines entries to the source directory', () => {
  const dataDir = createTempDir();
  const logger = createDiagnosticLogger({ dataDir, source: 'server' });

  logger.info('server-ready', { port: 3000 });

  const entry = JSON.parse(fs.readFileSync(path.join(dataDir, 'logs', 'server', 'diagnostic.log'), 'utf8'));
  assert.equal(entry.source, 'server');
  assert.equal(entry.level, 'info');
  assert.equal(entry.event, 'server-ready');
  assert.deepEqual(entry.metadata, { port: 3000 });
  assert.match(entry.timestamp, /^\d{4}-\d{2}-\d{2}T/);
});

test('redacts sensitive values and keeps an error stack', () => {
  const dataDir = createTempDir();
  const logger = createDiagnosticLogger({ dataDir, source: 'main', homeDir: '/Users/alice' });
  const error = new Error('Request failed with Bearer abcdefghijklmnop and sk-abcdefghijklmnopqrstuvwxyz');
  error.stack = 'Error: failed\n    at /Users/alice/project/index.ts:1:1';

  logger.error('request-failed', error, { token: 'secret-value', path: '/Users/alice/private' });

  const entry = JSON.parse(fs.readFileSync(path.join(dataDir, 'logs', 'main', 'diagnostic.log'), 'utf8'));
  assert.match(entry.error.message, /Bearer \*\*\*/);
  assert.match(entry.error.message, /sk-abcdefgh\*\*\*/);
  assert.equal(entry.metadata.token, '***');
  assert.equal(entry.metadata.path, '~/private');
  assert.match(entry.error.stack, /~\/project\/index\.ts/);
});

test('normalizes noisy console output before persisting it', () => {
  const dataDir = createTempDir();
  const logger = createDiagnosticLogger({ dataDir, source: 'server' });

  logger.warn('console.warn', { args: ['\u001B[33mWarning:\u001B[0m first line\nsecond line', 'x'.repeat(2_100)] });

  const entry = JSON.parse(fs.readFileSync(path.join(dataDir, 'logs', 'server', 'diagnostic.log'), 'utf8'));
  assert.equal(entry.metadata.args[0], 'Warning: first line second line');
  assert.doesNotMatch(entry.metadata.args[0], /\u001B\[/);
  assert.match(entry.metadata.args[1], /… \[truncated\]$/);
  assert.ok(entry.metadata.args[1].length <= 2_000);
});

test('rotates within the configured file count', () => {
  const dataDir = createTempDir();
  const logger = createDiagnosticLogger({ dataDir, source: 'system', maxFileBytes: 80, maxFiles: 3 });

  logger.info('first', { detail: 'a'.repeat(30) });
  logger.info('second', { detail: 'b'.repeat(30) });
  logger.info('third', { detail: 'c'.repeat(30) });
  logger.info('fourth', { detail: 'd'.repeat(30) });

  const files = fs.readdirSync(path.join(dataDir, 'logs', 'system')).sort();
  assert.deepEqual(files, ['diagnostic.1.log', 'diagnostic.2.log', 'diagnostic.log']);
});
