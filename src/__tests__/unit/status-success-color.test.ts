import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const GLOBALS_CSS = readFileSync(new URL('../../app/globals.css', import.meta.url), 'utf8');

test('uses a lighter, lower-saturation success foreground in both themes', () => {
  assert.match(
    GLOBALS_CSS,
    /--status-success-foreground: oklch\(0\.48 0\.09 160\);/,
  );
  assert.match(
    GLOBALS_CSS,
    /--status-success-foreground: oklch\(0\.66 0\.09 160\);/,
  );
});
