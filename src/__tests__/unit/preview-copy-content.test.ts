import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { previewCopyContent } from '../../lib/preview-copy-content';

describe('preview content copy', () => {
  const base = { isDiff: false, editMode: false, editContent: '', secureMode: true, filePath: '/tmp/file' };
  it('copies the complete loaded text including an empty file', () => {
    assert.equal(previewCopyContent({ ...base, secureText: 'complete text' }), 'complete text');
    assert.equal(previewCopyContent({ ...base, secureText: '' }), '');
    assert.equal(previewCopyContent({ ...base, secureMode: false, legacyText: '' }), '');
  });
  it('does not substitute the file path while secure content is unavailable', () => {
    assert.equal(previewCopyContent(base), undefined);
  });
  it('copies edits and diffs from their current sources', () => {
    assert.equal(previewCopyContent({ ...base, editMode: true, editContent: 'draft' }), 'draft');
    assert.equal(previewCopyContent({ ...base, isDiff: true, diff: 'diff' }), 'diff');
    assert.equal(previewCopyContent({ ...base, isDiff: true, diff: '' }), '');
    assert.equal(previewCopyContent({ ...base, isDiff: true }), undefined);
  });
});
