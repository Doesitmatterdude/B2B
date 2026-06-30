import { test, expect, loginAsWorker } from '../fixtures';

/**
 * Worker authentication (Req 1.2-1.4): the Delivery Boy logs in passwordlessly
 * with a phone number + 6-digit OTP and lands on the worker PWA. Runs in the
 * mobile-viewport project. The OTP is resolved via the environment-driven helper
 * (test endpoint or fixed e2e code) since codes are delivered out of band.
 */
test.describe('worker auth (mobile)', () => {
  test('delivery boy logs in with phone OTP', async ({ page }) => {
    await loginAsWorker(page, 'deliveryBoy');

    await page.waitForURL('**/worker/**');
    // The worker shell bottom-nav is present after a successful login.
    await expect(page.getByTestId('worker-nav-today')).toBeVisible();
  });

  test('OTP input only appears after a code is requested', async ({ page }) => {
    await page.goto('/login');
    await page.getByTestId('login-mode-worker').click();
    // Before requesting a code, only the phone field is shown.
    await expect(page.getByTestId('worker-otp')).toHaveCount(0);
  });
});
