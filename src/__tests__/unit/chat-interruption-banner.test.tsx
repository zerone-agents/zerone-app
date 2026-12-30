import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import { createElement } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { ChatInterruptionBanner } from '../../components/chat/ChatInterruptionBanner';
import { I18nContext } from '../../components/layout/I18nProvider';
import { translate, type Locale, type TranslationKey } from '../../i18n';
import type { ChatInterruptionState } from '../../lib/chat-interruption';

const originalActEnvironment = Object.getOwnPropertyDescriptor(globalThis, 'IS_REACT_ACT_ENVIRONMENT');
const originalFetch = globalThis.fetch;
const roots: ReactTestRenderer[] = [];

const clean: ChatInterruptionState = {
  generationId: 'g-parent',
  interruptedAt: 1,
  hasPartialOutput: false,
  manualVerificationRequired: false,
  autoResumeStatus: 'skipped_vetoed',
  claimNeedsManualVerification: false,
};
const partial: ChatInterruptionState = {
  ...clean,
  hasPartialOutput: true,
  manualVerificationRequired: true,
  autoResumeStatus: 'skipped_ineligible',
  claimNeedsManualVerification: false,
};

beforeEach(() => {
  Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', { configurable: true, value: true });
});

afterEach(async () => {
  for (const root of roots.splice(0)) await act(async () => { root.unmount(); });
  globalThis.fetch = originalFetch;
  if (originalActEnvironment) Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', originalActEnvironment);
  else Reflect.deleteProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT');
});

function renderBanner(
  interruption: ChatInterruptionState,
  locale: Locale = 'zh',
  handlers: { onContinued?: () => void; onRefresh?: () => void } = {},
): ReactTestRenderer {
  let root!: ReactTestRenderer;
  act(() => {
    root = create(createElement(I18nContext.Provider, {
      value: { locale, setLocale: () => {}, t: (key: TranslationKey) => translate(locale, key) },
    }, createElement(ChatInterruptionBanner, {
      sessionId: 's-1',
      interruption,
      onContinued: handlers.onContinued ?? (() => {}),
      onRefresh: handlers.onRefresh ?? (() => {}),
    })));
  });
  roots.push(root);
  return root;
}

function continueButton(root: ReactTestRenderer) {
  return root.root.findByProps({ 'data-testid': 'chat-interruption-continue' });
}

function text(root: ReactTestRenderer): string {
  return JSON.stringify(root.toJSON());
}

test('zh: clean interruption shows notice, reason and one-click continue', () => {
  const root = renderBanner(clean);
  assert.ok(text(root).includes('回复已中断'));
  assert.ok(text(root).includes('未自动续跑'));
  assert.ok(text(root).includes('一键继续'));
  assert.equal(continueButton(root).props.disabled, false);
});

test('en: partial output is explained as non-final with manual verification next step', () => {
  const root = renderBanner(partial, 'en');
  assert.ok(text(root).includes('Response interrupted'));
  assert.ok(text(root).includes('not a final answer'));
  assert.ok(text(root).includes('not resumed automatically'));
  assert.ok(text(root).includes('Continue'));
});

test('continue posts expectedGenerationId once; repeated clicks are idempotent', async () => {
  const calls: Array<{ url: unknown; init?: RequestInit }> = [];
  let release!: (response: Response) => void;
  globalThis.fetch = ((url: unknown, init?: RequestInit) => {
    calls.push({ url, init });
    return new Promise<Response>(resolve => { release = resolve; });
  }) as typeof fetch;
  let continued = 0;
  const root = renderBanner(clean, 'zh', { onContinued: () => { continued += 1; } });

  await act(async () => { continueButton(root).props.onClick(); });
  // Second click while the request is in flight must not dispatch again.
  await act(async () => { continueButton(root).props.onClick(); });
  assert.equal(calls.length, 1);
  assert.equal(continueButton(root).props.disabled, true);
  assert.equal(calls[0].url, '/api/chat/continue');
  const body = JSON.parse(String(calls[0].init?.body)) as { sessionId: string; expectedGenerationId: string };
  assert.equal(body.sessionId, 's-1');
  assert.equal(body.expectedGenerationId, 'g-parent');

  await act(async () => {
    release(new Response(JSON.stringify({ started: true }), { status: 200 }));
  });
  assert.equal(continued, 1);
});

test('409 PARENT_INCOMPLETE_MANUAL_REQUIRED keeps banner and shows actionable reason', async () => {
  globalThis.fetch = (async () => new Response(
    JSON.stringify({ code: 'PARENT_INCOMPLETE_MANUAL_REQUIRED', error: 'partial output' }),
    { status: 409 },
  )) as typeof fetch;
  let continued = 0;
  let refreshed = 0;
  const root = renderBanner(partial, 'zh', {
    onContinued: () => { continued += 1; },
    onRefresh: () => { refreshed += 1; },
  });

  await act(async () => { continueButton(root).props.onClick(); });
  assert.equal(continued, 0);
  assert.equal(refreshed, 0);
  assert.ok(text(root).includes('需要人工核实'));
  assert.ok(text(root).includes('不是最终回答'));
  // The user can retry or send a new message; the entry point is not dead.
  assert.equal(continueButton(root).props.disabled, false);
});

test('ALREADY_COMPLETED refreshes authoritative state instead of retrying blindly', async () => {
  globalThis.fetch = (async () => new Response(
    JSON.stringify({ code: 'ALREADY_COMPLETED' }), { status: 409 },
  )) as typeof fetch;
  let refreshed = 0;
  const root = renderBanner(clean, 'zh', { onRefresh: () => { refreshed += 1; } });
  await act(async () => { continueButton(root).props.onClick(); });
  assert.equal(refreshed, 1);
  assert.ok(text(root).includes('该任务已完成'));
});

test('non-partial incomplete error never claims partial output and gives real next step', async () => {
  globalThis.fetch = (async () => new Response(
    JSON.stringify({ code: 'PARENT_INCOMPLETE_MANUAL_REQUIRED' }), { status: 409 },
  )) as typeof fetch;
  const root = renderBanner(clean, 'zh'); // hasPartialOutput: false
  await act(async () => { continueButton(root).props.onClick(); });
  assert.ok(!text(root).includes('部分内容'));
  assert.ok(text(root).includes('缺少完整完成证明'));
  assert.ok(text(root).includes('发送新消息'));
});

test('missing receipt and branch drift map to their real causes, never partial copy', async () => {
  let code = 'ORIGINAL_INPUT_RECEIPT_MISSING';
  globalThis.fetch = (async () => new Response(JSON.stringify({ code }), { status: 409 })) as typeof fetch;
  const root = renderBanner(clean, 'zh');
  await act(async () => { continueButton(root).props.onClick(); });
  assert.ok(text(root).includes('找不到原始输入'));
  assert.ok(!text(root).includes('部分内容'));

  code = 'PARENT_BRANCH_CHANGED_MANUAL_REQUIRED';
  await act(async () => { continueButton(root).props.onClick(); });
  assert.ok(text(root).includes('会话分支或最新指令已变化'));
  assert.ok(!text(root).includes('部分内容'));
});

test('partial banner shows review guidance up front (before clicking)', () => {
  const root = renderBanner(partial, 'zh');
  assert.ok(text(root).includes('请先核对已生成内容'));
  assert.ok(text(root).includes('可发送新消息继续'));
});

test('network failure shows a generic retry hint and re-enables the button', async () => {
  globalThis.fetch = (async () => { throw new Error('offline'); }) as typeof fetch;
  const root = renderBanner(clean, 'en');
  await act(async () => { continueButton(root).props.onClick(); });
  assert.ok(text(root).includes('Failed to continue'));
  assert.equal(continueButton(root).props.disabled, false);
});
