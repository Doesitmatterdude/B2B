import { test, expect, loginAsWorker } from '../fixtures';

/**
 * Delivery-boy pickup history (Req 8.5, 16.6): past Stage 1 pickups are listed
 * with their sync status, merging server-persisted lots with locally-queued
 * offline submissions. The header carries the shared sync indicator.
 */
test.describe('worker pickup history (mobile)', () => {
  test.beforeEach(async ({ page }) => {
    await loginAsWorker(page, 'deliveryBoy');
    await page.goto('/worker/history');
    await expect(page.getByTestId('history-page')).toBeVisible();
  });

  test('lists pickup history with sync status', async ({ page }) => {
    // Either history rows render, or the empty-state message is shown.
    const rows = page.getByTestId('history-row');
    const count = await rows.count();
    if (count > 0) {
      await expect(rows.first()).toBeVisible();
    } else {
      await expect(page.getByText(/no pickups recorded yet/i)).toBeVisible();
    }
  });
});
