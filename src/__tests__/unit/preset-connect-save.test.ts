import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';
import * as React from 'react';

test('clearing custom models submits an empty list and removes stale role metadata', async () => {
  const compiled = ts.transpileModule(readFileSync('src/components/settings/PresetConnectDialog.tsx', 'utf8'), {
    compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS },
  }).outputText;
  const exports: Record<string, (props: Record<string, unknown>) => React.ReactElement> = {};
  runInNewContext(compiled, {
    exports,
    require: (name: string) => {
      if (name === 'react') return { useState: (value: unknown) => [value, () => {}], useEffect: () => {} };
      if (name === 'react/jsx-runtime') return { jsx: React.createElement, jsxs: React.createElement };
      if (name.includes('useTranslation')) return { useTranslation: () => ({ t: (key: string) => key }) };
      return new Proxy({}, { get: () => 'div' });
    },
  });
  let saved: Record<string, unknown> | undefined;
  const tree = exports.PresetConnectDialog({
    open: true,
    preset: { key: 'glm-cn', name: 'GLM', protocol: 'anthropic', defaultModels: [{ modelId: 'preset' }], fields: [] },
    editProvider: { role_models_json: JSON.stringify({ default: 'preset', _custom_models: ['deleted-model'] }) },
    onOpenChange: () => {},
    onSave: async (data: Record<string, unknown>) => { saved = data; },
  });
  function findForm(value: unknown): React.ReactElement<{ onSubmit: (event: { preventDefault: () => void }) => Promise<void> }> | undefined {
    if (!React.isValidElement<{ children?: React.ReactNode }>(value)) return;
    if (value.type === 'form') return value as ReturnType<typeof findForm>;
    for (const child of React.Children.toArray(value.props.children)) {
      const result = findForm(child);
      if (result) return result;
    }
  }
  const form = findForm(tree);
  assert.ok(form);
  await form.props.onSubmit({ preventDefault() {} });
  assert.ok(saved);
  assert.equal(JSON.stringify(saved.custom_models), '[]');
  assert.deepEqual(JSON.parse(saved.role_models_json as string), { default: 'preset' });
});
