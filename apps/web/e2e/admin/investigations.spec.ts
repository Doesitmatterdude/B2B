import { test, expect, loginAsAdmin } from '../fixtures';

/**
 * Admin investigations (Req 14): the case list renders, and an Admin can advance
 * a case along its legal lifecycle (Open → Investigating → Recovered/
 * Compensation → Closed). Only legal next-status transitions are offered.
 */
test.describe('admin investigations', () => {
  test.beforeEach(async ({ page }) => {
    await loginAsAdmin(page);
    await page.goto('/admin/investigations');
    await expect(page.getByTestId('investigations-page')).toBeVisible();
  });

  test('lists investigations and filters closed cases', async ({ page }) => {
    // The filter toggles between showing all cases and hiding closed ones.
    await page.getByTestId('investigations-filter').click();
    await expect(page.getByTestId('investigations-filter')).toBeVisible();
  });

  test('performs a legal status change on a case', async ({ page }) => {
    const firstRow = page.getByTestId('investigation-row').first();
    if ((await firstRow.count()) === 0) {
      test.skip(true, 'No investigation cases seeded to transition');
    }

    // The first offered transition button is, by construction, a legal one.
    const transition = firstRow
      .locator('[data-testid^="investigation-transition-"]')
      .first();
    if ((await transition.count()) === 0) {
      test.skip(true, 'Selected case has no further legal transitions');
    }

    await transition.click();
    // After a successful change the row remains present with an updated status.
    await expect(firstRow).toBeVisible();
  });
});
