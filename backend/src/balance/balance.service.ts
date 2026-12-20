import {
  Injectable,
  BadRequestException,
  ForbiddenException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Prisma } from '../../generated/prisma/client';
import { TransactionKind } from '../../generated/prisma/enums';
import { PrismaService } from '../prisma.service';
import { AirtableService } from '../airtable/airtable.service';
import { debugLog } from '../utils/debug-log';
import { isAgedOut } from '../utils/age';

@Injectable()
export class BalanceService {
  constructor(
    private prisma: PrismaService,
    private configService: ConfigService,
    private airtableService: AirtableService,
  ) {}

  // Whether this user may spend hours right now (shop items and event
  // tickets). An admin can disable the shop globally; whitelisted users keep
  // access.
  async getShopAccess(userId: number): Promise<{ open: boolean }> {
    const settings = await this.prisma.globalSettings.findUnique({
      where: { id: 'global' },
      select: { shopDisabled: true, shopWhitelist: true },
    });
    const open =
      !settings?.shopDisabled ||
      (settings.shopWhitelist ?? []).includes(userId);
    return { open };
  }

  async assertShopOpen(userId: number) {
    if (!(await this.getShopAccess(userId)).open) {
      throw new ForbiddenException(
        'The shop is currently closed. Please check back later.',
      );
    }
  }

  async getUserBalance(userId: number, client?: Prisma.TransactionClient) {
    const db = client ?? this.prisma;

    const totalApprovedHours = await db.project.aggregate({
      where: { userId, deletedAt: null },
      _sum: { approvedHours: true },
    });

    const totalSpent = await db.transaction.aggregate({
      where: { userId, refundedAt: null },
      _sum: { cost: true },
    });

    const approved = totalApprovedHours._sum.approvedHours ?? 0;
    const spent = totalSpent._sum.cost ?? 0;
    const balance = Math.round((approved - spent) * 10) / 10;

    return {
      totalApprovedHours: approved,
      totalSpent: spent,
      balance,
    };
  }

  // Atomic spend: row-locks the user, re-checks balance and any caller-supplied
  // preCheck under the lock, then writes one Transaction per unit. Prevents
  // concurrent purchases from both passing a stale balance check.
  async processPurchase(params: {
    userId: number;
    cost: number;
    kind: TransactionKind;
    itemDescription: string;
    itemId?: number | null;
    variantId?: number | null;
    eventId?: number | null;
    quantity?: number;
    enforceBalance?: boolean;
    preCheck?: (tx: Prisma.TransactionClient) => Promise<void>;
    orderNotes?: string | null;
  }) {
    const {
      userId,
      cost,
      kind,
      itemDescription,
      itemId = null,
      variantId = null,
      eventId = null,
      quantity = 1,
      enforceBalance = true,
      preCheck,
      orderNotes = null,
    } = params;

    if (quantity < 1) {
      throw new BadRequestException('Quantity must be at least 1');
    }

    const totalCost = cost * quantity;

    const { lastTxn, createdIds } = await this.prisma.$transaction(
      async (tx) => {
        await tx.$queryRaw`SELECT 1 FROM users WHERE user_id = ${userId} FOR UPDATE`;

        if (preCheck) {
          await preCheck(tx);
        }

        if (enforceBalance) {
          const { balance } = await this.getUserBalance(userId, tx);
          if (balance < totalCost) {
            throw new BadRequestException(
              `Insufficient balance. You have ${balance} hours but this costs ${totalCost} hours.`,
            );
          }
        }

        const data = {
          userId,
          kind,
          itemId,
          variantId,
          eventId,
          itemDescription,
          cost,
          orderNotes,
        };

        const ids: number[] = [];
        let last: Prisma.TransactionGetPayload<{
          omit: { airtableRecId: true };
          include: { item: true; variant: true };
        }> = null;
        for (let i = 0; i < quantity; i++) {
          last = await tx.transaction.create({
            data,
            omit: { airtableRecId: true },
            include: {
              item: true,
              variant: true,
            },
          });
          ids.push(last.transactionId);
        }
        return { lastTxn: last, createdIds: ids };
      },
    );

    // Mirror to Airtable only after the db commit; fire-and-forget so a slow
    // or failing sync never blocks the purchase (the hourly sweep heals gaps).
    for (const id of createdIds) {
      void this.airtableService
        .syncTransaction(id)
        .catch((err) =>
          console.error(`[Balance] Airtable txn sync failed for ${id}:`, err),
        );
    }

    return lastTxn;
  }

  async verifyEligibility(
    userId: number,
    context: string,
    ineligibleMessage = 'You must be verified eligible to complete this action',
    opts?: { allowAgedOut?: boolean },
  ): Promise<void> {
    const user = await this.prisma.user.findUnique({
      where: { userId },
      select: { email: true, birthday: true, ageOverride: true },
    });

    if (!user || !user.email) {
      throw new BadRequestException('User email not found');
    }

    // Hack Club identity eligibility ends at 19, so the external check would
    // hard-fail for every aged-out user. Contexts that grandfather them in
    // (shipping pre-existing projects, spending their balance) skip it; their
    // hours were already earned and approved under the old regime.
    if (opts?.allowAgedOut && isAgedOut(user.birthday, user.ageOverride)) {
      debugLog(
        `[${context}] User ${userId} has aged out of Hack Club — skipping IDV check (grandfathered)`,
      );
      return;
    }

    const externalApiBaseUrl = this.configService.get<string>(
      'EXTERNAL_VERIFICATION_API_URL',
      'https://identity.hackclub.com/api/external',
    );
    const checkUrl = `${externalApiBaseUrl}/check?email=${encodeURIComponent(user.email)}`;

    try {
      const verificationResponse = await fetch(checkUrl);

      if (!verificationResponse.ok) {
        const errorText = await verificationResponse
          .text()
          .catch(() => 'Unable to read response');
        console.error(
          `[${context}] Verification API returned non-OK status: ${verificationResponse.status}, response: ${errorText}`,
        );
        throw new BadRequestException(
          'Failed to verify eligibility. Please try again later.',
        );
      }

      const verificationData = (await verificationResponse.json()) as {
        result?: string;
      };

      if (verificationData.result !== 'verified_eligible') {
        debugLog(
          `[${context}] User ${userId} (${user.email}) is not verified_eligible. Result: ${verificationData.result}`,
        );
        throw new BadRequestException(ineligibleMessage);
      }

      debugLog(`[${context}] User ${userId} verification check passed`);
    } catch (error) {
      if (error instanceof BadRequestException) {
        throw error;
      }
      console.error(
        `[${context}] Error checking verification status for user ${userId}:`,
        error,
      );
      throw new BadRequestException(
        'Failed to verify eligibility. Please try again later.',
      );
    }
  }
}
