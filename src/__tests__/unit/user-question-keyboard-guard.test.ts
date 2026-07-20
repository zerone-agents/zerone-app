import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

test('guards AskUserQuestion submission from IME composition and Space activation', () => {
  const source = readFileSync('src/components/chat/UserQuestionPanel.tsx', 'utf8');

  assert.match(source, /e\.key !== 'Enter' \|\| e\.nativeEvent\.isComposing/);
  assert.match(source, /function preventSpaceSubmit\(event: KeyboardEvent<HTMLButtonElement>\)/);
  assert.match(source, /event\.key === ' ' \|\| event\.key === 'Spacebar'/);
  assert.match(source, /onKeyDown=\{preventSpaceSubmit\}/);
});
