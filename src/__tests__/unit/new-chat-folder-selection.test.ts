import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const source = readFileSync(new URL('../../app/chat/page.tsx', import.meta.url), 'utf8');

test('New Chat synchronizes every selected folder with the workspace panel', () => {
  assert.match(source, /const\s*\{[\s\S]*setWorkingDirectory[\s\S]*\}\s*=\s*usePanel\(\)/);

  for (const handler of ['handleSelectFolder', 'handleFolderPickerSelect', 'handleSelectProject']) {
    const handlerStart = source.indexOf(`const ${handler}`);
    assert.notEqual(handlerStart, -1, `${handler} should exist`);
    const handlerSource = source.slice(handlerStart, handlerStart + 900);
    assert.match(handlerSource, /setWorkingDirectory\(/, `${handler} should update the workspace panel`);
  }
});

test('Message input visibly shows the selected folder before the first message', () => {
  const messageInput = readFileSync(new URL('../../components/chat/MessageInput.tsx', import.meta.url), 'utf8');
  const messageInputParts = readFileSync(new URL('../../components/chat/MessageInputParts.tsx', import.meta.url), 'utf8');

  assert.match(messageInput, /<DirectoryCapsule workingDirectory=\{props\.workingDirectory \|\| ''\}/);
  assert.match(messageInputParts, /export function DirectoryCapsule/);
  assert.match(messageInputParts, /<Lock size=\{10\}/);
});

test('New Chat keeps the folder action without its stale add-folder tooltip after selection', () => {
  const messageInput = readFileSync(new URL('../../components/chat/MessageInput.tsx', import.meta.url), 'utf8');

  assert.match(messageInput, /\{onOpenFolder &&/);
  assert.match(messageInput, /showTooltip=\{!props\.workingDirectory\}/);
});
