import { test as base, expect, type Page } from '@playwright/test';

/**
 * Shared E2E fixtures, test users, and auth helpers (design "Testing Strategy →
 * End-to-End Tests").
 *
 * Everything that identifies an account or a secret is environment-driven so the
 * exact same specs run against whatever stack CI brings up (docker-compose
 * postgres + redis, migrated + seeded API, web preview) without code changes.
 * Sensible defaults match the repo seed/`.env.example` for local runs.
 *
 * NOTE: these specs target a LIVE API and a running web server. They are
 * exercised in CI where the full stack is up; they are not expected to pass in a
 * bare checkout without that stack.
 */

/** Worker roles that share the worker PWA shell. */
export type WorkerRole = 'deliveryBoy' | 'tagger' | 'packer';

/** Seeded test accounts (override per environment via env vars). */
export const TEST_USERS = {
  admin: {
    email: process.env.E2E_ADMIN_EMAIL ?? 'admin@bucato.example',
    password: process.env.E2E_ADMIN_PASSWORD ?? 'ChangeMe!123',
  },
  deliveryBoy: { phone: process.env.E2E_DELIVERY_PHONE ?? '+919000000001' },
  tagger: { phone: process.env.E2E_TAGGER_PHONE ?? '+919000000002' },
  packer: { phone: process.env.E2E_PACKER_PHONE ?? '+919000000003' },
} as const;

const WORKER_PHONE: Record<WorkerRole, string> = {
  deliveryBoy: TEST_USERS.deliveryBoy.phone,
  tagger: TEST_USERS.tagger.phone,
  packer: TEST_USERS.packer.phone,
};

/**
 * Resolve the OTP for a worker phone. In CI the e2e API environment is wired so
 * that one of these strategies returns a usable code:
 *  - `E2E_OTP_ENDPOINT` — a test-only endpoint that echoes the last issued OTP
 *    for a phone (queried as `${E2E_OTP_ENDPOINT}?phone=...`); or
 *  - `E2E_OTP` — a fixed deterministic code the e2e API is seeded to accept.
 * The endpoint takes precedence when both are present.
 */
export async function resolveOtp(page: Page, phone: string): Promise<string> {
  const endpoint = process.env.E2E_OTP_ENDPOINT;
  if (endpoint) {
    const url = `${endpoint}${endpoint.includes('?') ? '&' : '?'}phone=${encodeURIComponent(phone)}`;
    const res = await page.request.get(url);
    if (res.ok()) {
      const body = (await res.json()) as { otp?: string; code?: string };
      const otp = body.otp ?? body.code;
      if (otp) return otp;
    }
  }
  return process.env.E2E_OTP ?? '000000';
}

/** Log in through the Admin email/password flow and land on the dashboard. */
export async function loginAsAdmin(page: Page): Promise<void> {
  await page.goto('/login');
  await page.getByTestId('login-mode-admin').click();
  await page.getByTestId('admin-email').fill(TEST_USERS.admin.email);
  await page.getByTestId('admin-password').fill(TEST_USERS.admin.password);
  await page.getByTestId('admin-submit').click();
  await page.waitForURL('**/admin/**');
  await expect(page.getByTestId('dashboard')).toBeVisible();
}

/** Log in through the Worker phone-OTP flow for the given role. */
export async function loginAsWorker(
  page: Page,
  role: WorkerRole,
): Promise<void> {
  const phone = WORKER_PHONE[role];
  await page.goto('/login');
  await page.getByTestId('login-mode-worker').click();
  await page.getByTestId('worker-phone').fill(phone);
  await page.getByTestId('worker-submit').click();
  // Second stage: the OTP input appears once a code has been requested.
  await expect(page.getByTestId('worker-otp')).toBeVisible();
  const otp = await resolveOtp(page, phone);
  await page.getByTestId('worker-otp').fill(otp);
  await page.getByTestId('worker-submit').click();
  await page.waitForURL('**/worker/**');
}

/**
 * Extended `test` exposing pre-authenticated helpers as fixtures so individual
 * specs stay focused on the behaviour under test rather than the login dance.
 */
export const test = base.extend<{
  /** A page already logged in as the seeded Admin. */
  adminPage: Page;
  /** Factory to obtain a worker-authenticated page for a given role. */
  asWorker: (role: WorkerRole) => Promise<Page>;
}>({
  adminPage: async ({ page }, use) => {
    await loginAsAdmin(page);
    await use(page);
  },
  asWorker: async ({ page }, use) => {
    const factory = async (role: WorkerRole): Promise<Page> => {
      await loginAsWorker(page, role);
      return page;
    };
    await use(factory);
  },
});

export { expect };
