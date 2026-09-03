import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

test('concrete work blocks use the chat-region detail view while work overviews expand inline', () => {
  const detail = readFileSync('src/components/chat/WorkDetailView.tsx', 'utf8');
  const reasoning = readFileSync('src/components/ai-elements/reasoning.tsx', 'utf8');
  const compact = readFileSync('src/components/chat/CompactBlock.tsx', 'utf8');
  const toolCall = readFileSync('src/components/chat/ToolCallBlock.tsx', 'utf8');
  const multiTask = readFileSync('src/components/chat/MultiTaskChildrenView.tsx', 'utf8');
  const workProcess = readFileSync('src/components/chat/WorkProcessBlock.tsx', 'utf8');

  assert.match(detail, /absolute inset-0 z-20 min-h-0 bg-background/);
  assert.match(detail, /min-h-0 flex-1 overflow-y-auto overscroll-contain/);
  assert.match(detail, /overflow-y-auto overscroll-contain pb-3/);
  assert.doesNotMatch(detail, /overflow-y-auto overscroll-contain py-3/);
  assert.match(detail, /mx-auto w-full max-w-\[840px\] px-8/);
  assert.match(detail, /w-full max-w-\[95%\]/);
  assert.match(detail, /flex h-9 w-full max-w-\[95%\] items-center/);
  assert.match(detail, /flex-1 truncate px-2 font-sans text-sm/);
  assert.doesNotMatch(toolCall, /title=\{\([\s\S]*?font-mono[\s\S]*?\)\}/);
  assert.doesNotMatch(multiTask, /title=\{\([\s\S]*?font-mono[\s\S]*?\)\}/);
  assert.doesNotMatch(compact, /title=\{\([\s\S]*?font-mono[\s\S]*?\)\}/);
  assert.match(detail, /props\.showContentGuide !== false && 'ml-3 border-l-2 border-border\/50 py-1 pl-3'/);
  assert.match(workProcess, /<AnimatePresence initial=\{false\}>/);
  assert.match(workProcess, /<CollapseFooter onCollapse=\{\(\) => setExpanded\(false\)\} \/>/);
  assert.doesNotMatch(workProcess, /<ControlledWorkDetailView/);
  assert.doesNotMatch(toolCall, /"border-l-2 pl-3 py-1"/);
  assert.doesNotMatch(compact, /border-l-2 border-primary\/30/);
  assert.doesNotMatch(detail, /max-w-\[840px\][^"']*items-center/);
  assert.match(detail, /<header[\s\S]*<footer/);
  assert.match(detail, /<header className="mt-2 shrink-0 bg-background\/95 backdrop-blur-sm">/);
  assert.match(detail, /<footer className="mb-1 shrink-0 bg-background\/95 backdrop-blur-sm">/);
  assert.match(detail, /onClick=\{depth > 0 \? context\.back : context\.closeAll\}/);
  assert.doesNotMatch(detail, /CaretUp|onClick=\{context\.closeAll\}>[\s\S]*props\.title/);
  assert.match(detail, /host\?\.closest<HTMLElement>\('\[role="log"\]'\)/);
  assert.doesNotMatch(detail, /parentElement\?\.querySelector/);
  assert.doesNotMatch(detail, /\bfixed\b|\bsticky\b/);

  assert.match(reasoning, /<ControlledWorkDetailView/);
  assert.match(reasoning, /title=\{<span className="flex items-center gap-2 text-muted-foreground">/);
  assert.match(reasoning, /contentClassName=\{cn\("text-sm text-foreground outline-none", className\)\}/);
  assert.match(compact, /<ControlledWorkDetailView/);
  assert.match(toolCall, /<ControlledWorkDetailView/);
  assert.match(toolCall, /rowForeground \? 'text-foreground' : 'text-muted-foreground'/);
  assert.match(toolCall, /const isEdit = toolName\.toLowerCase\(\) === 'edit'/);
  assert.match(toolCall, /\{isEdit && \([\s\S]*<EditDiffViewer metadata=\{metadata\} \/>/);
  assert.doesNotMatch(toolCall, /<\/ControlledWorkDetailView>\s*\{category === 'write' &&/);
  assert.match(workProcess, /<PendingToolIndicator[^>]*rowTone="foreground"/);
  assert.match(workProcess, /<ToolCallBlock[\s\S]*rowTone="foreground"/);
  assert.match(multiTask, /<ControlledWorkDetailView/);

  assert.match(reasoning, /<MarkdownContent variant="full" animated=\{false\}>/);
  assert.doesNotMatch(compact, /<MessageResponse[\s\S]*animated=\{isStreaming\}/);
  assert.doesNotMatch(toolCall, /<MessageResponse animated=\{block\.isStreaming\}>/);
  assert.doesNotMatch(multiTask, /<MessageResponse animated=\{block\.isStreaming\}>/);
  assert.doesNotMatch(multiTask, /h-\[min\(60vh,36rem\)\]/);
});
