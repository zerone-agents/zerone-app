import assert from 'node:assert/strict';
import { test } from 'node:test';
import en from '../../i18n/en';
import zh from '../../i18n/zh';

test('preview recovery and attachment recovery messages are translated in both locales', () => {
  const keys = [
    'preview.openInDefault', 'preview.closePreview', 'preview.noFileSpecified', 'preview.secureSourceTooLarge', 'preview.unsafeFormatUnavailable',
    'preview.offlineFormatUnavailable', 'preview.secureSourceUnavailable', 'preview.sourceChanged', 'preview.editForceConfirm',
    'preview.editSaveTooLarge', 'preview.editSaveNoSpace', 'preview.editSaveBusy', 'preview.editSaveStreams', 'preview.secureSaveFailed', 'preview.conflictDeleted', 'preview.conflictChanged', 'messageInput.restoreFilesUnavailable', 'messageInput.restoreFilesSelect', 'error.retry',
  ] as const;
  for (const key of keys) {
    assert.ok(en[key], `missing English: ${key}`);
    assert.ok(zh[key], `missing Chinese: ${key}`);
  }
});
