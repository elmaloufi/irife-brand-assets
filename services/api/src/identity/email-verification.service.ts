import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';
import { EmailDeliveryService } from '../notifications/email-delivery.service.js';
import { createOpaqueToken, hashToken } from './token.util.js';

const VERIFICATION_TTL_MS = 24 * 60 * 60 * 1000;
const RESEND_COOLDOWN_MS = 60 * 1000;
const INVALID_TOKEN = {
  code: 'INVALID_OR_EXPIRED_VERIFICATION_TOKEN',
  message: 'This verification code is invalid or has expired. Request a new code.',
};

@Injectable()
export class EmailVerificationService {
  private readonly logger = new Logger(EmailVerificationService.name);

  constructor(private readonly prisma: PrismaService, private readonly email: EmailDeliveryService) {}

  async getStatus(userId: string): Promise<{ verified: boolean; verifiedAt: Date | null }> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { status: true, emailVerifiedAt: true },
    });
    if (!user || user.status !== 'ACTIVE') {
      return { verified: false, verifiedAt: null };
    }
    return { verified: user.emailVerifiedAt !== null, verifiedAt: user.emailVerifiedAt };
  }

  async requestVerification(userId: string): Promise<{ accepted: true }> {
    const token = createOpaqueToken();
    const action = await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "User" WHERE "id" = ${userId}::uuid FOR UPDATE`;
      const user = await tx.user.findUnique({
        where: { id: userId },
        select: { id: true, email: true, status: true, emailVerifiedAt: true },
      });
      if (!user || user.status !== 'ACTIVE' || user.emailVerifiedAt) return null;

      const hourlyRequests = await tx.identityActionToken.count({
        where: { userId, type: 'EMAIL_VERIFICATION', createdAt: { gte: new Date(nowForCooldown() - 60 * 60 * 1000) } },
      });
      if (hourlyRequests >= 3) return null;

      const previous = await tx.identityActionToken.findFirst({
        where: { userId, type: 'EMAIL_VERIFICATION' },
        orderBy: { createdAt: 'desc' },
        select: { createdAt: true },
      });
      const now = new Date();
      if (previous && now.getTime() - previous.createdAt.getTime() < RESEND_COOLDOWN_MS) {
        return null;
      }

      await tx.identityActionToken.updateMany({
        where: { userId, type: 'EMAIL_VERIFICATION', consumedAt: null },
        data: { consumedAt: now },
      });
      const created = await tx.identityActionToken.create({
        data: {
          userId,
          tokenHash: hashToken(token),
          type: 'EMAIL_VERIFICATION',
          expiresAt: new Date(now.getTime() + VERIFICATION_TTL_MS),
        },
        select: { id: true },
      });
      return { id: created.id, email: user.email };
    });

    if (action) {
      try {
        await this.email.deliverEmailVerificationCode(action.email, token);
      } catch {
        await this.prisma.identityActionToken.updateMany({
          where: { id: action.id, type: 'EMAIL_VERIFICATION', consumedAt: null },
          data: { consumedAt: new Date() },
        }).catch(() => undefined);
        this.logger.error('An email verification message could not be delivered.');
      }
    }
    return { accepted: true };
  }

  async confirmVerification(token: string): Promise<{ verified: true }> {
    const action = await this.prisma.identityActionToken.findUnique({
      where: { tokenHash: hashToken(token) },
      include: { user: { select: { id: true, status: true, emailVerifiedAt: true } } },
    });
    const precheckTime = new Date();
    if (
      !action ||
      action.type !== 'EMAIL_VERIFICATION' ||
      action.consumedAt ||
      action.expiresAt <= precheckTime ||
      action.user.status !== 'ACTIVE' ||
      action.user.emailVerifiedAt
    ) {
      throw new BadRequestException(INVALID_TOKEN);
    }

    await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "User" WHERE "id" = ${action.user.id}::uuid FOR UPDATE`;
      const user = await tx.user.findUnique({
        where: { id: action.user.id },
        select: { status: true, emailVerifiedAt: true },
      });
      const now = new Date();
      if (!user || user.status !== 'ACTIVE' || user.emailVerifiedAt) {
        throw new BadRequestException(INVALID_TOKEN);
      }
      const consumed = await tx.identityActionToken.updateMany({
        where: {
          id: action.id,
          userId: action.user.id,
          type: 'EMAIL_VERIFICATION',
          consumedAt: null,
          expiresAt: { gt: now },
        },
        data: { consumedAt: now },
      });
      if (consumed.count !== 1) throw new BadRequestException(INVALID_TOKEN);
      await tx.user.update({
        where: { id: action.user.id },
        data: { emailVerifiedAt: now },
      });
      await tx.identityActionToken.updateMany({
        where: {
          userId: action.user.id,
          type: 'EMAIL_VERIFICATION',
          consumedAt: null,
        },
        data: { consumedAt: now },
      });
    });
    return { verified: true };
  }
}
