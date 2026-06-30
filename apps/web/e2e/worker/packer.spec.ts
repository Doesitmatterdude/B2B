import { test, expect, loginAsWorker } from '../fixtures';

/**
 * Packer Stage 3 capture (Req 10.*): the packer opens a lot from the queue and
 * sees each item's Stage 1/2/3 counts side by side with a LIVE per-item net
 * shortfall and a running lot net shortfall versus the configured threshold
 * (Req 10.2-10.6). On submit the lot advances to PACKED (an Investigation is
 * auto-opened server-side when the shortfall exceeds the threshold).
 */
test.describe('packer stage 3 (mobile)', () => {
  test.beforeEach(async ({ page }) => {
    await loginAsWorker(page, 'packer');
    await page.goto('/worker/packing');
    await expect(page.getByTestId('packing-queue')).toBeVisible();
  });

  test('packs a lot and shows the live reconciliation view', async ({
    page,
  }) => {
    const open = page.getByTestId('open-packing').first();
    if ((await open.count()) === 0) {
      test.skip(true, 'No lots awaiting packing in the seeded data');
    }
    await open.click();
    await expect(page.getByLabel('packing count')).toBeVisible();

    // The reconciliation summary (lot net shortfall vs threshold) is shown live.
    await expect(page.getByTestId('reconciliation')).toContainText(
      /net shortfall/i,
    );

    // Enter a Stage 3 count and submit.
    const stage3 = page.getByLabel(/^stage3 /).first();
    await stage3.fill('1');
    await page.getByTestId('packing-submit').click();
    await expect(page.getByRole('status')).toBeVisible();
  });
});
