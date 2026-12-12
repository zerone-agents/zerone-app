import { test, expect } from '@playwright/test';

// Manual Electron-only coverage after Task 5 exposes the first terminal Tag.
// ZERONE_TERMINAL_E2E=1 npx playwright test src/__tests__/e2e/terminal.spec.ts --grep @terminal-native
test.describe('native terminal @terminal-native', () => {
  test.skip(process.env.ZERONE_TERMINAL_E2E !== '1', 'Requires Electron and the workspace terminal Tag');

  test('renders output, resizes the PTY, and runs vim', async ({ page }) => {
    await page.goto('/chat');
    const terminalTab = page.getByRole('tab', { name: /terminal/i }).first();
    if (await terminalTab.count()) await terminalTab.click();

    const surface = page.locator('[data-terminal-surface]').first();
    await expect(surface).toBeVisible();
    const screen = surface.locator('.xterm-screen');
    await expect(screen).toBeVisible();
    await screen.click();

    await page.keyboard.type("printf '__XTERM_OK__\\n'");
    await page.keyboard.press('Enter');
    await expect(screen).toContainText('__XTERM_OK__');

    const dimensionsCommand = "node -e 'console.log(\"__SIZE__\" + process.stdout.columns + \"x\" + process.stdout.rows)'";
    await page.keyboard.type(dimensionsCommand);
    await page.keyboard.press('Enter');
    const initialSize = await screen.getByText(/__SIZE__\d+x\d+/).first().innerText();
    const initialDimensions = initialSize.match(/__SIZE__(\d+)x(\d+)/);
    expect(initialDimensions).not.toBeNull();

    const before = await surface.boundingBox();
    expect(before).not.toBeNull();
    await page.setViewportSize({ width: 1100, height: 720 });
    await expect.poll(async () => (await surface.boundingBox())?.width).not.toBe(before!.width);

    await page.keyboard.type(dimensionsCommand);
    await page.keyboard.press('Enter');
    await expect(screen.getByText(/__SIZE__\d+x\d+/)).toHaveCount(2);
    const sizes = await screen.getByText(/__SIZE__\d+x\d+/).allInnerTexts();
    const resizedDimensions = sizes[1].match(/__SIZE__(\d+)x(\d+)/);
    expect(resizedDimensions).not.toBeNull();
    expect(resizedDimensions![1]).not.toBe(initialDimensions![1]);

    await page.keyboard.type('vim');
    await page.keyboard.press('Enter');
    await expect(screen).toContainText('VIM');
    await page.keyboard.type('i__XTERM_VIM__');
    await page.keyboard.press('Escape');
    await page.keyboard.type(':q');
    await page.keyboard.press('Enter');
    await page.keyboard.type("printf '__VIM_EXIT__\\n'");
    await page.keyboard.press('Enter');
    await expect(screen).toContainText('__VIM_EXIT__');
  });
});
