import assert from 'node:assert/strict';
import test from 'node:test';
import { translate, type TranslationKey } from '../../i18n';
import { RENAME_PATCH_UNAVAILABLE } from '../../lib/git-diff';
import { previewErrorMessage } from '../../lib/preview-error';

const en = (key: TranslationKey) => translate('en', key);
const zh = (key: TranslationKey) => translate('zh', key);

test('the same rename failure follows the active locale and hides diagnostics', () => {
  const error = { diff: { code: RENAME_PATCH_UNAVAILABLE, error: 'Invalid rename patch' } };
  assert.equal(previewErrorMessage(error, en), en('git.renamePatchUnavailable'));
  assert.equal(previewErrorMessage(error, zh), zh('git.renamePatchUnavailable'));
});

test('unknown diff errors retain the message or use a localized fallback', () => {
  const error = { diff: { code: 'UNKNOWN', error: 'Repository unavailable' } };
  assert.equal(previewErrorMessage(error, zh), error.diff.error);
  assert.equal(previewErrorMessage({ diff: {} }, zh), zh('git.diffLoadFailed'));
  assert.equal(previewErrorMessage({ diff: null }, en), en('git.diffLoadFailed'));
});

test('plain preview messages are never interpreted as API codes', () => {
  assert.equal(previewErrorMessage(RENAME_PATCH_UNAVAILABLE, zh), RENAME_PATCH_UNAVAILABLE);
  assert.equal(previewErrorMessage(null, en), null);
});
