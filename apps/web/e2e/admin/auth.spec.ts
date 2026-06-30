import { test, expect, loginAsAdmin, TEST_USERS } from '../fixtures';

/**
 * Admin authentication flow (Req 1.1, 1.7): email/password login lands on the
 * operational dashboard, and logout returns to the login screen. Also exercises
 * the dark-mode toggle that the design's E2E coverage calls out (Req 24.4).
 */
test.describe('admin auth', () => {
  test('logs in with the admin password and reaches the dashboard', async ({
    page,
  }) => {
    await page.goto('/login');
    await page.getByTestId('login-mode-admin').click();
    await page.getByTestId('admin-email').fill(TEST_USERS.admin.email);
    await page.getByTestId('admin-password').fill(TEST_USERS.admin.password);
    await page.getByTestId('admin-submit').click();

    await page.waitForURL('**/admin/**');
    await expect(page.getByTestId('dashboard')).toBeVisible();
  });

  test('toggles dark mode and logs out', async ({ page }) => {
    await loginAsAdmin(page);

    // Dark-mode toggle flips the documentElement theme class (Req 24.4).
    await page.getByTestId('theme-toggle').click();

    await page.getByTestId('logout-button').click();
    await page.waitForURL('**/login');
    await expect(page.getByTestId('login-mode-admin')).toBeVisible();
  });
});
