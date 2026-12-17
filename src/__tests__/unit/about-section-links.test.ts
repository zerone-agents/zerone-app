import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { I18nContext } from '../../components/layout/I18nProvider';
import { AboutSection } from '../../components/settings/AboutSection';
import { translate } from '../../i18n';

describe('AboutSection links', () => {
  for (const locale of ['zh', 'en'] as const) {
    it(`opens the website and App resources in ${locale}`, () => {
      const html = renderToStaticMarkup(createElement(I18nContext.Provider, {
        value: { locale, setLocale: () => {}, t: key => translate(locale, key) },
      }, createElement(AboutSection)));
      const links = [...html.matchAll(/<a ([^>]+)>([\s\S]*?)<\/a>/g)];
      const docs = `https://docs.zerone.run/${locale}/app`;
      const expected = [
        ['settings.officialWebsite', `https://www.zerone.run/${locale}/app`],
        ['settings.documentation', `${docs}/introduction`],
        ['settings.serviceAgreement', `${docs}/service-agreement`],
        ['settings.privacyPolicy', `${docs}/privacy-policy`],
      ] as const;
      assert.equal(links.length, expected.length);
      expected.forEach(([key, href], index) => {
        const [, attrs, content] = links[index];
        assert.ok(attrs.includes(`href="${href}"`));
        assert.match(attrs, /target="_blank"/);
        assert.match(attrs, /rel="noopener noreferrer"/);
        assert.ok(content.includes(translate(locale, key)));
      });
    });
  }

  it('hides update controls when the bundled deployment disables updates', () => {
    const source = readFileSync(join(process.cwd(), 'src/components/settings/AboutSection.tsx'), 'utf-8');
    assert.ok(source.includes('const { enabled, status, info, checkForUpdates } = useUpdater()'));
    assert.ok(source.includes('{enabled && ('));
  });
});
