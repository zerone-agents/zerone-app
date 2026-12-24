import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { MarketplacePlaceholder } from '../../components/skills/MarketplacePlaceholder';
import { I18nContext } from '../../components/layout/I18nProvider';
import { translate } from '../../i18n';

for (const locale of ['zh', 'en'] as const) {
  test('marketplace localizes installation conflicts and failures in ' + locale, async t => {
    const skill = { name: 'demo', type: 'community', title: 'Demo', description: 'Example' };
    const globals = { IS_REACT_ACT_ENVIRONMENT: true, window: { electronAPI: { agents: {
      fetch: async () => ({ ok: true, data: { success: true, data: [skill] } }),
    } } } };
    let root!: ReactTestRenderer;
    for (const [key, value] of Object.entries(globals)) {
      const original = Object.getOwnPropertyDescriptor(globalThis, key);
      Object.defineProperty(globalThis, key, { configurable: true, value });
      t.after(() => {
        if (original) Object.defineProperty(globalThis, key, original);
        else Reflect.deleteProperty(globalThis, key);
      });
    }
    let status = 409;
    t.mock.method(globalThis, 'fetch', async (url: string) => url.endsWith('/installed')
      ? Response.json({ skills: [] }) : Response.json({ error: 'Raw server message' }, { status }));
    await act(async () => {
      root = create(createElement(I18nContext.Provider, {
        value: { locale, setLocale: () => {}, t: (key, params) => translate(locale, key, params) },
      }, createElement(MarketplacePlaceholder)));
    });
    try {
      for (const code of [409, 500]) {
        status = code;
        await act(async () => { await root.root.findByType('button').props.onClick(); });
        const text = JSON.stringify(root.toJSON());
        assert.ok(text.includes(translate(locale, code === 409 ? 'agents.skills.restoreConflict' : 'skills.installFailed')));
        assert.ok(!text.includes('Raw server message'));
      }
    } finally {
      await act(async () => { root.unmount(); });
    }
  });
}
