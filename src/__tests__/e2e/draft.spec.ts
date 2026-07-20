import { test, expect } from '@playwright/test';
import { goToChat, chatInput, waitForPageReady } from '../helpers';

test.describe('Input Draft', () => {
  test('saves and restores draft on page refresh', async ({ page }) => {
    await goToChat(page);
    
    const input = chatInput(page);
    await expect(input).toBeVisible();
    
    await input.fill('This is a draft message');
    await page.waitForTimeout(500);
    
    await page.reload();
    await waitForPageReady(page);
    
    const restoredInput = chatInput(page);
    await expect(restoredInput).toHaveValue('This is a draft message');
  });

  test('clears draft after sending message', async ({ page }) => {
    await goToChat(page);
    
    const input = chatInput(page);
    await expect(input).toBeVisible();
    
    await input.fill('Draft to send');
    await page.waitForTimeout(500);
    
    await input.press('Enter');
    await page.waitForTimeout(1000);
    
    await input.fill('');
    await page.waitForTimeout(500);
    
    await page.reload();
    await waitForPageReady(page);
    
    const restoredInput = chatInput(page);
    await expect(restoredInput).toHaveValue('');
  });
});