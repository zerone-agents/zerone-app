import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolveRelativeImagePaths } from '../../lib/markdown-helpers';

test('uses a block container only for preview paragraphs containing Lobe images', () => {
  const source = readFileSync('src/components/layout/panels/PreviewViews.tsx', 'utf8');

  assert.match(source, /function containsImage/);
  assert.match(source, /typeof child\.props\.src === 'string'/);
  assert.match(source, /containsImage\(child\.props\.children\)/);
  assert.match(source, /if \(containsImage\(children\)\) return <div/);
  assert.match(source, /p:\s*MarkdownPreviewParagraph/);
});

test('resolves relative images written as HTML', () => {
  const markdown = '<img alt="AgentUse Skills" src="resources/agent-use.jpg"/>';
  const resolved = resolveRelativeImagePaths(markdown, '/workspace/skill');

  assert.match(resolved, /src="\/api\/files\/raw\?path=%2Fworkspace%2Fskill%2Fresources%2Fagent-use\.jpg/);
});
