import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

test('makes AskUserQuestion option text selectable without changing the button cursor', () => {
  const source = readFileSync('src/components/chat/UserQuestionPanel.tsx', 'utf8');

  assert.match(source, /<span className="flex flex-col select-text">/);
  assert.doesNotMatch(source, /cursor-text/);
});
