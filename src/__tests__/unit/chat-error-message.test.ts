import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import { createElement } from 'react';
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer';
import { ChatErrorMessage } from '../../components/chat/ChatErrorMessage';
import { AppRouterProvider } from '../../hooks/useAppRouter';
import type { AppRouter } from '../../lib/workspace-navigation/router-facade';
import { I18nContext } from '../../components/layout/I18nProvider';
import { translate, type Locale } from '../../i18n';
import { getStreamErrorContent } from '../../lib/stream-error-content';
import { formatChatError } from '../../lib/chat-error-display';
import { classifyError, serializeClassifiedError } from '../../lib/error-classifier';

const originalActEnvironment = Object.getOwnPropertyDescriptor(globalThis, 'IS_REACT_ACT_ENVIRONMENT');
const originalSelf = Object.getOwnPropertyDescriptor(globalThis, 'self');
const noop = () => {};
const router: AppRouter = {
  back: noop,
  forward: noop,
  refresh: noop,
  push: () => true,
  replace: () => true,
  prefetch: noop,
  confirm: () => null,
};

beforeEach(() => {
  Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', { configurable: true, value: true });
  // Next Link's idle scheduling uses the browser's self reference.
  Object.defineProperty(globalThis, 'self', { configurable: true, value: globalThis });
});

afterEach(() => {
  if (originalActEnvironment) Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', originalActEnvironment);
  else Reflect.deleteProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT');
  if (originalSelf) Object.defineProperty(globalThis, 'self', originalSelf);
  else Reflect.deleteProperty(globalThis, 'self');
});

function localizedErrors(locale: Locale, ...contents: string[]) {
  return createElement(AppRouterProvider, { router }, createElement(I18nContext.Provider, {
    value: { locale, setLocale: () => {}, t: (key, params) => translate(locale, key, params) },
  }, ...contents.map((content, index) => createElement(ChatErrorMessage, { key: index, content }))));
}

function textContent(node: ReactTestInstance): string {
  return node.children.map(child => typeof child === 'string' ? child : textContent(child)).join('');
}

function alertText(root: ReactTestRenderer): string {
  return textContent(root.root.findByProps({ role: 'alert' }));
}

const persistenceDiagnostic = 'WriteNotAuthorizedError: fencing: lease expired or identity mismatch';
const persistencePayload = JSON.stringify({ category: 'persistence', rawMessage: persistenceDiagnostic });

for (const [status, code, reason, zhReason] of [
  ['401 Unauthorized', 'invalid_api_key', 'Authentication failed. Check your API key.', '认证失败，请检查 API 密钥'],
  ['429 Too Many Requests', 'rate_limit_exceeded', 'Rate limit exceeded. Try again later.', '请求过于频繁，请稍后重试'],
] as const) {
  test(`localized ${status} uses the classified category when error.code is absent`, async () => {
    const raw = `OpenAI API error: ${status}: ${JSON.stringify({ error: { type: 'api_error', message: 'Request rejected' } })}`;
    const content = serializeClassifiedError(classifyError({ error: new Error(raw) }));
    let root!: ReactTestRenderer;
    await act(async () => { root = create(localizedErrors('zh', content)); });
    try {
      const details = root.root.findByType('details');
      assert.equal(textContent(details.findByType('summary')), `${zhReason} (${status.slice(0, 3)}) 详细信息`);
      assert.ok(textContent(details.findByType('pre')).includes(raw));
      if (status.startsWith('401')) assert.equal(root.root.findByType('a').props.href, '/settings#providers');
      await act(async () => { root.update(localizedErrors('en', content)); });
      assert.equal(textContent(details.findByType('summary')), `${reason} (${status.slice(0, 3)}) Details`);
    } finally { await act(async () => root.unmount()); }
  });

  test(`collapsed ${status} retains the classified reason and full diagnostic`, async () => {
    const raw = `OpenAI API error: ${status}: ${JSON.stringify({ error: { code } })}`;
    const content = serializeClassifiedError(classifyError({ error: new Error(raw) }));
    let root!: ReactTestRenderer;
    await act(async () => { root = create(localizedErrors('zh', content)); });
    try {
      const details = root.root.findByType('details');
      assert.ok(!details.props.open);
      assert.equal(textContent(details.findByType('summary')), `${zhReason} (${status.slice(0, 3)}) 详细信息`);
      assert.ok(textContent(details.findByType('pre')).includes(raw));
      await act(async () => { root.update(localizedErrors('en', content)); });
      assert.equal(textContent(details.findByType('summary')), `${reason} (${status.slice(0, 3)}) Details`);
      assert.ok(textContent(details.findByType('pre')).includes(raw));
    } finally { await act(async () => root.unmount()); }
  });
}

for (const [locale, status, code, reason] of [
  ['zh', 401, 'invalid_api_key', '认证失败'],
  ['en', 429, 'rate_limit_exceeded', 'Rate limit exceeded'],
  ['zh', 422, 'no_candidates', '没有可用模型能处理此请求'],
  ['en', 400, 'unsupported_request', 'Unsupported request'],
] as const) {
  test(`${locale} provider HTTP errors show a concise summary and collapsed plaintext details`, async () => {
    const raw = `OpenAI API error: ${status} Bad Request: ${JSON.stringify({ error: { code, diagnostic: { attempts: [1] } } })}`;
    let root!: ReactTestRenderer;
    await act(async () => { root = create(localizedErrors(locale, raw)); });
    try {
      const details = root.root.findByType('details');
      assert.ok(!details.props.open);
      const summary = textContent(details.findByType('summary'));
      assert.ok(summary.includes(reason));
      assert.ok(summary.includes(String(status)));
      assert.doesNotMatch(summary, /diagnostic|attempts/);
      assert.equal(textContent(details.findByType('pre')), raw);
    } finally { await act(async () => root.unmount()); }
  });
}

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

for (const locale of ['zh', 'en'] as const) {
  test(`${locale} provider errors offer a clickable diagnostic action without interpreting error content as Markdown`, async () => {
    const details = '<script>untrusted()</script> [external link](https://example.invalid)';
    const rawMessage = '<img src=x onerror=untrusted()> **provider failure**';
    const content = JSON.stringify({ category: 'AUTH_REJECTED', userMessage: 'Authentication failed.', details, rawMessage });
    let root!: ReactTestRenderer;
    await act(async () => { root = create(localizedErrors(locale, content)); });
    try {
      const links = root.root.findAllByType('a');
      assert.equal(links.length, 1, 'only the trusted provider diagnostic action should be a link');
      assert.equal(links[0].props.href, '/settings#providers');
      const disclosure = root.root.findByType('details');
      assert.ok(!disclosure.props.open);
      assert.equal(disclosure.findAllByType('a').length, 0);
      assert.match(textContent(disclosure.findByType('summary')), /Authentication failed/);
      assert.doesNotMatch(textContent(disclosure.findByType('summary')), /untrusted/);
      assert.equal(textContent(links[0]), locale === 'zh' ? '运行供应商诊断' : 'Run Provider Diagnostics');
      const displayed = alertText(root);
      assert.ok(displayed.includes(details));
      assert.ok(displayed.includes(rawMessage));
      assert.doesNotMatch(displayed, /\[(?:运行供应商诊断|Run Provider Diagnostics)\]\(\/settings#providers\)/);
      for (const tag of ['script', 'img', 'strong'] as const) assert.equal(root.root.findAllByType(tag).length, 0);
      // Non-React consumers retain the existing text contract.
      assert.ok(formatChatError(content, (key, params) => translate(locale, key, params)).endsWith(
        locale === 'zh'
          ? '💡 [运行供应商诊断](/settings#providers)以排查问题。'
          : '💡 [Run Provider Diagnostics](/settings#providers) to troubleshoot.',
      ));
    } finally {
      await act(async () => root.unmount());
    }
  });
}

test('an already visible provider diagnostic link follows the current language', async () => {
  const content = JSON.stringify({ category: 'NETWORK_UNREACHABLE', userMessage: 'Network unavailable.' });
  let root!: ReactTestRenderer;
  await act(async () => { root = create(localizedErrors('en', content)); });
  try {
    assert.equal(textContent(root.root.findByType('a')), 'Run Provider Diagnostics');
    await act(async () => { root.update(localizedErrors('zh', content)); });
    const link = root.root.findByType('a');
    assert.equal(textContent(link), '运行供应商诊断');
    assert.equal(link.props.href, '/settings#providers');
    assert.match(alertText(root), /Network unavailable\./);
    assert.doesNotMatch(alertText(root), /Run Provider Diagnostics/);
  } finally {
    await act(async () => root.unmount());
  }
});

test('other diagnosable provider failures retain the fixed diagnostic action', async () => {
  const contents = ['NO_CREDENTIALS', 'MODEL_NOT_AVAILABLE', 'CLI_NOT_FOUND'].map(category => JSON.stringify({
    category,
    userMessage: 'Provider could not be used.',
  }));
  let root!: ReactTestRenderer;
  await act(async () => { root = create(localizedErrors('en', ...contents)); });
  try {
    const alerts = root.root.findAllByProps({ role: 'alert' });
    assert.equal(alerts.length, 3);
    for (const alert of alerts) assert.equal(alert.findByType('a').props.href, '/settings#providers');
  } finally {
    await act(async () => root.unmount());
  }
});

test('local runtime and persistence failures never inherit provider diagnostic actions', async () => {
  const contents = [persistenceDiagnostic, 'session runtime already registered'].map(rawMessage => JSON.stringify({
    category: 'AUTH_REJECTED',
    userMessage: 'Authentication failed.',
    rawMessage,
  }));
  let root!: ReactTestRenderer;
  await act(async () => { root = create(localizedErrors('en', persistencePayload, ...contents)); });
  try {
    assert.equal(root.root.findAllByType('a').length, 0);
    const alerts = root.root.findAllByProps({ role: 'alert' }).map(textContent);
    assert.match(alerts[0], /could not be fully saved/);
    assert.match(alerts[1], /could not be fully saved/);
    assert.ok(alerts[1].includes(persistenceDiagnostic));
    assert.match(alerts[2], /previous conversation run/);
    assert.match(alerts[2], /session runtime already registered/);
    for (const displayed of alerts) assert.doesNotMatch(displayed, /Authentication failed|Provider Diagnostics/);
  } finally {
    await act(async () => root.unmount());
  }
});
