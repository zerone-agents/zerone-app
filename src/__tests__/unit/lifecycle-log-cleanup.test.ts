import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const dbConnection = readFileSync('src/lib/db/connection.ts', 'utf8');
const migrations = readFileSync('src/lib/db/migrations.ts', 'utf8');
const main = readFileSync('electron/main.ts', 'utf8');

test('records exceptional lifecycle diagnostics without routine console noise', () => {
  assert.doesNotMatch(dbConnection, /Opening database at/);
  assert.doesNotMatch(dbConnection, /Database closed gracefully/);
  assert.match(dbConnection, /diagnosticLog\.info\('database-closed'\)/);
  assert.match(migrations, /diagnosticLog\.warn\('fts-index-rebuild-scheduled'/);
  assert.match(migrations, /diagnosticLog\.info\('fts-index-rebuilt'/);
  assert.match(main, /mainDiagnosticLog\.info\('app-quit-requested'\)/);
  assert.match(main, /mainDiagnosticLog\.warn\('main-window-closed-unexpectedly'\)/);
  assert.doesNotMatch(main, /before-quit fired/);
});
