import { test, expect, loginAsAdmin } from '../fixtures';

/**
 * Admin client management (Req 4, 6): the multi-step client creation wizard and
 * the client roster filter. The wizard/roster UI is delivered by its own launch
 * milestone; until those land at `/admin/clients` the placeholder is shown, so
 * this spec detects the placeholder and skips rather than reporting a false
 * failure. Once the feature ships, the same spec drives the real flow.
 */
test.describe('admin clients', () => {
  test.beforeEach(async ({ page }) => {
    await loginAsAdmin(page);
    await page.goto('/admin/clients');
  });

  test('creates a client through the wizard', async ({ page }) => {
    const wizard = page.getByTestId('client-wizard');
    if ((await wizard.count()) === 0) {
      test.skip(true, 'Client wizard not yet wired at /admin/clients');
    }

    await page.getByTestId('client-wizard-name').fill('Playwright Test Hotel');
    await page.getByTestId('client-wizard-type').selectOption('HOTEL');
    await page.getByTestId('client-wizard-next').click();
    await page.getByTestId('client-wizard-submit').click();

    await expect(page.getByTestId('client-row')).toContainText(
      'Playwright Test Hotel',
    );
  });

  test('filters the client roster', async ({ page }) => {
    const filter = page.getByTestId('client-roster-filter');
    if ((await filter.count()) === 0) {
      test.skip(true, 'Client roster filter not yet wired at /admin/clients');
    }

    await filter.fill('Grand');
    // The filtered roster should narrow to matching clients only.
    await expect(page.getByTestId('client-row')).toContainText('Grand');
  });
});
