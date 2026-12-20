import { Injectable, Logger } from '@nestjs/common';
import { Interval } from '@nestjs/schedule';
import { PrismaService } from '../prisma.service';
import { SubmissionApprovalService } from '../submission-approval/submission-approval.service';
import {
  AUDIT_ACTIONS,
  SYSTEM_ACTOR_ID,
} from '../submission-approval/audit-actions';

const FRAUD_POLL_INTERVAL_MS = 5 * 60 * 1000;

/** Shape of a single project returned by GET /events/{eventId}/projects */
interface JoeProject {
  id: string;
  name: string;
  organizerPlatformId: string | null;
  status: 'pending' | 'complete';
  review: {
    trustScore: number;
    justification: string;
    reviewedAt: string;
  } | null;
  outcome: {
    status: 'approved' | 'rejected';
    reason: string | null;
    recordedAt: string;
  } | null;
}

interface SubmitProjectPayload {
  name: string;
  codeLink: string;
  demoLink?: string;
  submitter: { hackatimeId: string } | { slackId: string } | { email: string };
  hackatimeProjects?: string[];
  organizerPlatformId?: string;
}

@Injectable()
export class FraudReviewService {
  private readonly logger = new Logger(FraudReviewService.name);
  private readonly baseUrl: string;
  private readonly apiKey: string;
  private readonly eventId: string;
  private readonly enabled: boolean;

  constructor(
    private prisma: PrismaService,
    private submissionApprovalService: SubmissionApprovalService,
  ) {
    this.baseUrl = (process.env.JOE_API_BASE_URL || '').replace(/\/$/, '');
    this.apiKey = process.env.JOE_API_KEY || '';
    this.eventId = process.env.JOE_EVENT_ID || '';
    this.enabled = !!(this.baseUrl && this.apiKey && this.eventId);

    if (!this.enabled) {
      this.logger.warn(
        'Fraud review API not configured — set JOE_API_BASE_URL, JOE_API_KEY, and JOE_EVENT_ID to enable',
      );
    } else {
      this.logger.log(
        `Fraud review enabled — base=${this.baseUrl} eventId=${this.eventId}`,
      );
    }
  }

  isEnabled(): boolean {
    return this.enabled;
  }

  private authHeaders() {
    return {
      Authorization: `Bearer ${this.apiKey}`,
      'Content-Type': 'application/json',
    };
  }

  /**
   * Submit a project to the fraud review platform.
   * Returns the platform-assigned UUID, or null if the call fails.
   */
  async submitProject(payload: SubmitProjectPayload): Promise<string | null> {
    if (!this.enabled) return null;

    const response = await fetch(
      `${this.baseUrl}/events/${this.eventId}/projects`,
      {
        method: 'POST',
        headers: this.authHeaders(),
        body: JSON.stringify(payload),
      },
    );

    const data = (await response.json()) as { id?: string };

    if (!response.ok && response.status !== 200) {
      const body = JSON.stringify(data);
      this.logger.error(
        `Fraud review submit failed (${response.status}): ${body}`,
      );
      // Throw so submitAndPersist's catch records a fraud_enqueue_failed audit
      // entry with the upstream reason. Returning null here would silently drop
      // the project into "Not submitted" state with no recorded explanation.
      throw new Error(`Joe ${response.status}: ${body}`);
    }

    // 201 = created, 200 = already exists (deduplicated by organizerPlatformId).
    // Joe must echo back the id in either case; a 2xx without an id is a
    // protocol-level failure. Throw so submitAndPersist records an audit entry
    // — otherwise the project stays joeProjectId=null with no recorded reason
    // and the poll tick re-attempts forever in silence.
    if (!data.id) {
      const body = JSON.stringify(data);
      this.logger.error(
        `Fraud review accepted (${response.status}) but response had no id: ${body}`,
      );
      throw new Error(`Joe ${response.status} ok but no id: ${body}`);
    }

    return data.id;
  }

  /**
   * Fetch all projects for this event from the fraud review platform.
   * Returns a map of organizerPlatformId -> JoeProject for easy lookup.
   */
  async listAllProjects(): Promise<Map<string, JoeProject> | null> {
    if (!this.enabled) return null;

    try {
      const response = await fetch(
        `${this.baseUrl}/events/${this.eventId}/projects`,
        { headers: this.authHeaders() },
      );

      if (!response.ok) {
        this.logger.error(
          `Fraud review list projects failed (${response.status})`,
        );
        return null;
      }

      const data = (await response.json()) as { projects: JoeProject[] };
      const projectMap = new Map<string, JoeProject>();

      for (const project of data.projects) {
        // Index by organizerPlatformId so we can match to our DB rows
        if (project.organizerPlatformId) {
          projectMap.set(project.organizerPlatformId, project);
        }
        // Also index by Joe's UUID for lookups by joeProjectId
        projectMap.set(project.id, project);
      }

      return projectMap;
    } catch (error) {
      this.logger.error('Fraud review list projects threw', error);
      return null;
    }
  }

  /**
   * Submit a project to fraud review and persist the returned ID on the project row.
   * Fire-and-forget safe: errors are logged but not re-thrown.
   *
   * `opts.dedupSuffix` appends to the organizerPlatformId so an admin-triggered
   * requeue can force Joe to re-review instead of returning the cached decision
   * keyed on the (unchanged) latest submission id.
   */
  async submitAndPersist(
    projectId: number,
    opts: { dedupSuffix?: string } = {},
  ): Promise<void> {
    try {
      const project = await this.prisma.project.findUnique({
        where: { projectId },
        include: {
          user: {
            select: {
              hackatimeAccount: true,
              slackUserId: true,
              email: true,
            },
          },
          submissions: {
            orderBy: { createdAt: 'desc' },
            take: 1,
            select: { submissionId: true },
          },
        },
      });

      if (!project) return;
      if (project.joeProjectId) return;

      const latestSubmissionId = project.submissions[0]?.submissionId;
      if (!latestSubmissionId) return;

      // Prefer hackatimeId — Joe gates submission on the user existing in the
      // event's Hackatime roster, so passing the Hackatime user ID directly
      // skips the slackId/email→Hackatime lookup that 400s for users whose
      // Slack identity isn't indexed by Joe.
      const submitter: SubmitProjectPayload['submitter'] = project.user
        .hackatimeAccount
        ? { hackatimeId: project.user.hackatimeAccount }
        : project.user.slackUserId
          ? { slackId: project.user.slackUserId }
          : { email: project.user.email };

      const organizerPlatformId = opts.dedupSuffix
        ? `project-${projectId}-submission-${latestSubmissionId}-${opts.dedupSuffix}`
        : `project-${projectId}-submission-${latestSubmissionId}`;
      const fraudReviewId = await this.submitProject({
        name: project.projectTitle,
        codeLink: project.repoUrl || '',
        demoLink: project.playableUrl || undefined,
        submitter,
        hackatimeProjects:
          project.nowHackatimeProjects.length > 0
            ? project.nowHackatimeProjects
            : undefined,
        // Per-submission dedup key so each resubmission triggers a fresh
        // Joe review instead of returning the cached previous decision.
        organizerPlatformId,
      });

      if (fraudReviewId) {
        await this.prisma.project.update({
          where: { projectId },
          data: { joeProjectId: fraudReviewId },
        });
        await this.prisma.submissionAuditLog.create({
          data: {
            submissionId: latestSubmissionId,
            adminId: SYSTEM_ACTOR_ID,
            action: AUDIT_ACTIONS.fraudEnqueued,
            changes: {
              joeProjectId: fraudReviewId,
              organizerPlatformId,
            },
          },
        });
      }
    } catch (error) {
      this.logger.error(
        `submitAndPersist failed for project ${projectId}`,
        error,
      );
      try {
        const latest = await this.prisma.submission.findFirst({
          where: { projectId },
          orderBy: { createdAt: 'desc' },
          select: { submissionId: true },
        });
        if (latest) {
          await this.prisma.submissionAuditLog.create({
            data: {
              submissionId: latest.submissionId,
              adminId: SYSTEM_ACTOR_ID,
              action: AUDIT_ACTIONS.fraudEnqueueFailed,
              changes: {
                // oxlint-disable-next-line typescript/no-base-to-string -- non-Error throwables are logged as-is
                error: error instanceof Error ? error.message : String(error),
              },
            },
          });
        }
      } catch (logError) {
        this.logger.error(
          `failed to write fraud_enqueue_failed audit for project ${projectId}`,
          logError,
        );
      }
    }
  }

  /**
   * Pass/fail is driven solely by Joe's recorded outcome. Auto-rejected
   * projects (trustScore ≤ 4) never get an outcome and remain null here,
   * which the queue filter also excludes.
   */
  private didPassFraudReview(joeProject: JoeProject): boolean {
    return joeProject.outcome?.status === 'approved';
  }

  /**
   * Poll the fraud review platform for all projects awaiting a decision
   * and update their joeFraudPassed status in the DB.
   *
   * Also catches projects that were never submitted (e.g. API was down at
   * submission time) and submits them now.
   *
   * Runs automatically every 5 minutes via @nestjs/schedule, and can also
   * be triggered manually from the reviewer controller.
   */
  @Interval(FRAUD_POLL_INTERVAL_MS)
  async pollPendingProjects(): Promise<{ submitted: number; updated: number }> {
    if (!this.enabled) return { submitted: 0, updated: 0 };

    const tickStartedAt = Date.now();
    this.logger.log('poll tick start');

    // Step 1: submit any projects that never got sent to fraud review.
    // Don't gate on the latest submission still being pending — even when a
    // reviewer rejected before Joe could weigh in, we want Joe's verdict
    // recorded against the project so a future resubmission can use the
    // reuseFraud / preDeterminedFraud paths instead of starting from scratch.
    const unsubmittedProjects = await this.prisma.project.findMany({
      where: {
        deletedAt: null,
        joeProjectId: null,
        joeFraudPassed: null,
        submissions: { some: {} },
      },
      select: { projectId: true },
    });

    let submitted = 0;
    for (const project of unsubmittedProjects) {
      await this.submitAndPersist(project.projectId);
      submitted++;
    }

    // Step 2: fetch all projects from Joe in a single API call
    const joeProjects = await this.listAllProjects();
    if (!joeProjects) {
      this.logger.log(
        `poll tick end (list fetch failed): submitted=${submitted}, updated=0, durationMs=${Date.now() - tickStartedAt}`,
      );
      return { submitted, updated: 0 };
    }

    // Step 3: re-sync any project that has been submitted to Joe AND either
    // (a) still has a pending submission — so a Joe flip (e.g. previously-passed
    //     → rejected by manual outcome) leaves the review queue, OR
    // (b) still has joeFraudPassed=null — captures late Joe decisions on
    //     projects whose submission was already finalized (e.g. reviewer
    //     rejected before Joe weighed in). Without this, those rows stay
    //     "fraud pending" on dashboards forever.
    const pendingProjects = await this.prisma.project.findMany({
      where: {
        deletedAt: null,
        joeProjectId: { not: null },
        OR: [
          { submissions: { some: { approvalStatus: 'pending' } } },
          { joeFraudPassed: null },
        ],
      },
      select: {
        projectId: true,
        joeProjectId: true,
        joeFraudPassed: true,
      },
    });

    let updated = 0;
    for (const project of pendingProjects) {
      if (!project.joeProjectId) continue;

      // Match by joeProjectId (UUID) or by our organizerPlatformId
      const joeProject =
        joeProjects.get(project.joeProjectId) ??
        joeProjects.get(`project-${project.projectId}`);

      // Skip if Joe hasn't recorded an outcome yet — leave joeFraudPassed
      // null rather than overwriting with false for still-pending projects.
      if (!joeProject || !joeProject.outcome) continue;

      const passed = this.didPassFraudReview(joeProject);

      const fraudReviewedAt = joeProject.review?.reviewedAt
        ? new Date(joeProject.review.reviewedAt)
        : new Date();

      // Detect the terminal transition before mutating so we only audit
      // null → true/false flips, not idempotent re-syncs.
      const isTerminalTransition = project.joeFraudPassed === null;

      await this.prisma.project.update({
        where: { projectId: project.projectId },
        data: {
          joeFraudPassed: passed,
          joeFraudReviewedAt: fraudReviewedAt,
          joeTrustScore: joeProject.review?.trustScore ?? null,
          joeJustification: joeProject.review?.justification ?? null,
          joeOutcomeStatus: joeProject.outcome?.status ?? null,
          joeOutcomeReason: joeProject.outcome?.reason ?? null,
          joeOutcomeRecordedAt: joeProject.outcome?.recordedAt
            ? new Date(joeProject.outcome.recordedAt)
            : null,
        },
      });

      if (isTerminalTransition) {
        const pendingSubmissions = await this.prisma.submission.findMany({
          where: { projectId: project.projectId, approvalStatus: 'pending' },
          select: { submissionId: true },
        });
        for (const sub of pendingSubmissions) {
          await this.prisma.submissionAuditLog.create({
            data: {
              submissionId: sub.submissionId,
              adminId: SYSTEM_ACTOR_ID,
              action: AUDIT_ACTIONS.fraudResolved,
              changes: {
                joeFraudPassed: passed,
                joeTrustScore: joeProject.review?.trustScore ?? null,
                joeOutcomeStatus: joeProject.outcome?.status ?? null,
                joeOutcomeReason: joeProject.outcome?.reason ?? null,
                joeJustification: joeProject.review?.justification ?? null,
                joeProjectId: project.joeProjectId,
              },
            },
          });
        }
      }

      // Re-run the approval state machine for every pending submission on this
      // project — the fraud gate may have just resolved and allowed a transition.
      await this.submissionApprovalService.onFraudStatusChanged(
        project.projectId,
      );

      updated++;
    }

    this.logger.log(
      `poll tick end: submitted=${submitted}, updated=${updated}, scanned=${pendingProjects.length}, durationMs=${Date.now() - tickStartedAt}`,
    );
    return { submitted, updated };
  }
}
