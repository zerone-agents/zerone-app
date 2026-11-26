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

test('the installed Mermaid parser accepts common flowchart and sequence syntax', async () => {
  const { default: mermaid } = await import('mermaid');
  mermaid.initialize({ startOnLoad: false, securityLevel: 'strict' });
  const flowchart = await mermaid.parse('graph TD; A-->B');
  const sequence = await mermaid.parse('sequenceDiagram\n Alice->>Bob: Hi');
  assert.equal(flowchart && flowchart.diagramType, 'flowchart-v2');
  assert.equal(sequence && sequence.diagramType, 'sequence');
});
