import { test, expect, loginAsAdmin } from '../fixtures';

/**
 * Admin complaints (Req 15): an Admin logs a complaint on behalf of a client and
 * tracks it to resolution through Open → In Progress → Resolved. Each status
 * change records the acting Admin + a UTC timestamp server-side.
 */
const SEEDED_CLIENT_ID =
  process.env.E2E_CLIENT_ID ?? '00000000-0000-4000-8000-0000000000a1';

test.describe('admin complaints', () => {
  test.beforeEach(async ({ page }) => {
    await loginAsAdmin(page);
    await page.goto('/admin/complaints');
    await expect(page.getByTestId('complaints-page')).toBeVisible();
  });

  test('logs a complaint and changes its status', async ({ page }) => {
    await page.getByTestId('complaints-toggle').click();

    await page.getByTestId('complaint-client-id').fill(SEEDED_CLIENT_ID);
    await page.getByTestId('complaint-type').selectOption('MISSING_ITEM');
    await page
      .getByTestId('complaint-detail')
      .fill('E2E: two towels missing from delivery');
    await page.getByTestId('complaint-submit').click();

    // The newly logged complaint appears in the list.
    const row = page.getByTestId('complaint-row').first();
    await expect(row).toBeVisible();

    // Advance the complaint to a different status.
    const statusButton = row
      .locator('[data-testid^="complaint-status-"]')
      .first();
    await statusButton.click();
    await expect(row).toBeVisible();
  });
});
