import {
  Injectable,
  NotFoundException,
  ForbiddenException,
  BadRequestException,
  ConflictException,
} from '@nestjs/common';
import { PrismaService } from '../prisma.service';
import { CreateProjectDto } from './dto/create-project.dto';
import { UpdateProjectDto } from './dto/update-project.dto';
import { CreateSubmissionDto } from './dto/create-submission.dto';
import { UpdateHackatimeProjectsDto } from './dto/update-hackatime-projects.dto';
import { RedisService } from '../redis.service';
import { randomBytes } from 'crypto';
import { PosthogService } from '../posthog/posthog.service';
import { AirtableService } from '../airtable/airtable.service';
import { FraudReviewService } from '../fraud-review/fraud-review.service';
import { ManifestService } from '../manifest/manifest.service';
import { StreakService } from '../streaks/streak.service';
import { HackatimeService } from '../hackatime/hackatime.service';
import { SlackService } from '../slack/slack.service';
import { BalanceService } from '../balance/balance.service';
import { AUDIT_ACTIONS } from '../submission-approval/audit-actions';
import { isAgedOut } from '../utils/age';
import { Prisma, Submission } from '../../generated/prisma/client';

type UserScopedSubmission<T> = Omit<
  T,
  | 'reviewPassed'
  | 'silentReject'
  | 'pendingSendEmail'
  | 'finalizedAt'
  | 'reviewedBy'
  | 'airtableRecId'
  | 'reviewerAnalysis'
  | 'aiHours'
  | 'aiReductionApplied'
  | 'sentToAdminAt'
  | 'sentToAdminById'
  | 'sentToAdminNote'
> & { verifyingHours: boolean };

interface SubmissionInternalFields {
  hoursJustification?: string | null;
  pendingSendEmail?: unknown;
  finalizedAt?: unknown;
  reviewedBy?: unknown;
  airtableRecId?: unknown;
  reviewerAnalysis?: unknown;
  aiHours?: unknown;
  aiReductionApplied?: unknown;
  sentToAdminAt?: unknown;
  sentToAdminById?: unknown;
  sentToAdminNote?: unknown;
}

type HackatimeProjectEntry =
  | string
  | { name?: string; projectName?: string; total_duration?: number };

type HackatimeProjectsResponse =
  | HackatimeProjectEntry[]
  | {
      projects?: HackatimeProjectEntry[];
      name?: string;
      projectName?: string;
      total_duration?: number;
    };

interface HackatimeStatsResponse {
  data?: {
    projects?: { name?: string; total_seconds?: number }[];
  };
}

@Injectable()
export class ProjectsService {
  constructor(
    private prisma: PrismaService,
    private redis: RedisService,
    private posthog: PosthogService,
    private airtableService: AirtableService,
    private fraudReviewService: FraudReviewService,
    private manifestService: ManifestService,
    private streakService: StreakService,
    private hackatimeService: HackatimeService,
    private slackService: SlackService,
    private balanceService: BalanceService,
  ) {}

  private excludeAdminFields<T extends Record<string, any>>(
    obj: T,
  ): Omit<
    T,
    | 'hoursJustification'
    | 'adminComment'
    | 'joeProjectId'
    | 'joeFraudPassed'
    | 'joeFraudReviewedAt'
    | 'joeTrustScore'
    | 'joeJustification'
    | 'joeOutcomeStatus'
    | 'joeOutcomeReason'
    | 'joeOutcomeRecordedAt'
  > {
    const {
      hoursJustification: _hj,
      adminComment: _ac,
      joeProjectId: _jp,
      joeFraudPassed: _jf,
      joeFraudReviewedAt: _jfr,
      joeTrustScore: _jt,
      joeJustification: _jj,
      joeOutcomeStatus: _jos,
      joeOutcomeReason: _jor,
      joeOutcomeRecordedAt: _jora,
      ...rest
    } = obj;
    return rest;
  }

  /**
   * User-facing view of a Submission. Strips admin-only fields and maps
   * silent-reject rows to 'pending' so fraud actors get no feedback that their
   * submission was rejected.
   */
  scopeSubmissionForUser<
    T extends {
      approvalStatus: 'pending' | 'approved' | 'rejected';
      silentReject: boolean;
      reviewPassed: boolean | null;
    },
  >(submission: T): UserScopedSubmission<T> {
    const {
      reviewPassed: _rp,
      silentReject: _sr,
      pendingSendEmail: _pe,
      finalizedAt: _fa,
      reviewedBy: _rb,
      airtableRecId: _ar,
      reviewerAnalysis: _ra,
      aiHours: _ah,
      aiReductionApplied: _ara,
      // Admin-queue escalation is internal — users must not learn their
      // submission was flagged for an admin look.
      sentToAdminAt: _sa,
      sentToAdminById: _sb,
      sentToAdminNote: _sn,
      ...rest
    } = submission as T & SubmissionInternalFields;
    const approvalStatus = submission.silentReject
      ? 'pending'
      : submission.approvalStatus;
    return {
      ...rest,
      approvalStatus,
      // Reviewers save feedback drafts to hoursJustification before finalizing
      // a verdict. Hide it until the submission is approved or rejected so
      // users only see finished feedback (and silent-rejects see none).
      hoursJustification:
        approvalStatus === 'pending' ? null : rest.hoursJustification,
      // Once a reviewer has approved, the tracker shows "verifying hours" and
      // STAYS there regardless of how the fraud gate resolves:
      //   - fraud pending → still pending, awaiting the fraud result
      //   - fraud passed  → approvalStatus flips to 'approved' (shows "approved")
      //   - fraud failed  → silent-reject; raw approvalStatus is 'rejected' (and
      //                     remapped to 'pending' above), but we KEEP showing
      //                     "verifying hours" so fraud actors get no rejection
      //                     signal — no revert to "under review", no feedback.
      // If the reviewer never approved (reviewPassed !== true) this stays false,
      // so fresh pending rows show "under review" and normal (non-silent)
      // rejections show "rejected".
      verifyingHours:
        submission.reviewPassed === true &&
        (submission.approvalStatus === 'pending' ||
          submission.silentReject === true),
    };
  }

  /**
   * User-facing view of a Project that may have a `submissions` array included.
   * Strips admin fields on the project AND recursively scopes every nested
   * submission. Use this on any endpoint that returns a Project with submissions.
   */
  private scopeProjectForUser<T extends Record<string, any>>(project: T) {
    const stripped = this.excludeAdminFields(project);
    const submissions: unknown = project.submissions;
    if (Array.isArray(submissions)) {
      (stripped as Record<string, unknown>).submissions = (
        submissions as Submission[]
      ).map((s) => this.scopeSubmissionForUser(s));
    }
    return stripped;
  }

  /**
   * Walk the submissions on a scoped project and rewrite Slack mention syntax
   * (`<@U…>`) in `hoursJustification` to `@<displayName>` so the user-facing
   * UI doesn't show raw mention IDs.
   */
  private async renderSubmissionMentions(scopedProject: {
    submissions?: { hoursJustification?: string | null }[];
  }): Promise<void> {
    const submissions = scopedProject?.submissions;
    if (!Array.isArray(submissions)) return;
    await Promise.all(
      submissions.map(async (s) => {
        if (s?.hoursJustification) {
          s.hoursJustification = await this.slackService.renderMentionsAsText(
            s.hoursJustification,
          );
        }
      }),
    );
  }

  async createProject(createProjectDto: CreateProjectDto, userId: number) {
    // Aged-out users (19+) keep ownership of existing projects and can still
    // ship them, but starting fresh ones is reserved for current members.
    const creator = await this.prisma.user.findUnique({
      where: { userId },
      select: { birthday: true, ageOverride: true },
    });

    if (!creator) {
      throw new NotFoundException('User not found');
    }

    if (isAgedOut(creator.birthday, creator.ageOverride)) {
      throw new ForbiddenException(
        "You've aged out of Hack Club, so you can't start new projects. You can still finish and ship the projects you already created.",
      );
    }

    const lockKey = `project-create-lock:${userId}`;
    const lockValue = randomBytes(16).toString('hex');
    const lockTTL = 10;

    const lockAcquired = await this.redis.acquireLock(
      lockKey,
      lockValue,
      lockTTL,
    );

    if (!lockAcquired) {
      throw new BadRequestException(
        'Project creation already in progress. Please wait a moment and try again.',
      );
    }

    try {
      // Count all projects ever (including soft-deleted) so users who delete
      // their first draft and create another don't re-fire the one-time
      // firstProjectCreated / onboardingCompleted Airtable events.
      const existingProjectsCount = await this.prisma.project.count({
        where: { userId },
      });

      const project = await this.prisma.project.create({
        data: {
          userId,
          projectTitle: createProjectDto.projectTitle,
          projectType: createProjectDto.projectType,
          description: createProjectDto.projectDescription,
          readmeUrl: createProjectDto.readmeUrl,
          repoUrl: createProjectDto.repoUrl,
          playableUrl: createProjectDto.playableUrl,
          screenshotUrl: createProjectDto.screenshotUrl,
        },
        include: {
          user: {
            select: {
              userId: true,
              email: true,
              firstName: true,
              lastName: true,
            },
          },
        },
      });

      this.posthog.capture({
        distinctId: String(userId),
        event: 'project_created_backend',
        properties: {
          projectId: project.projectId,
          projectType: project.projectType,
        },
      });

      if (project.repoUrl) {
        this.manifestService.createDraft(project.repoUrl).catch(() => {});
      }

      if (existingProjectsCount === 0) {
        await this.prisma.user.update({
          where: { userId },
          data: {
            onboardComplete: true,
            onboardedAt: new Date(),
          },
        });

        this.posthog.capture({
          distinctId: String(userId),
          event: 'onboarding_completed_backend',
          properties: {
            projectId: project.projectId,
          },
        });

        this.airtableService
          .syncUserEvent(project.user.email, userId, 'firstProjectCreated')
          .catch((err) =>
            console.error(
              'Error syncing firstProjectCreated event to Airtable:',
              err,
            ),
          );

        this.airtableService
          .syncUserEvent(project.user.email, userId, 'onboardingCompleted')
          .catch((err) =>
            console.error(
              'Error syncing onboardingCompleted event to Airtable:',
              err,
            ),
          );
      }

      return this.excludeAdminFields(project);
    } finally {
      await this.redis.releaseLock(lockKey, lockValue);
    }
  }

  async getUserProjects(userId: number) {
    const projects = await this.prisma.project.findMany({
      where: { userId, deletedAt: null },
      include: {
        submissions: true,
      },
      orderBy: { createdAt: 'desc' },
    });

    const scoped = projects.map((p) => this.scopeProjectForUser(p));
    await Promise.all(scoped.map((p) => this.renderSubmissionMentions(p)));
    return scoped;
  }

  async getProject(projectId: number, userId: number) {
    const project = await this.prisma.project.findUnique({
      where: { projectId },
      include: {
        user: {
          select: {
            userId: true,
            firstName: true,
            lastName: true,
          },
        },
        submissions: true,
      },
    });

    if (!project || project.deletedAt) {
      throw new NotFoundException('Project not found');
    }

    if (project.userId !== userId) {
      throw new ForbiddenException('Access denied');
    }

    const scoped = this.scopeProjectForUser(project);
    await this.renderSubmissionMentions(scoped);
    return scoped;
  }

  /**
   * Public, read-only view of a project for sharing. Returns only fields the
   * owner has authored (title, description, links, screenshot) plus the
   * author's name. Drafts (no submissions) and fraud-flagged projects are
   * hidden as 404 to avoid promoting either to the public.
   */
  async getPublicProject(projectId: number) {
    const project = await this.prisma.project.findUnique({
      where: { projectId },
      select: {
        projectId: true,
        projectTitle: true,
        projectType: true,
        description: true,
        screenshotUrl: true,
        playableUrl: true,
        repoUrl: true,
        readmeUrl: true,
        journalUrl: true,
        createdAt: true,
        updatedAt: true,
        deletedAt: true,
        joeFraudPassed: true,
        user: {
          select: {
            slackUserId: true,
          },
        },
        _count: {
          select: { submissions: true },
        },
      },
    });

    if (
      !project ||
      project.deletedAt ||
      project._count.submissions === 0 ||
      project.joeFraudPassed === false
    ) {
      throw new NotFoundException('Project not found');
    }

    // Resolve only the Slack display name (no real first/last name leaks).
    let displayName: string | null = null;
    if (project.user.slackUserId) {
      const map = await this.slackService.getDisplayNames([
        project.user.slackUserId,
      ]);
      displayName = map.get(project.user.slackUserId) ?? null;
    }

    const {
      joeFraudPassed: _f,
      deletedAt: _d,
      _count: _c,
      user: _u,
      ...publicFields
    } = project;
    return { ...publicFields, user: { displayName } };
  }

  async createSubmission(
    createSubmissionDto: CreateSubmissionDto,
    userId: number,
  ) {
    const projectId = createSubmissionDto.projectId;

    // Get project with user data for validation
    const project = await this.prisma.project.findUnique({
      where: { projectId },
      include: {
        user: true,
      },
    });

    if (!project || project.deletedAt) {
      throw new NotFoundException('Project not found');
    }

    if (project.userId !== userId) {
      throw new ForbiddenException('Access denied');
    }

    if (project.permReject) {
      throw new ForbiddenException(
        'This project has been permanently rejected. See your project page for the reviewer feedback.',
      );
    }

    // Check if submissions are globally frozen. A total freeze blocks everyone;
    // a regular freeze blocks everyone except whitelisted users.
    const globalSettings = await this.prisma.globalSettings.findUnique({
      where: { id: 'global' },
    });
    if (globalSettings?.totalSubmissionsFrozen) {
      throw new ForbiddenException(
        'Submissions are currently frozen. Please try again later.',
      );
    }
    if (
      globalSettings?.submissionsFrozen &&
      !(globalSettings.submissionWhitelist ?? []).includes(userId)
    ) {
      throw new ForbiddenException(
        'Submissions are currently frozen. Please try again later.',
      );
    }

    // Validate required user fields
    const user = project.user;
    if (!user.firstName || !user.lastName || !user.email || !user.birthday) {
      throw new ForbiddenException(
        'User profile incomplete. Please complete your profile first.',
      );
    }

    if (
      !user.addressLine1 ||
      !user.city ||
      !user.state ||
      !user.country ||
      !user.zipCode
    ) {
      throw new ForbiddenException(
        "Oops! Looks like your address didn't get set. Please re-link your Hack Club Account.",
      );
    }

    // Aged-out users (19+) can still ship projects that existed before their
    // 19th birthday; only projects started after aging out are blocked.
    if (isAgedOut(user.birthday, user.ageOverride)) {
      const nineteenthBirthday = new Date(user.birthday);
      nineteenthBirthday.setFullYear(nineteenthBirthday.getFullYear() + 19);
      if (project.createdAt >= nineteenthBirthday) {
        throw new ForbiddenException(
          'This project was created after you aged out of Hack Club, so it can no longer be shipped.',
        );
      }
    }

    // IDV gate: submitting requires a verified-eligible identity through Hack
    // Club Auth (same check as shop purchases and event tickets), unless an
    // admin set bypassIdv on the user. Aged-out users are grandfathered past
    // it — the external check fails at 19+ and would block shipping projects
    // they created while eligible.
    if (!user.bypassIdv) {
      await this.balanceService.verifyEligibility(
        userId,
        'Project Submission',
        'You must verify your identity through Hack Club Auth (auth.hackclub.com) before submitting.',
        { allowAgedOut: true },
      );
    }

    if (!user.hackatimeAccount) {
      throw new BadRequestException('No Hackatime account linked to this user');
    }

    // Validate required project fields
    if (
      !project.projectTitle ||
      !project.description ||
      project.nowHackatimeHours === null ||
      project.nowHackatimeHours === undefined ||
      !project.playableUrl ||
      !project.repoUrl ||
      !project.readmeUrl ||
      !project.screenshotUrl ||
      !project.nowHackatimeProjects ||
      project.nowHackatimeProjects.length === 0
    ) {
      throw new ForbiddenException(
        'Project incomplete. Please complete all required project fields first.',
      );
    }

    const recalculatedHours = await this.hackatimeService.calculateProjectHours(
      user,
      project.nowHackatimeProjects,
    );

    // Inspect the most recent prior submission to gate eligibility and decide
    // whether this resubmission needs fresh fraud review.
    //
    // Resubmit rules:
    //   - none                            → allow (first submission)
    //   - approved                        → allow, clear joe* + re-submit to fraud
    //   - rejected + silentReject=true    → fraud-indicted, user sees it as pending → block
    //   - rejected (normal), no new hours → reviewer-rejected, allow, reuse joe*
    //   - rejected (normal), new hours    → allow, clear joe* + re-submit to fraud
    //   - pending                         → block (still in flight)
    const priorSubmission = await this.prisma.submission.findFirst({
      where: { projectId },
      orderBy: { createdAt: 'desc' },
      select: {
        submissionId: true,
        approvalStatus: true,
        reviewPassed: true,
        silentReject: true,
        hackatimeHours: true,
        reviewedBy: true,
      },
    });

    const isResubmission = !!priorSubmission;
    if (priorSubmission) {
      const blocked =
        priorSubmission.approvalStatus === 'pending' ||
        priorSubmission.silentReject;
      if (blocked) {
        throw new BadRequestException('You have a pending submission.');
      }
    }

    // Hour gate: first ship requires ≥3h; a reship of an approved project
    // requires ≥3h beyond that approved submission's snapshotted hours. The
    // +3 only applies when the latest submission is approved — after a normal
    // reviewer rejection it was already enforced when the rejected submission
    // was created (or that submission predates the gate), and the resubmit
    // rules above explicitly allow rejected resubmissions with no new hours.
    // Hardware projects are exempt: their effort isn't captured by tracked
    // Hackatime hours, so the minimum-hours gate doesn't apply to them.
    const isHardware = project.projectType === 'hardware';
    const approvedBaseline =
      priorSubmission?.approvalStatus === 'approved'
        ? (priorSubmission.hackatimeHours ?? 0)
        : null;
    const requiredHours = (approvedBaseline ?? 0) + 3;
    if (!isHardware && recalculatedHours < requiredHours) {
      throw new BadRequestException(
        approvedBaseline !== null
          ? `You need at least ${requiredHours.toFixed(1)} tracked hours to reship (3 more than your last approved submission's ${approvedBaseline.toFixed(1)}h). You currently have ${recalculatedHours.toFixed(1)}h.`
          : `You need at least 3 tracked hours to ship. You currently have ${recalculatedHours.toFixed(1)}h.`,
      );
    }

    // Reuse the prior fraud outcome only when the prior submission was
    // reviewer-rejected AND no new hackatime hours have been logged since.
    // Adding hours forces a fresh fraud review — the FigJam rule.
    const reuseFraud =
      priorSubmission?.approvalStatus === 'rejected' &&
      !priorSubmission.silentReject &&
      recalculatedHours <= (priorSubmission.hackatimeHours ?? 0);

    // Fraud already determined this project is fraudulent (e.g. fraud returned
    // AFTER a reviewer-normal-rejection on the prior submission). Silent-reject
    // this resubmission at creation so the user stays cloaked — same outcome
    // as if fraud had landed before the reviewer on the prior round.
    const preDeterminedFraud = project.joeFraudPassed === false;

    const submission = await this.prisma.submission.create({
      data: {
        projectId,
        playableUrl: project.playableUrl,
        screenshotUrl: project.screenshotUrl,
        description: project.description,
        repoUrl: project.repoUrl,
        hackatimeHours: recalculatedHours,
        ...(preDeterminedFraud && {
          approvalStatus: 'rejected' as const,
          silentReject: true,
          finalizedAt: new Date(),
        }),
      },
    });

    if (preDeterminedFraud) {
      await this.prisma.submissionAuditLog.create({
        data: {
          submissionId: submission.submissionId,
          adminId: userId,
          action: AUDIT_ACTIONS.finalize,
          newStatus: 'rejected',
          changes: {
            reviewPassed: null,
            joeFraudPassed: false,
            silent: true,
            preDetermined: true,
          },
        },
      });
    }

    const projectUpdateData: Prisma.ProjectUpdateInput = {
      nowHackatimeHours: recalculatedHours,
    };
    // Reset fraud state only when starting fresh — prior approved, or
    // reviewer-rejected with new hours. Reviewer-rejected-no-new-hours reuses
    // the prior outcome; pre-determined fraud must preserve its failing state.
    if (isResubmission && !reuseFraud && !preDeterminedFraud) {
      Object.assign(projectUpdateData, {
        joeProjectId: null,
        joeFraudPassed: null,
        joeFraudReviewedAt: null,
        joeTrustScore: null,
        joeJustification: null,
        joeOutcomeStatus: null,
        joeOutcomeReason: null,
        joeOutcomeRecordedAt: null,
      });
    }

    await this.prisma.project.update({
      where: { projectId },
      data: projectUpdateData,
    });

    this.posthog.capture({
      distinctId: String(userId),
      event: isResubmission
        ? 'project_resubmitted_backend'
        : 'project_submitted_backend',
      properties: {
        projectId,
        projectType: project.projectType,
        submissionId: submission.submissionId,
        isResubmission,
        reuseFraud,
        preDeterminedFraud,
      },
    });

    if (!isResubmission) {
      this.airtableService
        .syncUserEvent(project.user.email, userId, 'firstSubmit')
        .catch((err) =>
          console.error('Error syncing firstSubmit event to Airtable:', err),
        );
    } else {
      this.airtableService
        .syncUserStats(project.user.email)
        .catch((err) =>
          console.error('Error syncing user stats to Airtable:', err),
        );
    }

    // Submit to fraud review only when starting fresh. Skip for reuseFraud
    // (outcome reused) and for preDeterminedFraud (outcome already terminal —
    // submission was silent-rejected at creation, finalize log recorded above).
    if (preDeterminedFraud) {
      // no-op: already finalized as silent-reject
    } else if (!reuseFraud) {
      this.fraudReviewService.submitAndPersist(projectId).catch(() => {});
    } else if (priorSubmission) {
      await this.prisma.submissionAuditLog.create({
        data: {
          submissionId: submission.submissionId,
          adminId: userId,
          action: AUDIT_ACTIONS.fraudReused,
          changes: {
            priorSubmissionId: priorSubmission.submissionId,
            joeFraudPassed: project.joeFraudPassed,
            joeTrustScore: project.joeTrustScore,
            joeOutcomeStatus: project.joeOutcomeStatus,
          },
        },
      });
    }

    // Ping the reviewer who rejected the previous submission so they know the
    // user has addressed their feedback and reshipped. Only fires for genuine
    // resubmissions after a *reviewer* rejection (not fraud silent-rejects) and
    // never when this resubmission was itself silently fraud-rejected at
    // creation (the user is cloaked — surfacing it would out the fraud state).
    if (
      isResubmission &&
      !preDeterminedFraud &&
      priorSubmission?.approvalStatus === 'rejected' &&
      priorSubmission.reviewPassed === false &&
      !priorSubmission.silentReject &&
      priorSubmission.reviewedBy
    ) {
      this.notifyReviewerOfResubmission({
        reviewerUserId: Number(priorSubmission.reviewedBy),
        projectId,
        projectTitle: project.projectTitle,
        submitterName:
          `${project.user.firstName ?? ''} ${project.user.lastName ?? ''}`.trim() ||
          project.user.email,
      }).catch((err) =>
        console.error('Failed to notify reviewer of resubmission:', err),
      );
    }

    return this.scopeSubmissionForUser(submission);
  }

  /**
   * Post to the reviewers Slack channel when a user reships a project after a
   * reviewer rejection, @-mentioning the reviewer who rejected it so they can
   * pick the re-review back up. Fire-and-forget: failures log and swallow, and
   * it no-ops when SLACK_REVIEW_NOTIFICATIONS_CHANNEL isn't configured.
   */
  private async notifyReviewerOfResubmission(input: {
    reviewerUserId: number;
    projectId: number;
    projectTitle: string;
    submitterName: string;
  }): Promise<void> {
    const channelId = process.env.SLACK_REVIEW_NOTIFICATIONS_CHANNEL;
    if (!channelId || !Number.isFinite(input.reviewerUserId)) return;

    const reviewer = await this.prisma.user.findUnique({
      where: { userId: input.reviewerUserId },
      select: { firstName: true, lastName: true, slackUserId: true },
    });

    const reviewerLabel = reviewer?.slackUserId
      ? `<@${reviewer.slackUserId}>`
      : reviewer
        ? `*${reviewer.firstName}${reviewer.lastName ? ' ' + reviewer.lastName : ''}*`
        : 'Reviewer';

    const frontendUrl =
      process.env.FRONTEND_URL || 'https://horizons.hackclub.com';
    const baseUrl = /^https?:\/\//.test(frontendUrl)
      ? frontendUrl
      : `https://${frontendUrl}`;
    const projectUrl = `${baseUrl}/app/projects/${input.projectId}`;

    const text = `:arrows_counterclockwise: ${reviewerLabel} — *${input.submitterName}* reshipped <${projectUrl}|${input.projectTitle}> after your rejection. It's back in the review queue.`;

    const blocks = [
      {
        type: 'section',
        text: { type: 'mrkdwn', text },
      },
    ];

    const result = await this.slackService.postToChannel(
      channelId,
      `${input.submitterName} reshipped "${input.projectTitle}" after your rejection.`,
      blocks,
    );
    if (!result.success) {
      console.error(
        `Resubmission reviewer ping failed for project ${input.projectId}: ${result.error}`,
      );
    }
  }

  /**
   * Surface ship-flow alerts for the user: cross-YSWS submission detected by
   * Manifest, and whether this project already has an approved Horizons
   * submission (i.e. the current ship is a reship). Both signals trigger UI
   * prompts asking the user to clarify what changed in the description.
   *
   * `codeUrl` is the current value the user has typed in the form; falls back
   * to the saved repoUrl so the alert still fires on page load before any
   * editing.
   */
  async getShipAlerts(projectId: number, userId: number, codeUrl?: string) {
    const project = await this.prisma.project.findUnique({
      where: { projectId },
      select: { userId: true, repoUrl: true, deletedAt: true },
    });

    if (!project || project.deletedAt) {
      throw new NotFoundException('Project not found');
    }

    if (project.userId !== userId) {
      throw new ForbiddenException('Access denied');
    }

    const lookupUrl = (codeUrl ?? '').trim() || project.repoUrl || '';

    let priorYswsNames: string[] = [];
    if (lookupUrl && this.manifestService.isEnabled()) {
      const manifest = await this.manifestService.lookup(lookupUrl);
      const otherSubmissions = (manifest?.submissions ?? []).filter(
        (s) => (s.yswsName ?? '').toLowerCase() !== 'horizons',
      );
      // Dedupe — Manifest can return multiple submissions per YSWS (e.g. one
      // draft + one shipped), and we only want to show each program once.
      priorYswsNames = Array.from(
        new Set(
          otherSubmissions
            .map((s) => s.yswsName?.trim())
            .filter((n): n is string => !!n),
        ),
      );
    }

    const approvedCount = await this.prisma.submission.count({
      where: { projectId, approvalStatus: 'approved' },
    });

    return {
      hasPriorYswsSubmission: priorYswsNames.length > 0,
      priorYswsNames,
      hasApprovedSubmission: approvedCount > 0,
    };
  }

  async getProjectSubmissions(projectId: number, userId: number) {
    const project = await this.prisma.project.findUnique({
      where: { projectId },
    });

    if (!project || project.deletedAt) {
      throw new NotFoundException('Project not found');
    }

    if (project.userId !== userId) {
      throw new ForbiddenException('Access denied');
    }

    const submissions = await this.prisma.submission.findMany({
      where: { projectId },
      orderBy: { createdAt: 'desc' },
    });

    return submissions.map((s) => this.scopeSubmissionForUser(s));
  }

  async updateProject(
    projectId: number,
    updateProjectDto: UpdateProjectDto,
    userId: number,
  ) {
    const project = await this.prisma.project.findUnique({
      where: { projectId },
    });

    if (!project || project.deletedAt) {
      throw new NotFoundException('Project not found');
    }

    if (project.userId !== userId) {
      throw new ForbiddenException('Access denied');
    }

    if (project.permReject) {
      throw new ForbiddenException(
        'This project has been permanently rejected. See your project page for the reviewer feedback.',
      );
    }

    const updateData: Prisma.ProjectUpdateInput = {};
    if (updateProjectDto.projectTitle !== undefined) {
      updateData.projectTitle = updateProjectDto.projectTitle;
    }
    if (updateProjectDto.projectType !== undefined) {
      updateData.projectType = updateProjectDto.projectType;
    }
    if (updateProjectDto.description !== undefined) {
      updateData.description = updateProjectDto.description;
    }
    if (updateProjectDto.playableUrl !== undefined) {
      updateData.playableUrl = updateProjectDto.playableUrl;
    }
    if (updateProjectDto.repoUrl !== undefined) {
      updateData.repoUrl = updateProjectDto.repoUrl;
    }
    if (updateProjectDto.readmeUrl !== undefined) {
      updateData.readmeUrl = updateProjectDto.readmeUrl;
    }
    if (updateProjectDto.screenshotUrl !== undefined) {
      updateData.screenshotUrl = updateProjectDto.screenshotUrl;
    }
    if (updateProjectDto.journalUrl !== undefined) {
      updateData.journalUrl = updateProjectDto.journalUrl;
    }

    if (Object.keys(updateData).length === 0) {
      return {
        message: 'No changes provided.',
        project: this.excludeAdminFields(project),
      };
    }

    const updatedProject = await this.prisma.project.update({
      where: { projectId },
      data: updateData,
    });

    if (
      updateProjectDto.repoUrl !== undefined &&
      updatedProject.repoUrl &&
      updatedProject.repoUrl !== project.repoUrl
    ) {
      this.manifestService.createDraft(updatedProject.repoUrl).catch(() => {});
    }

    return {
      message: 'Project updated successfully.',
      project: this.excludeAdminFields(updatedProject),
    };
  }

  async updateHackatimeProjects(
    projectId: number,
    updateHackatimeProjectsDto: UpdateHackatimeProjectsDto,
    userId: number,
  ) {
    const project = await this.prisma.project.findUnique({
      where: { projectId },
      include: {
        submissions: true,
        user: true,
      },
    });

    if (!project || project.deletedAt) {
      throw new NotFoundException('Project not found');
    }

    if (project.userId !== userId) {
      throw new ForbiddenException('Access denied');
    }

    if (project.permReject) {
      throw new ForbiddenException(
        'This project has been permanently rejected. See your project page for the reviewer feedback.',
      );
    }

    if (!project.user.hackatimeAccount) {
      throw new BadRequestException('No Hackatime account linked to this user');
    }

    const hackatimeBaseUrl =
      process.env.HACKATIME_ADMIN_API_URL ||
      'https://hackatime.hackclub.com/api/admin/v1';
    const hackatimeApiKey = process.env.HACKATIME_API_KEY;
    const { availableProjectNames } = await this.fetchHackatimeProjectsData(
      project.user.hackatimeAccount,
      hackatimeBaseUrl,
      hackatimeApiKey,
    );

    for (const projectName of updateHackatimeProjectsDto.projectNames) {
      if (!availableProjectNames.has(projectName)) {
        throw new BadRequestException(
          `Project "${projectName}" is not a valid hackatime project`,
        );
      }
    }

    const totalHours = await this.hackatimeService.calculateProjectHours(
      project.user,
      updateHackatimeProjectsDto.projectNames,
    );

    const allLinkedProjects = await this.prisma.project.findMany({
      where: {
        userId: userId,
        deletedAt: null,
        NOT: {
          projectId: { equals: projectId },
        },
      },
      select: {
        nowHackatimeProjects: true,
      },
    });

    const linkedByOthers = new Set<string>();
    allLinkedProjects.forEach((p) => {
      if (p.nowHackatimeProjects) {
        p.nowHackatimeProjects.forEach((name) => linkedByOthers.add(name));
      }
    });

    const currentlyLinked = project.nowHackatimeProjects || [];
    const updatingToAlreadyLinked =
      updateHackatimeProjectsDto.projectNames.filter(
        (name) => linkedByOthers.has(name) && !currentlyLinked.includes(name),
      );

    if (updatingToAlreadyLinked.length > 0) {
      throw new BadRequestException(
        `Project(s) ${updatingToAlreadyLinked.join(', ')} are already linked to another project`,
      );
    }

    // Hackatime projects can always be updated directly, even when locked
    // These are system-managed fields and don't require admin approval
    const updatedProject = await this.prisma.project.update({
      where: { projectId },
      data: {
        nowHackatimeProjects: updateHackatimeProjectsDto.projectNames,
        nowHackatimeHours: totalHours,
      },
    });

    return {
      message: 'Hackatime projects updated successfully.',
      project: this.excludeAdminFields(updatedProject),
    };
  }

  async getHackatimeProjects(projectId: number, userId: number) {
    const project = await this.prisma.project.findUnique({
      where: { projectId },
      select: {
        projectId: true,
        nowHackatimeProjects: true,
        userId: true,
        deletedAt: true,
        user: {
          select: {
            hackatimeAccount: true,
            hackatimeAccessToken: true,
            hackatimeStartDate: true,
            timezone: true,
            currentStreak: true,
            longestStreak: true,
            lastActiveDate: true,
          },
        },
        submissions: {
          orderBy: { createdAt: 'desc' },
          take: 1,
          select: { hackatimeHours: true },
        },
      },
    });

    if (!project || project.deletedAt) {
      throw new NotFoundException('Project not found');
    }

    if (project.userId !== userId) {
      throw new ForbiddenException('Access denied');
    }

    const lastSubmission = project.submissions[0];
    const lastSubmittedHours = lastSubmission?.hackatimeHours ?? null;
    const lastApprovedSubmission = await this.prisma.submission.findFirst({
      where: { projectId, approvalStatus: 'approved' },
      orderBy: { createdAt: 'desc' },
      select: { hackatimeHours: true },
    });
    const lastApprovedHours = lastApprovedSubmission?.hackatimeHours ?? null;
    const projectNames = project.nowHackatimeProjects ?? [];

    const currentStreak = this.streakService.applyLazyDecay({
      currentStreak: project.user.currentStreak ?? 0,
      lastActiveDate: project.user.lastActiveDate ?? null,
      timezone: project.user.timezone ?? null,
    });
    const longestStreak = project.user.longestStreak ?? 0;

    // Always calculate live hours from the Hackatime API
    if (!project.user.hackatimeAccount || projectNames.length === 0) {
      return {
        projectId: project.projectId,
        hackatimeProjects: projectNames,
        currentHackatimeHours: 0,
        hackatimeProjectHours: {},
        lastSubmittedHours,
        lastApprovedHours,
        currentStreak,
        longestStreak,
      };
    }

    const hackatimeBaseUrl =
      process.env.HACKATIME_ADMIN_API_URL ||
      'https://hackatime.hackclub.com/api/admin/v1';
    const hackatimeApiKey = process.env.HACKATIME_API_KEY;

    const durationsMap = await this.fetchHackatimeProjectDurationsAfterDate(
      project.user.hackatimeAccount,
      projectNames,
      hackatimeBaseUrl,
      hackatimeApiKey,
      project.user.hackatimeStartDate ?? undefined,
    );

    const hackatimeProjectHours: Record<string, number> = {};
    let perProjectTotalSeconds = 0;
    for (const name of projectNames) {
      const seconds = durationsMap.get(name) ?? 0;
      hackatimeProjectHours[name] = Math.round((seconds / 3600) * 10) / 10;
      perProjectTotalSeconds += seconds;
    }

    // Use the dedup endpoint for the displayed total so it matches what
    // `createSubmission` will snapshot. Summing the per-project durations
    // above double-counts any minute the user heartbeated two linked
    // projects at once. Fall back to the naive sum only if the user has no
    // OAuth token (dedup endpoint requires Bearer auth).
    const currentHackatimeHours = project.user.hackatimeAccessToken
      ? await this.hackatimeService.calculateProjectHours(
          {
            hackatimeAccount: project.user.hackatimeAccount,
            hackatimeAccessToken: project.user.hackatimeAccessToken,
            hackatimeStartDate: project.user.hackatimeStartDate,
          },
          projectNames,
        )
      : Math.round((perProjectTotalSeconds / 3600) * 10) / 10;

    return {
      projectId: project.projectId,
      hackatimeProjects: projectNames,
      currentHackatimeHours,
      hackatimeProjectHours,
      lastSubmittedHours,
      lastApprovedHours,
      currentStreak,
      longestStreak,
    };
  }

  private async fetchHackatimeProjectsData(
    hackatimeAccount: string,
    baseUrl: string,
    apiKey?: string,
  ) {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
    };

    if (apiKey) {
      headers['Authorization'] = `Bearer ${apiKey}`;
    }

    const response = await fetch(
      `${baseUrl}/user/projects?id=${hackatimeAccount}`,
      {
        method: 'GET',
        headers,
      },
    );

    if (!response.ok) {
      throw new BadRequestException('Failed to fetch hackatime projects');
    }

    const rawData = (await response.json()) as HackatimeProjectsResponse;
    const availableProjectNames = new Set<string>();
    const projectsMap = new Map<string, number>();

    const addProject = (entry: HackatimeProjectEntry) => {
      if (typeof entry === 'string') {
        availableProjectNames.add(entry);
        if (!projectsMap.has(entry)) {
          projectsMap.set(entry, 0);
        }
        return;
      }

      const name = entry?.name || entry?.projectName;

      if (typeof name === 'string') {
        availableProjectNames.add(name);
        const duration =
          typeof entry?.total_duration === 'number' ? entry.total_duration : 0;
        projectsMap.set(name, duration);
      }
    };

    if (Array.isArray(rawData)) {
      rawData.forEach(addProject);
    } else if (Array.isArray(rawData?.projects)) {
      rawData.projects.forEach(addProject);
    } else if (rawData?.name || rawData?.projectName) {
      addProject(rawData);
    }

    return { availableProjectNames, projectsMap };
  }

  private async fetchHackatimeProjectDurationsAfterDate(
    hackatimeAccount: string,
    projectNames: string[],
    baseUrl: string,
    apiKey?: string,
    cutoffDate: Date = new Date(
      process.env.HACKATIME_CUTOFF_DATE || '2025-10-10T00:00:00Z',
    ),
  ): Promise<Map<string, number>> {
    const startDate = cutoffDate.toISOString().split('T')[0];
    const uri = `https://hackatime.hackclub.com/api/v1/users/${hackatimeAccount}/stats?features=projects&start_date=${startDate}`;

    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
    };

    if (apiKey) {
      headers['Authorization'] = `Bearer ${apiKey}`;
    }

    const durationsMap = new Map<string, number>();

    for (const projectName of projectNames) {
      durationsMap.set(projectName, 0);
    }

    try {
      const response = await fetch(uri, {
        method: 'GET',
        headers,
      });

      if (response.ok) {
        const responseData = (await response.json()) as HackatimeStatsResponse;
        const projects = responseData?.data?.projects;

        if (projects && Array.isArray(projects)) {
          for (const project of projects) {
            const name = project?.name;
            if (typeof name === 'string' && projectNames.includes(name)) {
              const duration =
                typeof project?.total_seconds === 'number'
                  ? project.total_seconds
                  : 0;
              durationsMap.set(name, duration);
            }
          }
        }
      }
    } catch (error) {
      console.error('Error fetching hackatime stats:', error);
    }

    return durationsMap;
  }

  async getApprovedProjects() {
    const projects = await this.prisma.project.findMany({
      where: {
        deletedAt: null,
        approvedHours: {
          gt: 0,
        },
      },
      orderBy: {
        updatedAt: 'desc',
      },
    });

    return projects.map((project) => ({
      projectId: project.projectId,
      projectTitle: project.projectTitle,
      description: project.description || '',
      screenshotUrl: project.screenshotUrl || null,
      playableUrl: project.playableUrl || null,
      repoUrl: project.repoUrl || null,
      approvedHours: project.approvedHours || null,
      createdAt: project.createdAt.toISOString(),
      updatedAt: project.updatedAt.toISOString(),
    }));
  }

  async getLeaderboard(sortBy: 'hours' | 'approved' = 'hours') {
    const users = await this.prisma.user.findMany({
      include: {
        projects: {
          where: { deletedAt: null },
          select: {
            nowHackatimeHours: true,
            approvedHours: true,
          },
        },
      },
    });

    const leaderboard = users
      .map((user) => {
        const totalHours = user.projects.reduce(
          (sum, project) => sum + (project.nowHackatimeHours || 0),
          0,
        );
        const approvedHours = user.projects.reduce(
          (sum, project) => sum + (project.approvedHours || 0),
          0,
        );

        return {
          firstName: user.firstName,
          hours: Math.round(totalHours * 10) / 10,
          approved: Math.round(approvedHours * 10) / 10,
        };
      })
      .filter((entry) =>
        sortBy === 'hours' ? entry.hours > 0 : entry.approved > 0,
      )
      .sort((a, b) =>
        sortBy === 'hours' ? b.hours - a.hours : b.approved - a.approved,
      )
      .slice(0, 10);

    return leaderboard;
  }

  // Soft delete: flips deletedAt and clears the project's nowHackatimeProjects
  // so the same Hackatime project names can immediately be relinked to a
  // different project. The row is retained so admins/fraud audits keep their
  // history. Only drafts (no submissions) are deletable — once a project has
  // shipped, the submission/fraud/review records anchor it and deletion would
  // let users escape pending review or fraud flagging. Already-deleted
  // projects 404 so the user can't toggle the flag back via this path.
  async deleteProject(projectId: number, userId: number) {
    const project = await this.prisma.project.findUnique({
      where: { projectId },
      select: {
        projectId: true,
        userId: true,
        deletedAt: true,
        _count: { select: { submissions: true } },
      },
    });

    if (!project || project.deletedAt) {
      throw new NotFoundException('Project not found');
    }

    if (project.userId !== userId) {
      throw new ForbiddenException('Access denied');
    }

    if (project._count.submissions > 0) {
      throw new BadRequestException(
        'This project has already been shipped and can no longer be deleted.',
      );
    }

    // Users must always have at least one project. activeCount includes the
    // project being deleted (it's still deletedAt=null at this point), so 1
    // means "this is the only one".
    const activeCount = await this.prisma.project.count({
      where: { userId, deletedAt: null },
    });
    if (activeCount <= 1) {
      throw new BadRequestException(
        "You can't delete your only project — create another one first.",
      );
    }

    // Atomic guard: re-check "not deleted" and "no submissions" inside the
    // write itself. Without this, a submission landing between the read above
    // and this update would leave behind a soft-deleted project with a
    // submission attached. updateMany scopes the predicate to the row, so
    // count===0 means a concurrent write won the race.
    const result = await this.prisma.project.updateMany({
      where: {
        projectId,
        userId,
        deletedAt: null,
        submissions: { none: {} },
      },
      data: {
        deletedAt: new Date(),
        nowHackatimeProjects: [],
        nowHackatimeHours: 0,
      },
    });

    if (result.count === 0) {
      throw new ConflictException(
        'Project state changed during delete. Please refresh and try again.',
      );
    }

    this.posthog.capture({
      distinctId: String(userId),
      event: 'project_deleted_backend',
      properties: { projectId },
    });

    return { deleted: true, projectId };
  }
}
