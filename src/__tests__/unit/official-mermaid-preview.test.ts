import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

test('full markdown delegates Mermaid bodies to the official renderer', () => {
  const markdownSource = readFileSync('src/components/ui/markdown-content.tsx', 'utf8');
  const rendererSource = readFileSync('src/components/ui/official-mermaid.tsx', 'utf8');

  assert.match(markdownSource, /import \{ OfficialMermaid \}/);
  assert.match(markdownSource, /bodyRender:\s*\(\{ content, originalNode \}\)/);
  assert.match(markdownSource, /<OfficialMermaid fallback=\{originalNode\} source=\{content\}/);

  assert.match(rendererSource, /import\('mermaid'\)/);
  assert.match(rendererSource, /securityLevel:\s*'strict'/);
  assert.match(rendererSource, /URL\.createObjectURL/);
});
