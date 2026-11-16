import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createElement, useEffect } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { usePreviewSourceState } from '../../hooks/usePreviewSourceState';

describe('preview source metadata', () => {
  it('does not reuse text or editability after switching away and back', async () => {
    let state!: ReturnType<typeof usePreviewSourceState>;
    let root!: ReactTestRenderer;
    function Harness({ file }: { file: string }) {
      const current = usePreviewSourceState('session', file, 0);
      useEffect(() => { state = current; });
      return null;
    }
    (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    await act(async () => { root = create(createElement(Harness, { file: '/a.ts' })); });
    await act(async () => { state.onEditableChange(true); state.onTextChange('old'); state.onLanguageChange('typescript'); });
    const stale = state;
    assert.equal(state.editable, true);
    assert.equal(state.text, 'old');
    assert.equal(state.language, 'typescript');
    await act(async () => { root.update(createElement(Harness, { file: '/b.ts' })); });
    assert.equal(state.text, undefined);
    await act(async () => { root.update(createElement(Harness, { file: '/a.ts' })); });
    assert.equal(state.editable, false);
    assert.equal(state.text, undefined);
    assert.equal(state.language, undefined);
    await act(async () => { state.onEditableChange(true); state.onTextChange('new'); state.onLanguageChange('markdown'); });
    await act(async () => { stale.onEditableChange(false); stale.onTextChange(undefined); stale.onLanguageChange(undefined); });
    assert.equal(state.editable, true);
    assert.equal(state.text, 'new');
    assert.equal(state.language, 'markdown');
    await act(async () => { stale.onEditableChange(true); stale.onTextChange('late'); stale.onLanguageChange('typescript'); });
    assert.equal(state.editable, true);
    assert.equal(state.text, 'new');
    assert.equal(state.language, 'markdown');
    await act(async () => { root.unmount(); });
  });
});
