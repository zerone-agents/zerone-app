import { expect, test } from '@playwright/test';

for (const locale of ['en', 'zh'] as const) {
  test(`memory settings can select a provider and reset one prompt in ${locale}`, async ({ page }) => {
    let settings = { model: null, dreamingPrompt: 'Old dreaming instructions', summaryPrompt: 'Keep summary override' };
    await page.route('**/api/settings/app', (route) => route.fulfill({ json: { settings: { locale } } }));
    await page.route('**/api/settings/personalization', (route) => route.fulfill({ json: { content: '' } }));
    await page.route('**/api/providers/models', (route) => route.fulfill({ json: { groups: [
      { provider_id: 'second', provider_name: 'Second', models: [{ value: 'shared', label: 'Shared' }] },
    ] } }));
    await page.route('**/api/settings/memory', async (route) => {
      if (route.request().method() === 'PUT') settings = route.request().postDataJSON();
      await route.fulfill({ json: { settings } });
    });
    await page.goto('/settings#personalization');
    await page.getByRole('combobox', { name: locale === 'en' ? 'Memory model' : '记忆模型' }).click();
    await page.getByRole('option', { name: 'Second · Shared' }).click();
    await page.getByRole('button', { name: locale === 'en' ? 'Reset to default' : '恢复默认' }).first().click();
    await expect(page.locator('#dreamingPrompt')).toHaveValue('');
    await expect(page.locator('#summaryPrompt')).toHaveValue('Keep summary override');
    const saved = page.waitForResponse((response) => response.url().endsWith('/api/settings/memory') && response.request().method() === 'PUT');
    await page.getByRole('button', { name: locale === 'en' ? 'Save' : '保存', exact: true }).click();
    await saved;
    assertSettings(settings);
  });
}

function assertSettings(settings: unknown) {
  expect(settings).toEqual({
    model: { providerId: 'second', modelId: 'shared' },
    dreamingPrompt: '',
    summaryPrompt: 'Keep summary override',
  });
}
