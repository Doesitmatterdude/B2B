import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';

/** Roles recognised by the auth layer (mirrors @bls/shared Role). */
export type AuthRole = 'ADMIN' | 'DELIVERY_BOY' | 'TAGGER' | 'PACKER';

/**
 * The authenticated principal resolved from a credential. Carries everything the
 * token service needs to mint an access token whose claims drive RBAC and
 * two-axis RLS (tenant + worker client scope).
 */
export interface AuthPrincipal {
  userId: string;
  tenantId: string;
  role: AuthRole;
  /** Authorized client ids for Worker roles (empty/undefined for Admin). */
  clientScope?: string[];
}

/**
 * An Admin record needed to verify a password, including the stored Argon2id
 * hash (Req 1.7). Returned only to the auth service, never leaves it.
 */
export interface AdminCredential extends AuthPrincipal {
  passwordHash: string;
}

/**
 * User-lookup port for authentication. Authentication necessarily reads the
 * `User` table BEFORE any tenant context exists, so the production
 * implementation runs as a privileged (RLS-bypassing) connection role; defining
 * a port keeps the token/OTP/auth services testable with deterministic fakes.
 */
export interface AuthUserLookup {
  /** Resolve an active Admin by email, or null when absent/inactive. */
  findAdminByEmail(email: string): Promise<AdminCredential | null>;
  /** Resolve an active Worker by (normalized) phone, or null. */
  findWorkerByPhone(phone: string): Promise<AuthPrincipal | null>;
}

/** DI token for the {@link AuthUserLookup} port. */
export const AUTH_USER_LOOKUP = Symbol('AUTH_USER_LOOKUP');

/**
 * Production {@link AuthUserLookup} backed by Prisma.
 *
 * NOTE: these reads happen pre-authentication (no tenant/client context), so the
 * deployment binds the API's auth path to a DB role permitted to read `User`
 * (e.g. a BYPASSRLS-capable connection); see design "Tenant Isolation & RLS".
 * Worker client-scope assignment resolution is completed by the tenancy module
 * (task 5.2); until then workers carry an empty client scope in the token.
 */
@Injectable()
export class PrismaAuthUserLookup implements AuthUserLookup {
  constructor(private readonly prisma: PrismaService) {}

  async findAdminByEmail(email: string): Promise<AdminCredential | null> {
    const user = await this.prisma.user.findFirst({
      where: { email, role: 'ADMIN', isActive: true },
      select: {
        id: true,
        tenantId: true,
        role: true,
        passwordHash: true,
      },
    });
    if (!user || !user.passwordHash) return null;
    return {
      userId: user.id,
      tenantId: user.tenantId,
      role: 'ADMIN',
      passwordHash: user.passwordHash,
    };
  }

  async findWorkerByPhone(phone: string): Promise<AuthPrincipal | null> {
    const user = await this.prisma.user.findFirst({
      where: { phone, isActive: true, role: { not: 'ADMIN' } },
      select: { id: true, tenantId: true, role: true },
    });
    if (!user) return null;
    return {
      userId: user.id,
      tenantId: user.tenantId,
      role: user.role as AuthRole,
      clientScope: [],
    };
  }
}
