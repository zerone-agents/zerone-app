import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import { createElement } from 'react';
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer';
import { ChatErrorMessage } from '../../components/chat/ChatErrorMessage';
import { I18nContext } from '../../components/layout/I18nProvider';
import { translate, type Locale } from '../../i18n';
import { getStreamErrorContent } from '../../lib/stream-error-content';

const originalActEnvironment = Object.getOwnPropertyDescriptor(globalThis, 'IS_REACT_ACT_ENVIRONMENT');

beforeEach(() => {
  Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', { configurable: true, value: true });
});

afterEach(() => {
  if (originalActEnvironment) Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', originalActEnvironment);
  else Reflect.deleteProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT');
});

function localizedErrors(locale: Locale, ...contents: string[]) {
  return createElement(I18nContext.Provider, {
    value: { locale, setLocale: () => {}, t: (key, params) => translate(locale, key, params) },
  }, ...contents.map((content, index) => createElement(ChatErrorMessage, { key: index, content })));
}

function textContent(node: ReactTestInstance): string {
  return node.children.map(child => typeof child === 'string' ? child : textContent(child)).join('');
}

function alertText(root: ReactTestRenderer): string {
  return textContent(root.root.findByProps({ role: 'alert' }));
}

const persistenceDiagnostic = 'WriteNotAuthorizedError: fencing: lease expired or identity mismatch';
const persistencePayload = JSON.stringify({ category: 'persistence', rawMessage: persistenceDiagnostic });

for (const locale of ['zh', 'en'] as const) {
  test(`${locale} live and historical persistence errors have the same readable presentation`, async () => {
    const liveContent = getStreamErrorContent({
      error: persistencePayload,
      errorCode: 'chat.error.responseInterrupted',
      errorParams: null,
    });
    assert.ok(liveContent);
    let root!: ReactTestRenderer;
    await act(async () => { root = create(localizedErrors(locale, liveContent, persistencePayload)); });
    try {
      const alerts = root.root.findAllByProps({ role: 'alert' }).map(textContent);
      assert.equal(alerts.length, 2);
      assert.equal(alerts[0], alerts[1]);
      assert.match(alerts[0], locale === 'zh' ? /本次回复未能完整保存/ : /could not be fully saved/);
      assert.match(alerts[0], locale === 'zh' ? /原始错误/ : /Original error/);
      assert.ok(alerts[0].includes(persistenceDiagnostic));
      assert.doesNotMatch(alerts[0], /"category"|"rawMessage"|Provider Doctor|供应商诊断/);
    } finally {
      await act(async () => root.unmount());
    }
  });
}

test('an already visible error changes language without losing the original diagnostic', async () => {
  let root!: ReactTestRenderer;
  await act(async () => { root = create(localizedErrors('en', persistencePayload)); });
  try {
    assert.match(alertText(root), /could not be fully saved/);
    await act(async () => { root.update(localizedErrors('zh', persistencePayload)); });
    const updated = alertText(root);
    assert.match(updated, /本次回复未能完整保存/);
    assert.match(updated, /建议操作/);
    assert.ok(updated.includes(persistenceDiagnostic));
    assert.doesNotMatch(updated, /could not be fully saved|What to do/);
  } finally {
    await act(async () => root.unmount());
  }
});

test('truncation details remain visible until a later persistence error replaces them', async () => {
  const truncatedContent = getStreamErrorContent({
    error: JSON.stringify({ errorCode: 'chat.error.responseInterrupted', rawMessage: 'Connection reset during response' }),
    errorCode: 'chat.error.responseInterrupted',
    errorParams: null,
  });
  assert.ok(truncatedContent);
  let root!: ReactTestRenderer;
  await act(async () => { root = create(localizedErrors('zh', truncatedContent)); });
  try {
    assert.match(alertText(root), /回复在完成前已中断/);
    assert.match(alertText(root), /Connection reset during response/);

    const persistenceContent = getStreamErrorContent({
      error: persistencePayload,
      // Older snapshots can retain the previous error's code.
      errorCode: 'chat.error.responseInterrupted',
      errorParams: null,
    });
    assert.ok(persistenceContent);
    await act(async () => { root.update(localizedErrors('zh', persistenceContent)); });
    const updated = alertText(root);
    assert.match(updated, /本次回复未能完整保存/);
    assert.ok(updated.includes(persistenceDiagnostic));
    assert.doesNotMatch(updated, /回复在完成前已中断|Connection reset during response|"rawMessage"/);
    assert.equal(root.root.findAllByProps({ role: 'alert' }).length, 1);
  } finally {
    await act(async () => root.unmount());
  }
});

for (const locale of ['zh', 'en'] as const) {
  test(`${locale} code-only restart errors retain their distinct explanation`, async () => {
    const content = getStreamErrorContent({ error: null, errorCode: 'chat.error.streamInterrupted', errorParams: null });
    assert.ok(content);
    let root!: ReactTestRenderer;
    await act(async () => { root = create(localizedErrors(locale, content)); });
    try {
      const displayed = alertText(root);
      assert.match(displayed, locale === 'zh' ? /应用服务重启/ : /app service restarted/);
      assert.match(displayed, locale === 'zh' ? /未保存的内容无法恢复/ : /unsaved content could not be recovered/);
      assert.doesNotMatch(displayed, /"errorCode"|chat\.error\.streamInterrupted/);
    } finally {
      await act(async () => root.unmount());
    }
  });
}

test('legacy plaintext remains unchanged in both live and historical alerts', async () => {
  const original = 'Socket disconnected\nRequest ID: network-42';
  const liveContent = getStreamErrorContent({ error: original, errorCode: null, errorParams: null });
  assert.ok(liveContent);
  let root!: ReactTestRenderer;
  await act(async () => { root = create(localizedErrors('zh', liveContent, original)); });
  try {
    assert.deepEqual(root.root.findAllByProps({ role: 'alert' }).map(textContent), [original, original]);
  } finally {
    await act(async () => root.unmount());
  }
});
