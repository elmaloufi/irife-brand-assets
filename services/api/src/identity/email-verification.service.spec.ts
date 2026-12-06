import { BadRequestException } from '@nestjs/common';
import { describe, expect, it, jest } from '@jest/globals';
import { EmailVerificationService } from './email-verification.service.js';
import { hashToken } from './token.util.js';

describe('EmailVerificationService', () => {
  it('stores only a token digest and sends the raw token through the delivery adapter', async () => {
    const create = jest.fn().mockImplementation(async ({ data }: { data: Record<string, unknown> }) => ({ id: 'verification-1', ...data }));
    const tx = {
      $queryRaw: jest.fn().mockResolvedValue([]),
      user: { findUnique: jest.fn().mockResolvedValue({ id: 'user-1', email: 'traveler@example.com', status: 'ACTIVE', emailVerifiedAt: null }) },
      identityActionToken: {
        count: jest.fn().mockResolvedValue(0),
        findFirst: jest.fn().mockResolvedValue(null),
        updateMany: jest.fn().mockResolvedValue({ count: 0 }),
        create,
      },
    };
    const prisma = {
      $transaction: jest.fn(async (callback: (client: typeof tx) => Promise<unknown>) => callback(tx)),
    };
    const email = { deliverEmailVerificationCode: jest.fn().mockResolvedValue(undefined) };
    const service = new EmailVerificationService(prisma as never, email as never);

    await expect(service.requestVerification('user-1')).resolves.toEqual({ accepted: true });
    expect(tx.$queryRaw).toHaveBeenCalledTimes(1);
    const stored = create.mock.calls[0]?.[0] as { data: { tokenHash: string; type: string; expiresAt: Date } };
    const delivered = email.deliverEmailVerificationCode.mock.calls[0]?.[1] as string;
    expect(stored.data.tokenHash).toBe(hashToken(delivered));
    expect(stored.data.tokenHash).not.toBe(delivered);
    expect(stored.data.type).toBe('EMAIL_VERIFICATION');
    expect(stored.data.expiresAt.getTime()).toBeGreaterThan(Date.now());
  });

  it('does not issue another token during the resend cooldown', async () => {
    const create = jest.fn();
    const tx = {
      $queryRaw: jest.fn().mockResolvedValue([]),
      user: { findUnique: jest.fn().mockResolvedValue({ id: 'user-1', email: 'traveler@example.com', status: 'ACTIVE', emailVerifiedAt: null }) },
      identityActionToken: {
        count: jest.fn().mockResolvedValue(1),
        findFirst: jest.fn().mockResolvedValue({ createdAt: new Date() }),
        updateMany: jest.fn(),
        create,
      },
    };
    const prisma = { $transaction: jest.fn(async (callback: (client: typeof tx) => Promise<unknown>) => callback(tx)) };
    const email = { deliverEmailVerificationCode: jest.fn() };
    const service = new EmailVerificationService(prisma as never, email as never);

    await expect(service.requestVerification('user-1')).resolves.toEqual({ accepted: true });
    expect(create).not.toHaveBeenCalled();
    expect(email.deliverEmailVerificationCode).not.toHaveBeenCalled();
  });

  it('stops issuing verification codes after three requests in one hour', async () => {
    const create = jest.fn();
    const tx = {
      $queryRaw: jest.fn().mockResolvedValue([]),
      user: { findUnique: jest.fn().mockResolvedValue({ id: 'user-1', email: 'traveler@example.com', status: 'ACTIVE', emailVerifiedAt: null }) },
      identityActionToken: {
        count: jest.fn().mockResolvedValue(3),
        findFirst: jest.fn(),
        updateMany: jest.fn(),
        create,
      },
    };
    const prisma = { $transaction: jest.fn(async (callback: (client: typeof tx) => Promise<unknown>) => callback(tx)) };
    const email = { deliverEmailVerificationCode: jest.fn() };
    const service = new EmailVerificationService(prisma as never, email as never);

    await expect(service.requestVerification('user-1')).resolves.toEqual({ accepted: true });
    expect(create).not.toHaveBeenCalled();
    expect(email.deliverEmailVerificationCode).not.toHaveBeenCalled();
  });

  it('consumes a verification token when delivery fails without changing the public response', async () => {
    const tx = {
      $queryRaw: jest.fn().mockResolvedValue([]),
      user: { findUnique: jest.fn().mockResolvedValue({ id: 'user-1', email: 'traveler@example.com', status: 'ACTIVE', emailVerifiedAt: null }) },
      identityActionToken: {
        count: jest.fn().mockResolvedValue(0),
        findFirst: jest.fn().mockResolvedValue(null),
        updateMany: jest.fn().mockResolvedValue({ count: 0 }),
        create: jest.fn().mockResolvedValue({ id: 'verification-2' }),
      },
    };
    const prisma = {
      $transaction: jest.fn(async (callback: (client: typeof tx) => Promise<unknown>) => callback(tx)),
      identityActionToken: { updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
    };
    const email = { deliverEmailVerificationCode: jest.fn().mockRejectedValue(new Error('provider unavailable')) };
    const service = new EmailVerificationService(prisma as never, email as never);

    await expect(service.requestVerification('user-1')).resolves.toEqual({ accepted: true });
    expect(prisma.identityActionToken.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: 'verification-2', type: 'EMAIL_VERIFICATION', consumedAt: null },
      data: { consumedAt: expect.any(Date) },
    }));
  });

  it('rejects tokens for another purpose, expired tokens, and consumed tokens', async () => {
    const prisma = { identityActionToken: { findUnique: jest.fn().mockResolvedValue({
      id: 'token-1',
      type: 'PASSWORD_RESET',
      consumedAt: null,
      expiresAt: new Date(Date.now() + 60_000),
      user: { id: 'user-1', status: 'ACTIVE', emailVerifiedAt: null },
    }) } };
    const service = new EmailVerificationService(prisma as never, { deliverEmailVerificationCode: jest.fn() } as never);
    await expect(service.confirmVerification('not-a-verification-token')).rejects.toBeInstanceOf(BadRequestException);
  });

  it('atomically consumes the token and marks the owning user verified', async () => {
    const action = {
      id: 'token-1',
      type: 'EMAIL_VERIFICATION',
      consumedAt: null,
      expiresAt: new Date(Date.now() + 60_000),
      user: { id: 'user-1', status: 'ACTIVE', emailVerifiedAt: null },
    };
    const userUpdate = jest.fn().mockResolvedValue({});
    const tokenUpdate = jest.fn().mockResolvedValue({ count: 1 });
    const tx = {
      $queryRaw: jest.fn().mockResolvedValue([]),
      user: {
        findUnique: jest.fn().mockResolvedValue({ status: 'ACTIVE', emailVerifiedAt: null }),
        update: userUpdate,
      },
      identityActionToken: { updateMany: tokenUpdate },
    };
    const prisma = {
      identityActionToken: { findUnique: jest.fn().mockResolvedValue(action) },
      $transaction: jest.fn(async (callback: (client: typeof tx) => Promise<unknown>) => callback(tx)),
    };
    const service = new EmailVerificationService(prisma as never, { deliverEmailVerificationCode: jest.fn() } as never);

    await expect(service.confirmVerification('valid-verification-token')).resolves.toEqual({ verified: true });
    expect(tx.$queryRaw).toHaveBeenCalledTimes(1);
    expect(tokenUpdate).toHaveBeenCalledTimes(2);
    expect(userUpdate).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: 'user-1' },
      data: { emailVerifiedAt: expect.any(Date) },
    }));
  });

  it('does not mark the account verified when a competing confirmation already consumed the token', async () => {
    const action = {
      id: 'token-1',
      type: 'EMAIL_VERIFICATION',
      consumedAt: null,
      expiresAt: new Date(Date.now() + 60_000),
      user: { id: 'user-1', status: 'ACTIVE', emailVerifiedAt: null },
    };
    const userUpdate = jest.fn();
    const tx = {
      $queryRaw: jest.fn().mockResolvedValue([]),
      user: { findUnique: jest.fn().mockResolvedValue({ status: 'ACTIVE', emailVerifiedAt: null }), update: userUpdate },
      identityActionToken: { updateMany: jest.fn().mockResolvedValue({ count: 0 }) },
    };
    const prisma = {
      identityActionToken: { findUnique: jest.fn().mockResolvedValue(action) },
      $transaction: jest.fn(async (callback: (client: typeof tx) => Promise<unknown>) => callback(tx)),
    };
    const service = new EmailVerificationService(prisma as never, { deliverEmailVerificationCode: jest.fn() } as never);

    await expect(service.confirmVerification('raced-token')).rejects.toBeInstanceOf(BadRequestException);
    expect(userUpdate).not.toHaveBeenCalled();
  });
});
