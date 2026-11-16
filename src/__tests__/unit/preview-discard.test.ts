import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { confirmPreviewDiscard, mayChangePreview } from '../../lib/preview-discard';

describe('preview discard confirmation', () => {
  it('does not ask when the editor is clean', () => {
    let asked = false;
    assert.equal(confirmPreviewDiscard(false, () => { asked = true; return false; }), true);
    assert.equal(asked, false);
  });
  it('honors the decision when there is an unsaved draft', () => {
    assert.equal(confirmPreviewDiscard(true, () => false), false);
    assert.equal(confirmPreviewDiscard(true, () => true), true);
  });
  it('guards file, mode and revision changes without prompting for the same target', () => {
    const current = { path: '/a.md', mode: 'file', revision: null };
    let calls = 0;
    const guard = () => { calls++; return false; };
    assert.equal(mayChangePreview(current, current, guard), true);
    assert.equal(mayChangePreview(current, { ...current, path: '/b.md' }, guard), false);
    assert.equal(mayChangePreview(current, { ...current, mode: 'diff' }, guard), false);
    assert.equal(mayChangePreview(current, { ...current, revision: 'abc' }, guard), false);
    assert.equal(calls, 3);
  });
});
