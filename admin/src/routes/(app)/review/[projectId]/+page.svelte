<script lang="ts">
	import { onMount, onDestroy } from 'svelte';
	import { goto, beforeNavigate } from '$app/navigation';
	import { asset, resolve } from '$app/paths';
	import { page } from '$app/state';

	import TopBar from '../components/TopBar.svelte';
	import UserInfo from '../components/UserInfo.svelte';
	import NotesSection from '../components/NotesSection.svelte';
	import ReviewHistory from '../components/ReviewHistory.svelte';
	import SubmissionsList from '../components/SubmissionsList.svelte';
	import DemoIframe from '../components/DemoIframe.svelte';
	import TabBar, { type Tab } from '../components/TabBar.svelte';
	import ReadmePanel from '../components/ReadmePanel.svelte';
	import ProjectCardPanel from '../components/ProjectCardPanel.svelte';
	import ProjectHourBreakdown from '../components/ProjectHourBreakdown.svelte';
	import LapsePanel from '../components/LapsePanel.svelte';
	import VerdictPanel from '../components/VerdictPanel.svelte';
	import GitHubPanel from '../components/GitHubPanel.svelte';
	import ReviewChecklist from '../components/ReviewChecklist.svelte';
	import ManifestLookup from '../components/ManifestLookup.svelte';
	import ClaimConflictModal from '../components/ClaimConflictModal.svelte';
	import { createClaimManager } from '../claimManager';
	import { api, type components } from '#lib/api/index.ts';
	import { ensureUser } from '#lib/auth.ts';
	import { hasRole } from '#lib/roles.ts';
	import { getQueue, getPastReviews, getFraudRejected, invalidateReviewData } from '#lib/reviewCache.ts';
	import { get } from 'svelte/store';
	import { afterVerdict } from '#lib/reviewSettingsStore.ts';
	import confetti from 'canvas-confetti';

	type QueueItem = components['schemas']['QueueItemResponse'];
	type SubmissionDetail = components['schemas']['SubmissionDetailResponse'];
	type GitHubRepo = components['schemas']['GitHubRepoResponse'];
	type ManifestLookupResponse = components['schemas']['ManifestLookupResponse'];
	type ClaimInfo = components['schemas']['ClaimInfoResponse'];
	type SentToAdminInfo = components['schemas']['SentToAdminInfoResponse'];

	let projectId = $derived(Number(page.params.projectId));

	// Current user role — gates superadmin-only verdict overrides on finalized
	// submissions (approved↔rejected flips).
	let me = $state<{ roles: string[] } | null>(null);
	let isSuperadmin = $derived(!!me?.roles?.includes('superadmin'));
	let isAdmin = $derived(hasRole(me?.roles, 'admin'));

	// Queue state (for next/prev)
	let queue = $state<QueueItem[]>([]);
	let currentIndex = $state(0);
	let queueLength = $derived(queue.length);

	// Projects this reviewer has already voted on (any submission). Used to
	// skip them in next/prev so reviewers don't re-encounter resubmissions or
	// projects they've finalized in the same session.
	let seenProjectIds = $state<Set<number>>(new Set());

	// Projects this reviewer Skipped this tab session. Persisted in
	// sessionStorage because this page remounts on each navigation between
	// projects — without persistence, hitting Skip would bounce between two
	// projects since each lands on the longest-wait candidate that excludes
	// only the current one.
	const SKIP_STORAGE_KEY = 'horizons-review-skipped-projects';
	let sessionSkippedProjectIds = $state<Set<number>>(new Set());

	function loadSkippedFromStorage(): Set<number> {
		try {
			const raw = sessionStorage.getItem(SKIP_STORAGE_KEY);
			if (!raw) return new Set();
			const parsed = JSON.parse(raw);
			if (!Array.isArray(parsed)) return new Set();
			return new Set(parsed.filter((n): n is number => typeof n === 'number'));
		} catch {
			return new Set();
		}
	}

	function persistSkipped(set: Set<number>): void {
		try {
			sessionStorage.setItem(SKIP_STORAGE_KEY, JSON.stringify([...set]));
		} catch {
			// sessionStorage can throw (private mode, quota); the in-memory set
			// still works for the rest of the page lifecycle.
		}
	}

	// Next jumps to the longest-waiting project this reviewer hasn't already
	// voted on, isn't actively claimed by someone else, and hasn't been
	// Skipped this session — so reviewers triage the most-stale submissions
	// instead of getting whichever one happens to be next in queue order.
	// Previous deliberately allows revisiting a reviewed project (e.g. to
	// double-check or amend a verdict). Stale claims fall through — the next
	// reviewer takes them over.
	function isActivelyClaimedByOther(item: QueueItem): boolean {
		return !!(item.claim && !item.claim.isMine && !item.claim.isStale);
	}

	// Backend returns queue ordered by submission.createdAt asc, so the first
	// eligible match in the array is the project that's been waiting longest.
	function findLongestWaitingIndex(): number {
		for (let i = 0; i < queue.length; i++) {
			const item = queue[i];
			if (item.projectId === projectId) continue;
			if (seenProjectIds.has(item.projectId)) continue;
			if (sessionSkippedProjectIds.has(item.projectId)) continue;
			if (isActivelyClaimedByOther(item)) continue;
			// Escalated submissions belong to the admin queue — Next/Skip should
			// keep reviewers in the regular queue (admins enter them from the
			// gallery's Admin Queue section).
			if (item.sentToAdmin) continue;
			return i;
		}
		return -1;
	}

	let hasNextProject = $derived(findLongestWaitingIndex() !== -1);

	// Same cutoff ManifestLookup uses to hide pre-Horizons entries from the UI.
	// Without this, the "credited to other YSWS" notice double-counts hours from
	// projects approved at another YSWS before Horizons existed (drafts have no
	// approvedAt so they still count — a pending draft elsewhere is a real signal).
	const HORIZONS_START_MS = Date.parse('2026-02-21T00:00:00Z');
	function isRelevantOtherYswsSubmission(
		s: { yswsName?: string | null; approvedAt?: string | null },
	): boolean {
		if ((s.yswsName ?? '').toLowerCase() === 'horizons') return false;
		if (s.approvedAt) {
			const approved = Date.parse(s.approvedAt);
			if (Number.isFinite(approved) && approved < HORIZONS_START_MS) return false;
		}
		return true;
	}

	// Current submission detail + loading
	let currentSubmission = $state<SubmissionDetail | null>(null);
	let submissionLoading = $state(true);

	// GitHub data
	let githubRepo = $state<GitHubRepo | null>(null);
	let githubLoading = $state(false);
	let githubError = $state<string | null>(null);

	// Sidebar data — each section owns its loading flag so it can populate
	// independently as its fetch resolves, instead of all sections waiting on
	// the slowest one (commit-heavy GitHub repos in particular).
	let readmeMarkdown = $state('');
	let readmeLoading = $state(false);
	let projectNote = $state('');
	let userNote = $state('');
	let notesLoading = $state(false);
	let checkedItems = $state<number[]>([]);
	let checklistLoading = $state(false);
	let manifestLookup = $state<ManifestLookupResponse | null>(null);
	let manifestLoading = $state(false);
	// Aggregate AI vs non-AI + per-project totals, live-fetched. Per-project
	// rows are raw (NOT deduped) totals — they may sum to more than
	// `totalHours` when the user logged overlapping time across projects.
	// `ship` bounds the same query to the submission window (cutoff → ship
	// date); the all-time window keeps growing after the user ships, so the
	// ship slice is the one whose AI share matches the frozen hackatimeHours.
	type AiWindow = {
		totalHours: number;
		aiHours: number;
		nonAiHours: number;
		startDate: string;
		endDate?: string;
	};
	type HourBreakdown = {
		totalHours: number;
		aiHours: number;
		nonAiHours: number;
		perProject: { name: string; hours: number }[];
		startDate: string;
		ship: AiWindow | null;
	};
	let hourBreakdown = $state<HourBreakdown | null>(null);
	let hourBreakdownLoading = $state(false);
	// Which Hackatime window the breakdown card and verdict math read from.
	// Defaults to the submission-bounded slice; "overall" is the legacy view
	// (cutoff → now) kept for spotting post-ship activity.
	let aiScope = $state<'ship' | 'overall'>('ship');
	const activeAiWindow = $derived(
		hourBreakdown
			? aiScope === 'ship' && hourBreakdown.ship
				? hourBreakdown.ship
				: {
						totalHours: hourBreakdown.totalHours,
						aiHours: hourBreakdown.aiHours,
						nonAiHours: hourBreakdown.nonAiHours,
						startDate: hourBreakdown.startDate,
					}
			: null,
	);
	// What the verdict panel should *label* the window as — falls back to
	// 'overall' if the ship slice is missing so the wording never lies about
	// which numbers are on screen.
	const effectiveAiScope = $derived(
		aiScope === 'ship' && hourBreakdown?.ship ? 'ship' : 'overall',
	);
	// Lapse timelapses recorded against this project's linked Hackatime projects.
	type ProjectLapses = components['schemas']['ProjectLapsesResponse'];
	let projectLapses = $state<ProjectLapses | null>(null);
	let lapsesLoading = $state(false);

	// Claim/lock state — keeps two reviewers from working the same submission.
	const claimManager = createClaimManager();
	let conflictClaim = $state<ClaimInfo | null>(null);
	let takingOver = $state(false);
	// Set when the reviewer chose to view a claimed submission without taking
	// over. We don't hold a claim, can't submit a verdict, and notes/checklist
	// can't be edited — but the project is fully visible so reviewers can take
	// a pass without disrupting whoever is actively reviewing.
	let readOnlyMode = $state(false);
	let readOnlyClaim = $state<ClaimInfo | null>(null);

	// Center tabs
	const centerTabs: Tab[] = [
		{ id: 'readme', label: 'Readme' },
		{ id: 'demo', label: 'Demo' },
		{ id: 'card', label: 'Project Card' },
		{ id: 'lapses', label: 'Timelapses' },
		{ id: 'verdict', label: 'Verdict' },
	];
	let activeTab = $state('readme');

	// Fraud projects (silentReject=true OR Joe-flagged with joeFraudPassed=false)
	// render a dedicated full-page state instead of the review UI — no point
	// loading the whole reviewer surface for a project we already know is fraud.
	// Confetti + audio play once per submission so the verdict is unmissable.
	let isFraudProject = $derived(
		!!currentSubmission &&
			(currentSubmission.silentReject ||
				currentSubmission.project.joeFraudPassed === false),
	);
	let fraudCelebrationFiredFor = $state<number | null>(null);
	let fraudAudio: HTMLAudioElement | null = null;
	// When autoplay is blocked (no recent user gesture, Safari, etc.) the
	// fraud page surfaces a "click to hear" button so the reviewer can still
	// trigger the audio with an explicit click.
	let fraudAudioBlocked = $state(false);
	// Lets a reviewer/admin bypass the fraud overlay and inspect the project
	// (e.g. to sanity-check Joe's verdict or investigate appeals). Reset per
	// project so revealing one fraud submission doesn't auto-reveal the next.
	let fraudOverrideRevealed = $state(false);
	$effect(() => {
		projectId;
		fraudOverrideRevealed = false;
	});

	function playFraudAudio() {
		if (!fraudAudio) fraudAudio = new Audio(asset('wholikestofraudy.mp3'));
		void fraudAudio.play().then(
			() => { fraudAudioBlocked = false; },
			() => { fraudAudioBlocked = true; },
		);
	}

	$effect(() => {
		if (!currentSubmission) return;
		if (!isFraudProject) return;
		if (fraudCelebrationFiredFor === currentSubmission.submissionId) return;
		fraudCelebrationFiredFor = currentSubmission.submissionId;

		fraudAudio = new Audio(asset('wholikestofraudy.mp3'));
		// Browsers block autoplay without a recent user gesture. Try anyway —
		// the navigation click usually counts — and on failure surface a
		// "click to hear" button on the fraud page so reviewers can opt in.
		void fraudAudio.play().then(
			() => { fraudAudioBlocked = false; },
			() => { fraudAudioBlocked = true; },
		);

		const burst = () => {
			confetti({ particleCount: 120, spread: 70, origin: { x: 0.2, y: 0.5 } });
			confetti({ particleCount: 120, spread: 70, origin: { x: 0.8, y: 0.5 } });
		};
		burst();
		setTimeout(burst, 350);
		setTimeout(burst, 700);
	});

	onDestroy(() => {
		if (fraudAudio) {
			fraudAudio.pause();
			fraudAudio = null;
		}
	});

	onMount(async () => {
		sessionSkippedProjectIds = loadSkippedFromStorage();

		// Role comes from the shared store — never blocks the submission.
		void ensureUser().then((meData) => {
			if (meData) me = { roles: meData.roles };
		});

		// Queue, past reviews, and fraud-rejected only power next/prev
		// navigation and deep-link fallbacks. Past reviews drives (1) the
		// seenProjectIds set for skip-already-reviewed and (2) the fallback for
		// projects no longer pending; fraud-rejected covers silentReject
		// submissions, which have no human reviewer and so miss past-reviews.
		// All three come from the shared cache — warm (instant) when arriving
		// from the gallery — and the submission itself no longer waits for
		// them when the URL names it.
		const queuePromise = getQueue().catch(() => [] as QueueItem[]);
		const pastPromise = getPastReviews().catch(() => null);
		const fraudPromise = getFraudRejected().catch(() => []);

		void pastPromise.then((past) => {
			if (!past) return;
			const myId = String(past.currentReviewerId);
			seenProjectIds = new Set(
				past.reviews
					.filter((r) => r.reviewerId === myId)
					.map((r) => r.projectId),
			);
		});

		// Honor ?submissionId=X so reviewers can deep-link to a specific
		// submission (e.g. an older resubmission) rather than always landing
		// on the latest. The id is enough to fetch — start immediately and let
		// the queue position resolve in the background.
		const queryParam = page.url.searchParams.get('submissionId');
		if (queryParam) {
			const qId = Number(queryParam);
			if (!Number.isNaN(qId)) {
				const detailPromise = loadSubmissionDetail(qId);
				void queuePromise.then((q) => {
					queue = q;
					const item = q.find((entry) => entry.submissionId === qId);
					if (item) currentIndex = q.indexOf(item);
				});
				await detailPromise;
				return;
			}
		}

		// No explicit submission id — the queue is needed to resolve
		// projectId → latest submission, so this path still waits for it
		// (instant when cached).
		queue = await queuePromise;

		const item = queue.find((q) => q.projectId === projectId);
		if (item) {
			currentIndex = queue.indexOf(item);
			await loadSubmissionDetail(item.submissionId);
			return;
		}

		// Not in pending queue — fall back to past reviews so already-reviewed
		// projects remain viewable from the gallery.
		const past = await pastPromise;
		const pastEntry = past?.reviews.find((r) => r.projectId === projectId);
		if (pastEntry) {
			await loadSubmissionDetail(pastEntry.submissionId);
			return;
		}

		// Fraud-killed submissions have no reviewer, so past-reviews misses them.
		// Pick the newest fraud-rejected submission for this project.
		const fraudList = await fraudPromise;
		const fraud = fraudList?.find((f) => f.projectId === projectId);
		if (fraud) {
			await loadSubmissionDetail(fraud.submissionId);
			return;
		}

		// Render the "not found" view rather than silently bouncing to the
		// gallery — a quiet redirect looks like a bug to reviewers.
		submissionLoading = false;
	});

	async function selectSubmission(submissionId: number) {
		if (submissionId === currentSubmission?.submissionId) return;
		// Keep the URL in sync without triggering a full navigation so in-memory
		// state (notes, checklist) reloads cleanly via loadSubmissionDetail.
		const url = new URL(page.url.href);
		url.searchParams.set('submissionId', String(submissionId));
		history.replaceState(history.state, '', url);
		await loadSubmissionDetail(submissionId);
	}

	async function attachClaim(submissionId: number) {
		conflictClaim = null;
		await claimManager.attach(submissionId, {
			onConflict: (claim) => {
				conflictClaim = claim;
			},
		});
	}

	async function takeOverClaim() {
		if (!currentSubmission) return;
		takingOver = true;
		try {
			const ok = await claimManager.takeover(currentSubmission.submissionId);
			if (ok) {
				conflictClaim = null;
				// Successful takeover means the previous holder lost their claim;
				// we own it now and edits are safe again.
				readOnlyMode = false;
				readOnlyClaim = null;
			}
		} finally {
			takingOver = false;
		}
	}

	function viewReadOnly() {
		// Stash who's actively reviewing for the banner, then close the modal.
		// We deliberately don't claim or heartbeat — let the active reviewer
		// keep their session intact while we read along.
		readOnlyClaim = conflictClaim;
		readOnlyMode = true;
		conflictClaim = null;
	}

	function dismissClaimConflict() {
		conflictClaim = null;
		goto(resolve(`review`));
	}

	onDestroy(() => {
		// Best-effort release on unmount. Tab-close won't await this; the backend's
		// stale timeout handles that path.
		void claimManager.release();
		claimManager.destroy();
	});

	// Skip the leave-prompt for navigations the page itself triggers after a
	// completed verdict (handleReviewComplete) — those are deliberate.
	let skipLeavePrompt = $state(false);

	// Always confirm before navigating off the review page. Reviewers can have
	// unsaved drafts (notes, verdict text, hours edits) that aren't tracked
	// individually, so we prompt unconditionally rather than guess.
	const LEAVE_PROMPT_MESSAGE = 'Are you sure you want to leave this page? Any unsaved changes will be lost.';

	beforeNavigate(({ cancel, to, shallow, type }) => {
		if (shallow && type === 'goto') return;
		if (skipLeavePrompt) return;
		// Same-page param-only changes (e.g. ?submissionId=…) shouldn't prompt.
		if (to && to.url.pathname === page.url.pathname) return;
		if (!confirm(LEAVE_PROMPT_MESSAGE)) cancel();
	});

	$effect(() => {
		const handler = (event: BeforeUnloadEvent) => {
			if (skipLeavePrompt) return;
			event.preventDefault();
			// Modern browsers ignore the message text and show their own dialog,
			// but returnValue must be set for the prompt to trigger.
			event.returnValue = LEAVE_PROMPT_MESSAGE;
			return LEAVE_PROMPT_MESSAGE;
		};
		window.addEventListener('beforeunload', handler);
		return () => window.removeEventListener('beforeunload', handler);
	});

	async function loadSubmissionDetail(submissionId: number) {
		submissionLoading = true;
		currentSubmission = null;
		githubRepo = null;
		readmeMarkdown = '';
		manifestLookup = null;
		hourBreakdown = null;
		projectLapses = null;
		// Flip per-section loading flags up front so panels show their loading
		// state immediately when switching submissions, instead of flashing
		// "no data" between when the previous fetch's finally cleared them and
		// the new fetch's start re-sets them.
		githubLoading = true;
		readmeLoading = true;
		notesLoading = true;
		checklistLoading = true;
		manifestLoading = true;
		hourBreakdownLoading = true;
		lapsesLoading = true;
		// Read-only mode is per-submission — switching submissions resets it
		// (attachClaim below decides whether to surface a fresh conflict).
		readOnlyMode = false;
		readOnlyClaim = null;

		try {
			const { data, error } = await api.GET('/api/reviewer/submissions/{id}', {
				params: { path: { id: submissionId } },
			});
			if (error || !data) throw new Error(`Failed to fetch submission ${submissionId}`);
			currentSubmission = data;

			// Try to claim the submission. If another reviewer holds an active
			// claim, attachClaim sets conflictClaim and the modal handles it.
			void attachClaim(submissionId);

			// Fire-and-forget every secondary fetch. Each section owns its own
			// loading flag, so the layout renders as soon as the submission
			// detail is in hand and individual panels populate independently —
			// no slow fetch (commit-heavy GitHub) holds up everything else.
			const repoUrl = data.project.repoUrl || data.repoUrl;
			if (repoUrl) {
				void loadGitHubData(repoUrl);
				void loadReadme(repoUrl);
			} else {
				githubLoading = false;
				readmeLoading = false;
			}
			void loadNotes(data.project.projectId, data.project.user.userId);
			void loadChecklist(submissionId);
			void loadManifestLookup(data.project.projectId);
			void loadHourBreakdown(data.project.projectId, data.submissionId);
			void loadLapses(data.project.projectId);
		} catch (error) {
			console.error('Failed to load submission detail:', error);
		} finally {
			submissionLoading = false;
		}
	}

	async function loadHourBreakdown(projectId: number, submissionId: number) {
		hourBreakdownLoading = true;
		aiScope = 'ship';
		try {
			const { data } = await api.GET('/api/reviewer/projects/{id}/hour-breakdown', { params: { path: { id: projectId }, query: { submissionId } } });

			hourBreakdown = data as HourBreakdown | undefined ?? null;
		} catch {
			hourBreakdown = null;
		} finally {
			hourBreakdownLoading = false;
		}
	}

	async function loadLapses(projectId: number) {
		lapsesLoading = true;
		try {
			const { data } = await api.GET('/api/lapse/projects/{id}', {
				params: { path: { id: projectId } },
			});
			projectLapses = data ?? null;
		} catch {
			projectLapses = null;
		} finally {
			lapsesLoading = false;
		}
	}

	async function loadManifestLookup(projectId: number) {
		manifestLoading = true;
		try {
			const { data } = await api.GET('/api/reviewer/projects/{id}/manifest-lookup', {
				params: { path: { id: projectId } },
			});
			manifestLookup = data ?? null;
		} catch {
			manifestLookup = null;
		} finally {
			manifestLoading = false;
		}
	}

	async function loadGitHubData(repoUrl: string) {
		githubLoading = true;
		githubError = null;
		try {
			const { data, error } = await api.GET('/api/github/repo', {
				params: { query: { url: repoUrl } },
			});
			if (error || !data) {
				githubError = 'Failed to load GitHub data';
				return;
			}
			githubRepo = data.data ?? null;
			if (data.error) githubError = data.error;
		} catch {
			githubError = 'Failed to load GitHub data';
		} finally {
			githubLoading = false;
		}
	}

	async function loadReadme(repoUrl: string) {
		readmeLoading = true;
		try {
			const { data } = await api.GET('/api/github/readme', {
				params: { query: { url: repoUrl } },
			});
			readmeMarkdown = data?.content ?? '';
		} catch {
			readmeMarkdown = '';
		} finally {
			readmeLoading = false;
		}
	}

	async function loadNotes(projectId: number, userId: number) {
		notesLoading = true;
		try {
			const [projRes, userRes] = await Promise.all([
				api.GET('/api/reviewer/projects/{id}/notes', { params: { path: { id: projectId } } }),
				api.GET('/api/reviewer/users/{id}/notes', { params: { path: { id: userId } } }),
			]);
			projectNote = projRes.data?.content ?? '';
			userNote = userRes.data?.content ?? '';
		} catch {
			projectNote = '';
			userNote = '';
		} finally {
			notesLoading = false;
		}
	}

	async function loadChecklist(submissionId: number) {
		checklistLoading = true;
		try {
			const { data } = await api.GET('/api/reviewer/submissions/{id}/checklist', {
				params: { path: { id: submissionId } },
			});
			checkedItems = data?.checkedItems ?? [];
		} catch {
			checkedItems = [];
		} finally {
			checklistLoading = false;
		}
	}

	// Navigation
	function goBack() {
		goto(resolve(`review`));
	}

	async function navigateTo(index: number) {
		if (index < 0 || index >= queue.length) return;
		currentIndex = index;
		goto(resolve(`review/${queue[index].projectId}`));
	}

	async function navigateNext() {
		// Mark the current project as skipped before picking the next one;
		// otherwise the next pick would be the longest-waiter excluding only
		// the current project, and a second Skip would bounce right back to it.
		if (currentSubmission) {
			const next = new Set(sessionSkippedProjectIds);
			next.add(currentSubmission.project.projectId);
			sessionSkippedProjectIds = next;
			persistSkipped(next);
		}
		const idx = findLongestWaitingIndex();
		if (idx !== -1) await navigateTo(idx);
	}

	async function navigatePrev() {
		if (currentIndex > 0) {
			await navigateTo(currentIndex - 1);
		}
	}

	function handleReviewComplete(approved: boolean) {
		// Backend auto-releases on verdict; tell the local manager to stop
		// heartbeating so we don't ping a no-longer-ours claim.
		claimManager.destroy();
		// The cached queue/past-reviews now predate this verdict — drop them so
		// the gallery (and the next project's nav) refetch fresh state.
		invalidateReviewData();
		// Verdict is saved — don't prompt on subsequent navigations from this view.
		skipLeavePrompt = true;
		// Mark this project seen so navigateNext skips past it (and any future
		// resubmission of the same project) for the rest of the session.
		if (currentSubmission) {
			seenProjectIds = new Set([
				...seenProjectIds,
				currentSubmission.project.projectId,
			]);
			// Reflect the new verdict locally so TopBar shows "Already Approved/Rejected"
			// without a refetch.
			currentSubmission = { ...currentSubmission, reviewPassed: approved };
		}
		// Reviewer preference (Review Settings): 'gallery' jumps straight back to
		// the queue after a verdict; 'stay' (default) keeps the reviewer on this
		// project and surfaces the project card so they see what they just decided
		// on rather than the now-stale verdict form.
		if (get(afterVerdict) === 'gallery') {
			goBack();
			return;
		}
		activeTab = 'card';
	}

	function handleSentToAdminChange(info: SentToAdminInfo | null) {
		// The cached queue predates the escalation change — drop it so the
		// gallery re-splits pending vs admin queue correctly.
		invalidateReviewData();
		if (currentSubmission) {
			currentSubmission = { ...currentSubmission, sentToAdmin: info };
		}
		if (info) {
			// Escalating released our claim server-side — stop heartbeating, and
			// honor the same after-verdict preference as approve/reject since the
			// reviewer's work on this project is done.
			claimManager.destroy();
			skipLeavePrompt = true;
			if (currentSubmission) {
				seenProjectIds = new Set([
					...seenProjectIds,
					currentSubmission.project.projectId,
				]);
			}
			if (get(afterVerdict) === 'gallery') goBack();
		}
	}
</script>

<svelte:head>
	<link
		href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700&display=swap"
		rel="stylesheet"
	/>
	<title>Horizons — Review Project</title>
</svelte:head>

<div class="font-[Inter,sans-serif] bg-rv-bg text-rv-text h-screen flex flex-col overflow-hidden">
	{#if !submissionLoading && !currentSubmission}
		<div class="flex flex-col items-center justify-center h-screen gap-3 text-rv-dim bg-rv-bg px-6">
			<p class="text-rv-text text-[15px] m-0">Project #{projectId} isn't in the review system.</p>
			<p class="text-[12px] text-rv-dim max-w-105 text-center m-0">
				It has no pending submission, no past review, and you may have followed a stale link or mistyped the URL.
			</p>
			<button class="mt-3 bg-rv-surface2 border border-rv-border text-rv-text px-5 py-2 rounded-md cursor-pointer font-inherit hover:border-rv-accent" onclick={goBack}>← Back to Gallery</button>
		</div>
	{:else if isFraudProject && !fraudOverrideRevealed}
		<div class="flex flex-col items-center justify-center h-screen gap-4 text-rv-dim bg-rv-bg px-6">
			<div
				class="text-7xl font-extrabold text-center"
				style="background-image: linear-gradient(90deg, #ff4d4d, #ffae00, #ffe600, #4dff88, #4dd0ff, #b14dff, #ff4dd0); -webkit-background-clip: text; background-clip: text; color: transparent;"
			>This project is fraud :D</div>

			<p
				class="text-[12px] text-rv-dim max-w-105 text-center m-0"
			>
				Fraud has flagged Project #{projectId} — no review needed. The user sees this submission as still pending so they get no feedback.
			</p>
			{#if fraudAudioBlocked}
				<button
					class="mt-1 bg-rv-tag-bg border border-rv-accent text-rv-accent px-5 py-2 rounded-md cursor-pointer font-inherit font-semibold hover:bg-rv-accent hover:text-rv-bg"
					onclick={playFraudAudio}
				>
					🔊 Click to hear the verdict
				</button>
			{/if}
			<div class="flex flex-wrap gap-2 justify-center mt-3">
				<button
					class="bg-rv-surface2 border border-rv-border text-rv-text px-5 py-2 rounded-md cursor-pointer font-inherit hover:border-rv-accent"
					onclick={goBack}
				>← Back to Gallery</button>

				<button
					class="bg-rv-surface2 border border-rv-border text-rv-text px-5 py-2 rounded-md cursor-pointer font-inherit hover:border-rv-accent"
					onclick={() => {
						fraudOverrideRevealed = true;
					}}
					title="Bypass the fraud screen and inspect the project (e.g. to sanity-check Joe or investigate an appeal)."
				>
					View project anyway →
				</button>
			</div>
		</div>
	{:else}
		{#if readOnlyMode}
			<div class="flex items-center justify-between gap-3 px-5 py-2 bg-yellow-500/15 border-b border-yellow-500/40 text-yellow-700 dark:text-yellow-400 text-[12px] shrink-0">
				<span>
					<strong class="font-semibold">Read-only:</strong>
					{#if readOnlyClaim}
						{readOnlyClaim.firstName} {readOnlyClaim.lastName} is reviewing this project — you can look but can't edit notes, checklist, or submit a verdict.
					{:else}
						You can look but can't edit notes, checklist, or submit a verdict.
					{/if}
				</span>
				{#if readOnlyClaim}
					<button
						class="px-3 py-1 rounded-md text-[11px] font-semibold border border-yellow-500/60 bg-yellow-500/20 hover:bg-yellow-500/30 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed shrink-0"
						onclick={() => { conflictClaim = readOnlyClaim; }}
					>
						Take Over
					</button>
				{/if}
			</div>
		{/if}
		<TopBar
			currentIndex={currentIndex}
			totalCount={queueLength}
			onNext={navigateNext}
			onPrev={navigatePrev}
			onBackToGallery={goBack}
			reviewPassed={currentSubmission?.reviewPassed ?? null}
			nextDisabled={!hasNextProject}
		/>

		<div class="grid grid-cols-[300px_1fr_320px] flex-1 overflow-hidden">
			<!-- LEFT PANEL -->
			<div class="bg-rv-surface border-r border-rv-border overflow-y-auto">
				<UserInfo
					user={currentSubmission?.project.user}
					projectId={currentSubmission?.project.projectId ?? null}
					repoUrl={currentSubmission?.project.repoUrl ?? currentSubmission?.repoUrl ?? null}
					playableUrl={currentSubmission?.project.playableUrl ?? currentSubmission?.playableUrl ?? null}
					readmeUrl={currentSubmission?.project.readmeUrl ?? null}
					hackatimeHours={currentSubmission?.hackatimeHours ?? null}
					userBalance={currentSubmission?.userBalance ?? null}
					joeProjectId={currentSubmission?.project.joeProjectId ?? null}
					joeFraudPassed={currentSubmission?.project.joeFraudPassed ?? null}
					joeTrustScore={currentSubmission?.project.joeTrustScore ?? null}
					joeJustification={currentSubmission?.project.joeJustification ?? null}
					submissionDate={currentSubmission?.createdAt ?? null}
					hackatimeProjects={currentSubmission?.project.nowHackatimeProjects ?? []}
					isAdmin={isAdmin}
					loading={submissionLoading}
				/>

				<ProjectHourBreakdown
					bind:scope={aiScope}
					totalHours={activeAiWindow?.totalHours ?? null}
					aiHours={activeAiWindow?.aiHours ?? null}
					nonAiHours={activeAiWindow?.nonAiHours ?? null}
					startDate={activeAiWindow?.startDate ?? null}
					endDate={activeAiWindow?.endDate ?? null}
					hasShipWindow={!!hourBreakdown?.ship}
					perProject={hourBreakdown?.perProject ?? []}
					loading={hourBreakdownLoading}
				/>

				<NotesSection
					title="Notes — Project"
					targetType="project"
					targetId={currentSubmission?.project.projectId ?? 0}
					bind:content={projectNote}
					loading={notesLoading}
					readOnly={readOnlyMode}
				/>

				<hr class="border-none border-t border-rv-border m-0" />

				<NotesSection
					title="Notes — User"
					targetType="user"
					targetId={currentSubmission?.project.user.userId ?? 0}
					bind:content={userNote}
					loading={notesLoading}
					readOnly={readOnlyMode}
				/>

				<hr class="border-none border-t border-rv-border m-0" />

				<ManifestLookup lookup={manifestLookup} loading={manifestLoading} />

				<hr class="border-none border-t border-rv-border m-0" />

				{#if currentSubmission && currentSubmission.submissions && currentSubmission.submissions.length > 1}
					<SubmissionsList
						submissions={currentSubmission.submissions}
						activeSubmissionId={currentSubmission.submissionId}
						onSelect={selectSubmission}
					/>
					<hr class="border-none border-t border-rv-border m-0" />
				{/if}

				<ReviewHistory timeline={currentSubmission?.timeline ?? []} loading={submissionLoading} />
			</div>

			<!-- CENTER PANEL -->
			<div class="flex flex-col overflow-hidden">
				<TabBar
					tabs={centerTabs}
					activeTab={activeTab}
					onTabChange={(id) => {
						activeTab = id;
					}}
				/>

				<div class="flex-1 overflow-hidden relative">
					<div class="absolute inset-0" class:hidden={activeTab !== 'readme'}>
						<ReadmePanel markdown={readmeMarkdown} loading={readmeLoading} />
					</div>
					{#if currentSubmission}
						<div class="absolute inset-0 flex flex-col" class:hidden={activeTab !== 'demo'}>
							<DemoIframe
								demoUrl={currentSubmission.playableUrl ?? currentSubmission.project.playableUrl}
							/>
						</div>
						<div class="absolute inset-0" class:hidden={activeTab !== 'card'}>
							<ProjectCardPanel
								projectTitle={currentSubmission.project.projectTitle}
								projectDescription={currentSubmission.project.description}
								screenshotUrl={currentSubmission.screenshotUrl}
								projectType={currentSubmission.project.projectType}
								demoUrl={currentSubmission.playableUrl ?? currentSubmission.project.playableUrl}
								codeUrl={currentSubmission.repoUrl ?? currentSubmission.project.repoUrl}
								readmeUrl={currentSubmission.project.readmeUrl}
							/>
						</div>
						<div class="absolute inset-0" class:hidden={activeTab !== 'lapses'}>
							<LapsePanel lapses={projectLapses} loading={lapsesLoading} />
						</div>
						<div class="absolute inset-0" class:hidden={activeTab !== 'verdict'}>
							<VerdictPanel
								submissionId={currentSubmission.submissionId}
								approvalStatus={currentSubmission.approvalStatus as 'pending' | 'approved' | 'rejected'}
								isSuperadmin={isSuperadmin}
								isAdmin={isAdmin}
								sentToAdmin={currentSubmission.sentToAdmin ?? null}
								onSentToAdminChange={handleSentToAdminChange}
								hasAirtableRecord={!!currentSubmission.airtableRecId}
								hackatimeHours={currentSubmission.hackatimeHours}
								aiHours={activeAiWindow?.aiHours ?? null}
								totalHours={activeAiWindow?.totalHours ?? null}
								aiScope={effectiveAiScope}
								priorAiHours={currentSubmission.aiHours ?? null}
								priorAiReductionApplied={currentSubmission.aiReductionApplied ?? null}
								joeFraudPassed={currentSubmission.project.joeFraudPassed ?? null}
								reviewPassed={currentSubmission.reviewPassed}
								priorApprovedHours={currentSubmission.approvedHours}
								priorReviewerAnalysis={currentSubmission.reviewerAnalysis}
								priorUserFeedback={currentSubmission.userFeedback}
								isResubmission={(currentSubmission.submissions ?? []).some(
									(s) => s.submissionId !== currentSubmission!.submissionId
										&& new Date(s.createdAt) < new Date(currentSubmission!.createdAt),
								)}
								hasPriorYswsSubmission={(manifestLookup?.manifest?.submissions ?? []).some(
									isRelevantOtherYswsSubmission,
								)}
								priorYswsHoursShipped={(manifestLookup?.manifest?.submissions ?? [])
									.filter(isRelevantOtherYswsSubmission)
									.reduce((sum, s) => sum + (s.hoursShipped ?? 0), 0)}
								priorReshipApprovedHours={(() => {
									// Most recent OTHER approved submission for this project.
									// Used to surface the implied delta on a reship: the reviewer
									// is granting (current approvedHours - this) new hours.
									const submissions = currentSubmission.submissions ?? [];
									const currentCreatedAt = new Date(currentSubmission.createdAt).getTime();
									const priorApproved = submissions
										.filter((s) =>
											s.submissionId !== currentSubmission!.submissionId
											&& s.approvalStatus === 'approved'
											&& s.approvedHours != null
											&& new Date(s.createdAt).getTime() < currentCreatedAt,
										)
										.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
									return priorApproved[0]?.approvedHours ?? null;
								})()}
								priorManualReduction={(() => {
									// Hours the reviewer of that same prior approval took off by
									// hand. Backend computes it so the panel's default and the
									// Airtable justification carry the same figure forward.
									const submissions = currentSubmission.submissions ?? [];
									const currentCreatedAt = new Date(currentSubmission.createdAt).getTime();
									const priorApproved = submissions
										.filter((s) =>
											s.submissionId !== currentSubmission!.submissionId
											&& s.approvalStatus === 'approved'
											&& s.approvedHours != null
											&& new Date(s.createdAt).getTime() < currentCreatedAt,
										)
										.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
									return priorApproved[0]?.manualReduction ?? 0;
								})()}
								readOnly={readOnlyMode}
								onReviewComplete={handleReviewComplete}
							/>
						</div>
					{/if}
				</div>
			</div>

			<!-- RIGHT PANEL -->
			<div class="bg-rv-surface border-l border-rv-border flex flex-col overflow-hidden">
				<GitHubPanel
					repo={githubRepo}
					loading={githubLoading}
					error={githubError}
					repoUrl={currentSubmission?.project.repoUrl ?? currentSubmission?.repoUrl ?? null}
				/>

				<ReviewChecklist
					submissionId={currentSubmission?.submissionId ?? 0}
					bind:checkedItems
					loading={checklistLoading}
					readOnly={readOnlyMode}
				/>
			</div>
		</div>
	{/if}

	{#if conflictClaim}
		<ClaimConflictModal
			claim={conflictClaim}
			taking={takingOver}
			onCancel={dismissClaimConflict}
			onTakeover={takeOverClaim}
			onReadOnly={viewReadOnly}
		/>
	{/if}

</div>
