import { Injectable, HttpException, HttpStatus } from '@nestjs/common';
import { Prisma } from '../../generated/prisma/client';
import { PrismaService } from '../prisma.service';
import { resolveAttachmentUrl } from './resolve-cdn-url';
import {
  AUDIT_ACTIONS,
  SYSTEM_ACTOR_ID,
} from '../submission-approval/audit-actions';

interface AirtableRecord {
  id: string;
  fields: Record<string, unknown>;
}

interface AirtableRecordsResponse {
  records?: AirtableRecord[];
}

@Injectable()
export class AirtableService {
  constructor(private prisma: PrismaService) {}
  private readonly pendingPreAuthSyncs = new Map<
    string,
    { promise: Promise<void>; createdAt: number }
  >();
  private static readonly PENDING_SYNC_TTL_MS = 30_000;
  private readonly AIRTABLE_API_KEY = process.env.YSWS_AIRTABLE_API_KEY;
  private readonly YSWS_BASE_ID = process.env.YSWS_BASE_ID;
  private readonly APPROVED_PROJECTS_TABLE_ID =
    process.env.YSWS_APPROVED_PROJECTS_TABLE_ID;
  private readonly USERS_TABLE_ID = process.env.YSWS_USERS_TABLE_ID;
  private readonly TRANSACTIONS_TABLE_ID =
    process.env.YSWS_TRANSACTIONS_TABLE_ID;

  // async createYSWSSubmission(data: {
  //   user: {
  //     firstName: string;
  //     lastName: string;
  //     email: string;
  //     birthday: Date;
  //     addressLine1: string;
  //     addressLine2?: string;
  //     city: string;
  //     state: string;
  //     country: string;
  //     zipCode: string;
  //   };
  //   project: {
  //     projectTitle: string;
  //     description: string;
  //     playableUrl: string;
  //     repoUrl: string;
  //     screenshotUrl: string;
  //     nowHackatimeHours: number;
  //     nowHackatimeProjects: string[];
  //   };
  //   submission: {
  //     description: string;
  //     playableUrl: string;
  //     repoUrl: string;
  //     screenshotUrl: string;
  //   };
  // }): Promise<{ recordId: string }> {
  //   if (!this.AIRTABLE_API_KEY) {
  //     throw new HttpException(
  //       'Airtable API key not configured',
  //       HttpStatus.INTERNAL_SERVER_ERROR,
  //     );
  //   }

  //   try {
  //     const fields = {
  //       'First Name': data.user.firstName,
  //       'Last Name': data.user.lastName,
  //       'Email': data.user.email,
  //       'Birthday': data.user.birthday.toISOString().split('T')[0],
  //       'Address (Line 1)': data.user.addressLine1,
  //       'Address (Line 2)': data.user.addressLine2 || '',
  //       'City': data.user.city,
  //       'State / Province': data.user.state,
  //       'Country': data.user.country,
  //       'ZIP / Postal Code': data.user.zipCode,
  //       'Code URL': data.project.repoUrl,
  //       'Playable URL': data.project.playableUrl,
  //       'Description': data.project.description,
  //       'Screenshot': [
  //         {
  //           url: data.project.screenshotUrl,
  //           filename: `screenshot-${Date.now()}.png`
  //         }
  //       ],
  //       'Optional - Override Hours Spent': data.project.nowHackatimeHours,
  //       'Hackatime Projects': data.project.nowHackatimeProjects.join(', '),
  //       'Automation - First Submitted At': new Date().toISOString(),
  //       'Automation - Submit to Unified YSWS': true,
  //     };

  //     const response = await fetch(
  //       `https://api.airtable.com/v0/${this.BASE_ID}/${this.YSWS_TABLE_ID}`,
  //       {
  //         method: 'POST',
  //         headers: {
  //           Authorization: `Bearer ${this.AIRTABLE_API_KEY}`,
  //           'Content-Type': 'application/json',
  //         },
  //         body: JSON.stringify({
  //           records: [
  //             {
  //               fields,
  //             },
  //           ],
  //         }),
  //       },
  //     );

  //     if (!response.ok) {
  //       const errorData = await response.json();
  //       console.error('Airtable API error:', errorData);
  //       throw new HttpException(
  //         'Failed to create YSWS submission record',
  //         response.status || HttpStatus.BAD_REQUEST,
  //       );
  //     }

  //     const result = await response.json();
  //     return { recordId: result.records[0].id };
  //   } catch (error) {
  //     console.error('Error creating YSWS submission:', error);
  //     if (error instanceof HttpException) {
  //       throw error;
  //     }
  //     throw new HttpException(
  //       'Internal server error',
  //       HttpStatus.INTERNAL_SERVER_ERROR,
  //     );
  //   }
  // }

  // async updateYSWSSubmission(recordId: string, data: {
  //   approvedHours?: number;
  //   hoursJustification?: string;
  //   status?: string;
  // }): Promise<void> {
  //   if (!this.AIRTABLE_API_KEY) {
  //     throw new HttpException(
  //       'Airtable API key not configured',
  //       HttpStatus.INTERNAL_SERVER_ERROR,
  //     );
  //   }

  //   try {
  //     const fields: any = {};

  //     if (data.approvedHours !== undefined) {
  //       fields['Optional - Override Hours Spent'] = data.approvedHours;
  //     }

  //     if (data.hoursJustification !== undefined) {
  //       fields['Optional - Override Hours Spent Justification'] = data.hoursJustification;
  //     }

  //     const response = await fetch(
  //       `https://api.airtable.com/v0/${this.BASE_ID}/${this.YSWS_TABLE_ID}/${recordId}`,
  //       {
  //         method: 'PATCH',
  //         headers: {
  //           Authorization: `Bearer ${this.AIRTABLE_API_KEY}`,
  //           'Content-Type': 'application/json',
  //         },
  //         body: JSON.stringify({
  //           fields,
  //         }),
  //       },
  //     );

  //     if (!response.ok) {
  //       const errorData = await response.json();
  //       console.error('Airtable update error:', errorData);
  //       throw new HttpException(
  //         'Failed to update YSWS submission record',
  //         response.status || HttpStatus.BAD_REQUEST,
  //       );
  //     }
  //   } catch (error) {
  //     console.error('Error updating YSWS submission:', error);
  //     if (error instanceof HttpException) {
  //       throw error;
  //     }
  //     throw new HttpException(
  //       'Internal server error',
  //       HttpStatus.INTERNAL_SERVER_ERROR,
  //     );
  //   }
  // }

  private async computeUserStats(userId: number): Promise<{
    approvedHours: number;
    hoursInReview: number;
    unsubmittedHours: number;
    chosenEventSlug: string | null;
    country: string | null;
    slackUserId: string | null;
    slackUsername: string | null;
    birthday: Date | null;
  }> {
    const [
      approvedAgg,
      unsubmittedAgg,
      hoursInReviewResult,
      pinnedEvent,
      userProfile,
    ] = await Promise.all([
      this.prisma.project.aggregate({
        where: { userId, deletedAt: null },
        _sum: { approvedHours: true },
      }),
      this.prisma.project.aggregate({
        where: { userId, deletedAt: null, submissions: { none: {} } },
        _sum: { nowHackatimeHours: true },
      }),
      // A project counts as in-review when its latest submission isn't fully
      // finalized: approval still pending, OR fraud review still pending
      // (joe_fraud_passed unset) — except when the submission is rejected,
      // which is terminal regardless of the fraud gate. Unlike
      // MetricsService.computeReviewHours (reviewer workload, so reviewer
      // gate only), this intentionally counts reviewer-approved projects
      // still awaiting Joe's fraud verdict. Scoped to this user.
      this.prisma.$queryRaw<Array<{ total_hours: number }>>`
          SELECT COALESCE(SUM(p.now_hackatime_hours), 0) as total_hours
          FROM projects p
          WHERE p.user_id = ${userId}
            AND p.deleted_at IS NULL
            AND EXISTS (
              SELECT 1 FROM submissions s
              WHERE s.project_id = p.project_id
                AND (
                  s.approval_status = 'pending'
                  OR (
                    p.joe_fraud_passed IS NULL
                    AND s.approval_status != 'rejected'
                  )
                )
                AND s.created_at = (
                  SELECT MAX(s2.created_at) FROM submissions s2
                  WHERE s2.project_id = p.project_id
                )
            )
        `,
      this.prisma.pinnedEvent.findUnique({
        where: { userId },
        include: { event: { select: { slug: true } } },
      }),
      this.prisma.user.findUnique({
        where: { userId },
        select: {
          country: true,
          slackUserId: true,
          slackUsername: true,
          birthday: true,
        },
      }),
    ]);

    return {
      approvedHours:
        Math.round((approvedAgg._sum.approvedHours ?? 0) * 10) / 10,
      hoursInReview:
        Math.round(Number(hoursInReviewResult[0]?.total_hours ?? 0) * 10) / 10,
      unsubmittedHours:
        Math.round((unsubmittedAgg._sum.nowHackatimeHours ?? 0) * 10) / 10,
      chosenEventSlug: pinnedEvent?.event?.slug ?? null,
      country: userProfile?.country ?? null,
      slackUserId: userProfile?.slackUserId ?? null,
      slackUsername: userProfile?.slackUsername ?? null,
      birthday: userProfile?.birthday ?? null,
    };
  }

  private statsToFields(stats: {
    approvedHours: number;
    hoursInReview: number;
    unsubmittedHours: number;
    chosenEventSlug: string | null;
    country: string | null;
    slackUserId: string | null;
    slackUsername: string | null;
    birthday: Date | null;
  }): Record<string, any> {
    return {
      'Approved Hours': stats.approvedHours,
      'Hours in Review': stats.hoursInReview,
      'Unsubmitted Hours': stats.unsubmittedHours,
      'Chosen Event': stats.chosenEventSlug ?? '',
      Country: stats.country ?? '',
      'Slack ID': stats.slackUserId ?? '',
      'Slack Username': stats.slackUsername ?? '',
      Birthday: stats.birthday
        ? stats.birthday.toISOString().split('T')[0]
        : '',
      'Last Synced At': new Date().toISOString(),
    };
  }

  /**
   * Update the Email field on a user's Airtable record after an HCA email
   * change. Prefers the stored record id; falls back to looking the record up
   * by the previous email. No-op if the record can't be located.
   */
  async updateUserEmail(
    oldEmail: string,
    newEmail: string,
    recordId?: string | null,
  ): Promise<void> {
    if (!this.AIRTABLE_API_KEY || !this.YSWS_BASE_ID || !this.USERS_TABLE_ID) {
      return;
    }

    try {
      let id = recordId ?? null;
      if (!id) {
        const record = await this.findUserRecord(oldEmail);
        id = record?.id ?? null;
      }
      if (!id) return;

      await fetch(
        `https://api.airtable.com/v0/${this.YSWS_BASE_ID}/${this.USERS_TABLE_ID}/${id}`,
        {
          method: 'PATCH',
          headers: {
            Authorization: `Bearer ${this.AIRTABLE_API_KEY}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            fields: {
              Email: newEmail,
              'Last Synced At': new Date().toISOString(),
            },
          }),
        },
      );
    } catch (error) {
      console.error('Error updating user email in Airtable:', error);
    }
  }

  private async findUserRecord(email: string): Promise<AirtableRecord | null> {
    if (!this.AIRTABLE_API_KEY || !this.YSWS_BASE_ID || !this.USERS_TABLE_ID) {
      return null;
    }

    const formula = encodeURIComponent(`{Email} = "${email}"`);
    const response = await fetch(
      `https://api.airtable.com/v0/${this.YSWS_BASE_ID}/${this.USERS_TABLE_ID}?filterByFormula=${formula}&maxRecords=1`,
      {
        headers: {
          Authorization: `Bearer ${this.AIRTABLE_API_KEY}`,
        },
      },
    );

    if (!response.ok) {
      return null;
    }

    const result = (await response.json()) as AirtableRecordsResponse;
    const record = result.records?.[0];
    return record ? { id: record.id, fields: record.fields } : null;
  }

  private cleanExpiredPendingSyncs(): void {
    const now = Date.now();
    for (const [email, entry] of this.pendingPreAuthSyncs) {
      if (now - entry.createdAt > AirtableService.PENDING_SYNC_TTL_MS) {
        this.pendingPreAuthSyncs.delete(email);
      }
    }
  }

  async syncPreAuthSignUp(email: string): Promise<void> {
    this.cleanExpiredPendingSyncs();
    const promise = this._syncPreAuthSignUp(email);
    this.pendingPreAuthSyncs.set(email, { promise, createdAt: Date.now() });
    void promise.finally(() => this.pendingPreAuthSyncs.delete(email));
    return promise;
  }

  private async _syncPreAuthSignUp(email: string): Promise<void> {
    if (!this.AIRTABLE_API_KEY || !this.YSWS_BASE_ID || !this.USERS_TABLE_ID) {
      return;
    }

    const fieldName = 'Loops - horizonsSignUpAt';
    const now = new Date().toISOString().split('T')[0];

    try {
      const existingRecord = await this.findUserRecord(email);

      if (existingRecord) {
        if (!existingRecord.fields[fieldName]) {
          await fetch(
            `https://api.airtable.com/v0/${this.YSWS_BASE_ID}/${this.USERS_TABLE_ID}/${existingRecord.id}`,
            {
              method: 'PATCH',
              headers: {
                Authorization: `Bearer ${this.AIRTABLE_API_KEY}`,
                'Content-Type': 'application/json',
              },
              body: JSON.stringify({
                fields: {
                  [fieldName]: now,
                  'Last Synced At': new Date().toISOString(),
                },
              }),
            },
          );
        }
      } else {
        await fetch(
          `https://api.airtable.com/v0/${this.YSWS_BASE_ID}/${this.USERS_TABLE_ID}`,
          {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${this.AIRTABLE_API_KEY}`,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({
              records: [
                {
                  fields: {
                    Email: email,
                    [fieldName]: now,
                    'Last Synced At': new Date().toISOString(),
                  },
                },
              ],
            }),
          },
        );
      }
    } catch (error) {
      console.error('Error syncing pre-auth signUp to Airtable:', error);
    }
  }

  async syncUserEvent(
    email: string,
    userId: number,
    event:
      | 'signUp'
      | 'authedWithHCA'
      | 'firstProjectCreated'
      | 'firstSubmit'
      | 'onboardingCompleted'
      | 'eventTicketPurchased',
    dateOverride?: string,
  ): Promise<void> {
    if (!this.AIRTABLE_API_KEY || !this.YSWS_BASE_ID || !this.USERS_TABLE_ID) {
      return;
    }

    const entry = this.pendingPreAuthSyncs.get(email);
    if (entry) {
      await entry.promise.catch(() => {});
    }

    const fieldMap: Record<string, string> = {
      signUp: 'Loops - horizonsSignUpAt',
      authedWithHCA: 'Loops - horizonsAuthedWithHCA',
      firstProjectCreated: 'Loops - horizonsFirstProjectCreatedAt',
      firstSubmit: 'Loops - horizonsFirstSubmitAt',
      onboardingCompleted: 'Loops - horizonsOnboardingCompletedAt',
      eventTicketPurchased: 'Loops - horizonsEventTicketPurchasedAt',
    };

    const fieldName = fieldMap[event];
    const now = dateOverride || new Date().toISOString().split('T')[0];

    try {
      let user = await this.prisma.user.findUnique({
        where: { email },
        select: { referralCode: true },
      });

      if (!user?.referralCode) {
        user = await this.prisma.user.update({
          where: { email },
          data: { referralCode: userId.toString() },
          select: { referralCode: true },
        });
      }

      let recordId: string | null = null;
      const [existingRecord, stats] = await Promise.all([
        this.findUserRecord(email),
        this.computeUserStats(userId).catch<null>(() => null),
      ]);

      if (existingRecord) {
        recordId = existingRecord.id;

        const fieldsToUpdate: Record<string, unknown> = {};
        if (!existingRecord.fields[fieldName]) {
          if (
            event === 'authedWithHCA' &&
            existingRecord.fields['Loops - horizonsSignUpAt']
          ) {
            fieldsToUpdate[fieldName] =
              existingRecord.fields['Loops - horizonsSignUpAt'];
          } else {
            fieldsToUpdate[fieldName] = now;
          }
        }
        if (!existingRecord.fields['Horizons User ID']) {
          fieldsToUpdate['Horizons User ID'] = userId;
        }
        if (user?.referralCode) {
          fieldsToUpdate['Referral Code'] = user.referralCode;
        }
        if (stats) {
          Object.assign(fieldsToUpdate, this.statsToFields(stats));
        }

        if (Object.keys(fieldsToUpdate).length > 0) {
          fieldsToUpdate['Last Synced At'] = new Date().toISOString();
          await fetch(
            `https://api.airtable.com/v0/${this.YSWS_BASE_ID}/${this.USERS_TABLE_ID}/${existingRecord.id}`,
            {
              method: 'PATCH',
              headers: {
                Authorization: `Bearer ${this.AIRTABLE_API_KEY}`,
                'Content-Type': 'application/json',
              },
              body: JSON.stringify({
                fields: fieldsToUpdate,
              }),
            },
          );
        }
      } else {
        const response = await fetch(
          `https://api.airtable.com/v0/${this.YSWS_BASE_ID}/${this.USERS_TABLE_ID}`,
          {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${this.AIRTABLE_API_KEY}`,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({
              records: [
                {
                  fields: {
                    Email: email,
                    'Horizons User ID': userId,
                    [fieldName]: now,
                    ...(user?.referralCode
                      ? { 'Referral Code': user.referralCode }
                      : {}),
                    ...(stats ? this.statsToFields(stats) : {}),
                    'Last Synced At': new Date().toISOString(),
                  },
                },
              ],
            }),
          },
        );

        if (response.ok) {
          const result = (await response.json()) as AirtableRecordsResponse;
          recordId = result.records?.[0]?.id ?? null;
        }
      }

      if (recordId) {
        await this.prisma.user.update({
          where: { email },
          data: { airtableRecId: recordId },
        });
      }
    } catch (error) {
      console.error(`Error syncing user event '${event}' to Airtable:`, error);
    }
  }

  /**
   * Push the dynamic stats fields (approved/in-review/unsubmitted hours,
   * chosen event slug) to an existing Airtable user record. No-op if the
   * record doesn't exist yet — syncUserEvent is responsible for creating it.
   * Callers should fire this whenever the underlying values change
   * (submission lifecycle, pinned event changes).
   */
  async syncUserStats(email: string): Promise<void> {
    if (!this.AIRTABLE_API_KEY || !this.YSWS_BASE_ID || !this.USERS_TABLE_ID) {
      return;
    }

    try {
      const user = await this.prisma.user.findUnique({
        where: { email },
        select: { userId: true },
      });
      if (!user) return;

      const existingRecord = await this.findUserRecord(email);
      if (!existingRecord) return;

      const stats = await this.computeUserStats(user.userId);
      await fetch(
        `https://api.airtable.com/v0/${this.YSWS_BASE_ID}/${this.USERS_TABLE_ID}/${existingRecord.id}`,
        {
          method: 'PATCH',
          headers: {
            Authorization: `Bearer ${this.AIRTABLE_API_KEY}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            fields: this.statsToFields(stats),
          }),
        },
      );
    } catch (error) {
      console.error('Error syncing user stats to Airtable:', error);
    }
  }

  /**
   * Iterate every user with an Airtable record and refresh their stats
   * fields. Used by the daily cron to fix drift for users whose stats
   * changed via paths that don't fire a live sync (e.g. Hackatime recalc).
   * Batches up to 10 records per Airtable PATCH and paces requests to stay
   * well under the 5 req/sec base limit.
   */
  async syncAllUserStats(): Promise<{
    updated: number;
    skipped: number;
    failed: number;
  }> {
    if (!this.AIRTABLE_API_KEY || !this.YSWS_BASE_ID || !this.USERS_TABLE_ID) {
      return { updated: 0, skipped: 0, failed: 0 };
    }

    const users = await this.prisma.user.findMany({
      where: { airtableRecId: { not: null } },
      select: { userId: true, airtableRecId: true },
    });

    let updated = 0;
    let skipped = 0;
    let failed = 0;
    const BATCH_SIZE = 10;

    for (let i = 0; i < users.length; i += BATCH_SIZE) {
      const chunk = users.slice(i, i + BATCH_SIZE);
      const records = await Promise.all(
        chunk.map(async (u) => {
          try {
            const stats = await this.computeUserStats(u.userId);
            return { id: u.airtableRecId, fields: this.statsToFields(stats) };
          } catch (err) {
            console.error(`Error computing stats for user ${u.userId}:`, err);
            return null;
          }
        }),
      );
      const validRecords = records.filter(
        (r): r is { id: string; fields: Record<string, any> } => r !== null,
      );
      skipped += records.length - validRecords.length;
      if (validRecords.length === 0) continue;

      try {
        const response = await fetch(
          `https://api.airtable.com/v0/${this.YSWS_BASE_ID}/${this.USERS_TABLE_ID}`,
          {
            method: 'PATCH',
            headers: {
              Authorization: `Bearer ${this.AIRTABLE_API_KEY}`,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({ records: validRecords }),
          },
        );
        if (response.ok) {
          updated += validRecords.length;
        } else {
          failed += validRecords.length;
          const errorText = await response.text().catch(() => '');
          console.error(
            `Airtable batch update failed (${response.status}):`,
            errorText,
          );
        }
      } catch (err) {
        failed += validRecords.length;
        console.error('Airtable batch update threw:', err);
      }

      // Pace batches: 5 req/sec base limit. 250ms keeps us at 4 req/sec.
      if (i + BATCH_SIZE < users.length) {
        await new Promise((resolve) => setTimeout(resolve, 250));
      }
    }

    return { updated, skipped, failed };
  }

  async createApprovedProject(data: {
    user: {
      firstName: string;
      lastName: string;
      email: string;
      birthday: Date;
      addressLine1: string;
      addressLine2?: string;
      city: string;
      state: string;
      country: string;
      zipCode: string;
    };
    project: {
      playableUrl: string;
      repoUrl: string;
      screenshotUrl: string;
      approvedHours: number;
      hoursJustification: string;
      description?: string;
      projectType?: string;
      reviewedByName?: string;
      eventSubmittedTo?: string;
      adminProjectLink?: string;
    };
  }): Promise<{ recordId: string }> {
    if (!this.AIRTABLE_API_KEY) {
      throw new HttpException(
        'Airtable API key not configured',
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }

    try {
      const extractGithubUsername = (repoUrl: string): string => {
        if (!repoUrl) {
          console.log('GitHub username extraction: repoUrl is empty or null');
          return '';
        }

        const trimmedUrl = repoUrl.trim();
        if (!trimmedUrl) {
          console.log(
            'GitHub username extraction: repoUrl is empty after trim',
          );
          return '';
        }

        try {
          const url = new URL(trimmedUrl);
          console.log('GitHub username extraction: parsed URL', {
            hostname: url.hostname,
            pathname: url.pathname,
          });

          if (
            url.hostname !== 'github.com' &&
            !url.hostname.endsWith('.github.com')
          ) {
            console.log(
              'GitHub username extraction: not a GitHub URL',
              url.hostname,
            );
            return '';
          }

          const pathParts = url.pathname.split('/').filter(Boolean);
          console.log('GitHub username extraction: pathParts', pathParts);

          if (pathParts.length === 0) {
            console.log('GitHub username extraction: no path parts');
            return '';
          }

          const username = pathParts[0];
          console.log(
            'GitHub username extraction: extracted username',
            username,
          );
          return username;
        } catch (error) {
          console.error(
            'GitHub username extraction error:',
            error,
            'for URL:',
            trimmedUrl,
          );
          return '';
        }
      };

      console.log(
        'Extracting GitHub username from repoUrl:',
        data.project.repoUrl,
      );
      console.log(
        'Available URLs - playableUrl:',
        data.project.playableUrl,
        'repoUrl:',
        data.project.repoUrl,
      );
      const githubUsername = extractGithubUsername(data.project.repoUrl);
      console.log(
        'Final GitHub username:',
        githubUsername,
        'from repoUrl:',
        data.project.repoUrl,
      );

      // Airtable's attachment downloader can't follow cdn.hackclub.com's 302
      // when the Location contains unencoded chars; pre-resolve so we hand it
      // the final user-cdn URL.
      const screenshotUrl = await resolveAttachmentUrl(
        data.project.screenshotUrl,
      );

      const fields: Record<string, unknown> = {
        'First Name': data.user.firstName,
        'Last Name': data.user.lastName,
        Email: data.user.email,
        Birthday: data.user.birthday.toISOString().split('T')[0],
        'Address (Line 1)': data.user.addressLine1,
        'Address (Line 2)': data.user.addressLine2 || '',
        City: data.user.city,
        'State / Province': data.user.state,
        Country: data.user.country,
        'ZIP / Postal Code': data.user.zipCode,
        'Playable URL': data.project.playableUrl,
        'Code URL': data.project.repoUrl,
        Screenshot: [
          {
            url: screenshotUrl,
            filename: `screenshot-${Date.now()}.png`,
          },
        ],
        'Optional - Override Hours Spent': data.project.approvedHours,
        [AirtableService.JUSTIFICATION_FIELD]: data.project.hoursJustification,
        'Approved At': new Date().toISOString().split('T')[0],
      };

      if (githubUsername) {
        fields['GitHub Username'] = githubUsername;
      }

      if (data.project.description) {
        fields['Description'] = data.project.description;
      }

      if (data.project.projectType) {
        fields['Project Type'] = data.project.projectType;
      }

      if (data.project.reviewedByName) {
        fields['Reviewed By'] = data.project.reviewedByName;
      }

      if (data.project.eventSubmittedTo) {
        fields['Event Submitted To'] = data.project.eventSubmittedTo;
      }

      if (data.project.adminProjectLink) {
        fields[AirtableService.ADMIN_LINK_FIELD] =
          data.project.adminProjectLink;
      }

      if (!this.AIRTABLE_API_KEY) {
        throw new HttpException(
          'Airtable API key not configured for Unified YSWS',
          HttpStatus.INTERNAL_SERVER_ERROR,
        );
      }

      const response = await fetch(
        `https://api.airtable.com/v0/${this.YSWS_BASE_ID}/${this.APPROVED_PROJECTS_TABLE_ID}`,
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${this.AIRTABLE_API_KEY}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            records: [
              {
                fields,
              },
            ],
            // "Project Type" may be a single select — typecast lets Airtable
            // auto-create missing options instead of failing the whole record.
            typecast: true,
          }),
        },
      );

      if (!response.ok) {
        const errorData = (await response.json()) as unknown;
        console.error('Airtable API error:', errorData);
        throw new HttpException(
          'Failed to create Approved Projects record',
          response.status || HttpStatus.BAD_REQUEST,
        );
      }

      const result = (await response.json()) as AirtableRecordsResponse;
      return { recordId: result.records[0].id };
    } catch (error) {
      console.error('Error creating Approved Projects record:', error);
      if (error instanceof HttpException) {
        throw error;
      }
      throw new HttpException(
        'Internal server error',
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }
  }

  async updateApprovedProject(
    airtableRecId: string,
    data: {
      playableUrl?: string;
      repoUrl?: string;
      screenshotUrl?: string;
      description?: string;
      approvedHours?: number;
      hoursJustification?: string;
      projectType?: string;
      reviewedByName?: string;
      adminProjectLink?: string;
    },
  ): Promise<void> {
    if (!this.AIRTABLE_API_KEY) {
      throw new HttpException(
        'Airtable API key not configured for Unified YSWS',
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }

    try {
      const fields: Record<string, unknown> = {};

      if (data.playableUrl !== undefined) {
        fields['Playable URL'] = data.playableUrl;
      }

      if (data.repoUrl !== undefined) {
        fields['Code URL'] = data.repoUrl;

        // Extract and update GitHub username if repo URL changed
        const extractGithubUsername = (repoUrl: string): string => {
          if (!repoUrl) return '';
          const trimmedUrl = repoUrl.trim();
          if (!trimmedUrl) return '';

          try {
            const url = new URL(trimmedUrl);
            if (
              url.hostname !== 'github.com' &&
              !url.hostname.endsWith('.github.com')
            ) {
              return '';
            }
            const pathParts = url.pathname.split('/').filter(Boolean);
            if (pathParts.length === 0) return '';
            return pathParts[0];
          } catch {
            return '';
          }
        };

        const githubUsername = extractGithubUsername(data.repoUrl);
        if (githubUsername) {
          fields['GitHub Username'] = githubUsername;
        }
      }

      if (data.screenshotUrl !== undefined) {
        const screenshotUrl = await resolveAttachmentUrl(data.screenshotUrl);
        fields['Screenshot'] = [
          {
            url: screenshotUrl,
            filename: `screenshot-${Date.now()}.png`,
          },
        ];
      }

      if (data.description !== undefined) {
        fields['Description'] = data.description;
      }

      if (data.approvedHours !== undefined) {
        fields['Optional - Override Hours Spent'] = data.approvedHours;
      }

      if (data.hoursJustification !== undefined) {
        fields[AirtableService.JUSTIFICATION_FIELD] = data.hoursJustification;
      }

      if (data.projectType !== undefined) {
        fields['Project Type'] = data.projectType;
      }

      if (data.reviewedByName !== undefined) {
        fields['Reviewed By'] = data.reviewedByName;
      }

      if (data.adminProjectLink !== undefined) {
        fields[AirtableService.ADMIN_LINK_FIELD] = data.adminProjectLink;
      }

      // Only make request if there are fields to update
      if (Object.keys(fields).length === 0) {
        return;
      }

      const response = await fetch(
        `https://api.airtable.com/v0/${this.YSWS_BASE_ID}/${this.APPROVED_PROJECTS_TABLE_ID}/${airtableRecId}`,
        {
          method: 'PATCH',
          headers: {
            Authorization: `Bearer ${this.AIRTABLE_API_KEY}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            fields,
            typecast: true,
          }),
        },
      );

      if (!response.ok) {
        const errorData = (await response.json()) as unknown;
        console.error('Airtable update error:', errorData);
        throw new HttpException(
          'Failed to update Approved Projects record',
          response.status || HttpStatus.BAD_REQUEST,
        );
      }

      console.log(
        `Successfully updated Airtable record ${airtableRecId} in Approved Projects table`,
      );
    } catch (error) {
      console.error('Error updating Approved Projects record:', error);
      if (error instanceof HttpException) {
        throw error;
      }
      throw new HttpException(
        'Internal server error',
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }
  }

  // Field name for the justification cell, shared by the write and reverse-read
  // paths so they can't drift.
  static readonly JUSTIFICATION_FIELD =
    'Optional - Override Hours Spent Justification';

  // URL field linking the Airtable row back to the project in the Horizons admin
  // panel (same URL as the "Project:" line in the justification footer).
  static readonly ADMIN_LINK_FIELD = 'Horizons Admin Project Link';

  /**
   * Read every Approved Projects record's justification cell, keyed by record
   * id. Used by the reverse-sync cron to detect human edits made directly in
   * Airtable (Horizons writes DB + Airtable together, so a divergence means the
   * cell was edited in Airtable). Projects only the one field and pages at 100
   * rows/request to stay well under the 5 req/sec limit.
   *
   * Records whose cell is empty are still included (value ''), so the caller can
   * distinguish "cleared in Airtable" from "record missing".
   */
  async fetchApprovedProjectJustifications(): Promise<Map<string, string>> {
    const result = new Map<string, string>();
    if (
      !this.AIRTABLE_API_KEY ||
      !this.YSWS_BASE_ID ||
      !this.APPROVED_PROJECTS_TABLE_ID
    ) {
      return result;
    }

    let offset: string | undefined;
    do {
      const params = new URLSearchParams();
      params.append('fields[]', AirtableService.JUSTIFICATION_FIELD);
      params.set('pageSize', '100');
      if (offset) params.set('offset', offset);

      const response = await fetch(
        `https://api.airtable.com/v0/${this.YSWS_BASE_ID}/${this.APPROVED_PROJECTS_TABLE_ID}?${params.toString()}`,
        {
          headers: { Authorization: `Bearer ${this.AIRTABLE_API_KEY}` },
        },
      );

      if (!response.ok) {
        const errorText = await response.text().catch(() => '');
        console.error(
          `Airtable justification fetch failed (${response.status}):`,
          errorText,
        );
        throw new HttpException(
          'Failed to read Approved Projects justifications',
          response.status || HttpStatus.BAD_REQUEST,
        );
      }

      const page = (await response.json()) as {
        records: { id: string; fields: Record<string, unknown> }[];
        offset?: string;
      };
      for (const record of page.records) {
        const value = record.fields[AirtableService.JUSTIFICATION_FIELD];
        result.set(record.id, typeof value === 'string' ? value : '');
      }
      offset = page.offset;

      // Pace pages: 5 req/sec base limit. 250ms keeps us at ~4 req/sec.
      if (offset) await new Promise((resolve) => setTimeout(resolve, 250));
    } while (offset);

    return result;
  }

  /**
   * Read a single Approved Projects record's justification cell. Returns null
   * when Airtable isn't configured or the record is gone (404). Used by the
   * pre-edit reconcile so a Horizons edit reads Airtable's current value before
   * it regenerates over it.
   */
  async fetchApprovedProjectJustification(
    airtableRecId: string,
  ): Promise<string | null> {
    if (
      !this.AIRTABLE_API_KEY ||
      !this.YSWS_BASE_ID ||
      !this.APPROVED_PROJECTS_TABLE_ID
    ) {
      return null;
    }

    const response = await fetch(
      `https://api.airtable.com/v0/${this.YSWS_BASE_ID}/${this.APPROVED_PROJECTS_TABLE_ID}/${airtableRecId}`,
      { headers: { Authorization: `Bearer ${this.AIRTABLE_API_KEY}` } },
    );

    if (response.status === 404) return null;
    if (!response.ok) {
      const errorText = await response.text().catch(() => '');
      console.error(
        `Airtable single justification fetch failed (${response.status}):`,
        errorText,
      );
      throw new HttpException(
        'Failed to read Approved Project justification',
        response.status || HttpStatus.BAD_REQUEST,
      );
    }

    const record = (await response.json()) as {
      fields?: Record<string, unknown>;
    };
    const value = record.fields?.[AirtableService.JUSTIFICATION_FIELD];
    return typeof value === 'string' ? value : '';
  }

  /**
   * GET the current Airtable justification for a submission and, if it diverges
   * from Project.hoursJustification, pull it in (writing the project and logging
   * the pull). Called at the start of a Horizons edit so an Airtable-side edit is
   * captured and audited rather than silently clobbered by the
   * regenerate-and-overwrite that the edit is about to do.
   *
   * Best-effort: a read failure is logged and swallowed so it can't block the
   * edit the caller actually intends to make.
   */
  async reconcileJustificationFromAirtable(submission: {
    submissionId: number;
    projectId: number;
    airtableRecId: string | null;
    project: { hoursJustification: string | null };
  }): Promise<void> {
    if (!submission.airtableRecId) return;

    let airtableValue: string | null;
    try {
      airtableValue = await this.fetchApprovedProjectJustification(
        submission.airtableRecId,
      );
    } catch (err) {
      console.error(
        'Pre-edit Airtable justification reconcile read failed:',
        err,
      );
      return;
    }
    if (airtableValue === null) return;
    if (
      AirtableService.normalizeJustification(airtableValue) ===
      AirtableService.normalizeJustification(
        submission.project.hoursJustification,
      )
    ) {
      return;
    }

    await this.applyJustificationPull({
      submissionId: submission.submissionId,
      projectId: submission.projectId,
      airtableRecId: submission.airtableRecId,
      from: submission.project.hoursJustification,
      to: airtableValue,
      trigger: 'pre-edit',
    });
  }

  /**
   * Adopt an Airtable-sourced justification: write it to Project.hoursJustification
   * and log the pull under the system actor, in one transaction so the DB write
   * and the audit entry can't diverge. Shared by the reverse-sync cron and the
   * pre-edit reconcile.
   *
   * Submission.hoursJustification is the feedback shown to the submitter and is
   * never written here. The Airtable cell only tracks the project's latest
   * approved submission, so a pull for an older submission is a no-op.
   */
  async applyJustificationPull(params: {
    submissionId: number;
    projectId: number;
    airtableRecId: string;
    from: string | null;
    to: string;
    trigger: 'cron' | 'pre-edit';
  }): Promise<void> {
    const latestApproved = await this.prisma.submission.findFirst({
      where: { projectId: params.projectId, approvalStatus: 'approved' },
      orderBy: { createdAt: 'desc' },
      select: { submissionId: true },
    });
    if (latestApproved?.submissionId !== params.submissionId) return;

    await this.prisma.$transaction(async (tx) => {
      await tx.project.update({
        where: { projectId: params.projectId },
        data: { hoursJustification: params.to },
      });
      await tx.submissionAuditLog.create({
        data: {
          submissionId: params.submissionId,
          adminId: SYSTEM_ACTOR_ID,
          action: AUDIT_ACTIONS.airtableJustificationPull,
          changes: {
            field: 'project.hoursJustification',
            from: params.from,
            to: params.to,
            airtableRecId: params.airtableRecId,
            trigger: params.trigger,
          } satisfies Prisma.InputJsonObject,
        },
      });
    });
  }

  // Airtable normalizes line endings and can add/strip trailing whitespace on
  // save, so compare justifications on a canonical form to avoid spurious pulls.
  static normalizeJustification(value: string | null): string {
    return (value ?? '').replace(/\r\n/g, '\n').trim();
  }

  /**
   * Delete an Approved Projects record. Used by the superadmin reject-override
   * path to fully expunge a project from the YSWS table after it's flipped back
   * to rejected — Airtable has no soft-delete, so this is unrecoverable.
   *
   * 404 from Airtable is treated as already-gone (idempotent) and resolves
   * silently; other failures throw so callers can decide whether to surface.
   */
  async deleteApprovedProject(airtableRecId: string): Promise<void> {
    if (!this.AIRTABLE_API_KEY) {
      throw new HttpException(
        'Airtable API key not configured for Unified YSWS',
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }

    try {
      const response = await fetch(
        `https://api.airtable.com/v0/${this.YSWS_BASE_ID}/${this.APPROVED_PROJECTS_TABLE_ID}/${airtableRecId}`,
        {
          method: 'DELETE',
          headers: {
            Authorization: `Bearer ${this.AIRTABLE_API_KEY}`,
          },
        },
      );

      if (response.status === 404) {
        console.log(
          `Airtable record ${airtableRecId} already absent from Approved Projects — treating as deleted`,
        );
        return;
      }

      if (!response.ok) {
        const errorData = (await response.json().catch(() => null)) as unknown;
        console.error('Airtable delete error:', errorData);
        throw new HttpException(
          'Failed to delete Approved Projects record',
          response.status || HttpStatus.BAD_REQUEST,
        );
      }

      console.log(
        `Successfully deleted Airtable record ${airtableRecId} from Approved Projects table`,
      );
    } catch (error) {
      console.error('Error deleting Approved Projects record:', error);
      if (error instanceof HttpException) {
        throw error;
      }
      throw new HttpException(
        'Internal server error',
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }
  }

  // ---------------------------------------------------------------------------
  // Transactions table sync
  //
  // Every Transaction row is mirrored to the YSWS Transactions table (schema in
  // airtable/SCHEMA.md). Live hooks fire syncTransaction after each create or
  // status change; syncAllTransactions is the catch-up sweep that backfills any
  // row whose airtableRecId is still null (missed live syncs, pre-feature rows).

  private static readonly TXN_INCLUDE = {
    user: {
      select: {
        firstName: true,
        lastName: true,
        airtableRecId: true,
      },
    },
    item: { select: { name: true } },
    variant: { select: { name: true } },
    event: { select: { title: true } },
  } as const;

  // Always emits the full field set with explicit nulls — Airtable clears a
  // field when PATCHed with null, which unfulfill relies on for 'Fulfilled At'.
  private transactionToFields(txn: {
    transactionId: number;
    kind: string;
    itemDescription: string;
    cost: number;
    isFulfilled: boolean;
    fulfilledAt: Date | null;
    refundedAt: Date | null;
    createdAt: Date;
    orderNotes: string | null;
    user: {
      firstName: string;
      lastName: string;
      airtableRecId: string | null;
    };
    item: { name: string } | null;
    variant: { name: string } | null;
    event: { title: string } | null;
  }): Record<string, any> {
    return {
      'Transaction ID': txn.transactionId,
      // Link to the Users table row (drives lookup fields). Empty until the
      // user has been synced to Airtable and has an airtableRecId.
      User: txn.user.airtableRecId ? [txn.user.airtableRecId] : [],
      'First Name': txn.user.firstName,
      'Last Name': txn.user.lastName,
      Kind: txn.kind,
      'Item Description': txn.itemDescription,
      'Item Name': txn.item?.name ?? '',
      'Variant Name': txn.variant?.name ?? '',
      'Event Name': txn.event?.title ?? '',
      'Cost (Hours)': txn.cost,
      Fulfilled: txn.isFulfilled,
      'Fulfilled At': txn.fulfilledAt ? txn.fulfilledAt.toISOString() : null,
      'Refunded At': txn.refundedAt ? txn.refundedAt.toISOString() : null,
      'Created At': txn.createdAt.toISOString(),
      'Order Notes': txn.orderNotes ?? '',
    };
  }

  /**
   * Mirror one transaction to the Transactions table: creates the record when
   * the row has no airtableRecId yet, otherwise PATCHes the existing record
   * with the current row state. Callers fire-and-forget this after the db
   * commit; failures are logged and left for the hourly sweep (creates) to
   * heal. No-op when Airtable isn't configured.
   */
  async syncTransaction(transactionId: number): Promise<void> {
    if (
      !this.AIRTABLE_API_KEY ||
      !this.YSWS_BASE_ID ||
      !this.TRANSACTIONS_TABLE_ID
    ) {
      return;
    }

    const txn = await this.prisma.transaction.findUnique({
      where: { transactionId },
      include: AirtableService.TXN_INCLUDE,
    });
    // Row can vanish between commit and sync (user cascade delete).
    if (!txn) return;

    const fields = this.transactionToFields(txn);
    const headers = {
      Authorization: `Bearer ${this.AIRTABLE_API_KEY}`,
      'Content-Type': 'application/json',
    };

    if (txn.airtableRecId) {
      const response = await fetch(
        `https://api.airtable.com/v0/${this.YSWS_BASE_ID}/${this.TRANSACTIONS_TABLE_ID}/${txn.airtableRecId}`,
        { method: 'PATCH', headers, body: JSON.stringify({ fields }) },
      );
      if (response.status === 404) {
        // Record was deleted in Airtable — drop the pointer so the sweep
        // recreates it.
        await this.prisma.transaction.updateMany({
          where: { transactionId },
          data: { airtableRecId: null },
        });
      } else if (!response.ok) {
        const errorText = await response.text().catch(() => '');
        console.error(
          `Airtable transaction PATCH failed (${response.status}) for txn ${transactionId}:`,
          errorText,
        );
      }
      return;
    }

    const response = await fetch(
      `https://api.airtable.com/v0/${this.YSWS_BASE_ID}/${this.TRANSACTIONS_TABLE_ID}`,
      {
        method: 'POST',
        headers,
        body: JSON.stringify({ records: [{ fields }] }),
      },
    );
    if (!response.ok) {
      const errorText = await response.text().catch(() => '');
      console.error(
        `Airtable transaction create failed (${response.status}) for txn ${transactionId}:`,
        errorText,
      );
      return;
    }
    const result = (await response.json()) as AirtableRecordsResponse;
    // updateMany, not update: the row may be cascade-deleted mid-flight, and
    // the null-guard keeps us from clobbering a concurrent sweep's write.
    await this.prisma.transaction.updateMany({
      where: { transactionId, airtableRecId: null },
      data: { airtableRecId: result.records[0].id },
    });
  }

  /**
   * Catch-up sweep: create Airtable records for every transaction that has no
   * airtableRecId (backfill of pre-feature rows + any live sync that failed).
   * Batches 10 records per create request — the Airtable maximum — and paces
   * requests to stay under the 5 req/sec base limit.
   */
  async syncAllTransactions(): Promise<{ created: number; failed: number }> {
    if (
      !this.AIRTABLE_API_KEY ||
      !this.YSWS_BASE_ID ||
      !this.TRANSACTIONS_TABLE_ID
    ) {
      return { created: 0, failed: 0 };
    }

    const txns = await this.prisma.transaction.findMany({
      where: { airtableRecId: null },
      include: AirtableService.TXN_INCLUDE,
      orderBy: { transactionId: 'asc' },
    });

    let created = 0;
    let failed = 0;
    const BATCH_SIZE = 10;

    for (let i = 0; i < txns.length; i += BATCH_SIZE) {
      const chunk = txns.slice(i, i + BATCH_SIZE);
      try {
        const response = await fetch(
          `https://api.airtable.com/v0/${this.YSWS_BASE_ID}/${this.TRANSACTIONS_TABLE_ID}`,
          {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${this.AIRTABLE_API_KEY}`,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({
              records: chunk.map((t) => ({
                fields: this.transactionToFields(t),
              })),
            }),
          },
        );
        if (response.ok) {
          const result = (await response.json()) as AirtableRecordsResponse;
          // Airtable returns records in request order — map ids back by index.
          for (let j = 0; j < chunk.length; j++) {
            await this.prisma.transaction.updateMany({
              where: {
                transactionId: chunk[j].transactionId,
                airtableRecId: null,
              },
              data: { airtableRecId: result.records[j].id },
            });
          }
          created += chunk.length;
        } else {
          failed += chunk.length;
          const errorText = await response.text().catch(() => '');
          console.error(
            `Airtable transaction batch create failed (${response.status}):`,
            errorText,
          );
        }
      } catch (err) {
        failed += chunk.length;
        console.error('Airtable transaction batch create threw:', err);
      }

      // Pace batches: 5 req/sec base limit. 250ms keeps us at 4 req/sec.
      if (i + BATCH_SIZE < txns.length) {
        await new Promise((resolve) => setTimeout(resolve, 250));
      }
    }

    return { created, failed };
  }
}
