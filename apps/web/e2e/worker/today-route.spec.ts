import { test, expect, loginAsWorker } from '../fixtures';

/**
 * Delivery-boy "Today" route (Req 5.3, 8.1): the day's pickups and deliveries
 * render as client cards, each exposing tap-to-call (`tel:`) and Google Maps
 * navigation deep links for field use.
 */
test.describe('worker today route (mobile)', () => {
  test.beforeEach(async ({ page }) => {
    await loginAsWorker(page, 'deliveryBoy');
    await page.goto('/worker/today');
    await expect(page.getByTestId('today-page')).toBeVisible();
  });

  test('shows client cards with call and navigate links', async ({ page }) => {
    const card = page.getByTestId('client-card').first();
    if ((await card.count()) === 0) {
      test.skip(true, 'No clients scheduled for today in the seeded data');
    }

    // Google Maps navigation deep link is always present (Req 5.3).
    const navigate = card.getByTestId('client-navigate');
    await expect(navigate).toHaveAttribute(
      'href',
      /google\.com\/maps\/dir\/\?api=1&destination=/,
    );

    // Tap-to-call is present whenever a contact number is known.
    const call = card.getByTestId('client-call');
    if ((await call.count()) > 0) {
      await expect(call).toHaveAttribute('href', /^tel:/);
    }
  });
});
