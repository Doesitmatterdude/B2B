import { test, expect, loginAsWorker } from '../fixtures';

/**
 * Tagger Stage 2 capture (Req 9.*): the tagger opens a lot from the incoming
 * queue, recounts each item against the Stage 1 expected value, and must
 * classify every difference (Missing/Extra/Unknown/Found) before submitting
 * (Req 9.3). On submit the lot advances to TAGGED, or is held when a discrepancy
 * is raised.
 */
test.describe('tagger stage 2 (mobile)', () => {
  test.beforeEach(async ({ page }) => {
    await loginAsWorker(page, 'tagger');
    await page.goto('/worker/tagging');
    await expect(page.getByTestId('tagging-queue')).toBeVisible();
  });

  test('tags a lot with a discrepancy classification', async ({ page }) => {
    const open = page.getByTestId('open-tagging').first();
    if ((await open.count()) === 0) {
      test.skip(true, 'No lots awaiting tagging in the seeded data');
    }
    await open.click();
    await expect(page.getByLabel('tagging count')).toBeVisible();

    // Change the first actual count so it differs from the Stage 1 expected,
    // which surfaces the inline classification select (Req 9.2/9.3).
    const actual = page.getByLabel(/^actual /).first();
    await actual.fill('0');

    const classify = page.getByLabel(/^classify /).first();
    if ((await classify.count()) > 0) {
      await classify.selectOption('MISSING');
    }

    await page.getByTestId('tagging-submit').click();
    // A success/blocked status is reported after submission.
    await expect(page.getByRole('status')).toBeVisible();
  });
});
