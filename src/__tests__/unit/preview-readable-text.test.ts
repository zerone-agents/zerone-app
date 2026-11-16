import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isPreviewTextReadable } from '../../hooks/useSecurePreviewSource';

test('allows copying read-only Markdown without treating binary previews as text', () => {
  const base = { status: 'ready' as const, file: new Blob(['text']), version: 'a'.repeat(64) };
  assert.equal(isPreviewTextReadable({ ...base, editable: false, language: 'markdown' }), true);
  assert.equal(isPreviewTextReadable({ ...base, editable: true, language: 'plaintext' }), true);
  assert.equal(isPreviewTextReadable({ ...base, editable: false, language: 'plaintext' }), false);
  assert.equal(isPreviewTextReadable({ status: 'loading' }), false);
});
