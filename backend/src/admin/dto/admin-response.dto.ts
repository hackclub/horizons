import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export class AdminLightUserResponse {
  @ApiProperty()
  userId: number;

  @ApiProperty({ type: String, nullable: true })
  firstName: string | null;

  @ApiProperty({ type: String, nullable: true })
  lastName: string | null;

  @ApiProperty()
  email: string;

  @ApiProperty({ type: String, nullable: true })
  birthday: string | null;

  @ApiProperty({ type: String, nullable: true })
  addressLine1: string | null;

  @ApiProperty({ type: String, nullable: true })
  addressLine2: string | null;

  @ApiProperty({ type: String, nullable: true })
  city: string | null;

  @ApiProperty({ type: String, nullable: true })
  state: string | null;

  @ApiProperty({ type: String, nullable: true })
  country: string | null;

  @ApiProperty({ type: String, nullable: true })
  zipCode: string | null;

  @ApiProperty({ type: String, nullable: true })
  hackatimeAccount: string | null;

  @ApiProperty({ type: String, nullable: true, format: 'date-time' })
  hackatimeStartDate: Date | null;

  @ApiProperty({ type: String, nullable: true })
  slackUserId: string | null;

  @ApiProperty({
    type: String,
    nullable: true,
    description: 'Cached Slack display name (refreshed on login).',
  })
  slackUsername: string | null;

  @ApiProperty({ type: String, nullable: true })
  referralCode: string | null;

  @ApiProperty({ type: Number, nullable: true })
  referredByUserId: number | null;

  @ApiProperty()
  isFraud: boolean;

  @ApiProperty()
  isSus: boolean;

  @ApiProperty()
  banned: boolean;

  @ApiProperty({ type: String, nullable: true })
  bannedReason: string | null;

  @ApiProperty({ type: String, nullable: true, format: 'date-time' })
  bannedAt: Date | null;

  @ApiProperty({ type: String, nullable: true })
  timezone: string | null;

  @ApiProperty()
  currentStreak: number;

  @ApiProperty()
  longestStreak: number;

  @ApiProperty({ type: String, nullable: true, format: 'date' })
  lastActiveDate: Date | null;

  @ApiProperty()
  createdAt: Date;

  @ApiProperty()
  updatedAt: Date;
}

class AdminSubmissionProjectUserResponse extends AdminLightUserResponse {
  @ApiPropertyOptional({ type: String, nullable: true })
  airtableRecId?: string | null;
}

class AdminSubmissionProjectResponse {
  @ApiProperty()
  projectId: number;

  @ApiProperty()
  projectTitle: string;

  @ApiProperty()
  projectType: string;

  @ApiProperty({ type: String, nullable: true })
  description: string | null;

  @ApiProperty({ type: String, nullable: true })
  playableUrl: string | null;

  @ApiProperty({ type: String, nullable: true })
  repoUrl: string | null;

  @ApiProperty({ type: String, nullable: true })
  screenshotUrl: string | null;

  @ApiProperty({ type: Number, nullable: true })
  nowHackatimeHours: number | null;

  @ApiProperty({ type: [String], nullable: true })
  nowHackatimeProjects: string[] | null;

  @ApiProperty({ type: Number, nullable: true })
  approvedHours: number | null;

  @ApiProperty({ type: String, nullable: true })
  hoursJustification: string | null;

  @ApiProperty({ type: String, nullable: true })
  adminComment: string | null;

  @ApiProperty({ type: AdminSubmissionProjectUserResponse })
  user: AdminSubmissionProjectUserResponse;
}

export class AdminSubmissionResponse {
  @ApiProperty()
  submissionId: number;

  @ApiProperty()
  approvalStatus: string;

  @ApiProperty({ type: String, nullable: true })
  airtableRecId: string | null;

  // Deep link into the Approved Projects table — null when the record isn't
  // synced or the Airtable env config is missing.
  @ApiProperty({ type: String, nullable: true })
  airtableRecordUrl: string | null;

  @ApiProperty({ type: Number, nullable: true })
  approvedHours: number | null;

  @ApiProperty({ type: String, nullable: true })
  hoursJustification: string | null;

  @ApiProperty({ type: String, nullable: true })
  description: string | null;

  @ApiProperty({ type: String, nullable: true })
  playableUrl: string | null;

  @ApiProperty({ type: String, nullable: true })
  repoUrl: string | null;

  @ApiProperty({ type: String, nullable: true })
  screenshotUrl: string | null;

  @ApiProperty({ type: Number, nullable: true })
  hackatimeHours: number | null;

  @ApiProperty()
  createdAt: Date;

  @ApiProperty()
  updatedAt: Date;

  @ApiProperty({ type: AdminSubmissionProjectResponse })
  project: AdminSubmissionProjectResponse;
}

class AdminProjectSubmissionResponse {
  @ApiProperty()
  submissionId: number;

  @ApiProperty()
  approvalStatus: string;

  @ApiProperty({ type: Number, nullable: true })
  approvedHours: number | null;

  @ApiProperty()
  createdAt: Date;
}

export class AdminProjectResponse {
  @ApiProperty()
  projectId: number;

  @ApiProperty()
  projectTitle: string;

  @ApiProperty({ type: String, nullable: true })
  description: string | null;

  @ApiProperty({
    enum: [
      'windows_playable',
      'mac_playable',
      'linux_playable',
      'web_playable',
      'cross_platform_playable',
      'hardware',
      'mobile_app',
    ],
  })
  projectType: string;

  @ApiProperty({ type: Number, nullable: true })
  nowHackatimeHours: number | null;

  @ApiProperty({ type: [String], nullable: true })
  nowHackatimeProjects: string[] | null;

  @ApiProperty({ type: String, nullable: true })
  playableUrl: string | null;

  @ApiProperty({ type: String, nullable: true })
  repoUrl: string | null;

  @ApiProperty({ type: String, nullable: true })
  readmeUrl: string | null;

  @ApiProperty({ type: String, nullable: true })
  journalUrl: string | null;

  @ApiProperty({ type: String, nullable: true })
  screenshotUrl: string | null;

  @ApiProperty({ type: Number, nullable: true })
  approvedHours: number | null;

  @ApiProperty({ type: String, nullable: true })
  hoursJustification: string | null;

  @ApiProperty({ type: String, nullable: true })
  adminComment: string | null;

  @ApiProperty()
  isLocked: boolean;

  @ApiProperty({
    description:
      "Permanent reject flag. User-facing reason is the latest submission's `hoursJustification`; audit (who/when) is in SubmissionAuditLog.",
  })
  permReject: boolean;

  @ApiProperty({
    type: String,
    nullable: true,
    description: 'Joe fraud-review project id, for deep-linking to Joe.',
  })
  joeProjectId: string | null;

  @ApiProperty({ type: Boolean, nullable: true })
  joeFraudPassed: boolean | null;

  @ApiProperty({ type: Number, nullable: true })
  joeTrustScore: number | null;

  @ApiProperty({ type: String, nullable: true })
  joeJustification: string | null;

  @ApiProperty()
  createdAt: Date;

  @ApiProperty()
  updatedAt: Date;

  @ApiProperty({
    type: String,
    nullable: true,
    description: 'Soft-delete timestamp; null when the project is active',
  })
  deletedAt: Date | null;

  @ApiProperty({ type: AdminLightUserResponse })
  user: AdminLightUserResponse;

  @ApiProperty({ type: [AdminProjectSubmissionResponse] })
  submissions: AdminProjectSubmissionResponse[];
}

class AdminUserSubmissionResponse {
  @ApiProperty()
  submissionId: number;

  @ApiProperty()
  approvalStatus: string;

  @ApiProperty({ type: Number, nullable: true })
  approvedHours: number | null;

  @ApiProperty({ type: Number, nullable: true })
  hackatimeHours: number | null;

  @ApiProperty()
  createdAt: Date;
}

class AdminUserProjectResponse {
  @ApiProperty()
  projectId: number;

  @ApiProperty()
  projectTitle: string;

  @ApiProperty()
  projectType: string;

  @ApiProperty({ type: Number, nullable: true })
  nowHackatimeHours: number | null;

  @ApiProperty({ type: Number, nullable: true })
  approvedHours: number | null;

  @ApiProperty()
  isLocked: boolean;

  @ApiProperty()
  createdAt: Date;

  @ApiProperty({ type: String, nullable: true, format: 'date-time' })
  deletedAt: Date | null;

  @ApiProperty({ type: [AdminUserSubmissionResponse] })
  submissions: AdminUserSubmissionResponse[];
}

export class AdminUserResponse extends AdminLightUserResponse {
  @ApiProperty({
    type: String,
    nullable: true,
    description:
      'Recipient name on the primary HCA address. Null until synced at login.',
  })
  addressFirstName: string | null;

  @ApiProperty({ type: String, nullable: true })
  addressLastName: string | null;

  @ApiProperty({ type: String, nullable: true })
  phoneNumber: string | null;

  @ApiProperty({
    type: Boolean,
    nullable: true,
    description:
      'HCA-reported verification state for the phone number; null when no number is set.',
  })
  phoneNumberVerified: boolean | null;

  @ApiProperty({
    description:
      'When true, the user skips the HCA identity-verification check on submission.',
  })
  bypassIdv: boolean;

  @ApiProperty({ type: [String] })
  roles: string[];

  @ApiProperty({
    type: String,
    nullable: true,
    description:
      'Shared reviewer/admin note about this user (same note as the review dash user note).',
  })
  adminComment: string | null;

  @ApiProperty({ type: [AdminUserProjectResponse] })
  projects: AdminUserProjectResponse[];

  @ApiProperty({
    description:
      'Sum of live Hackatime tracked hours across non-deleted projects.',
  })
  totalHackatimeHours: number;

  @ApiProperty({
    description:
      "Sum of each non-deleted project's latest-submission Hackatime hours — what's been put up for review, regardless of verdict.",
  })
  totalSubmittedHours: number;

  @ApiProperty({
    description: 'Sum of approved hours across non-deleted projects.',
  })
  totalApprovedHours: number;

  @ApiProperty({
    description: 'Sum of unrefunded ledger transaction costs.',
  })
  totalSpent: number;

  @ApiProperty({
    description:
      'Spendable hour balance (earned minus spent), matching BalanceService.',
  })
  balance: number;
}

export class AdminUserListResponse {
  @ApiProperty({ type: [AdminUserResponse] })
  users: AdminUserResponse[];

  @ApiProperty({ description: 'Total users matching the search filter.' })
  total: number;

  @ApiProperty()
  page: number;

  @ApiProperty()
  limit: number;
}

class AdminProjectListUserResponse {
  @ApiProperty()
  userId: number;

  @ApiProperty({ type: String, nullable: true })
  firstName: string | null;

  @ApiProperty({ type: String, nullable: true })
  lastName: string | null;

  @ApiProperty()
  email: string;

  @ApiProperty({ type: String, nullable: true })
  slackUserId: string | null;

  @ApiProperty({ type: String, nullable: true })
  slackUsername: string | null;

  @ApiProperty()
  isFraud: boolean;

  @ApiProperty()
  isSus: boolean;

  @ApiProperty({ type: String, nullable: true, format: 'date-time' })
  hackatimeStartDate: Date | null;
}

export class AdminProjectListItemResponse {
  @ApiProperty()
  projectId: number;

  @ApiProperty()
  projectTitle: string;

  @ApiProperty({ type: String, nullable: true })
  description: string | null;

  @ApiProperty({
    enum: [
      'windows_playable',
      'mac_playable',
      'linux_playable',
      'web_playable',
      'cross_platform_playable',
      'hardware',
      'mobile_app',
    ],
  })
  projectType: string;

  @ApiProperty({ type: Number, nullable: true })
  nowHackatimeHours: number | null;

  @ApiProperty({ type: Number, nullable: true })
  approvedHours: number | null;

  @ApiProperty({ type: String, nullable: true })
  playableUrl: string | null;

  @ApiProperty({ type: String, nullable: true })
  repoUrl: string | null;

  @ApiProperty()
  isLocked: boolean;

  @ApiProperty()
  permReject: boolean;

  /** Joe fraud-review project id, so a pasted Joe link resolves in search. */
  @ApiProperty({ type: String, nullable: true })
  joeProjectId: string | null;

  @ApiProperty({ type: Boolean, nullable: true })
  joeFraudPassed: boolean | null;

  @ApiProperty({ type: Number, nullable: true })
  joeTrustScore: number | null;

  @ApiProperty()
  createdAt: Date;

  @ApiProperty()
  updatedAt: Date;

  @ApiProperty({ type: String, nullable: true })
  deletedAt: Date | null;

  @ApiProperty({ type: AdminProjectListUserResponse })
  user: AdminProjectListUserResponse;

  @ApiProperty({ type: AdminProjectSubmissionResponse, nullable: true })
  latestSubmission: AdminProjectSubmissionResponse | null;

  @ApiProperty()
  submissionCount: number;

  /** Airtable record ids across this project's submissions (approved reships can have several). */
  @ApiProperty({ type: [String] })
  airtableRecIds: string[];
}

class MetricsTotals {
  @ApiProperty()
  totalHackatimeHours: number;

  @ApiProperty()
  totalApprovedHours: number;

  @ApiProperty()
  totalUsers: number;

  @ApiProperty()
  totalProjects: number;

  @ApiProperty()
  totalSubmittedHackatimeHours: number;
}

export class AdminMetricsResponse {
  @ApiProperty({ type: MetricsTotals })
  totals: MetricsTotals;
}

export class ReviewerLeaderboardEntry {
  @ApiProperty()
  reviewerId: string;

  @ApiProperty({ type: String, nullable: true })
  firstName: string | null;

  @ApiProperty({ type: String, nullable: true })
  lastName: string | null;

  @ApiProperty({ type: String, nullable: true })
  email: string | null;

  @ApiProperty()
  approved: number;

  @ApiProperty()
  rejected: number;

  @ApiProperty()
  total: number;

  @ApiProperty({ type: Date, nullable: true })
  lastReviewedAt: Date | null;
}

export class AdminTransactionDetailUserResponse {
  @ApiProperty()
  userId: number;

  @ApiProperty({ type: String, nullable: true })
  firstName: string | null;

  @ApiProperty({ type: String, nullable: true })
  lastName: string | null;

  @ApiProperty()
  email: string;

  @ApiProperty({
    type: String,
    nullable: true,
    description:
      'Recipient name on the primary HCA address. Null until synced at login; ship to firstName/lastName then.',
  })
  addressFirstName: string | null;

  @ApiProperty({ type: String, nullable: true })
  addressLastName: string | null;

  @ApiProperty({ type: String, nullable: true })
  slackUserId: string | null;

  @ApiProperty({ type: String, nullable: true })
  slackUsername: string | null;

  @ApiProperty({ type: String, nullable: true })
  phoneNumber: string | null;

  @ApiProperty({
    type: Boolean,
    nullable: true,
    description: 'HCA-reported verification state; null when no number is set.',
  })
  phoneNumberVerified: boolean | null;

  @ApiProperty({ type: String, nullable: true })
  addressLine1: string | null;

  @ApiProperty({ type: String, nullable: true })
  addressLine2: string | null;

  @ApiProperty({ type: String, nullable: true })
  city: string | null;

  @ApiProperty({ type: String, nullable: true })
  state: string | null;

  @ApiProperty({ type: String, nullable: true })
  zipCode: string | null;

  @ApiProperty({ type: String, nullable: true })
  country: string | null;

  @ApiProperty({
    description:
      'Current spendable balance (approved hours minus unrefunded spend). Negative means the user spent hours that were later revoked.',
  })
  balance: number;
}

export class AdminBalanceAdjustmentResponse {
  @ApiProperty()
  transactionId: number;

  @ApiProperty({
    description: 'Ledger cost: negative = hours awarded, positive = deducted.',
  })
  cost: number;

  @ApiProperty()
  itemDescription: string;

  @ApiProperty({ format: 'date-time' })
  createdAt: Date;

  @ApiProperty({ type: String, nullable: true, format: 'date-time' })
  refundedAt: Date | null;
}

export class AdminTransactionDetailItemResponse {
  @ApiProperty()
  itemId: number;

  @ApiProperty()
  name: string;

  @ApiProperty({ type: String, nullable: true })
  description: string | null;

  @ApiProperty({ type: String, nullable: true })
  imageUrl: string | null;

  @ApiProperty({ type: Number, nullable: true })
  cost: number | null;

  @ApiProperty({ type: Object, nullable: true })
  shop: { shopId: number; slug: string } | null;
}

export class AdminTransactionDetailVariantResponse {
  @ApiProperty({ type: Number, nullable: true })
  variantId: number | null;

  @ApiProperty({ type: String, nullable: true })
  name: string | null;

  @ApiProperty({ type: Number, nullable: true })
  cost: number | null;
}

export class AdminTransactionDetailEventResponse {
  @ApiProperty({ type: Number, nullable: true })
  eventId: number | null;

  @ApiProperty({ type: String, nullable: true })
  slug: string | null;

  @ApiProperty({ type: String, nullable: true })
  title: string | null;

  @ApiProperty({ type: String, nullable: true })
  location: string | null;
}

export class AdminTransactionDetailResponse {
  @ApiProperty()
  transactionId: number;

  @ApiProperty({ enum: ['ShopItem', 'EventTicket', 'AdminAdjustment'] })
  kind: string;

  @ApiProperty()
  itemDescription: string;

  @ApiProperty()
  cost: number;

  @ApiProperty()
  isFulfilled: boolean;

  @ApiProperty({ type: String, nullable: true, format: 'date-time' })
  fulfilledAt: Date | null;

  @ApiProperty({ type: String, nullable: true, format: 'date-time' })
  refundedAt: Date | null;

  @ApiProperty({ format: 'date-time' })
  createdAt: Date;

  @ApiProperty({ type: String, nullable: true })
  orderNotes: string | null;

  @ApiProperty({
    description:
      'Full buyer identity for admins, including address and phone number.',
  })
  user: AdminTransactionDetailUserResponse;

  @ApiProperty({ type: AdminTransactionDetailItemResponse, nullable: true })
  item: AdminTransactionDetailItemResponse | null;

  @ApiProperty({ type: AdminTransactionDetailVariantResponse, nullable: true })
  variant: AdminTransactionDetailVariantResponse | null;

  @ApiProperty({ type: AdminTransactionDetailEventResponse, nullable: true })
  event: AdminTransactionDetailEventResponse | null;

  @ApiProperty({
    type: [AdminBalanceAdjustmentResponse],
    description:
      "This user's full admin balance-adjustment history, newest first.",
  })
  adjustments: AdminBalanceAdjustmentResponse[];
}

export class AdminUserFlagResponse {
  @ApiProperty()
  userId: number;

  @ApiProperty()
  email: string;

  @ApiProperty({ type: String, nullable: true })
  firstName: string | null;

  @ApiProperty({ type: String, nullable: true })
  lastName: string | null;

  @ApiProperty()
  isFraud: boolean;
}

export class AdminUserSusFlagResponse {
  @ApiProperty()
  userId: number;

  @ApiProperty()
  email: string;

  @ApiProperty({ type: String, nullable: true })
  firstName: string | null;

  @ApiProperty({ type: String, nullable: true })
  lastName: string | null;

  @ApiProperty()
  isSus: boolean;
}

export class AdminUserBypassIdvResponse {
  @ApiProperty()
  userId: number;

  @ApiProperty()
  email: string;

  @ApiProperty({ type: String, nullable: true })
  firstName: string | null;

  @ApiProperty({ type: String, nullable: true })
  lastName: string | null;

  @ApiProperty()
  bypassIdv: boolean;
}

export class AdminUserBanResponse {
  @ApiProperty()
  userId: number;

  @ApiProperty()
  email: string;

  @ApiProperty({ type: String, nullable: true })
  firstName: string | null;

  @ApiProperty({ type: String, nullable: true })
  lastName: string | null;

  @ApiProperty()
  banned: boolean;

  @ApiProperty({ type: String, nullable: true })
  bannedReason: string | null;

  @ApiProperty({ type: String, nullable: true, format: 'date-time' })
  bannedAt: Date | null;
}

export class AdminUserSlackResponse {
  @ApiProperty()
  userId: number;

  @ApiProperty()
  email: string;

  @ApiProperty({ type: String, nullable: true })
  firstName: string | null;

  @ApiProperty({ type: String, nullable: true })
  lastName: string | null;

  @ApiProperty({ type: String, nullable: true })
  slackUserId: string | null;
}

export class SlackLookupResponse {
  @ApiProperty()
  found: boolean;

  @ApiPropertyOptional()
  message?: string;

  @ApiPropertyOptional()
  slackUserId?: string;

  @ApiPropertyOptional()
  displayName?: string;

  @ApiPropertyOptional()
  realName?: string;
}

export class ProjectManifestSummaryEntry {
  @ApiProperty()
  projectId: number;

  @ApiProperty({
    description:
      'Sum of hoursShipped across non-Horizons YSWS submissions registered for this project codeUrl on Manifest.',
  })
  priorYswsHoursShipped: number;

  @ApiProperty({
    type: [String],
    description:
      'Names of the non-Horizons YSWS programs this codeUrl has been submitted to.',
  })
  priorYswsNames: string[];
}

export class ProjectManifestSummaryResponse {
  @ApiProperty({ type: [ProjectManifestSummaryEntry] })
  entries: ProjectManifestSummaryEntry[];

  @ApiProperty({
    description:
      'True when Manifest is configured and reachable. False means the entries array is empty because the lookup was skipped.',
  })
  enabled: boolean;
}

export class PriorityUserResponse {
  @ApiProperty()
  userId: number;

  @ApiProperty()
  email: string;

  @ApiProperty({ type: String, nullable: true })
  firstName: string | null;

  @ApiProperty({ type: String, nullable: true })
  lastName: string | null;

  @ApiProperty()
  totalApprovedHours: number;

  @ApiProperty()
  potentialHoursIfApproved: number;

  @ApiProperty()
  reason: string;
}

export class PriorityQueueEntryResponse {
  @ApiProperty({
    description: 'Horizons project id this priority entry maps to',
  })
  projectId: number;

  @ApiProperty({
    description: 'Reason the submitter gave for requesting priority review',
  })
  reason: string;

  @ApiProperty({
    type: String,
    nullable: true,
    description: 'Who approved the priority request',
  })
  decidedBy: string | null;

  @ApiProperty({
    type: Number,
    nullable: true,
    description: 'Unix seconds when the priority request was decided',
  })
  decidedAt: number | null;
}

export class GlobalSettingsResponse {
  @ApiProperty()
  id: string;

  @ApiProperty()
  submissionsFrozen: boolean;

  @ApiProperty({ type: Date, nullable: true })
  submissionsFrozenAt: Date | null;

  @ApiProperty({ type: String, nullable: true })
  submissionsFrozenBy: string | null;

  @ApiProperty()
  totalSubmissionsFrozen: boolean;

  @ApiProperty({ type: Date, nullable: true })
  totalSubmissionsFrozenAt: Date | null;

  @ApiProperty({ type: String, nullable: true })
  totalSubmissionsFrozenBy: string | null;

  @ApiProperty({
    type: [Number],
    description: 'User IDs allowed to submit while submissions are frozen.',
  })
  submissionWhitelist: number[];

  @ApiProperty()
  shopDisabled: boolean;

  @ApiProperty({ type: Date, nullable: true })
  shopDisabledAt: Date | null;

  @ApiProperty({ type: String, nullable: true })
  shopDisabledBy: string | null;

  @ApiProperty({
    type: [Number],
    description: 'User IDs allowed to purchase while the shop is disabled.',
  })
  shopWhitelist: number[];
}

export class WhitelistUserResponse {
  @ApiProperty()
  userId: number;

  @ApiProperty()
  email: string;

  @ApiProperty({ type: String, nullable: true })
  firstName: string | null;

  @ApiProperty({ type: String, nullable: true })
  lastName: string | null;

  @ApiProperty({ type: String, nullable: true })
  slackUserId: string | null;
}

export class AdminDeleteProjectResponse {
  @ApiProperty()
  deleted: boolean;

  @ApiProperty()
  projectId: number;
}

class HackatimeProjectEntry {
  @ApiProperty()
  name: string;

  @ApiProperty()
  totalHours: number;
}

export class ProjectOwnerHackatimeProjectsResponse {
  @ApiProperty({ type: [HackatimeProjectEntry] })
  projects: HackatimeProjectEntry[];

  @ApiProperty({ type: [String] })
  linked: string[];

  @ApiProperty({ type: String, nullable: true })
  hackatimeAccount: string | null;

  @ApiProperty({ type: String, nullable: true, format: 'date-time' })
  hackatimeStartDate: Date | null;
}

export class ElevatedUserResponse {
  @ApiProperty()
  userId: number;

  @ApiProperty()
  email: string;

  @ApiProperty({ type: String, nullable: true })
  firstName: string | null;

  @ApiProperty({ type: String, nullable: true })
  lastName: string | null;

  @ApiProperty({ type: [String] })
  roles: string[];

  @ApiProperty()
  createdAt: Date;
}

export class UpdateUserRoleResponse {
  @ApiProperty()
  userId: number;

  @ApiProperty()
  email: string;

  @ApiProperty({ type: String, nullable: true })
  firstName: string | null;

  @ApiProperty({ type: String, nullable: true })
  lastName: string | null;

  @ApiProperty({ type: [String] })
  roles: string[];
}

export class UpdateUserResponse {
  @ApiProperty()
  userId: number;

  @ApiProperty({ type: String, nullable: true, format: 'date-time' })
  hackatimeStartDate: Date | null;

  @ApiProperty()
  recalculatedProjects: number;
}

class AuditLogAdminResponse {
  @ApiProperty()
  userId: number;

  @ApiProperty({ type: String, nullable: true })
  firstName: string | null;

  @ApiProperty({ type: String, nullable: true })
  lastName: string | null;

  @ApiProperty()
  email: string;
}

export class SubmissionAuditLogResponse {
  @ApiProperty()
  id: number;

  @ApiProperty()
  submissionId: number;

  @ApiProperty()
  adminId: number;

  @ApiProperty()
  action: string;

  @ApiProperty({ type: String, nullable: true })
  newStatus: string | null;

  @ApiProperty({ type: Number, nullable: true })
  approvedHours: number | null;

  @ApiPropertyOptional()
  changes?: any;

  @ApiProperty()
  createdAt: Date;

  @ApiProperty({ type: AuditLogAdminResponse, nullable: true })
  admin: AuditLogAdminResponse | null;
}

class TimelineActorResponse {
  @ApiProperty()
  userId: number;

  @ApiProperty({ type: String, nullable: true })
  firstName: string | null;

  @ApiProperty({ type: String, nullable: true })
  lastName: string | null;

  @ApiProperty()
  email: string;
}

class TimelineEventResponse {
  @ApiProperty({
    enum: [
      'project_created',
      'submission',
      'resubmission',
      'project_updated',
      'admin_review',
      'admin_update',
    ],
  })
  type: string;

  @ApiProperty()
  timestamp: Date;

  @ApiProperty({ type: TimelineActorResponse, nullable: true })
  actor: TimelineActorResponse | null;

  @ApiProperty()
  details: Record<string, any>;
}

export class ProjectTimelineResponse {
  @ApiProperty()
  projectId: number;

  @ApiProperty()
  projectTitle: string;

  @ApiProperty({ type: TimelineActorResponse })
  user: TimelineActorResponse;

  @ApiProperty({ type: [TimelineEventResponse] })
  timeline: TimelineEventResponse[];
}

export class RecalculateProjectResponse {
  @ApiPropertyOptional({ type: AdminProjectResponse })
  project?: AdminProjectResponse;

  @ApiPropertyOptional()
  skipped?: boolean;

  @ApiPropertyOptional()
  reason?: string;
}

class RecalculateAllSkipped {
  @ApiProperty()
  projectId: number;

  @ApiProperty()
  reason: string;
}

class RecalculateAllError {
  @ApiProperty()
  projectId: number;

  @ApiProperty()
  message: string;
}

export class RecalculateAllResponse {
  @ApiProperty()
  processed: number;

  @ApiProperty()
  updated: number;

  @ApiProperty({ type: [RecalculateAllSkipped] })
  skipped: RecalculateAllSkipped[];

  @ApiProperty({ type: [RecalculateAllError] })
  errors: RecalculateAllError[];
}

// --- Stats Dashboard DTOs ---

class StatsFunnelEventEntry {
  @ApiProperty()
  eventId: number;

  @ApiProperty()
  title: string;

  @ApiProperty()
  slug: string;

  @ApiProperty()
  totalUsers: number;

  @ApiProperty()
  hasHackatime: number;

  @ApiProperty()
  createdProject: number;

  @ApiProperty()
  linkedHackatimeProject: number;

  @ApiProperty()
  project10PlusHours: number;

  @ApiProperty()
  atLeast1Submission: number;

  @ApiProperty()
  submitted10PlusHours: number;

  @ApiProperty()
  atLeast1ApprovedHour: number;

  @ApiProperty()
  approved10Plus: number;

  @ApiProperty()
  canBuyTicket: number;

  @ApiProperty()
  boughtTicket: number;

  @ApiProperty()
  approved60Plus: number;
}

class StatsFunnel {
  @ApiProperty()
  totalUsers: number;

  @ApiProperty()
  hasHackatime: number;

  @ApiProperty()
  createdProject: number;

  @ApiProperty()
  linkedHackatimeProject: number;

  @ApiProperty()
  project10PlusHours: number;

  @ApiProperty()
  atLeast1Submission: number;

  @ApiProperty()
  submitted10PlusHours: number;

  @ApiProperty()
  atLeast1ApprovedHour: number;

  @ApiProperty()
  approved10Plus: number;

  @ApiProperty()
  canBuyTicket: number;

  @ApiProperty()
  boughtTicket: number;

  @ApiProperty()
  approved60Plus: number;

  @ApiProperty({ type: [StatsFunnelEventEntry] })
  perEvent: StatsFunnelEventEntry[];
}

class StatsUserGrowth {
  @ApiProperty()
  totalUsers: number;

  @ApiProperty()
  newLast30Days: number;

  @ApiProperty()
  newLast7Days: number;

  @ApiProperty()
  growthPercent: number;
}

class StatsReviewHours {
  @ApiProperty({ type: Number, nullable: true })
  medianReviewTimeThisWeek: number | null;

  @ApiProperty({ type: Number, nullable: true })
  medianFraudCheckTimeThisWeek: number | null;

  @ApiProperty({ type: Number, nullable: true })
  lastProjectReviewTime: number | null;

  @ApiProperty({ type: Number, nullable: true })
  lastProjectFraudCheckTime: number | null;
}

class StatsFunnelMatrixRow {
  @ApiProperty()
  fraudPassed: number;

  @ApiProperty()
  fraudFailed: number;

  @ApiProperty()
  fraudPending: number;
}

class StatsFunnelMatrix {
  @ApiProperty({ type: StatsFunnelMatrixRow })
  reviewApproved: StatsFunnelMatrixRow;

  @ApiProperty({ type: StatsFunnelMatrixRow })
  reviewRejected: StatsFunnelMatrixRow;

  @ApiProperty({ type: StatsFunnelMatrixRow })
  reviewPending: StatsFunnelMatrixRow;
}

class StatsReviewProjects {
  @ApiProperty()
  shipped: number;

  @ApiProperty()
  fraudChecked: number;

  @ApiProperty()
  fraudQueue: number;

  @ApiProperty()
  reviewQueue: number;

  @ApiProperty()
  awaitingFraud: number;

  @ApiProperty()
  fraudTeamDeliberation: number;

  @ApiProperty()
  reviewed: number;

  @ApiProperty()
  approved: number;

  @ApiProperty()
  shippedThisWeek: number;

  @ApiProperty()
  fraudCheckedThisWeek: number;

  @ApiProperty()
  reviewedThisWeek: number;

  @ApiProperty({ type: StatsFunnelMatrix })
  funnelMatrix: StatsFunnelMatrix;

  /** Same 3×3 shape as funnelMatrix, but summed shipped (hackatime) hours per cell. */
  @ApiProperty({ type: StatsFunnelMatrix })
  funnelMatrixHours: StatsFunnelMatrix;
}

class StatsSignupEventEntry {
  @ApiProperty()
  eventId: number;

  @ApiProperty()
  title: string;

  @ApiProperty()
  slug: string;

  @ApiProperty()
  count: number;

  @ApiProperty({ format: 'date-time', nullable: true })
  startDate: string | null;

  @ApiProperty({ format: 'date-time', nullable: true })
  endDate: string | null;
}

class StatsSignupRoute {
  @ApiProperty()
  originCountry: string;

  @ApiProperty()
  eventCountry: string;

  @ApiProperty()
  eventTitle: string;

  @ApiProperty()
  count: number;
}

class StatsSignupQualificationModeCounts {
  @ApiProperty()
  engaged: number;

  @ApiProperty()
  rsvped: number;

  @ApiProperty()
  qualified: number;
}

class StatsSignupQualificationModes {
  @ApiProperty({ type: StatsSignupQualificationModeCounts })
  approved: StatsSignupQualificationModeCounts;

  @ApiProperty({ type: StatsSignupQualificationModeCounts })
  shipped: StatsSignupQualificationModeCounts;

  @ApiProperty({ type: StatsSignupQualificationModeCounts })
  unshipped: StatsSignupQualificationModeCounts;
}

class StatsSignupQualificationEntry {
  @ApiProperty()
  eventId: number;

  @ApiProperty()
  title: string;

  @ApiProperty()
  slug: string;

  @ApiProperty()
  signedUp: number;

  @ApiProperty()
  engaged: number;

  @ApiProperty()
  engagedTracked: number;

  @ApiProperty()
  canBuyTicket: number;

  @ApiProperty()
  canBuyTicketWithPending: number;

  @ApiProperty()
  couldBuyTicket: number;

  @ApiProperty()
  boughtTicket: number;
}

class StatsSignupCountryEntry {
  @ApiProperty()
  country: string;

  @ApiProperty()
  eventId: number;

  @ApiProperty()
  eventTitle: string;

  @ApiProperty()
  eventSlug: string;

  @ApiProperty()
  signedUp: number;

  @ApiProperty()
  couldBuyTicket: number;

  @ApiProperty()
  canBuyTicket: number;

  @ApiProperty()
  boughtTicket: number;
}

class StatsSignups {
  @ApiProperty()
  total: number;

  @ApiProperty({ type: [StatsSignupEventEntry] })
  perEvent: StatsSignupEventEntry[];

  @ApiProperty({ type: [StatsSignupQualificationEntry] })
  qualification: StatsSignupQualificationEntry[];

  @ApiProperty({ type: [StatsSignupRoute] })
  routes: StatsSignupRoute[];

  @ApiProperty({ type: [StatsSignupCountryEntry] })
  participationByCountry: StatsSignupCountryEntry[];

  @ApiProperty()
  signupsMissingOrigin: number;

  @ApiProperty({ type: [String] })
  eventsMissingCountry: string[];
}

class StatsUtmEntry {
  @ApiProperty()
  source: string;

  @ApiProperty()
  count: number;

  @ApiProperty()
  onboardedCount: number;

  @ApiProperty()
  shipped10HoursCount: number;
}

class StatsUtm {
  @ApiProperty({ type: [StatsUtmEntry] })
  sources: StatsUtmEntry[];
}

class HistoricalDataPoint {
  @ApiProperty()
  date: string;

  @ApiProperty()
  value: number;
}

class StatsHistorical {
  @ApiProperty({ type: [HistoricalDataPoint] })
  dau: HistoricalDataPoint[];

  @ApiProperty({ type: [HistoricalDataPoint] })
  newSignups: HistoricalDataPoint[];

  @ApiProperty({ type: [HistoricalDataPoint] })
  submissionsCreated: HistoricalDataPoint[];

  @ApiProperty({ type: [HistoricalDataPoint] })
  dailySubmissionsLogged: HistoricalDataPoint[];

  @ApiProperty({ type: [HistoricalDataPoint] })
  reviewsCompleted: HistoricalDataPoint[];

  @ApiProperty({ type: [HistoricalDataPoint] })
  medianReviewTimeHours: HistoricalDataPoint[];

  @ApiProperty({ type: [HistoricalDataPoint] })
  dailyHoursLogged: HistoricalDataPoint[];

  @ApiProperty({ type: [HistoricalDataPoint] })
  projectsShipped: HistoricalDataPoint[];

  @ApiProperty({ type: [HistoricalDataPoint] })
  projectsFraudChecked: HistoricalDataPoint[];

  @ApiProperty({ type: [HistoricalDataPoint] })
  medianFraudCheckTimeHours: HistoricalDataPoint[];
}

class StatsDauEventEntry {
  @ApiProperty()
  eventId: number;

  @ApiProperty()
  title: string;

  @ApiProperty()
  slug: string;

  @ApiProperty()
  count: number;

  @ApiProperty({ format: 'date-time', nullable: true })
  startDate: string | null;

  @ApiProperty({ format: 'date-time', nullable: true })
  endDate: string | null;
}

class StatsDau {
  @ApiProperty()
  yesterday: number;

  @ApiProperty()
  avg7: number;

  @ApiProperty()
  avg30: number;

  @ApiProperty()
  growthPercent7: number;

  @ApiProperty({ type: [StatsDauEventEntry] })
  perEvent: StatsDauEventEntry[];
}

class StatsProjectsHackatime {
  @ApiProperty()
  total: number;

  @ApiProperty()
  withHackatime: number;

  @ApiProperty()
  withoutHackatime: number;
}

export class AdminStatsResponse {
  @ApiProperty({ type: StatsFunnel })
  funnel: StatsFunnel;

  @ApiProperty({ type: StatsUserGrowth })
  userGrowth: StatsUserGrowth;

  @ApiProperty({ type: StatsReviewHours })
  reviewStats: StatsReviewHours;

  @ApiProperty({ type: StatsReviewProjects })
  reviewProjects: StatsReviewProjects;

  @ApiProperty({ type: StatsSignups })
  signups: StatsSignups;

  @ApiProperty({ type: StatsUtm })
  utm: StatsUtm;

  @ApiProperty({ type: StatsHistorical })
  historical: StatsHistorical;

  @ApiProperty({ type: StatsDau })
  dau: StatsDau;

  @ApiProperty({ type: StatsProjectsHackatime })
  projects: StatsProjectsHackatime;

  @ApiProperty({
    description:
      'When this payload was computed. Responses are served from a short-lived server cache; pass ?refresh=true to recompute.',
  })
  generatedAt: string;
}

class ImportCsvError {
  @ApiProperty()
  row: number;

  @ApiProperty()
  email: string;

  @ApiProperty()
  message: string;
}

class ImportCsvSkipped {
  @ApiProperty()
  row: number;

  @ApiProperty()
  email: string;

  @ApiProperty()
  reason: string;
}

export class ImportCsvResponse {
  @ApiProperty()
  total: number;

  @ApiProperty()
  usersCreated: number;

  @ApiProperty()
  projectsCreated: number;

  @ApiProperty()
  skipped: number;

  @ApiProperty({ type: [ImportCsvSkipped] })
  skippedDetails: ImportCsvSkipped[];

  @ApiProperty({ type: [ImportCsvError] })
  errors: ImportCsvError[];
}

class BackfillEntry {
  @ApiProperty()
  date: string;

  @ApiProperty()
  metricsCount: number;

  @ApiPropertyOptional()
  skipped?: boolean;
}

export class BackfillResponse {
  @ApiProperty({ type: [BackfillEntry] })
  results: BackfillEntry[];
}

class StreakBackfillEntry {
  @ApiProperty()
  userId: number;

  @ApiProperty()
  daysWritten: number;

  @ApiPropertyOptional()
  error?: string;
}

export class StreakBackfillResponse {
  @ApiProperty()
  fromDate: string;

  @ApiProperty()
  usersProcessed: number;

  @ApiProperty()
  totalDaysWritten: number;

  @ApiProperty({ type: [StreakBackfillEntry] })
  results: StreakBackfillEntry[];
}

export class TriggerReviewerLeaderboardResponse {
  @ApiProperty()
  posted: boolean;

  @ApiProperty()
  dateLabel: string;

  @ApiProperty()
  totalReviews: number;

  @ApiProperty()
  reviewerCount: number;

  @ApiProperty()
  message: string;
}

export class TriggerAirtableHoursSyncResponse {
  @ApiProperty()
  updated: number;

  @ApiProperty()
  skipped: number;

  @ApiProperty()
  failed: number;

  @ApiProperty()
  message: string;
}

// --- Event Stats DTOs ---

class EventStatsEventDetail {
  @ApiProperty()
  eventId: number;

  @ApiProperty()
  slug: string;

  @ApiProperty()
  title: string;

  @ApiPropertyOptional({ type: String, nullable: true })
  description: string | null;

  @ApiPropertyOptional({ type: String, nullable: true })
  imageUrl: string | null;

  @ApiPropertyOptional({ type: String, nullable: true })
  location: string | null;

  @ApiPropertyOptional({ type: String, nullable: true })
  country: string | null;

  @ApiProperty()
  startDate: Date;

  @ApiProperty()
  endDate: Date;

  @ApiProperty()
  hourCost: number;

  @ApiPropertyOptional({ type: Number, nullable: true })
  ticketThreshold: number | null;

  @ApiPropertyOptional({ type: Number, nullable: true })
  ticketCost: number | null;

  @ApiProperty()
  ticketEnabled: boolean;

  @ApiProperty()
  isActive: boolean;
}

class EventStatsPinnedTimelineEntry {
  @ApiProperty()
  date: string;

  @ApiProperty()
  value: number;
}

class EventStatsQualification {
  @ApiProperty()
  signedUp: number;

  @ApiProperty()
  engaged: number;

  @ApiProperty()
  rsvped: number;

  @ApiProperty()
  qualified: number;

  @ApiProperty({ type: StatsSignupQualificationModes })
  modes: StatsSignupQualificationModes;
}

export class AdminEventStatsResponse {
  @ApiProperty({ type: EventStatsEventDetail })
  event: EventStatsEventDetail;

  @ApiProperty()
  pinnedCount: number;

  @ApiProperty()
  metHourGoal: number;

  @ApiProperty()
  notMetHourGoal: number;

  @ApiProperty()
  dauYesterday: number;

  @ApiProperty({ type: [EventStatsPinnedTimelineEntry] })
  pinnedTimeline: EventStatsPinnedTimelineEntry[];

  @ApiProperty({ type: [EventStatsPinnedTimelineEntry] })
  dauTimeline: EventStatsPinnedTimelineEntry[];

  @ApiProperty({ type: EventStatsQualification })
  qualification: EventStatsQualification;
}

class FraudQueueProjectUserResponse {
  @ApiProperty()
  userId: number;

  @ApiProperty({ type: String, nullable: true })
  firstName: string | null;

  @ApiProperty({ type: String, nullable: true })
  lastName: string | null;

  @ApiProperty()
  email: string;

  @ApiProperty({ type: String, nullable: true })
  slackUserId: string | null;

  @ApiProperty()
  isFraud: boolean;

  @ApiProperty()
  isSus: boolean;
}

export class FraudQueueProjectResponse {
  @ApiProperty()
  projectId: number;

  @ApiProperty()
  projectTitle: string;

  @ApiProperty()
  projectType: string;

  @ApiProperty({ type: String, nullable: true })
  repoUrl: string | null;

  @ApiProperty({ type: String, nullable: true })
  playableUrl: string | null;

  @ApiProperty()
  createdAt: Date;

  @ApiProperty()
  updatedAt: Date;

  @ApiProperty({ type: String, nullable: true, format: 'date-time' })
  latestSubmissionCreatedAt: Date | null;

  @ApiProperty()
  submissionCount: number;

  @ApiProperty({ type: String, nullable: true })
  latestSubmissionStatus: string | null;

  // Joe fields ----
  @ApiProperty({ type: String, nullable: true })
  joeProjectId: string | null;

  @ApiProperty({ type: Boolean, nullable: true })
  joeFraudPassed: boolean | null;

  @ApiProperty({ type: String, nullable: true, format: 'date-time' })
  joeFraudReviewedAt: Date | null;

  @ApiProperty({ type: Number, nullable: true })
  joeTrustScore: number | null;

  @ApiProperty({ type: String, nullable: true })
  joeJustification: string | null;

  @ApiProperty({ type: String, nullable: true })
  joeOutcomeStatus: string | null;

  @ApiProperty({ type: String, nullable: true })
  joeOutcomeReason: string | null;

  @ApiProperty({ type: String, nullable: true, format: 'date-time' })
  joeOutcomeRecordedAt: Date | null;

  // ms waiting on Joe specifically — for pending: now - latestSubmissionCreatedAt; for resolved: joeFraudReviewedAt - latestSubmissionCreatedAt.
  @ApiProperty({ type: Number, nullable: true })
  fraudQueueWaitMs: number | null;

  // ms since project was first created.
  @ApiProperty()
  overallWaitMs: number;

  // For "Not submitted" projects: the most recent fraud_enqueue_failed reason
  // (HTTP status + body, or thrown error message). Null when the project did
  // reach Joe, or when no failure has been logged yet.
  @ApiProperty({ type: String, nullable: true })
  notSubmittedReason: string | null;

  @ApiProperty({ type: FraudQueueProjectUserResponse })
  user: FraudQueueProjectUserResponse;
}

export class FraudQueueStatsResponse {
  @ApiProperty()
  enabled: boolean;

  @ApiProperty()
  totalProjects: number;

  @ApiProperty()
  pendingCount: number;

  @ApiProperty()
  passedCount: number;

  @ApiProperty()
  failedCount: number;

  @ApiProperty()
  notSubmittedCount: number;

  @ApiProperty({ type: Number, nullable: true })
  avgResolvedFraudWaitMs: number | null;

  @ApiProperty({ type: Number, nullable: true })
  medianResolvedFraudWaitMs: number | null;

  @ApiProperty({ type: Number, nullable: true })
  longestPendingFraudWaitMs: number | null;

  @ApiProperty({ type: Number, nullable: true })
  avgTrustScore: number | null;
}

export class FraudQueueResponse {
  @ApiProperty({ type: FraudQueueStatsResponse })
  stats: FraudQueueStatsResponse;

  @ApiProperty({ type: [FraudQueueProjectResponse] })
  inQueue: FraudQueueProjectResponse[];

  @ApiProperty({ type: [FraudQueueProjectResponse] })
  notInQueue: FraudQueueProjectResponse[];
}

export class LedgerEntryUserSummary {
  @ApiProperty()
  userId: number;

  @ApiProperty()
  email: string;

  @ApiProperty()
  firstName: string;

  @ApiProperty()
  lastName: string;

  @ApiProperty({
    type: String,
    nullable: true,
    description:
      'Recipient name on the primary HCA address. Null until synced at login.',
  })
  addressFirstName: string | null;

  @ApiProperty({ type: String, nullable: true })
  addressLastName: string | null;

  @ApiProperty({ type: String, nullable: true })
  slackUserId: string | null;

  @ApiProperty({ type: String, nullable: true })
  slackUsername: string | null;

  @ApiProperty({
    description:
      'Current spendable balance (approved hours minus unrefunded spend). Negative means the user spent hours that were later revoked.',
  })
  balance: number;
}

export class LedgerEntryItemSummary {
  @ApiProperty()
  itemId: number;

  @ApiProperty()
  name: string;
}

export class LedgerEntryEventSummary {
  @ApiProperty()
  eventId: number;

  @ApiProperty()
  slug: string;

  @ApiProperty()
  title: string;
}

export class LedgerEntryResponse {
  @ApiProperty()
  transactionId: number;

  @ApiProperty({
    enum: ['ShopItem', 'EventTicket', 'AdminAdjustment'],
  })
  kind: 'ShopItem' | 'EventTicket' | 'AdminAdjustment';

  @ApiProperty()
  itemDescription: string;

  @ApiProperty()
  cost: number;

  @ApiProperty()
  isFulfilled: boolean;

  @ApiProperty({ type: Date, nullable: true })
  fulfilledAt: Date | null;

  @ApiProperty({ type: Date, nullable: true })
  refundedAt: Date | null;

  @ApiProperty()
  createdAt: Date;

  @ApiProperty({ type: String, nullable: true })
  orderNotes: string | null;

  @ApiProperty({ type: LedgerEntryUserSummary })
  user: LedgerEntryUserSummary;

  @ApiProperty({ type: LedgerEntryItemSummary, nullable: true })
  item: LedgerEntryItemSummary | null;

  @ApiProperty({ type: LedgerEntryEventSummary, nullable: true })
  event: LedgerEntryEventSummary | null;
}

export class LedgerSummaryResponse {
  @ApiProperty()
  totalCount: number;

  @ApiProperty()
  totalSpent: number;

  @ApiProperty()
  shopCount: number;

  @ApiProperty()
  ticketCount: number;

  @ApiProperty()
  adminAdjustmentCount: number;
}

export class LedgerResponse {
  @ApiProperty({ type: [LedgerEntryResponse] })
  entries: LedgerEntryResponse[];

  @ApiProperty({ type: LedgerSummaryResponse })
  summary: LedgerSummaryResponse;
}

class FraudReviewQueueUserResponse {
  @ApiProperty()
  userId: number;

  @ApiProperty({ type: String, nullable: true })
  firstName: string | null;

  @ApiProperty({ type: String, nullable: true })
  lastName: string | null;

  @ApiProperty()
  email: string;

  @ApiProperty({ type: String, nullable: true })
  slackUserId: string | null;

  @ApiProperty()
  isFraud: boolean;

  @ApiProperty()
  isSus: boolean;
}

export class FraudReviewQueueItemResponse {
  @ApiProperty()
  projectId: number;

  @ApiProperty()
  projectTitle: string;

  @ApiProperty()
  projectType: string;

  @ApiProperty({ type: String, nullable: true })
  description: string | null;

  @ApiProperty({ type: String, nullable: true })
  repoUrl: string | null;

  @ApiProperty({ type: String, nullable: true })
  playableUrl: string | null;

  @ApiProperty({ type: String, nullable: true })
  screenshotUrl: string | null;

  @ApiProperty({ type: Number, nullable: true })
  nowHackatimeHours: number | null;

  @ApiProperty({ type: [String] })
  nowHackatimeProjects: string[];

  @ApiProperty()
  createdAt: Date;

  @ApiProperty()
  updatedAt: Date;

  @ApiProperty({ type: String, nullable: true, format: 'date-time' })
  latestSubmissionCreatedAt: Date | null;

  @ApiProperty()
  submissionCount: number;

  // Joe context ----
  @ApiProperty({ type: String, nullable: true, format: 'date-time' })
  joeFraudReviewedAt: Date | null;

  @ApiProperty({ type: Number, nullable: true })
  joeTrustScore: number | null;

  @ApiProperty({ type: String, nullable: true })
  joeJustification: string | null;

  @ApiProperty({ type: String, nullable: true })
  joeOutcomeStatus: string | null;

  @ApiProperty({ type: String, nullable: true })
  joeOutcomeReason: string | null;

  // Perm-reject state ----
  @ApiProperty()
  permReject: boolean;

  @ApiProperty({
    type: String,
    nullable: true,
    description:
      "User-facing reason (mirrors latest submission's hoursJustification).",
  })
  permRejectReason: string | null;

  @ApiProperty({ type: FraudReviewQueueUserResponse })
  user: FraudReviewQueueUserResponse;
}

export class FraudReviewQueueResponse {
  // Silently-rejected projects awaiting a permanent-reject decision.
  // (joeFraudPassed = false AND permReject = false)
  @ApiProperty({ type: [FraudReviewQueueItemResponse] })
  pendingPermReject: FraudReviewQueueItemResponse[];

  // Projects an admin has already perm-rejected (audit / restore).
  @ApiProperty({ type: [FraudReviewQueueItemResponse] })
  permRejected: FraudReviewQueueItemResponse[];
}

class FraudGalleryUserResponse {
  @ApiProperty()
  userId: number;

  @ApiProperty({ type: String, nullable: true })
  firstName: string | null;

  @ApiProperty({ type: String, nullable: true })
  lastName: string | null;

  @ApiProperty({ type: String, nullable: true })
  slackUserId: string | null;

  @ApiProperty({
    type: String,
    nullable: true,
    description: "Slug of the user's pinned event, for cohort scoping.",
  })
  eventSlug: string | null;

  @ApiProperty({ type: String, nullable: true })
  eventTitle: string | null;
}

/**
 * One project in the admin fraud-review gallery. Mirrors the reviewer queue's
 * shape (type/event/hours for filtering and sorting) but additionally exposes
 * `joeProjectId` so the UI can deep-link to Joe, and the latest submission's
 * `reviewerVerdict`/`reviewed` so admins can filter on the reviewer's decision
 * independent of the fraud gate.
 */
export class FraudGalleryItemResponse {
  @ApiProperty()
  projectId: number;

  @ApiProperty()
  projectTitle: string;

  @ApiProperty()
  projectType: string;

  @ApiProperty({
    type: String,
    nullable: true,
    description:
      "Joe's project UUID, used to deep-link to the fraud-review platform. Null until the project has been pushed to Joe.",
  })
  joeProjectId: string | null;

  @ApiProperty({
    type: Boolean,
    nullable: true,
    description:
      'null = not yet fraud-reviewed; true = passed; false = flagged.',
  })
  joeFraudPassed: boolean | null;

  @ApiProperty({ type: Number, nullable: true })
  nowHackatimeHours: number | null;

  @ApiProperty()
  createdAt: Date;

  @ApiProperty({ type: String, nullable: true, format: 'date-time' })
  latestSubmissionCreatedAt: Date | null;

  @ApiProperty({
    type: String,
    nullable: true,
    description:
      "Latest submission's finalized two-gate approval status (pending | approved | rejected), or null if none.",
  })
  approvalStatus: string | null;

  @ApiProperty({
    type: String,
    nullable: true,
    enum: ['approved', 'rejected'],
    description:
      "The reviewer gate's verdict on the latest submission, independent of fraud reconciliation — set as soon as a reviewer decides, even while Joe's verdict is still pending. Null when no reviewer has decided yet.",
  })
  reviewerVerdict: string | null;

  @ApiProperty({
    description:
      'True when a reviewer has decided on the latest submission (reviewerVerdict is set), even if fraud reconciliation is still pending.',
  })
  reviewed: boolean;

  @ApiProperty({
    description:
      'True when the project owner holds an EventTicket transaction for their pinned event.',
  })
  boughtTicket: boolean;

  @ApiProperty({
    description:
      "True when the owner hasn't bought yet but their approved+pending hours would clear the pinned event's ticket threshold.",
  })
  canBuyTicketIfApproved: boolean;

  @ApiProperty({ type: FraudGalleryUserResponse })
  user: FraudGalleryUserResponse;
}

export class PermRejectActionResponse {
  @ApiProperty()
  success: boolean;

  @ApiProperty({ type: FraudReviewQueueItemResponse })
  project: FraudReviewQueueItemResponse;

  @ApiProperty({
    description: 'True if a Loops email was successfully dispatched.',
  })
  emailSent: boolean;

  @ApiProperty({
    description: 'True if a Slack DM was successfully dispatched.',
  })
  slackSent: boolean;
}

export class ResetJoeActionResponse {
  @ApiProperty()
  success: boolean;

  @ApiProperty({ type: FraudReviewQueueItemResponse })
  project: FraudReviewQueueItemResponse;
}

export class AdjustUserHoursResponse {
  @ApiProperty()
  transactionId: number;

  @ApiProperty()
  userId: number;

  @ApiProperty({
    description:
      'Signed adjustment in hours: positive when hours were credited to the user, negative when deducted.',
  })
  hours: number;

  @ApiProperty()
  reason: string;

  @ApiProperty({ description: 'New balance after the adjustment.' })
  newBalance: number;

  @ApiProperty()
  createdAt: Date;
}
