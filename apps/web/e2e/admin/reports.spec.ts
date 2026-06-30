import { test, expect, loginAsAdmin } from '../fixtures';

/**
 * Admin analytics & reporting (Req 18): the reports page renders a chart + table
 * for the selected report type (18.1), and exports the current report as a CSV
 * download (18.3).
 */
test.describe('admin reports', () => {
  test.beforeEach(async ({ page }) => {
    await loginAsAdmin(page);
    await page.goto('/admin/reports');
    await expect(page.getByTestId('reports-page')).toBeVisible();
  });

  test('renders a report and switches report type', async ({ page }) => {
    await expect(page.getByTestId('report-content')).toBeVisible();

    // Switching report-type tabs re-renders the chart/table for that type.
    const tabs = page.getByTestId(/^report-tab-/);
    await tabs.nth(1).click();
    await expect(page.getByTestId('report-content')).toBeVisible();
  });

  test('exports the current report as CSV', async ({ page }) => {
    await expect(page.getByTestId('report-content')).toBeVisible();

    // The CSV export triggers a file download (Req 18.3).
    const downloadPromise = page.waitForEvent('download');
    await page.getByTestId('report-export-csv').click();
    const download = await downloadPromise;

    expect(download.suggestedFilename()).toMatch(/\.csv$/i);
  });
});
