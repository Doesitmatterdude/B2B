import { randomUUID } from 'node:crypto';
import {
  ComplaintStatus,
  ComplaintType,
  createComplaintSchema,
  type ComplaintType as ComplaintTypeValue,
} from '@bls/shared';
import type { AuthPrincipal } from '../../src/modules/auth/auth-user.lookup';
import { adminPrincipal, buildComplaintsHarness } from '../pbt/complaints-mem';

/**
 * Unit tests for the Complaints management service (task 22.2, 22.4).
 *
 * Verifies the behaviours called out by Requirement 15:
 *  - a complaint accepts only the valid type enum and associates a Client (15.1)
 *  - status changes are restricted to Open / In Progress / Resolved (15.2) and
 *    are persisted with the acting Admin id + a UTC timestamp (15.3)
 *  - a non-Admin caller is denied at the service layer (2.6)
 */

describe('ComplaintsService — complaint type/status constraints (Req 15)', () => {
  it('logs a complaint with a valid type associated with a client, starting Open (Req 15.1)', async () => {
    const { complaints, db } = buildComplaintsHarness();
    const tenantId = randomUUID();
    const clientId = randomUUID();

    const result = await complaints.create(adminPrincipal(tenantId), {
      clientId,
      type: 'MISSING_ITEM',
      detail: 'Two towels were not returned',
    });

    expect(result.clientId).toBe(clientId);
    expect(result.type).toBe('MISSING_ITEM');
    expect(result.status).toBe('OPEN');
    expect(db.byId(result.id)?.clientId).toBe(clientId);
  });

  it('accepts every valid Complaint type (Req 15.1)', async () => {
    const { complaints } = buildComplaintsHarness();
    const tenantId = randomUUID();
    const clientId = randomUUID();

    for (const type of ComplaintType.options as ComplaintTypeValue[]) {
      const result = await complaints.create(adminPrincipal(tenantId), {
        clientId,
        type,
      });
      expect(result.type).toBe(type);
    }
  });

  it('rejects an invalid Complaint type at the schema boundary (Req 15.1)', () => {
    const parsed = createComplaintSchema.safeParse({
      clientId: randomUUID(),
      type: 'NOT_A_REAL_TYPE',
    });
    expect(parsed.success).toBe(false);
  });

  it('restricts a Complaint status to Open / In Progress / Resolved (Req 15.2)', () => {
    expect(ComplaintStatus.options).toEqual(['OPEN', 'IN_PROGRESS', 'RESOLVED']);
    expect(ComplaintStatus.safeParse('CLOSED').success).toBe(false);
  });

  it('persists a status change with the acting Admin and an advanced UTC timestamp (Req 15.3)', async () => {
    const { complaints, db } = buildComplaintsHarness();
    const tenantId = randomUUID();
    const clientId = randomUUID();

    const created = await complaints.create(adminPrincipal(tenantId), {
      clientId,
      type: 'DELAY',
    });
    const createdAt = db.byId(created.id)!.updatedAt.getTime();

    // A different Admin resolves the complaint.
    const resolver = adminPrincipal(tenantId);
    const updated = await complaints.changeStatus(resolver, created.id, {
      status: 'IN_PROGRESS',
    });

    expect(updated.status).toBe('IN_PROGRESS');
    expect(updated.actingAdminId).toBe(resolver.userId);
    // UTC timestamp is a valid ISO instant and was advanced by the change.
    expect(Number.isNaN(Date.parse(updated.updatedAt))).toBe(false);
    expect(db.byId(created.id)!.updatedAt.getTime()).toBeGreaterThan(createdAt);

    // A second transition through to Resolved is also persisted (Req 15.2, 15.3).
    const resolved = await complaints.changeStatus(resolver, created.id, {
      status: 'RESOLVED',
    });
    expect(resolved.status).toBe('RESOLVED');
    expect(db.byId(created.id)?.status).toBe('RESOLVED');
  });

  it('denies a non-Admin caller at the service layer (Req 2.6)', async () => {
    const { complaints } = buildComplaintsHarness();
    const tenantId = randomUUID();
    const clientId = randomUUID();
    const worker: AuthPrincipal = {
      userId: randomUUID(),
      tenantId,
      role: 'DELIVERY_BOY',
      clientScope: [clientId],
    };

    await expect(
      complaints.create(worker, { clientId, type: 'QUALITY' }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN_ROLE' });
  });
});
