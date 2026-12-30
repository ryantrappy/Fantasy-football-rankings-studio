import { expect, test } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';

for (const width of [390, 1440]) {
  test(`trade replay compares weekly pickups at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto('/tests/ui/?mode=workspace-overview');
    const tools = page
      .getByRole('navigation', { name: 'Main navigation' })
      .getByRole('link', { name: 'Other tools' });
    await tools.click();
    await page.getByRole('link', { name: /Trade replay Undo/ }).click();
    await expect(tools).toHaveAttribute('aria-current', 'page');
    await page.getByRole('checkbox', { name: /Traded QB/ }).check();
    await page.getByText(/Week 2 · Same result/).click();
    await expect(page.getByText('Top scorer', { exact: true })).toBeVisible();
    await page.getByRole('combobox', { name: /Sunday Stunners QB/ }).selectOption('4');
    await expect(page.getByText(/2 records changed/)).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      width,
    );
    expect(
      (await new AxeBuilder({ page }).include('.trade-replay').analyze()).violations.map(
        (v) => v.id,
      ),
    ).toEqual([]);
    await page.getByRole('combobox', { name: 'Season' }).selectOption('2025');
    await expect(page.getByRole('checkbox', { name: /Traded QB/ })).not.toBeChecked();
  });
}
