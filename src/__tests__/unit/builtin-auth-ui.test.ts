import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { createElement } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import en from '../../i18n/en';
import zh from '../../i18n/zh';
import { AuthGuard } from '../../components/layout/AuthGuard';

const authRequiredSource = readFileSync(
  path.join(process.cwd(), 'src/components/chat/AuthRequiredState.tsx'),
  'utf8',
);
const authGuardSource = readFileSync(
  path.join(process.cwd(), 'src/components/layout/AuthGuard.tsx'),
  'utf8',
);
const preloadSource = readFileSync(path.join(process.cwd(), 'electron/preload.ts'), 'utf8');

test('renders native username and password inputs for password deployments', () => {
  assert.match(authRequiredSource, /presentation\.kind === 'password'/);
  assert.match(authRequiredSource, /type="password"/);
  assert.match(authRequiredSource, /autoComplete="username"/);
  assert.match(authRequiredSource, /autoComplete="current-password"/);
});

test('clears password in finally and submits only a typed login command', () => {
  assert.match(authRequiredSource, /finally\s*{[\s\S]*?setPassword\(''\)/);
  assert.match(authRequiredSource, /kind:\s*'password',[\s\S]*?username,[\s\S]*?password/);
  assert.doesNotMatch(authRequiredSource, /authUrl|hubUrl|tenant/);
});

test('uses structured state query and subscription instead of the legacy boolean event', () => {
  assert.match(authGuardSource, /auth\.getState/);
  assert.match(authGuardSource, /auth\.onStateChanged/);
  assert.doesNotMatch(preloadSource, /auth:initialized/);
});

test('uses the state subscription as the single delivery path for login results', () => {
  assert.match(authRequiredSource, /await auth\.login\(/);
  assert.doesNotMatch(authRequiredSource, /onStateChanged\(result\)/);
});

test('login surface drags without capturing the rendered login card', async () => {
  const originalWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
  const originalActEnvironment = Object.getOwnPropertyDescriptor(globalThis, 'IS_REACT_ACT_ENVIRONMENT');
  let root: ReactTestRenderer | undefined;
  try {
    Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', { configurable: true, value: true });
    globalThis.window = {
      electronAPI: {
        auth: {
          getLoginPresentation: async () => ({ kind: 'browser', deploymentName: 'Zerone Cloud' }),
          getState: async () => ({ status: 'signed_out', reason: 'no_session' }),
          onStateChanged: () => () => {},
        },
      },
    } as unknown as Window & typeof globalThis;

    await act(async () => {
      root = create(createElement(AuthGuard, null));
    });

    const surface = root!.root.findByProps({ 'data-auth-login-surface': true });
    assert.equal(surface.props.style.WebkitAppRegion, 'drag');
    const card = surface.findByProps({ 'data-auth-login-card': true });
    assert.equal(card.props.style.WebkitAppRegion, 'no-drag');
  } finally {
    if (root) await act(async () => { root!.unmount(); });
    if (originalWindow) Object.defineProperty(globalThis, 'window', originalWindow);
    else Reflect.deleteProperty(globalThis, 'window');
    if (originalActEnvironment) Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', originalActEnvironment);
    else Reflect.deleteProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT');
  }
});

test('defines matching Chinese and English copy for every new login state', () => {
  const keys = [
    'auth.username',
    'auth.password',
    'auth.openBrowser',
    'auth.uninitialized',
    'auth.openSetup',
    'auth.retry',
    'auth.unavailable',
    'auth.modeMismatch',
    'auth.protocolError',
    'auth.invalidCredentials',
    'auth.rateLimited',
  ] as const;
  for (const key of keys) {
    assert.equal(typeof en[key], 'string', `missing English ${key}`);
    assert.equal(typeof zh[key], 'string', `missing Chinese ${key}`);
  }
});
