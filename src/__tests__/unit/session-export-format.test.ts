import assert from 'node:assert/strict';
import test from 'node:test';
import { buildSessionExportDocument, formatSessionExport, sessionExportFilename } from '../../lib/session-export';
import type { SessionExportSnapshot } from '../../lib/session-store/export';

function snapshot(messages: SessionExportSnapshot['messages']): SessionExportSnapshot {
  return {
    exportedAt: '2026-12-09T00:00:00.000Z',
    session: { id: 'app', title: '中文 Conversation', createdAt: '2026-12-08', updatedAt: '2026-12-09', sdkSessionId: 'sdk', branchId: 'main', revision: 5 },
    messages,
  };
}

test('JSON export preserves literal JSON-looking user text, whitespace and versioned metadata', () => {
  const text = '  [{"type":"text","text":"user-authored JSON"}]\n';
  const source = snapshot([{ id: 'm', session_id: 'app', role: 'user', content: text, created_at: '2026-12-09' }]);
  const before = structuredClone(source);
  const result = formatSessionExport(source, 'json', 'en');
  const document = JSON.parse(result.body);
  assert.equal(document.schemaVersion, 1);
  assert.equal(document.scope, 'current_branch');
  assert.equal(document.persistedOnly, true);
  assert.equal(document.hiddenMessagesIncluded, false);
  assert.equal(document.legacyArchiveIncluded, false);
  assert.equal(document.attachmentMode, 'references_only');
  assert.deepEqual(document.messages[0].content, [{ type: 'text', text }]);
  assert.deepEqual(source, before);
  assert.match(result.contentType, /application\/json/);
  assert.equal(result.filename, 'conversation-中文 Conversation.json');
});

test('attachment metadata exports references only and leaves uncorroborated user text intact', () => {
  const files = [{ id: 'f', name: 'note.txt', type: 'text/plain', size: 8, filePath: '/missing/note.txt', sourcePath: '/original/note.txt', data: 'SECRET-ATTACHMENT-PAYLOAD' }];
  const text = `User explanation\n<!--files:${JSON.stringify(files)}-->  Exact question\n`;
  const source = snapshot([{ id: 'u', session_id: 'app', role: 'user', content: text, created_at: '2026-12-09' }]);
  const before = structuredClone(source);
  const result = buildSessionExportDocument(source);
  assert.deepEqual(result.messages[0].content, [{ type: 'text', text: 'User explanation\n  Exact question\n' }]);
  assert.deepEqual(result.messages[0].attachments, [{ id: 'f', name: 'note.txt', mediaType: 'text/plain', size: 8, path: '/missing/note.txt', sourcePath: '/original/note.txt', embeddedOmitted: true }]);
  assert.doesNotMatch(JSON.stringify(result), /SECRET-ATTACHMENT-PAYLOAD/);
  const markdown = formatSessionExport(source, 'markdown', 'zh').body;
  assert.match(markdown, /附件/);
  assert.match(markdown, /本地路径: \/missing\/note.txt/);
  assert.match(markdown, /原始路径: \/original\/note.txt/);
  assert.deepEqual(source, before);
});

test('unrecognized file markers are preserved, not silently discarded', () => {
  for (const content of ['<!--files:[]-->question', '<!--files:[null]-->question', '<!--files:invalid-->question']) {
    const document = buildSessionExportDocument(snapshot([{ id: 'u', session_id: 'app', role: 'user', content, created_at: 'now' }]));
    assert.deepEqual(document.messages[0].content, [{ type: 'text', text: content }]);
  }
});

test('JSON and Markdown retain ordered tools, errors, reasoning, compact summaries and unknown blocks', () => {
  const blocks = [
    { type: 'reasoning', reasoning: 'thinking ``` internally' },
    { type: 'tool_use', id: 't', name: 'Bash', input: { command: 'printf hello', data: 'keep tool input' } },
    { type: 'tool_result', tool_use_id: 't', content: 'literal\n```\n### not a new export heading', is_error: true },
    { type: 'compact', summary: 'summary of the original' },
    { type: 'vendor_block', value: 'unknown blocks survive' },
    { type: 'text', text: 'final answer\n' },
  ];
  const source = snapshot([{ id: 'a', session_id: 'app', role: 'assistant', content: JSON.stringify(blocks), blocks, created_at: '2026-12-09' }]);
  const document = JSON.parse(formatSessionExport(source, 'json', 'en').body);
  assert.deepEqual(document.messages[0].content, blocks);
  const markdown = formatSessionExport(source, 'markdown', 'en').body;
  assert.match(markdown, /Tool call: Bash/);
  assert.match(markdown, /Tool result \(Error\)/);
  assert.match(markdown, /````\nliteral\n```\n### not a new export heading\n````/);
  assert.match(markdown, /unknown blocks survive/);
  const positions = ['thinking', 'Tool call', 'Tool result', 'summary of the original', 'unknown blocks survive', 'final answer'].map(text => markdown.indexOf(text));
  assert.ok(positions.every((pos, i) => pos >= 0 && (i === 0 || pos > positions[i - 1])));
  const translated = formatSessionExport(source, 'markdown', 'zh').body;
  assert.notEqual(translated, markdown);
  assert.doesNotMatch(translated, /sessionExport\./);
});

test('embedded media payloads are omitted, including media nested in tool results', () => {
  const blocks = [
    { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'SECRET-IMAGE' } },
    { type: 'image_url', image_url: { url: 'data:image/png;base64,SECRET-URL-IMAGE' } },
    { type: 'tool_result', tool_use_id: 't', content: [
      { type: 'text', text: 'Tool text remains' },
      { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'SECRET-TOOL-IMAGE' } },
      { type: 'image', source: { type: 'url', url: 'https://example.invalid/image.png' } },
    ] },
  ];
  const source = snapshot([{ id: 'a', session_id: 'app', role: 'assistant', content: JSON.stringify(blocks), blocks, created_at: 'now' }]);
  const before = structuredClone(source);
  for (const format of ['json', 'markdown'] as const) {
    const result = formatSessionExport(source, format, 'en').body;
    assert.doesNotMatch(result, /SECRET-|data:image/);
    assert.match(result, /Tool text remains/);
    assert.match(result, /https:\/\/example.invalid\/image.png/);
    assert.match(result, /image\/png/);
    assert.match(result, /embeddedOmitted/);
  }
  assert.deepEqual(source, before);
});

test('filenames cannot inject response headers or filesystem paths', () => {
  const filename = sessionExportFilename('CON/../../报告\r\nInjected: yes', 'markdown');
  assert.ok(filename.startsWith('conversation-'));
  assert.ok(filename.endsWith('.md'));
  assert.doesNotMatch(filename, /[\r\n/:\\]/);
  assert.doesNotThrow(() => encodeURIComponent(sessionExportFilename('\ud800', 'json')));
  assert.ok(sessionExportFilename('a'.repeat(200), 'json').length < 150);
  assert.ok(Buffer.byteLength(sessionExportFilename('🦄'.repeat(100), 'json')) < 255);
  assert.equal(sessionExportFilename('', 'json'), 'conversation-conversation.json');
});

test('SDK MCP concatenated media strings omit binary data without rewriting ordinary tool text', () => {
  const image = { type: 'image', data: 'SECRET-MCP-IMAGE', mimeType: 'image/png' };
  const resource = { type: 'resource', resource: { uri: 'file:///report.pdf', mimeType: 'application/pdf', blob: 'SECRET-MCP-BLOB' } };
  const ordinary = 'Raw text {not json} ' + JSON.stringify({ data: 'ordinary data stays', example: '{"type":"image"}' })
    + JSON.stringify({ type: 'image', url: '/diagram.png', note: 'ordinary image metadata stays' });
  const content = ordinary + JSON.stringify(image) + 'between media' + JSON.stringify(resource) + 'trailing text';
  const blocks = [
    { type: 'tool_use', id: 'mcp', name: 'mcp__fixture__media', input: {} },
    { type: 'tool_result', tool_use_id: 'mcp', content },
  ];
  const source = snapshot([{ id: 'mcp', session_id: 'app', role: 'assistant', content: JSON.stringify(blocks), blocks, created_at: 'now' }]);
  for (const format of ['json', 'markdown'] as const) {
    const body = formatSessionExport(source, format, 'en').body;
    assert.doesNotMatch(body, /SECRET-MCP/);
    assert.match(body, /ordinary data stays/);
    assert.match(body, /between media/);
    assert.match(body, /trailing text/);
    assert.match(body, /file:\/\/\/report.pdf/);
    assert.match(body, /image\/png/);
    assert.match(body, /application\/pdf/);
  }
  assert.ok(String(buildSessionExportDocument(source).messages[0].content[1].content).startsWith(ordinary));
  assert.equal(source.messages[0].blocks?.[0], blocks[0]);
});

test('ordinary Bash and Read JSON output is preserved even when it resembles a media schema', () => {
  const outputs = [JSON.stringify({ type: 'file', data: 'approved', name: 'report' }),
    JSON.stringify({ type: 'image', data: 'user-chosen-label', mimeType: 'image/png' })];
  const blocks = ['Bash', 'Read'].flatMap((name, index) => [
    { type: 'tool_use', id: name, name, input: {} },
    { type: 'tool_result', tool_use_id: name, content: outputs[index] },
  ]);
  const source = snapshot([{ id: 'a', session_id: 'app', role: 'assistant', content: JSON.stringify(blocks), blocks, created_at: 'now' }]);
  const content = buildSessionExportDocument(source).messages[0].content;
  assert.deepEqual(content, blocks);
  const markdown = formatSessionExport(source, 'markdown', 'en').body;
  for (const text of outputs) assert.ok(markdown.includes(text));
});

test('large tool output with many code markers exports without an argument-count overflow', () => {
  const content = '` '.repeat(150_000);
  const blocks = [{ type: 'tool_result', tool_use_id: 'large', content }];
  const source = snapshot([{ id: 'large', session_id: 'app', role: 'assistant', content: JSON.stringify(blocks), blocks, created_at: 'now' }]);
  assert.ok(formatSessionExport(source, 'markdown', 'en').body.includes(content));
});
