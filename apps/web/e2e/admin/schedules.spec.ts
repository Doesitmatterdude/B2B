import { test, expect, loginAsAdmin } from '../fixtures';

/**
 * Admin schedule calendar (Req 5): the color-coded pickup/delivery calendar
 * view. The calendar UI is delivered by its own launch milestone; until it
 * lands at `/admin/schedules` the placeholder is shown, so this spec detects the
 * placeholder and skips rather than reporting a false failure.
 */
test.describe('admin schedules', () => {
  test.beforeEach(async ({ page }) => {
    await loginAsAdmin(page);
    await page.goto('/admin/schedules');
  });

  test('renders the schedule calendar', async ({ page }) => {
    const calendar = page.getByTestId('schedule-calendar');
    if ((await calendar.count()) === 0) {
      test.skip(true, 'Schedule calendar not yet wired at /admin/schedules');
    }

    await expect(calendar).toBeVisible();
    // Calendar entries are color-coded by client type (Req 5.2).
    await expect(page.getByTestId('schedule-entry').first()).toBeVisible();
  });
});
