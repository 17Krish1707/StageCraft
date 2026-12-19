import crypto from 'node:crypto';
import { env } from '../../config/env.js';
import { prisma } from '../../config/prisma.js';
import { AppError } from '../../shared/errors.js';
import { signAccessToken, type AuthResponse } from './auth.service.js';

export interface IssuedRefreshSession {
  rawRefreshToken: string;
  expiresAt: Date;
  familyId: string;
}

interface LockedSessionRow {
  id: string;
  user_id: string;
  family_id: string;
  expires_at: Date;
  revoked_at: Date | null;
  replaced_by_id: string | null;
  is_expired: boolean;
}

export function generateOpaqueRefreshToken(): string {
  return crypto.randomBytes(48).toString('base64url');
}

export function hashRefreshToken(rawToken: string): string {
  return crypto.createHash('sha256').update(rawToken).digest('hex');
}

function computeRefreshExpiry(): Date {
  const ttlMs = env.REFRESH_TOKEN_TTL_DAYS * 24 * 60 * 60 * 1000;
  return new Date(Date.now() + ttlMs);
}

export async function createRefreshSession(userId: string): Promise<IssuedRefreshSession> {
  const rawRefreshToken = generateOpaqueRefreshToken();
  const tokenHash = hashRefreshToken(rawRefreshToken);
  const familyId = crypto.randomUUID();
  const expiresAt = computeRefreshExpiry();

  await prisma.refreshSession.create({
    data: {
      userId,
      tokenHash,
      familyId,
      expiresAt,
    },
  });

  return {
    rawRefreshToken,
    expiresAt,
    familyId,
  };
}

export async function rotateRefreshSession(rawToken: string): Promise<{
  auth: AuthResponse;
  rawRefreshToken: string;
  expiresAt: Date;
}> {
  const presentedHash = hashRefreshToken(rawToken);
  const nextRawToken = generateOpaqueRefreshToken();
  const nextHash = hashRefreshToken(nextRawToken);
  const nextExpiresAt = computeRefreshExpiry();

  const txResult = await prisma.$transaction(async (tx) => {
    const rows = await tx.$queryRaw<LockedSessionRow[]>`
      SELECT
        id,
        user_id,
        family_id,
        expires_at,
        revoked_at,
        replaced_by_id,
        (expires_at <= NOW()) AS is_expired
      FROM refresh_sessions
      WHERE token_hash = ${presentedHash}
      FOR UPDATE
    `;

    const current = rows[0];
    if (!current) {
      return { outcome: 'NOT_FOUND' as const };
    }

    // Previously consumed token reused: revoke the entire token family and commit that revocation.
    if (current.replaced_by_id !== null) {
      await tx.$executeRaw`
        UPDATE refresh_sessions
        SET revoked_at = COALESCE(revoked_at, NOW())
        WHERE family_id = ${current.family_id}::uuid
      `;
      return { outcome: 'REUSED' as const };
    }

    if (current.revoked_at !== null) {
      return { outcome: 'REVOKED' as const };
    }

    if (current.is_expired) {
      return { outcome: 'EXPIRED' as const };
    }

    const replacement = await tx.refreshSession.create({
      data: {
        userId: current.user_id,
        tokenHash: nextHash,
        familyId: current.family_id,
        expiresAt: nextExpiresAt,
      },
      select: {
        id: true,
        expiresAt: true,
      },
    });

    await tx.$executeRaw`
      UPDATE refresh_sessions
      SET revoked_at = NOW(), replaced_by_id = ${replacement.id}::uuid
      WHERE id = ${current.id}::uuid
    `;

    const user = await tx.user.findUnique({
      where: { id: current.user_id },
      select: {
        id: true,
        email: true,
        name: true,
        role: true,
        createdAt: true,
      },
    });

    if (!user) {
      return { outcome: 'USER_MISSING' as const };
    }

    return {
      outcome: 'ROTATED' as const,
      user,
      expiresAt: replacement.expiresAt,
    };
  });

  if (txResult.outcome === 'NOT_FOUND') {
    throw new AppError(401, 'INVALID_REFRESH_TOKEN', 'Invalid refresh token.');
  }
  if (txResult.outcome === 'REUSED') {
    throw new AppError(401, 'REFRESH_TOKEN_REUSED', 'Refresh token reuse detected. Session family revoked.');
  }
  if (txResult.outcome === 'REVOKED') {
    throw new AppError(401, 'REFRESH_TOKEN_REVOKED', 'Refresh session has been revoked.');
  }
  if (txResult.outcome === 'EXPIRED') {
    throw new AppError(401, 'REFRESH_TOKEN_EXPIRED', 'Refresh session has expired.');
  }
  if (txResult.outcome === 'USER_MISSING') {
    throw new AppError(401, 'UNAUTHORIZED', 'Authenticated user no longer exists.');
  }

  const accessToken = signAccessToken(txResult.user.id, txResult.user.role);

  return {
    auth: {
      accessToken,
      tokenType: 'Bearer',
      expiresIn: env.JWT_ACCESS_EXPIRES_IN,
      user: txResult.user,
    },
    rawRefreshToken: nextRawToken,
    expiresAt: txResult.expiresAt,
  };
}

export async function revokeRefreshSessionByToken(rawToken: string | undefined): Promise<void> {
  if (!rawToken) {
    return;
  }

  const tokenHash = hashRefreshToken(rawToken);

  await prisma.$transaction(async (tx) => {
    const rows = await tx.$queryRaw<Array<{ family_id: string }>>`
      SELECT family_id
      FROM refresh_sessions
      WHERE token_hash = ${tokenHash}
      FOR UPDATE
    `;

    const current = rows[0];
    if (!current) {
      return;
    }

    await tx.$executeRaw`
      UPDATE refresh_sessions
      SET revoked_at = COALESCE(revoked_at, NOW())
      WHERE family_id = ${current.family_id}::uuid
    `;
  });
}
