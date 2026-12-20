import {
  Injectable,
  Logger,
  NotFoundException,
  BadRequestException,
  ForbiddenException,
} from '@nestjs/common';
import { Prisma } from '../../generated/prisma/client';
import { PrismaService } from '../prisma.service';
import { Role } from '../auth/enums/role.enum';
import { hasRole } from '../auth/roles.util';
import {
  ReviewSubmissionDto,
  QuickApproveDto,
  SaveNoteDto,
  SaveChecklistDto,
  PreviewSlackMessageDto,
  SendToAdminDto,
} from './dto/review-submission.dto';

// A claim is "active" while heartbeats arrive within this window. Past it,
// the holder is assumed to have closed their tab (or crashed) and the next
// reviewer can claim without prompting. Tuned for ~3 missed 30s heartbeats.
const CLAIM_STALE_AFTER_MS = 90_000;
import { FraudReviewService } from '../fraud-review/fraud-review.service';
import { ManifestService } from '../manifest/manifest.service';
import {
  SubmissionApprovalService,
  autoApprovedHours,
  priorManualReduction,
} from '../submission-approval/submission-approval.service';
import { AUDIT_ACTIONS } from '../submission-approval/audit-actions';
import { SlackService } from '../slack/slack.service';
import { HackatimeService } from '../hackatime/hackatime.service';
import { MetricsService } from '../metrics/metrics.service';
import { BalanceService } from '../balance/balance.service';
import { computeUserTicketStatuses } from '../utils/ticket-status';

// Scoped user fields — no PII like email, street address, birthday, or real name.
// Country is exposed because reviewers use it for context (shipping eligibility,
// regional norms) and it's coarse enough not to identify a user.
// Pinned event surfaces the user's chosen sub-event so reviewers can scope the
// gallery by event (e.g. only review submissions from a specific cohort).
const SCOPED_USER_SELECT = {
  userId: true,
  slackUserId: true,
  birthday: true, // used to compute age only, never sent raw
  hackatimeStartDate: true,
  country: true,
  pinnedEvent: {
    select: { event: { select: { slug: true, title: true } } },
  },
} as const;

@Injectable()
export class ReviewerService {
  private readonly logger = new Logger(ReviewerService.name);

  constructor(
    private prisma: PrismaService,
    private fraudReviewService: FraudReviewService,
    private submissionApprovalService: SubmissionApprovalService,
    private manifestService: ManifestService,
    private slackService: SlackService,
    private hackatimeService: HackatimeService,
    private metricsService: MetricsService,
    private balanceService: BalanceService,
  ) {}

  /**
   * Per-Hackatime-project hour breakdown for a project, fetched live from
   * Hackatime so the review UI can show real per-project numbers instead of
   * an even split.
   */
  async getProjectHackatimeBreakdown(projectId: number) {
    return this.hackatimeService.getProjectHoursBreakdown(projectId);
  }

  /**
   * Per-project hour breakdown for a project: aggregate plus per-Hackatime-
   * project rows, each split into AI vs non-AI by Hackatime category. Includes
   * a `ship` slice bounded by the submission date when `submissionId` is given.
   */
  async getProjectHourBreakdown(projectId: number, submissionId?: number) {
    return this.hackatimeService.getProjectHourBreakdown(
      projectId,
      submissionId,
    );
  }

  /**
   * Reviewer-facing Manifest lookup: shows whether this project's codeUrl has
   * been submitted to other YSWS programs (for cross-program fraud signal).
   * Returns null when the project has no codeUrl, manifest is disabled, or
   * the project isn't registered.
   */
  async getProjectManifestLookup(projectId: number) {
    const project = await this.prisma.project.findUnique({
      where: { projectId },
      select: { repoUrl: true },
    });

    if (!project) {
      throw new NotFoundException('Project not found');
    }

    if (!project.repoUrl || !this.manifestService.isEnabled()) {
      return { codeUrl: project.repoUrl, manifest: null };
    }

    const manifest = await this.manifestService.lookup(project.repoUrl);
    return { codeUrl: project.repoUrl, manifest };
  }

  /**
   * Get the review queue: all pending submissions with scoped project/user data.
   * Returns minimal info for the queue list, not full details.
   */
  async getReviewQueue(viewerId?: number, viewerRoles?: string[]) {
    // Joe fraud-review project id is an admin-only lookup handle — plain
    // reviewers never see it, so a pasted Joe link resolves only for admins.
    const isAdmin = hasRole(viewerRoles, Role.Admin);
    // Fraud sync runs in the background (5-minute @Interval) and is also
    // triggered by the gallery's "Refresh Queue" button via
    // /api/reviewer/fraud-review/refresh. Don't block the queue load on it —
    // pollPendingProjects round-trips Joe + walks all pending projects, which
    // adds ~10s of latency that reviewers feel on every page load.
    const submissions = await this.prisma.submission.findMany({
      where: {
        approvalStatus: 'pending',
        reviewPassed: null,
      },
      include: {
        project: {
          select: {
            projectId: true,
            projectTitle: true,
            projectType: true,
            repoUrl: true,
            playableUrl: true,
            readmeUrl: true,
            nowHackatimeHours: true,
            nowHackatimeProjects: true,
            joeProjectId: true,
            joeFraudPassed: true,
            user: { select: SCOPED_USER_SELECT },
          },
        },
        claimedBy: {
          select: { userId: true, firstName: true, lastName: true },
        },
      },
      orderBy: { createdAt: 'asc' },
    });

    const displayNameMap = await this.fetchDisplayNamesFor(
      submissions.map((s) => s.project.user),
    );

    const escalatorNameMap = await this.fetchReviewerNamesFor(
      submissions.map((s) => s.sentToAdminById),
    );

    const ticketStatuses = await computeUserTicketStatuses(this.prisma, [
      ...new Set(submissions.map((s) => s.project.user.userId)),
    ]);

    // Flag resubmissions the viewer previously rejected, mirroring the Slack
    // re-review ping conditions in ProjectsService.notifyReviewerOfResubmission:
    // the immediately-prior submission must be a genuine reviewer rejection
    // (not a fraud silent-reject) by the viewer. A queue item is always its
    // project's latest submission, so the latest finalized submission per
    // project is the immediately-prior one.
    const priorByProject = new Map<
      number,
      {
        submissionId: number;
        approvalStatus: string;
        reviewPassed: boolean | null;
        silentReject: boolean;
        reviewedBy: string | null;
        reviewedAt: Date | null;
      }
    >();
    if (viewerId !== undefined && submissions.length > 0) {
      const priors = await this.prisma.submission.findMany({
        where: {
          projectId: { in: submissions.map((s) => s.projectId) },
          approvalStatus: { not: 'pending' },
        },
        orderBy: { createdAt: 'desc' },
        select: {
          projectId: true,
          submissionId: true,
          approvalStatus: true,
          reviewPassed: true,
          silentReject: true,
          reviewedBy: true,
          reviewedAt: true,
        },
      });
      for (const prior of priors) {
        if (!priorByProject.has(prior.projectId)) {
          priorByProject.set(prior.projectId, prior);
        }
      }
    }

    return submissions.map((submission) => {
      const ticket = ticketStatuses.get(submission.project.user.userId);
      const prior = priorByProject.get(submission.projectId);
      const myRereview =
        prior &&
        prior.approvalStatus === 'rejected' &&
        prior.reviewPassed === false &&
        !prior.silentReject &&
        prior.reviewedBy === String(viewerId)
          ? {
              previousSubmissionId: prior.submissionId,
              previousReviewedAt: prior.reviewedAt,
            }
          : null;
      return {
        submissionId: submission.submissionId,
        projectId: submission.projectId,
        hackatimeHours: submission.hackatimeHours,
        createdAt: submission.createdAt,
        project: {
          ...submission.project,
          joeProjectId: isAdmin ? submission.project.joeProjectId : null,
          user: this.scopeUserData(submission.project.user, displayNameMap),
        },
        boughtTicket: ticket?.boughtTicket ?? false,
        canBuyTicketIfApproved: ticket?.canBuyTicketIfApproved ?? false,
        claim: this.buildClaimInfo(submission, viewerId),
        myRereview,
        sentToAdmin: this.buildSentToAdminInfo(submission, escalatorNameMap),
      };
    });
  }

  /**
   * Shape escalation metadata for the API: null when the submission hasn't
   * been sent to the admin queue, otherwise when/who/why.
   */
  private buildSentToAdminInfo(
    submission: {
      sentToAdminAt: Date | null;
      sentToAdminById: number | null;
      sentToAdminNote: string | null;
    },
    nameMap: Map<number, string>,
  ) {
    if (!submission.sentToAdminAt) return null;
    return {
      sentAt: submission.sentToAdminAt,
      byUserId: submission.sentToAdminById,
      byName:
        submission.sentToAdminById !== null
          ? (nameMap.get(submission.sentToAdminById) ??
            `User ${submission.sentToAdminById}`)
          : 'Unknown',
      note: submission.sentToAdminNote ?? '',
    };
  }

  /** Batch-resolve reviewer userIds to "First Last" names. */
  private async fetchReviewerNamesFor(
    ids: Array<number | null>,
  ): Promise<Map<number, string>> {
    const unique = [...new Set(ids.filter((id): id is number => id !== null))];
    if (unique.length === 0) return new Map();
    const users = await this.prisma.user.findMany({
      where: { userId: { in: unique } },
      select: { userId: true, firstName: true, lastName: true },
    });
    return new Map(
      users.map((u) => [u.userId, `${u.firstName} ${u.lastName}`]),
    );
  }

  /**
   * Shape claim metadata for the API: returns null when no claim is held,
   * otherwise the holder's name plus stale/mine flags so the UI can decide
   * whether to warn or take over silently.
   */
  private buildClaimInfo(
    submission: {
      claimedById: number | null;
      claimedAt: Date | null;
      claimHeartbeatAt: Date | null;
      claimedBy: { userId: number; firstName: string; lastName: string } | null;
    },
    viewerId?: number,
  ) {
    if (
      !submission.claimedById ||
      !submission.claimedAt ||
      !submission.claimHeartbeatAt ||
      !submission.claimedBy
    ) {
      return null;
    }
    const isStale =
      Date.now() - submission.claimHeartbeatAt.getTime() > CLAIM_STALE_AFTER_MS;
    return {
      userId: submission.claimedBy.userId,
      firstName: submission.claimedBy.firstName,
      lastName: submission.claimedBy.lastName,
      claimedAt: submission.claimedAt,
      heartbeatAt: submission.claimHeartbeatAt,
      isStale,
      isMine: viewerId !== undefined && submission.claimedById === viewerId,
    };
  }

  /**
   * Get full details for a single submission, scoped for reviewer access.
   * Includes project info, user info (no PII), hours breakdown, and review history.
   */
  async getSubmissionDetail(submissionId: number, viewerId?: number) {
    const submission = await this.prisma.submission.findUnique({
      where: { submissionId },
      include: {
        project: {
          include: {
            user: { select: SCOPED_USER_SELECT },
            submissions: {
              orderBy: { createdAt: 'desc' },
              include: {
                auditLogs: {
                  orderBy: { createdAt: 'desc' },
                },
              },
            },
          },
        },
        claimedBy: {
          select: { userId: true, firstName: true, lastName: true },
        },
      },
    });

    if (!submission) {
      throw new NotFoundException(`Submission ${submissionId} not found`);
    }

    // Resolve reviewer names from audit logs
    const allAuditLogs = submission.project.submissions.flatMap(
      (s) => s.auditLogs,
    );
    const reviewerIds = [...new Set(allAuditLogs.map((l) => l.adminId))];
    const reviewers = await this.prisma.user.findMany({
      where: { userId: { in: reviewerIds } },
      select: { userId: true, firstName: true, lastName: true },
    });
    const reviewerMap = new Map(reviewers.map((r) => [r.userId, r]));

    const displayNameMap = await this.fetchDisplayNamesFor([
      submission.project.user,
    ]);

    // Build timeline from all submissions on this project
    const timeline = this.buildTimeline(
      submission.project.submissions,
      reviewerMap,
    );

    // Resolve Slack mention syntax in everything the admin UI will display.
    // Collect every `<@U…>` across the detail + timeline into a single batch
    // so we issue one Slack/Prisma lookup per request.
    const mentionTexts: (string | null | undefined)[] = [
      submission.hoursJustification,
      ...timeline.map((e) => ('userFeedback' in e ? e.userFeedback : null)),
    ];
    const mentionIds = new Set<string>();
    for (const t of mentionTexts) {
      if (!t) continue;
      for (const m of t.matchAll(/<@([A-Z0-9]+)>/g)) mentionIds.add(m[1]);
    }
    const mentionNameMap = mentionIds.size
      ? await this.slackService.getDisplayNames([...mentionIds])
      : new Map<string, string>();
    const renderMentions = (t: string | null | undefined) =>
      t == null
        ? t
        : t.replace(/<@([A-Z0-9]+)>/g, (full: string, id: string) =>
            mentionNameMap.get(id) ? `@${mentionNameMap.get(id)}` : full,
          );
    for (const e of timeline) {
      if ('userFeedback' in e) {
        e.userFeedback = renderMentions(e.userFeedback) ?? null;
      }
    }

    // Compact list of sibling submissions so reviewers can jump between
    // resubmissions of the same project without leaving the detail view.
    const submissionsList = submission.project.submissions
      .map((s) => ({
        submissionId: s.submissionId,
        createdAt: s.createdAt,
        approvalStatus: s.approvalStatus,
        reviewPassed: s.reviewPassed,
        reviewedAt: s.reviewedAt,
        hackatimeHours: s.hackatimeHours,
        approvedHours: s.approvedHours,
        // Hours this reviewer removed by hand on top of the automatic AI
        // reduction. Computed here rather than in the client so the panel and
        // the Airtable justification carry it forward from one definition.
        manualReduction: priorManualReduction(s),
      }))
      .sort(
        (a, b) =>
          new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime(),
      );

    const [sentToAdminNames, { balance: userBalance }] = await Promise.all([
      this.fetchReviewerNamesFor([submission.sentToAdminById]),
      this.balanceService.getUserBalance(submission.project.userId),
    ]);

    return {
      submissionId: submission.submissionId,
      projectId: submission.projectId,
      approvalStatus: submission.approvalStatus,
      airtableRecId: submission.airtableRecId,
      reviewPassed: submission.reviewPassed,
      silentReject: submission.silentReject,
      finalizedAt: submission.finalizedAt,
      reviewedAt: submission.reviewedAt,
      approvedHours: submission.approvedHours,
      hackatimeHours: submission.hackatimeHours,
      aiHours: submission.aiHours,
      aiReductionApplied: submission.aiReductionApplied,
      // submission.hoursJustification stores the reviewer's user-facing feedback
      // (the DTO field `userFeedback` is persisted here — name is historical).
      userFeedback: renderMentions(submission.hoursJustification) ?? null,
      // Raw reviewer analysis used to build the Airtable "ship justification".
      reviewerAnalysis: submission.reviewerAnalysis,
      description: submission.description,
      playableUrl: submission.playableUrl,
      repoUrl: submission.repoUrl,
      screenshotUrl: submission.screenshotUrl,
      createdAt: submission.createdAt,
      project: {
        projectId: submission.project.projectId,
        projectTitle: submission.project.projectTitle,
        projectType: submission.project.projectType,
        description: submission.project.description,
        playableUrl: submission.project.playableUrl,
        repoUrl: submission.project.repoUrl,
        readmeUrl: submission.project.readmeUrl,
        adminComment: submission.project.adminComment,
        nowHackatimeHours: submission.project.nowHackatimeHours,
        nowHackatimeProjects: submission.project.nowHackatimeProjects,
        joeProjectId: submission.project.joeProjectId,
        joeFraudPassed: submission.project.joeFraudPassed,
        joeTrustScore: submission.project.joeTrustScore,
        joeJustification: submission.project.joeJustification,
        user: this.scopeUserData(submission.project.user, displayNameMap),
      },
      timeline,
      submissions: submissionsList,
      claim: this.buildClaimInfo(submission, viewerId),
      sentToAdmin: this.buildSentToAdminInfo(submission, sentToAdminNames),
      userBalance,
    };
  }

  /**
   * Acquire a review claim on a submission so multiple reviewers don't pick
   * up the same project. Returns `claimed: true` on success. When another
   * reviewer holds an active claim and `force` is not set, returns
   * `claimed: false` with the holder's info so the UI can prompt to take over.
   * Stale claims (no heartbeat past CLAIM_STALE_AFTER_MS) are silently
   * overwritten — taking over a tab someone abandoned shouldn't need a prompt.
   */
  async claimSubmission(
    submissionId: number,
    reviewerId: number,
    force: boolean,
  ) {
    const existing = await this.prisma.submission.findUnique({
      where: { submissionId },
      include: {
        claimedBy: {
          select: { userId: true, firstName: true, lastName: true },
        },
      },
    });
    if (!existing) {
      throw new NotFoundException(`Submission ${submissionId} not found`);
    }

    const now = new Date();
    const heldByOther =
      existing.claimedById !== null && existing.claimedById !== reviewerId;
    const heldByOtherActive =
      heldByOther &&
      existing.claimHeartbeatAt !== null &&
      now.getTime() - existing.claimHeartbeatAt.getTime() <=
        CLAIM_STALE_AFTER_MS;

    if (heldByOtherActive && !force) {
      return {
        claimed: false,
        claim: this.buildClaimInfo(existing, reviewerId),
      };
    }

    const updated = await this.prisma.submission.update({
      where: { submissionId },
      data: {
        claimedById: reviewerId,
        // Preserve original claimedAt when extending our own claim so the UI
        // can show "claimed 5min ago"; reset only when (re)acquiring.
        claimedAt:
          existing.claimedById === reviewerId && existing.claimedAt
            ? existing.claimedAt
            : now,
        claimHeartbeatAt: now,
      },
      include: {
        claimedBy: {
          select: { userId: true, firstName: true, lastName: true },
        },
      },
    });

    return {
      claimed: true,
      claim: this.buildClaimInfo(updated, reviewerId),
    };
  }

  /**
   * Bump claim heartbeat. No-op (returns null claim) if the caller doesn't
   * currently hold the claim — the UI should re-acquire rather than steal.
   */
  async heartbeatClaim(submissionId: number, reviewerId: number) {
    const submission = await this.prisma.submission.findUnique({
      where: { submissionId },
      select: { claimedById: true },
    });
    if (!submission) {
      throw new NotFoundException(`Submission ${submissionId} not found`);
    }
    if (submission.claimedById !== reviewerId) {
      return { claimed: false, claim: null };
    }
    const updated = await this.prisma.submission.update({
      where: { submissionId },
      data: { claimHeartbeatAt: new Date() },
      include: {
        claimedBy: {
          select: { userId: true, firstName: true, lastName: true },
        },
      },
    });
    return {
      claimed: true,
      claim: this.buildClaimInfo(updated, reviewerId),
    };
  }

  /**
   * Release the claim if the caller holds it. Idempotent — releasing a claim
   * the caller doesn't own is a no-op (the next reviewer's stale check will
   * handle it anyway).
   */
  async releaseClaim(submissionId: number, reviewerId: number) {
    const submission = await this.prisma.submission.findUnique({
      where: { submissionId },
      select: { claimedById: true },
    });
    if (!submission) {
      throw new NotFoundException(`Submission ${submissionId} not found`);
    }
    if (submission.claimedById !== reviewerId) {
      return { released: false };
    }
    await this.prisma.submission.update({
      where: { submissionId },
      data: { claimedById: null, claimedAt: null, claimHeartbeatAt: null },
    });
    return { released: true };
  }

  /**
   * Normalize reviewer feedback to canonical Slack mention syntax
   * (`<@U12345>`) before storage. Handles two inputs:
   *   - `@me`            — the fresh shorthand reviewers type
   *   - `@<displayname>` — what the form hydrates with when the reviewer
   *                        re-edits a previously stored value (since the
   *                        admin UI sees the resolved name, not the raw ID)
   * Both collapse to the same `<@U…>` form so the DB stays canonical.
   * Slack renders the mention natively; non-Slack surfaces (email, in-app)
   * resolve it back to `@<displayname>` at read time via
   * `slackService.renderMentionsAsText`.
   */
  private async resolveAtMeForStorage(
    text: string | undefined,
    reviewerId: number,
  ): Promise<string | undefined> {
    if (text === undefined) return text;
    const reviewer = await this.prisma.user.findUnique({
      where: { userId: reviewerId },
      select: { slackUserId: true, slackUsername: true },
    });
    if (!reviewer?.slackUserId) return text;
    const mention = `<@${reviewer.slackUserId}>`;
    let result = text.replace(/@me\b/gi, mention);
    let username = reviewer.slackUsername;
    if (!username) {
      username = await this.slackService.getDisplayName(reviewer.slackUserId);
    }
    if (username) {
      const escaped = username.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      result = result.replace(new RegExp(`@${escaped}\\b`, 'gi'), mention);
    }
    return result;
  }

  /**
   * Update a submission: change status, hours, feedback, etc.
   *
   * Reviewer decisions (dto.approvalStatus set) are recorded as one gate in the
   * two-gate approval flow — the state machine in SubmissionApprovalService
   * reconciles with the fraud gate and fires side effects on transition.
   * Field-only updates (no status) persist directly on the submission.
   */
  async reviewSubmission(
    submissionId: number,
    dto: ReviewSubmissionDto,
    reviewerId: number,
    reviewerRoles?: string[],
  ) {
    const submission = await this.prisma.submission.findUnique({
      where: { submissionId },
      select: {
        submissionId: true,
        approvalStatus: true,
        sentToAdminAt: true,
        projectId: true,
        hackatimeHours: true,
        project: { select: { nowHackatimeHours: true } },
      },
    });

    if (!submission) {
      throw new NotFoundException(`Submission ${submissionId} not found`);
    }

    // Escalated submissions belong to the admin queue — plain reviewers can
    // still save drafts/notes but can't finalize a verdict on them.
    if (
      dto.approvalStatus !== undefined &&
      submission.sentToAdminAt &&
      !hasRole(reviewerRoles, Role.Admin)
    ) {
      throw new ForbiddenException(
        'This submission is in second review (sent to admin) — only admins can submit a verdict on it',
      );
    }

    // Status flips on already-finalized submissions (approved↔rejected) are
    // a superadmin-only escape hatch. Block before applying any field updates
    // so a non-superadmin can't half-edit a row that's about to be refused.
    const isStatusFlip =
      dto.approvalStatus !== undefined &&
      submission.approvalStatus !== 'pending' &&
      dto.approvalStatus !== submission.approvalStatus &&
      (dto.approvalStatus === 'approved' || dto.approvalStatus === 'rejected');
    if (isStatusFlip && !hasRole(reviewerRoles, Role.Superadmin)) {
      throw new ForbiddenException(
        'Only superadmins can flip an already-finalized submission between approved and rejected',
      );
    }

    if (dto.userFeedback !== undefined) {
      dto.userFeedback = await this.resolveAtMeForStorage(
        dto.userFeedback,
        reviewerId,
      );
    }

    // Persist field-level edits (hours / user feedback / analysis / admin
    // comment) directly. These run independent of the verdict so reviewers can
    // save a draft comment or analysis without finalizing approve/reject.
    const fieldUpdates: Record<string, unknown> = {};
    if (dto.approvedHours !== undefined) {
      fieldUpdates.approvedHours = dto.approvedHours;
    }
    if (dto.userFeedback !== undefined) {
      fieldUpdates.hoursJustification = dto.userFeedback;
    }
    // Server-side backstop for the AI snapshot: an approval without an explicit
    // aiHours figure means the client never measured one (breakdown still
    // loading, Hackatime call failed). Measure here rather than recording an
    // implicit zero — same logic as quick approve. An absent aiReductionApplied
    // travels with it so the automatic 1/3 reduction applies.
    let computedAiHours: number | null | undefined;
    if (dto.aiHours !== undefined) {
      fieldUpdates.aiHours = dto.aiHours;
    } else if (dto.approvalStatus === 'approved') {
      const hackatimeHours =
        submission.hackatimeHours ?? submission.project.nowHackatimeHours ?? 0;
      let aiHours: number | null = null;
      try {
        const breakdown = await this.hackatimeService.getProjectHourBreakdown(
          submission.projectId,
        );
        if (breakdown.totalHours > 0 && breakdown.aiHours > 0) {
          const share = Math.min(1, breakdown.aiHours / breakdown.totalHours);
          aiHours = hackatimeHours * share;
        }
      } catch {
        aiHours = null;
      }
      fieldUpdates.aiHours = aiHours;
      if (dto.aiReductionApplied === undefined) {
        fieldUpdates.aiReductionApplied = aiHours != null ? true : null;
      }
      computedAiHours = aiHours;
    }
    if (dto.aiReductionApplied !== undefined) {
      fieldUpdates.aiReductionApplied = dto.aiReductionApplied;
    }
    if (dto.hoursJustification !== undefined) {
      fieldUpdates.reviewerAnalysis = dto.hoursJustification;
    }
    if (dto.adminComment !== undefined) {
      // adminComment lives on the Project row — write through.
      await this.prisma.project.update({
        where: {
          projectId: (
            await this.prisma.submission.findUniqueOrThrow({
              where: { submissionId },
              select: { projectId: true },
            })
          ).projectId,
        },
        data: { adminComment: dto.adminComment },
      });
    }
    if (Object.keys(fieldUpdates).length > 0) {
      await this.prisma.submission.update({
        where: { submissionId },
        data: fieldUpdates,
      });
    }

    // Audit log captures what the reviewer changed.
    const auditChanges: Record<string, unknown> = {};
    if (dto.approvalStatus !== undefined)
      auditChanges.previousStatus = submission.approvalStatus;
    if (dto.approvedHours !== undefined)
      auditChanges.approvedHours = dto.approvedHours;
    if (dto.aiHours !== undefined) {
      auditChanges.aiHours = dto.aiHours;
    } else if (computedAiHours !== undefined) {
      // Snapshot was measured server-side (client sent no figure) — record
      // what was computed so the audit trail shows where the number came from.
      auditChanges.aiHours = computedAiHours;
      auditChanges.aiHoursSource = 'server-computed';
    }
    // Worth its own audit entry: unticking is a deliberate override of the
    // automatic 1/3 AI reduction, and reviewers get asked about those.
    if (dto.aiReductionApplied !== undefined)
      auditChanges.aiReductionApplied = dto.aiReductionApplied;
    if (dto.userFeedback !== undefined)
      auditChanges.userFeedback = dto.userFeedback;
    if (dto.hoursJustification !== undefined)
      auditChanges.hoursJustification = dto.hoursJustification;
    if (dto.adminComment !== undefined)
      auditChanges.adminComment = dto.adminComment;
    await this.prisma.submissionAuditLog.create({
      data: {
        submissionId,
        adminId: reviewerId,
        action: dto.approvalStatus !== undefined ? 'review' : 'update',
        newStatus: dto.approvalStatus || null,
        approvedHours: dto.approvedHours ?? null,
        changes: auditChanges as Prisma.InputJsonValue,
      },
    });

    // Reviewer's decision. When pending, record into the state machine —
    // it will finalize iff the fraud gate has already resolved.
    // When already finalized (approved/rejected), treat as an edit and sync
    // the Airtable record in place without re-running the state machine.
    if (dto.approvalStatus !== undefined) {
      const passed = dto.approvalStatus === 'approved';
      if (submission.approvalStatus === 'pending') {
        await this.submissionApprovalService.recordReviewerDecision(
          submissionId,
          passed,
          reviewerId,
          dto,
        );
        // Fire-and-forget: notify reviewers channel of the fresh verdict.
        void this.notifyReviewersChannelOfReview({
          submissionId,
          reviewerId,
          approvalStatus: dto.approvalStatus as 'approved' | 'rejected',
          approvedHours: dto.approvedHours ?? null,
          reviewerAnalysis: dto.hoursJustification ?? null,
          userFeedback: dto.userFeedback ?? null,
        });
      } else if (isStatusFlip) {
        // Superadmin override: flip approved↔rejected outside the state machine.
        await this.submissionApprovalService.applySuperadminOverride(
          submissionId,
          reviewerId,
          dto.approvalStatus as 'approved' | 'rejected',
          dto,
        );
      } else if (submission.approvalStatus === 'approved') {
        // Status restated to 'approved' on an already-approved row — treat as
        // an in-place edit (e.g. adjusting approvedHours).
        await this.submissionApprovalService.updateFinalizedSubmission(
          submissionId,
          reviewerId,
          dto,
        );
      }
      // Status restated to 'rejected' on an already-rejected row: no-op
      // beyond the unconditional field updates above.

      // Permanent rejection. Only valid alongside a 'rejected' verdict — the
      // user-facing reason is `userFeedback`, which is already persisted to
      // submission.hoursJustification via the field-update block above. We only
      // need to flip the project flag here; audit log already records the
      // review action with newStatus=rejected, and we add a perm_reject entry
      // so it shows up in audit filters.
      if (dto.permReject && dto.approvalStatus === 'rejected') {
        const reason = (dto.userFeedback ?? '').trim();
        if (!reason) {
          throw new BadRequestException(
            'permReject requires a userFeedback reason',
          );
        }
        const projectIdRow = await this.prisma.submission.findUniqueOrThrow({
          where: { submissionId },
          select: { projectId: true },
        });
        await this.prisma.project.update({
          where: { projectId: projectIdRow.projectId },
          data: { permReject: true },
        });
        await this.prisma.submissionAuditLog.create({
          data: {
            submissionId,
            adminId: reviewerId,
            action: AUDIT_ACTIONS.permReject,
            changes: { reason },
          },
        });
      }

      // Verdict submitted — release the claim so the next reviewer can pick
      // up another project without waiting for the stale timeout.
      await this.prisma.submission.update({
        where: { submissionId },
        data: { claimedById: null, claimedAt: null, claimHeartbeatAt: null },
      });
    } else if (submission.approvalStatus === 'approved') {
      // Field-only edit on an already-approved submission still needs Airtable sync.
      await this.submissionApprovalService.updateFinalizedSubmission(
        submissionId,
        reviewerId,
        dto,
      );
    }

    return {
      success: true,
      submissionId,
      status: dto.approvalStatus ?? submission.approvalStatus,
    };
  }

  /**
   * Quick-approve: auto-fills hours from hackatime and marks the reviewer gate
   * as passed. Final approval still requires fraud to pass.
   */
  async quickApproveSubmission(
    submissionId: number,
    reviewerId: number,
    dto: QuickApproveDto,
    reviewerRoles?: string[],
  ) {
    const submission = await this.prisma.submission.findUnique({
      where: { submissionId },
      include: { project: { select: { nowHackatimeHours: true } } },
    });
    if (!submission) {
      throw new NotFoundException(`Submission ${submissionId} not found`);
    }

    // Same gate as reviewSubmission — escalated submissions are admin-only.
    if (submission.sentToAdminAt && !hasRole(reviewerRoles, Role.Admin)) {
      throw new ForbiddenException(
        'This submission is in second review (sent to admin) — only admins can submit a verdict on it',
      );
    }

    if (dto.userFeedback !== undefined) {
      dto.userFeedback = await this.resolveAtMeForStorage(
        dto.userFeedback,
        reviewerId,
      );
    }

    // The submission's own frozen figure, not the project's live one: it is what
    // the verdict panel approves against and what buildFullJustification narrates.
    // Computing from the live figure here would make the justification describe
    // arithmetic that doesn't reach the number actually stored.
    const hackatimeHours =
      submission.hackatimeHours ?? submission.project.nowHackatimeHours ?? 0;

    // Quick approve applies the same automatic AI reduction the verdict panel
    // does — AI time is credited at 1/3 regardless of which button approved it.
    // Only the AI *share* is comparable: the breakdown is a live, non-deduped
    // query while the hours here are the project's tracked figure, so the share
    // is applied proportionally rather than the raw hour count subtracted.
    // A Hackatime failure must not block the approval, so it degrades to
    // crediting the tracked time in full with no AI snapshot recorded.
    let aiHours: number | null = null;
    try {
      const breakdown = await this.hackatimeService.getProjectHourBreakdown(
        submission.projectId,
      );
      if (breakdown.totalHours > 0 && breakdown.aiHours > 0) {
        const share = Math.min(1, breakdown.aiHours / breakdown.totalHours);
        aiHours = hackatimeHours * share;
      }
    } catch {
      aiHours = null;
    }

    const priorApproved = await this.prisma.submission.findFirst({
      where: {
        projectId: submission.projectId,
        approvalStatus: 'approved',
        submissionId: { not: submissionId },
        // Same predicate and ordering as getPriorApprovedInfo and the Airtable
        // delta query — "prior" has to mean the same submission everywhere, or
        // the hours written here disagree with the justification describing them.
        createdAt: { lt: submission.createdAt },
      },
      orderBy: { createdAt: 'desc' },
      select: {
        approvedHours: true,
        hackatimeHours: true,
        aiHours: true,
        aiReductionApplied: true,
      },
    });

    // An explicit hour count from the reviewer wins outright — that is a manual
    // figure, and the justification reports it as such. Otherwise: automatic AI
    // reduction, minus any manual deduction an earlier reviewer made on this
    // project, which stays deducted because that time is still inside the
    // cumulative tracked figure.
    const autoHours =
      (aiHours != null
        ? autoApprovedHours(hackatimeHours, aiHours)
        : hackatimeHours) -
      (priorApproved ? priorManualReduction(priorApproved) : 0);
    // Rounded to match what the verdict panel would have stored for the same
    // project, so the two approval paths can't leave different-looking figures.
    let approvedHours = dto.approvedHours ?? Math.round(autoHours * 100) / 100;

    // Approved hours are cumulative and overwrite the user's balance, so an
    // update can never land below what a previous submission already granted.
    if (
      priorApproved?.approvedHours != null &&
      approvedHours < priorApproved.approvedHours
    ) {
      approvedHours = priorApproved.approvedHours;
    }

    const autoAnalysis = `Quick approved with ${approvedHours.toFixed(1)} hours.`;
    const reviewerAnalysisText = dto.hoursJustification || autoAnalysis;

    await this.prisma.submission.update({
      where: { submissionId },
      data: {
        approvedHours,
        aiHours,
        aiReductionApplied: aiHours != null ? true : null,
        hoursJustification: dto.userFeedback || '',
      },
    });

    await this.prisma.submissionAuditLog.create({
      data: {
        submissionId,
        adminId: reviewerId,
        action: 'review',
        newStatus: 'approved',
        approvedHours,
        changes: {
          previousStatus: submission.approvalStatus,
          quickApprove: true,
          approvedHours,
          aiHours,
          userFeedback: dto.userFeedback || null,
        },
      },
    });

    await this.submissionApprovalService.recordReviewerDecision(
      submissionId,
      true,
      reviewerId,
      {
        approvalStatus: 'approved',
        approvedHours,
        hoursJustification: reviewerAnalysisText,
        userFeedback: dto.userFeedback,
        sendEmail: false,
      },
    );

    // Fire-and-forget: notify reviewers channel of the quick-approve verdict.
    void this.notifyReviewersChannelOfReview({
      submissionId,
      reviewerId,
      approvalStatus: 'approved',
      approvedHours,
      reviewerAnalysis: reviewerAnalysisText,
      userFeedback: dto.userFeedback ?? null,
    });

    // Quick-approve finalizes the verdict — release any active claim.
    await this.prisma.submission.update({
      where: { submissionId },
      data: { claimedById: null, claimedAt: null, claimHeartbeatAt: null },
    });

    return { success: true, submissionId, status: 'approved' };
  }

  /**
   * Escalate a submission to second review (the secondary admin-only queue,
   * "send to admin"). The required note explains why an admin needs to look
   * (shown on the second review queue card and in the review timeline). The
   * claim is released so the reviewer can move on;
   * plain reviewers can no longer submit a verdict until an admin either
   * decides or returns it to the regular queue.
   */
  async sendToAdmin(
    submissionId: number,
    reviewerId: number,
    dto: SendToAdminDto,
  ) {
    const submission = await this.prisma.submission.findUnique({
      where: { submissionId },
      select: {
        submissionId: true,
        approvalStatus: true,
        reviewPassed: true,
        sentToAdminAt: true,
      },
    });
    if (!submission) {
      throw new NotFoundException(`Submission ${submissionId} not found`);
    }
    if (
      submission.approvalStatus !== 'pending' ||
      submission.reviewPassed !== null
    ) {
      throw new BadRequestException(
        'Only pending, unreviewed submissions can be sent to second review',
      );
    }
    if (submission.sentToAdminAt) {
      throw new BadRequestException(
        'This submission is already in second review',
      );
    }
    const note = dto.note.trim();
    if (!note) {
      throw new BadRequestException(
        'A note explaining why this needs an admin is required',
      );
    }

    await this.prisma.submission.update({
      where: { submissionId },
      data: {
        sentToAdminAt: new Date(),
        sentToAdminById: reviewerId,
        sentToAdminNote: note,
        // Escalation ends this reviewer's session — release the claim so the
        // admin picking it up doesn't hit a takeover prompt.
        claimedById: null,
        claimedAt: null,
        claimHeartbeatAt: null,
      },
    });

    await this.prisma.submissionAuditLog.create({
      data: {
        submissionId,
        adminId: reviewerId,
        action: AUDIT_ACTIONS.sendToAdmin,
        changes: { note },
      },
    });

    return { success: true, submissionId };
  }

  /**
   * Admin-only: send an escalated submission back to the regular reviewer
   * queue (e.g. the concern was resolved without needing a verdict).
   */
  async returnToReviewerQueue(submissionId: number, adminId: number) {
    const submission = await this.prisma.submission.findUnique({
      where: { submissionId },
      select: { submissionId: true, sentToAdminAt: true },
    });
    if (!submission) {
      throw new NotFoundException(`Submission ${submissionId} not found`);
    }
    if (!submission.sentToAdminAt) {
      throw new BadRequestException('This submission is not in second review');
    }

    await this.prisma.submission.update({
      where: { submissionId },
      data: {
        sentToAdminAt: null,
        sentToAdminById: null,
        sentToAdminNote: null,
      },
    });

    await this.prisma.submissionAuditLog.create({
      data: {
        submissionId,
        adminId,
        action: AUDIT_ACTIONS.returnToQueue,
      },
    });

    return { success: true, submissionId };
  }

  async sendPreviewSlackMessage(
    submissionId: number,
    reviewerId: number,
    dto: PreviewSlackMessageDto,
  ) {
    const submission = await this.prisma.submission.findUnique({
      where: { submissionId },
      include: {
        project: { select: { projectTitle: true } },
      },
    });
    if (!submission) {
      throw new NotFoundException(`Submission ${submissionId} not found`);
    }

    const reviewer = await this.prisma.user.findUnique({
      where: { userId: reviewerId },
      select: { slackUserId: true },
    });
    if (!reviewer?.slackUserId) {
      throw new BadRequestException(
        'You do not have a linked Slack account to receive the test message.',
      );
    }

    // Normalize to canonical mention syntax (the same form stored in the DB);
    // Slack renders `<@U…>` as the live display name + ping, so the preview
    // matches what the recipient would actually see.
    const feedback =
      (await this.resolveAtMeForStorage(dto.userFeedback, reviewerId)) ?? '';

    const approved = dto.approved ?? true;
    const approvedHours =
      dto.approvedHours ??
      submission.approvedHours ??
      submission.hackatimeHours ??
      0;
    const projectTitle = submission.project.projectTitle;

    const frontendUrl =
      process.env.FRONTEND_URL || 'https://horizons.hackclub.com';
    const baseUrl = /^https?:\/\//.test(frontendUrl)
      ? frontendUrl
      : `https://${frontendUrl}`;
    const projectUrl = `${baseUrl}/app/projects/${submission.projectId}`;

    const blocks: Parameters<SlackService['sendDirectMessage']>[2] = [
      {
        type: 'context',
        elements: [
          {
            type: 'mrkdwn',
            text: ':test_tube: *Horizons Test Notification* (Only you can see this message)',
          },
        ],
      },
      {
        type: 'header',
        text: {
          type: 'plain_text',
          text: approved
            ? 'Submission is ship certified :check:'
            : 'Submission failed ship certification :X:',
          emoji: true,
        },
      },
      {
        type: 'section',
        text: {
          type: 'mrkdwn',
          text: approved
            ? `Your submission for *${projectTitle}* is ship certified.`
            : `Your submission for *${projectTitle}* failed ship certification.`,
        },
      },
    ];

    if (approved && approvedHours !== undefined) {
      blocks.push({
        type: 'section',
        text: {
          type: 'mrkdwn',
          text: `*Approved Hours:* ${approvedHours} hours`,
        },
      });
    }

    if (feedback) {
      blocks.push({
        type: 'section',
        text: {
          type: 'mrkdwn',
          text: `*Feedback:*\n>${feedback.split('\n').join('\n>')}`,
        },
      });
    }

    blocks.push({
      type: 'section',
      text: {
        type: 'mrkdwn',
        text: `<${projectUrl}|View your project →>`,
      },
    });

    const fallbackText = `[TEST] ${
      approved
        ? `Your submission for "${projectTitle}" is ship certified.${feedback ? ` Feedback: ${feedback}` : ''}`
        : `Your submission for "${projectTitle}" failed ship certification.${feedback ? ` Feedback: ${feedback}` : ''}`
    }`;

    return this.slackService.sendDirectMessage(
      reviewer.slackUserId,
      fallbackText,
      blocks,
    );
  }

  /**
   * Poll the fraud review platform for all projects awaiting a decision,
   * submit any that were missed (e.g. API was down), and update pass/fail status.
   */
  async refreshFraudStatuses() {
    return this.fraudReviewService.pollPendingProjects();
  }

  /**
   * Reviewer leaderboard + general review timing stats.
   * Leaderboard: broken down by all-time, past 7 days, and today.
   * General stats: longest wait, average and median review time (past 30 days).
   */
  async getReviewStats() {
    // Count by the reviewer's own decision (reviewPassed), not the finalized
    // approvalStatus — a review counts as soon as the reviewer approves/rejects,
    // regardless of whether the fraud (Joe) gate has resolved yet.
    const submissions = await this.prisma.submission.findMany({
      where: {
        reviewedBy: { not: null },
        reviewPassed: { not: null },
      },
      select: {
        reviewedBy: true,
        reviewedAt: true,
        createdAt: true,
      },
    });

    const now = new Date();
    const dayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const weekStart = new Date(dayStart);
    weekStart.setDate(weekStart.getDate() - 7);
    const thirtyDaysAgo = new Date(dayStart);
    thirtyDaysAgo.setDate(thirtyDaysAgo.getDate() - 30);

    // Leaderboard buckets keyed by reviewerId
    const allTime = new Map<string, number>();
    const week = new Map<string, number>();
    const day = new Map<string, number>();

    // Review durations for general stats (past 30 days only)
    const recentDurationsMs: number[] = [];

    for (const sub of submissions) {
      const reviewerId = sub.reviewedBy;
      allTime.set(reviewerId, (allTime.get(reviewerId) || 0) + 1);

      if (sub.reviewedAt && sub.reviewedAt >= weekStart) {
        week.set(reviewerId, (week.get(reviewerId) || 0) + 1);
      }
      if (sub.reviewedAt && sub.reviewedAt >= dayStart) {
        day.set(reviewerId, (day.get(reviewerId) || 0) + 1);
      }

      // Review duration = reviewedAt - createdAt
      if (sub.reviewedAt && sub.reviewedAt >= thirtyDaysAgo) {
        recentDurationsMs.push(
          sub.reviewedAt.getTime() - sub.createdAt.getTime(),
        );
      }
    }

    // Resolve reviewer names
    const reviewerIds = [...allTime.keys()]
      .map((id) => parseInt(id))
      .filter((id) => !isNaN(id));
    const reviewerUsers = await this.prisma.user.findMany({
      where: { userId: { in: reviewerIds } },
      select: { userId: true, firstName: true, lastName: true },
    });
    const userMap = new Map(reviewerUsers.map((u) => [u.userId.toString(), u]));

    const buildLeaderboard = (bucket: Map<string, number>) =>
      [...bucket.entries()]
        .map(([id, count]) => {
          const user = userMap.get(id);
          return {
            reviewerId: id,
            name: user ? `${user.firstName} ${user.lastName}` : `User ${id}`,
            count,
          };
        })
        .sort((a, b) => b.count - a.count);

    // General stats from past-30-day durations
    recentDurationsMs.sort((a, b) => a - b);
    const toHours = (ms: number) =>
      Math.round((ms / (1000 * 60 * 60)) * 10) / 10;

    const longestWaitHours =
      recentDurationsMs.length > 0
        ? toHours(recentDurationsMs[recentDurationsMs.length - 1])
        : null;
    const avgReviewHours =
      recentDurationsMs.length > 0
        ? toHours(
            recentDurationsMs.reduce((a, b) => a + b, 0) /
              recentDurationsMs.length,
          )
        : null;
    let medianReviewHours: number | null = null;
    if (recentDurationsMs.length > 0) {
      const mid = Math.floor(recentDurationsMs.length / 2);
      const medianMs =
        recentDurationsMs.length % 2 === 1
          ? recentDurationsMs[mid]
          : (recentDurationsMs[mid - 1] + recentDurationsMs[mid]) / 2;
      medianReviewHours = toHours(medianMs);
    }

    // Pending submissions for longest current wait
    const oldestPending = await this.prisma.submission.findFirst({
      where: { approvalStatus: 'pending' },
      orderBy: { createdAt: 'asc' },
      select: { createdAt: true },
    });
    const longestCurrentWaitHours = oldestPending
      ? toHours(now.getTime() - oldestPending.createdAt.getTime())
      : null;

    const thirtyDaysWindow = new Date(dayStart);
    thirtyDaysWindow.setDate(thirtyDaysWindow.getDate() - 30);

    const [
      hours,
      timings,
      projects,
      historical,
      hoursDistribution,
      userHoursDistribution,
    ] = await Promise.all([
      this.metricsService.computeReviewHours(),
      this.metricsService.computeReviewTimings(),
      this.metricsService.computeReviewProjects(),
      this.metricsService.computeHistorical(thirtyDaysWindow),
      this.metricsService.computeProjectHoursDistribution(),
      this.metricsService.computeUserHoursDistribution(),
    ]);

    return {
      leaderboard: {
        allTime: buildLeaderboard(allTime),
        week: buildLeaderboard(week),
        day: buildLeaderboard(day),
      },
      general: {
        longestWaitLast30Days: longestWaitHours,
        avgReviewTimeLast30Days: avgReviewHours,
        medianReviewTimeLast30Days: medianReviewHours,
        longestCurrentWait: longestCurrentWaitHours,
        reviewsLast30Days: recentDurationsMs.length,
      },
      hours,
      hoursDistribution,
      userHoursDistribution,
      reviewStats: timings,
      reviewProjects: projects,
      historical: {
        reviewsCompleted: historical.reviewsCompleted,
        projectsShipped: historical.projectsShipped,
        projectsFraudChecked: historical.projectsFraudChecked,
        medianReviewTimeHours: historical.medianReviewTimeHours,
        medianFraudCheckTimeHours: historical.medianFraudCheckTimeHours,
      },
    };
  }

  /**
   * User-hours distribution scoped to an event (by pinned-event slug).
   * Pass an empty/undefined slug to count all users — same shape as the
   * field bundled into `getReviewStats`.
   */
  async getUserHoursDistribution(eventSlug?: string) {
    return this.metricsService.computeUserHoursDistribution({
      eventSlug: eventSlug && eventSlug !== 'all' ? eventSlug : undefined,
    });
  }

  /**
   * List submissions a reviewer has voted on, newest first. Includes those
   * still pending fraud reconciliation (reviewPassed set, approvalStatus
   * stuck on pending) so opening such a project from the gallery can resolve
   * to a real submission instead of silently redirecting.
   * Frontend splits this into "mine" vs "all" using currentReviewerId.
   */
  async getPastReviews(currentReviewerId: number, viewerRoles?: string[]) {
    // Joe project id is an admin-only lookup handle (see getReviewQueue).
    const isAdmin = hasRole(viewerRoles, Role.Admin);
    const submissions = await this.prisma.submission.findMany({
      where: {
        reviewedBy: { not: null },
      },
      orderBy: { reviewedAt: 'desc' },
      select: {
        submissionId: true,
        projectId: true,
        approvalStatus: true,
        reviewPassed: true,
        approvedHours: true,
        hackatimeHours: true,
        reviewedBy: true,
        reviewedAt: true,
        project: {
          select: {
            projectId: true,
            projectTitle: true,
            projectType: true,
            joeProjectId: true,
            user: { select: SCOPED_USER_SELECT },
          },
        },
      },
    });

    const reviewerIds = [
      ...new Set(
        submissions
          .map((s) => s.reviewedBy)
          .filter((id): id is string => id !== null)
          .map((id) => parseInt(id))
          .filter((id) => !isNaN(id)),
      ),
    ];
    const reviewers = await this.prisma.user.findMany({
      where: { userId: { in: reviewerIds } },
      select: { userId: true, firstName: true, lastName: true },
    });
    const reviewerMap = new Map(reviewers.map((r) => [r.userId.toString(), r]));

    const displayNameMap = await this.fetchDisplayNamesFor(
      submissions.map((s) => s.project.user),
    );

    const reviews = submissions.map((s) => {
      const reviewer = s.reviewedBy ? reviewerMap.get(s.reviewedBy) : null;
      return {
        submissionId: s.submissionId,
        projectId: s.projectId,
        projectTitle: s.project.projectTitle,
        projectType: s.project.projectType,
        joeProjectId: isAdmin ? s.project.joeProjectId : null,
        reviewerId: s.reviewedBy,
        reviewerName: reviewer
          ? `${reviewer.firstName} ${reviewer.lastName}`
          : s.reviewedBy
            ? `User ${s.reviewedBy}`
            : 'Unknown',
        // Overall reconciled outcome (reviewer + fraud gates).
        approvalStatus: s.approvalStatus,
        // Reviewer's own decision — can diverge from approvalStatus when fraud
        // silently rejects a reviewer-approved submission.
        reviewPassed: s.reviewPassed,
        approvedHours: s.approvedHours,
        hackatimeHours: s.hackatimeHours,
        reviewedAt: s.reviewedAt,
        user: this.scopeUserData(s.project.user, displayNameMap),
      };
    });

    return { currentReviewerId, reviews };
  }

  /**
   * Submissions silently rejected by fraud (silentReject=true). User-facing
   * responses mask these as 'pending' so fraud actors get no feedback —
   * reviewers see the truth here so they can search for fraud-killed
   * projects without combing the regular past-reviews list.
   */
  async getFraudRejectedSubmissions(viewerRoles?: string[]) {
    // Joe project id is an admin-only lookup handle (see getReviewQueue).
    const isAdmin = hasRole(viewerRoles, Role.Admin);
    const submissions = await this.prisma.submission.findMany({
      where: { silentReject: true },
      orderBy: [{ finalizedAt: 'desc' }, { createdAt: 'desc' }],
      select: {
        submissionId: true,
        projectId: true,
        createdAt: true,
        finalizedAt: true,
        project: {
          select: {
            projectId: true,
            projectTitle: true,
            projectType: true,
            joeProjectId: true,
            user: { select: SCOPED_USER_SELECT },
          },
        },
      },
    });

    const displayNameMap = await this.fetchDisplayNamesFor(
      submissions.map((s) => s.project.user),
    );

    return submissions.map((s) => ({
      submissionId: s.submissionId,
      projectId: s.projectId,
      projectTitle: s.project.projectTitle,
      projectType: s.project.projectType,
      joeProjectId: isAdmin ? s.project.joeProjectId : null,
      finalizedAt: s.finalizedAt,
      createdAt: s.createdAt,
      user: this.scopeUserData(s.project.user, displayNameMap),
    }));
  }

  /** Save the adminComment field on a project or user. */
  async saveNote(
    targetType: 'project' | 'user',
    targetId: number,
    dto: SaveNoteDto,
    reviewerId: number,
  ) {
    if (targetType === 'project') {
      const prior = await this.prisma.project.findUnique({
        where: { projectId: targetId },
        select: { adminComment: true },
      });
      await this.prisma.project.update({
        where: { projectId: targetId },
        data: { adminComment: dto.content },
      });
      // Anchor the audit entry to the latest submission on this project.
      // Projects with no submissions yet won't be audited — notes before a
      // first submission have nothing to show up on in the timeline.
      const latest = await this.prisma.submission.findFirst({
        where: { projectId: targetId },
        orderBy: { createdAt: 'desc' },
        select: { submissionId: true },
      });
      if (latest) {
        await this.prisma.submissionAuditLog.create({
          data: {
            submissionId: latest.submissionId,
            adminId: reviewerId,
            action: AUDIT_ACTIONS.noteUpdate,
            changes: {
              targetType: 'project',
              targetId,
              previous: prior?.adminComment ?? '',
              next: dto.content,
            },
          },
        });
      }
    } else {
      // TODO: user-level note audit has no natural submission anchor.
      // Revisit if we add a user-scoped audit log.
      await this.prisma.user.update({
        where: { userId: targetId },
        data: { adminComment: dto.content },
      });
    }
    return { content: dto.content };
  }

  /** Read the adminComment field from a project or user. */
  async getNote(targetType: 'project' | 'user', targetId: number) {
    if (targetType === 'project') {
      const project = await this.prisma.project.findUnique({
        where: { projectId: targetId },
        select: { adminComment: true },
      });
      return { content: project?.adminComment ?? '' };
    }
    const user = await this.prisma.user.findUnique({
      where: { userId: targetId },
      select: { adminComment: true },
    });
    return { content: user?.adminComment ?? '' };
  }

  async saveChecklist(submissionId: number, dto: SaveChecklistDto) {
    return this.prisma.reviewerChecklist.upsert({
      where: { submissionId },
      update: { checkedItems: dto.checkedItems },
      create: {
        submissionId,
        checkedItems: dto.checkedItems,
      },
    });
  }

  async getChecklist(submissionId: number) {
    const checklist = await this.prisma.reviewerChecklist.findUnique({
      where: { submissionId },
    });
    return { checkedItems: (checklist?.checkedItems as number[]) ?? [] };
  }

  /**
   * Strip PII from user data — only expose what reviewers need. Real name is
   * intentionally omitted; reviewers see the Slack username (the user's
   * public Slack handle) instead. Age is computed from birthday; birthday
   * itself is not returned.
   *
   * `displayNameMap` should be pre-fetched via `fetchDisplayNamesFor()` so we
   * don't issue a Slack round-trip per user inside a hot loop.
   */
  private scopeUserData(
    user: {
      userId: number;
      slackUserId: string | null;
      birthday: Date | null;
      hackatimeStartDate: Date | null;
      country: string | null;
      pinnedEvent: {
        event: { slug: string; title: string };
      } | null;
    },
    displayNameMap: Map<string, string>,
  ) {
    let age: number | null = null;
    if (user.birthday) {
      const today = new Date();
      const birth = new Date(user.birthday);
      age = today.getFullYear() - birth.getFullYear();
      const monthDiff = today.getMonth() - birth.getMonth();
      if (
        monthDiff < 0 ||
        (monthDiff === 0 && today.getDate() < birth.getDate())
      ) {
        age--;
      }
    }

    return {
      userId: user.userId,
      displayName: user.slackUserId
        ? (displayNameMap.get(user.slackUserId) ?? null)
        : null,
      slackUserId: user.slackUserId,
      age,
      hackatimeStartDate: user.hackatimeStartDate,
      country: user.country,
      eventSlug: user.pinnedEvent?.event.slug ?? null,
      eventTitle: user.pinnedEvent?.event.title ?? null,
    };
  }

  /**
   * Batch-fetch Slack display names for any user with a slackUserId.
   * Returns an empty map if no users have a slackUserId.
   */
  private async fetchDisplayNamesFor(
    users: Array<{ slackUserId: string | null }>,
  ): Promise<Map<string, string>> {
    const ids = [
      ...new Set(
        users
          .map((u) => u.slackUserId)
          .filter((id): id is string => id !== null),
      ),
    ];
    if (ids.length === 0) return new Map();
    return this.slackService.getDisplayNames(ids);
  }

  /**
   * Build a reverse-chronological timeline from all submissions and their audit logs.
   */
  private buildTimeline(
    submissions: Array<{
      submissionId: number;
      hackatimeHours: number | null;
      approvalStatus: string;
      createdAt: Date;
      auditLogs: Array<{
        id: number;
        adminId: number;
        action: string;
        newStatus: string | null;
        approvedHours: number | null;
        changes: unknown;
        createdAt: Date;
      }>;
    }>,
    reviewerMap: Map<
      number,
      { userId: number; firstName: string; lastName: string }
    >,
  ) {
    type TimelineEntry =
      | {
          type: 'submitted' | 'resubmitted';
          hours: number | null;
          timestamp: Date;
        }
      | {
          type: 'approved' | 'rejected';
          reviewerName: string;
          userFeedback: string | null;
          hoursJustification: string | null;
          approvedHours: number | null;
          submittedHours: number | null;
          timestamp: Date;
        }
      | {
          type: 'sent_to_admin' | 'returned_to_queue';
          reviewerName: string;
          note: string | null;
          timestamp: Date;
        };

    const events: TimelineEntry[] = [];

    // Sort submissions oldest first to determine first vs re-submission
    const sorted = [...submissions].sort(
      (a, b) =>
        new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime(),
    );

    for (let i = 0; i < sorted.length; i++) {
      const sub = sorted[i];
      const isFirst = i === 0;

      events.push({
        type: isFirst ? 'submitted' : 'resubmitted',
        hours: sub.hackatimeHours,
        timestamp: sub.createdAt,
      });

      // Add review events from audit logs
      for (const log of sub.auditLogs) {
        const reviewer = reviewerMap.get(log.adminId);
        const reviewerName = reviewer
          ? `${reviewer.firstName} ${reviewer.lastName}`
          : 'Unknown';
        const changes = log.changes as Record<string, unknown> | null;

        if (log.action === 'review' && log.newStatus) {
          events.push({
            type: log.newStatus === 'approved' ? 'approved' : 'rejected',
            reviewerName,
            userFeedback: (changes?.userFeedback as string) ?? null,
            hoursJustification: (changes?.hoursJustification as string) ?? null,
            approvedHours: log.approvedHours,
            submittedHours: sub.hackatimeHours,
            timestamp: log.createdAt,
          });
        } else if (
          log.action === AUDIT_ACTIONS.sendToAdmin ||
          log.action === AUDIT_ACTIONS.returnToQueue
        ) {
          events.push({
            type:
              log.action === AUDIT_ACTIONS.sendToAdmin
                ? 'sent_to_admin'
                : 'returned_to_queue',
            reviewerName,
            note: (changes?.note as string) ?? null,
            timestamp: log.createdAt,
          });
        }
      }
    }

    // Newest first
    events.sort(
      (a, b) =>
        new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime(),
    );
    return events;
  }

  /**
   * Post a record of a reviewer's verdict to the reviewers Slack channel.
   * Fire-and-forget — failures log and swallow so the API response isn't held
   * up by Slack. Skips silently when SLACK_REVIEW_NOTIFICATIONS_CHANNEL isn't
   * configured (e.g. local dev).
   */
  private async notifyReviewersChannelOfReview(input: {
    submissionId: number;
    reviewerId: number;
    approvalStatus: 'approved' | 'rejected';
    approvedHours: number | null;
    reviewerAnalysis: string | null;
    userFeedback: string | null;
  }): Promise<void> {
    const channelId = process.env.SLACK_REVIEW_NOTIFICATIONS_CHANNEL;
    if (!channelId) return;

    try {
      const submission = await this.prisma.submission.findUnique({
        where: { submissionId: input.submissionId },
        select: {
          project: {
            select: {
              projectId: true,
              projectTitle: true,
              repoUrl: true,
            },
          },
        },
      });
      if (!submission?.project) return;

      const reviewer = await this.prisma.user.findUnique({
        where: { userId: input.reviewerId },
        select: { firstName: true, lastName: true, slackUserId: true },
      });

      const frontendUrl =
        process.env.FRONTEND_URL || 'https://horizons.hackclub.com';
      const baseUrl = /^https?:\/\//.test(frontendUrl)
        ? frontendUrl
        : `https://${frontendUrl}`;
      const projectUrl = `${baseUrl}/app/projects/${submission.project.projectId}`;

      // Manifest lookup is best-effort: only surface a section when we
      // actually queried (enabled + repoUrl present). We treat "found in
      // manifest" as "cross-submitted to a *non-Horizons* YSWS" — Horizons
      // itself drafts a manifest record on project create, so a bare lookup
      // hit is meaningless. Mirrors the filter in ManifestLookup.svelte.
      let crossSubmittedYswsNames: string[] | null = null;
      if (submission.project.repoUrl && this.manifestService.isEnabled()) {
        try {
          const manifest = await this.manifestService.lookup(
            submission.project.repoUrl,
          );
          if (manifest) {
            // Mirrors ManifestLookup.svelte: drop our own YSWS and any
            // pre-Horizons rows. Cutoff uses approvedAt — when the other YSWS
            // actually approved the work, not when Manifest indexed the row.
            // Drafts (no approvedAt) pass through.
            const horizonsStartMs = Date.parse(
              process.env.HACKATIME_CUTOFF_DATE || '2026-02-21T00:00:00Z',
            );
            const others = manifest.submissions.filter((s) => {
              if ((s.yswsName ?? '').toLowerCase() === 'horizons') return false;
              if (s.approvedAt) {
                const approved = Date.parse(s.approvedAt);
                if (Number.isFinite(approved) && approved < horizonsStartMs)
                  return false;
              }
              return true;
            });
            crossSubmittedYswsNames = [
              ...new Set(
                others
                  .map((s) => s.yswsName ?? s.ysws ?? null)
                  .filter((n): n is string => !!n),
              ),
            ];
          } else {
            crossSubmittedYswsNames = [];
          }
        } catch {
          crossSubmittedYswsNames = null;
        }
      }

      const approved = input.approvalStatus === 'approved';
      const verdictWord = approved ? 'Approved' : 'Rejected';
      const verdictEmoji = approved ? ':white_check_mark:' : ':x:';
      const reviewerLabel = reviewer?.slackUserId
        ? `<@${reviewer.slackUserId}>`
        : reviewer
          ? `*${reviewer.firstName}${reviewer.lastName ? ' ' + reviewer.lastName : ''}*`
          : 'Reviewer';
      const hoursSuffix =
        approved && input.approvedHours != null
          ? ` · *${input.approvedHours}h*`
          : '';

      const blocks: Parameters<SlackService['postToChannel']>[2] = [
        {
          type: 'header',
          text: {
            type: 'plain_text',
            text: `${verdictWord}: ${submission.project.projectTitle}`,
            emoji: true,
          },
        },
        {
          type: 'context',
          elements: [
            {
              type: 'mrkdwn',
              text: `${verdictEmoji} ${reviewerLabel} reviewed <${projectUrl}|${submission.project.projectTitle}>${hoursSuffix}`,
            },
          ],
        },
      ];

      const analysis = input.reviewerAnalysis?.trim();
      if (analysis) {
        blocks.push({
          type: 'section',
          text: {
            type: 'mrkdwn',
            text: `*Justification:*\n>${analysis.split('\n').join('\n>')}`,
          },
        });
      }

      const feedback = input.userFeedback?.trim();
      if (feedback) {
        blocks.push({
          type: 'section',
          text: {
            type: 'mrkdwn',
            text: `*Feedback to user:*\n>${feedback.split('\n').join('\n>')}`,
          },
        });
      }

      if (crossSubmittedYswsNames !== null) {
        const text =
          crossSubmittedYswsNames.length > 0
            ? `:warning: Also submitted to ${crossSubmittedYswsNames.length} other YSWS: ${crossSubmittedYswsNames.join(', ')}`
            : ':open_file_folder: No other YSWS submissions detected.';
        blocks.push({
          type: 'context',
          elements: [{ type: 'mrkdwn', text }],
        });
      }

      const fallback = `${verdictWord}: ${submission.project.projectTitle}`;
      const result = await this.slackService.postToChannel(
        channelId,
        fallback,
        blocks,
      );
      if (!result.success) {
        this.logger.warn(
          `Review notification post failed for submission ${input.submissionId}: ${result.error}`,
        );
      }
    } catch (error) {
      this.logger.warn(
        // oxlint-disable-next-line typescript/no-base-to-string -- non-Error throwables are logged as-is
        `Review notification threw for submission ${input.submissionId}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
}
