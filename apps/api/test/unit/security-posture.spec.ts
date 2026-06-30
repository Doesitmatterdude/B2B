import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Security-hardening posture regression tests (task 30.1).
 *
 * These guard the documented security invariants so a future change cannot
 * silently regress them:
 *
 *  - Parameterized `set_config` only: NO `$executeRawUnsafe` may appear in
 *    production source under apps/api/src — the sole permitted occurrence is the
 *    TRUNCATE in the PBT test harness (test/pbt/rls-db.ts) (Req 3.2).
 *  - The RLS context wrapper sets all three session GUCs via parameterized
 *    `$queryRaw` `set_config(..., true)` (transaction-local), never string
 *    interpolation (Req 3.2).
 *  - The append-only AuditLog migration installs a BEFORE UPDATE OR DELETE
 *    trigger AND revokes UPDATE/DELETE from the application role (Req 20.2).
 */

const apiRoot = join(__dirname, '..', '..');
// Match the actual call site (with opening paren), not doc-comment mentions of
// the bare identifier (e.g. context.service.ts documents why it is avoided).
const UNSAFE = '$executeRawUnsafe(';

/** Recursively collect every `.ts` file path under `dir`. */
function collectTsFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) {
      out.push(...collectTsFiles(full));
    } else if (full.endsWith('.ts')) {
      out.push(full);
    }
  }
  return out;
}

/** Return `relative-path:lineNo` for every line containing `needle`. */
function findOccurrences(dir: string, needle: string): string[] {
  const hits: string[] = [];
  for (const file of collectTsFiles(dir)) {
    const lines = readFileSync(file, 'utf8').split('\n');
    lines.forEach((line, i) => {
      if (line.includes(needle)) {
        hits.push(`${file.slice(apiRoot.length + 1)}:${i + 1}`);
      }
    });
  }
  return hits;
}

describe('Security posture (task 30.1)', () => {
  it('production source under src/ contains no $executeRawUnsafe (parameterized set_config only, Req 3.2)', () => {
    expect(findOccurrences(join(apiRoot, 'src'), UNSAFE)).toEqual([]);
  });

  it('the only $executeRawUnsafe is the TRUNCATE in the PBT test harness (test/pbt/rls-db.ts)', () => {
    const hits = findOccurrences(join(apiRoot, 'test'), UNSAFE)
      // Exclude this meta-test file, which references the identifier literally.
      .filter((h) => !h.includes('security-posture.spec.ts'));
    expect(hits.length).toBeGreaterThan(0);
    for (const hit of hits) {
      expect(hit).toContain('rls-db.ts');
    }
    // And that occurrence is the TRUNCATE reset used to wipe ephemeral test DBs.
    const harness = readFileSync(
      join(apiRoot, 'test', 'pbt', 'rls-db.ts'),
      'utf8',
    );
    expect(harness).toMatch(/\$executeRawUnsafe\(`TRUNCATE/);  });

  it('the RLS context wrapper sets all three session GUCs via parameterized set_config (Req 3.2)', () => {
    const ctx = readFileSync(
      join(apiRoot, 'src', 'prisma', 'context.service.ts'),
      'utf8',
    );
    for (const guc of ['app.tenant_id', 'app.role', 'app.client_scope']) {
      expect(ctx).toContain(`set_config('${guc}'`);
    }
    // Parameterized via $queryRaw tagged template, transaction-local (third arg true).
    expect(ctx).toContain('tx.$queryRaw`select set_config');
    expect(ctx).not.toContain(UNSAFE);
  });

  it('the append-only AuditLog migration installs the trigger and revokes UPDATE/DELETE (Req 20.2)', () => {
    const sql = readFileSync(
      join(apiRoot, 'prisma', 'rls', '003_audit_append_only.sql'),
      'utf8',
    );
    expect(sql).toMatch(/BEFORE UPDATE OR DELETE ON "AuditLog"/);
    expect(sql).toMatch(/RAISE EXCEPTION/);
    expect(sql).toMatch(/REVOKE UPDATE, DELETE ON "AuditLog"/);
  });
});
