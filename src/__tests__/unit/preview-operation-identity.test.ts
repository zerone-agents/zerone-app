import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createElement, useEffect } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { usePreviewOperationIdentity } from '../../hooks/usePreviewOperationIdentity';

test('every preview identity dimension invalidates an in-flight operation', async () => {
  const identities = [
    'file:A', 'file:B',
    'base:A', 'base:B',
    'mode:A', 'mode:B',
    'revision:A', 'revision:B',
    'session:A', 'session:B',
  ];
  for (let index = 0; index < identities.length; index += 2) {
    let capture!: () => () => boolean;
    let root!: ReactTestRenderer;
    function Harness({ identity }: { identity: string }) {
      const current = usePreviewOperationIdentity(identity);
      useEffect(() => { capture = current; });
      return null;
    }
    await act(async () => { root = create(createElement(Harness, { identity: identities[index] })); });
    const stale = capture();
    await act(async () => { root.update(createElement(Harness, { identity: identities[index + 1] })); });
    assert.equal(stale(), false, identities[index]);
    assert.equal(capture()(), true, identities[index + 1]);
    await act(async () => { root.unmount(); });
  }
});

test('a stale preview operation remains stale after navigating away and back', async () => {
  let capture!: () => () => boolean;
  let root!: ReactTestRenderer;
  function Harness({ identity }: { identity: string }) {
    const current = usePreviewOperationIdentity(identity);
    useEffect(() => { capture = current; });
    return null;
  }
  await act(async () => { root = create(createElement(Harness, { identity: 'A' })); });
  const first = capture();
  await act(async () => { root.update(createElement(Harness, { identity: 'B' })); });
  const second = capture();
  await act(async () => { root.update(createElement(Harness, { identity: 'A' })); });
  assert.equal(first(), false);
  assert.equal(second(), false);
  const current = capture();
  assert.equal(current(), true);
  await act(async () => { root.unmount(); });
  assert.equal(current(), false);
});
