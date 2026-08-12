import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

test('work process blocks setting is persisted, defaults on, and refreshes chat immediately', () => {
  const route = readFileSync('src/app/api/settings/app/route.ts', 'utf8');
  const settings = readFileSync('src/components/settings/GeneralSection.tsx', 'utf8');
  const messageList = readFileSync('src/components/chat/MessageList.tsx', 'utf8');
  const streamingMessage = readFileSync('src/components/chat/StreamingMessage.tsx', 'utf8');

  assert.match(route, /'work_process_blocks'/);
  assert.match(settings, /useState\(true\)/);
  assert.match(settings, /work_process_blocks: checked \? "" : "false"/);
  assert.match(settings, /app-settings-changed/);
  assert.match(messageList, /work_process_blocks !== 'false'/);
  assert.match(messageList, /addEventListener\('app-settings-changed'/);
  assert.match(streamingMessage, /workProcessBlocksEnabled/);
  assert.match(streamingMessage, /renderOriginalBlocks/);
});

test('general settings exposes localized work process switch copy', () => {
  const settings = readFileSync('src/components/settings/GeneralSection.tsx', 'utf8');
  const en = readFileSync('src/i18n/en.ts', 'utf8');
  const zh = readFileSync('src/i18n/zh.ts', 'utf8');

  assert.match(settings, /settings\.workProcessBlocks/);
  assert.match(settings, /settings\.workProcessBlocksDesc/);
  assert.match(en, /'settings\.workProcessBlocks': 'Work process blocks'/);
  assert.match(zh, /'settings\.workProcessBlocks': '工作过程块'/);
});
