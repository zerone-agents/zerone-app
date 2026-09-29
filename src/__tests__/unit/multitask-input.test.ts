import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';
import * as React from 'react';
import * as formatters from '../../lib/tool-input-format';

// Exercise the component without loading the unrelated browser-only UI bundle.
const compiled = ts.transpileModule(readFileSync('src/components/chat/PermissionSubComponents.tsx', 'utf8'), {
  compilerOptions: { jsx: ts.JsxEmit.React, module: ts.ModuleKind.CommonJS },
}).outputText;
const exports: Record<string, React.ComponentType<{ input: Record<string, unknown> }>> = {};
runInNewContext(compiled, {
  exports, React,
  require: (name: string) => {
    if (name === 'react') return React;
    if (name.includes('tool-input-format')) return formatters;
    if (name.includes('useTranslation')) return { useTranslation: () => ({ t: () => 'Input' }) };
    if (name.includes('markdown-content')) return { MarkdownContent: ({ children }: { children: string }) => createElement('pre', null, children) };
    return {};
  },
});

test('MultiTask preserves task prompts, aggregate and unrecognized metadata', () => {
  const html = renderToStaticMarkup(createElement(MultiTaskInputDisplay, { input: {
    tasks: [{ prompt: 'Review the code', description: 'Audit' }, { prompt: { malformed: 'keep-this' } }],
    aggregate: false, extra: 'keep-extra',
  } }));
  for (const value of ['Review the code', 'Audit', 'aggregate', 'false', 'keep-extra', 'keep-this']) {
    assert.ok(html.includes(value), value);
  }
});
const MultiTaskInputDisplay = exports.MultiTaskInputDisplay;

test('MultiTask displays empty and malformed inputs without a special Input heading', () => {
  for (const input of [{}, { tasks: 'invalid', extra: 'preserve-me' }]) {
    const html = renderToStaticMarkup(createElement(MultiTaskInputDisplay, { input }));
    assert.doesNotMatch(html, />Input</);
    assert.match(html, input.tasks ? /preserve-me/ : /\{\}/);
  }
});
