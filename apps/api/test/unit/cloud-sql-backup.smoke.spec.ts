import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Smoke / configuration test (task 30.2, design "Smoke / Configuration Tests").
 *
 * Asserts the Cloud SQL managed backup + point-in-time recovery settings are
 * present and enabled in infra/gcp/cloud-sql.tf, and that the restore runbook
 * exists. This is the static, runnable companion to the backup/restore drill —
 * it fails loudly if a future infra change disables daily backups or PITR.
 *
 * Validates: Requirements 22.2 (backup at least every 24h), 22.3 (PITR).
 */

const repoRoot = join(__dirname, '..', '..', '..', '..');
const tfPath = join(repoRoot, 'infra', 'gcp', 'cloud-sql.tf');
const runbookPath = join(repoRoot, 'infra', 'gcp', 'restore-runbook.md');

/** Strip `#` line comments so we assert on effective HCL, not documentation. */
function effectiveHcl(raw: string): string {
  return raw
    .split('\n')
    .map((line) => {
      const i = line.indexOf('#');
      return i === -1 ? line : line.slice(0, i);
    })
    .join('\n');
}

describe('Cloud SQL backup + PITR configuration (Req 22.2, 22.3)', () => {
  const raw = readFileSync(tfPath, 'utf8');
  const hcl = effectiveHcl(raw);

  it('declares a backup_configuration block with managed backups enabled (Req 22.2)', () => {
    expect(hcl).toMatch(/backup_configuration\s*\{/);
    expect(hcl).toMatch(/\benabled\s*=\s*true/);
  });

  it('enables point-in-time recovery (Req 22.3)', () => {
    expect(hcl).toMatch(/point_in_time_recovery_enabled\s*=\s*true/);
  });

  it('retains transaction logs for PITR with a positive retention window (Req 22.3)', () => {
    const m = /transaction_log_retention_days\s*=\s*(\d+)/.exec(hcl);
    expect(m).not.toBeNull();
    expect(Number(m![1])).toBeGreaterThan(0);
  });

  it('retains automated daily backups (>= 1 retained backup) (Req 22.2)', () => {
    const m = /retained_backups\s*=\s*(\d+)/.exec(hcl);
    expect(m).not.toBeNull();
    expect(Number(m![1])).toBeGreaterThanOrEqual(1);
  });

  it('runs PostgreSQL 15 with deletion protection on the production instance', () => {
    expect(hcl).toMatch(/database_version\s*=\s*"POSTGRES_15"/);
    expect(hcl).toMatch(/deletion_protection\s*=\s*true/);
  });

  it('ships a step-by-step restore runbook covering PITR (Req 22.3)', () => {
    expect(existsSync(runbookPath)).toBe(true);
    const runbook = readFileSync(runbookPath, 'utf8');
    expect(runbook.toLowerCase()).toContain('point-in-time recovery');
    expect(runbook).toMatch(/--point-in-time/);
    expect(runbook.toLowerCase()).toContain('gcloud sql backups');
  });
});
