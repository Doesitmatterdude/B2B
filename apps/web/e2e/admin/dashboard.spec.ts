import { test, expect, loginAsAdmin } from '../fixtures';

/**
 * Admin dashboard (Req 17): the KPI cards (17.1) and the active alert strip
 * (17.3) render once data loads. The KPI grid carries the six operational KPIs.
 */
test.describe('admin dashboard', () => {
  test.beforeEach(async ({ page }) => {
    await loginAsAdmin(page);
  });

  test('renders the KPI cards and the alert strip', async ({ page }) => {
    await page.goto('/admin/dashboard');

    const grid = page.getByTestId('kpi-grid');
    await expect(grid).toBeVisible();
    // Six KPIs across the top of the dashboard (Req 17.1).
    await expect(page.getByTestId('kpi-card')).toHaveCount(6);

    await expect(page.getByTestId('alert-strip')).toBeVisible();
    await expect(page.getByTestId('alert-count')).toBeVisible();
  });
});
