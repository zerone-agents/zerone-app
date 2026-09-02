import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

const source = readFileSync(
  join(process.cwd(), 'src/components/settings/AboutSection.tsx'),
  'utf-8',
);

describe('AboutSection links', () => {
  it('keeps only the official website as an external link', () => {
    assert.ok(source.includes("zh: 'https://www.zerone.run/zh/app'"));
    assert.ok(source.includes("en: 'https://www.zerone.run/en/app'"));
    assert.ok(source.includes('OFFICIAL_WEBSITE_URLS[locale]'));
    assert.ok(source.includes('href: officialWebsiteUrl'));
    assert.equal(source.includes('zcnndghl2ytk.feishu.cn'), false);
    assert.ok(source.includes("'href' in item"));
  });

  it('renders inactive document entries as static rows', () => {
    assert.ok(source.includes("label: t('settings.documentation')"));
    assert.ok(source.includes("label: t('settings.serviceAgreement')"));
    assert.ok(source.includes("label: t('settings.privacyPolicy')"));
    assert.ok(source.includes('<div key={item.label}'));
  });

  it('hides update controls when the bundled deployment disables updates', () => {
    assert.ok(source.includes('const { enabled, status, info, checkForUpdates } = useUpdater()'));
    assert.ok(source.includes('{enabled && ('));
  });
});
