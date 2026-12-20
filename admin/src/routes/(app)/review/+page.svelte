<script lang="ts">
	import { onMount, onDestroy } from 'svelte';

	// How often to auto-poll the fraud review platform and refresh the queue (ms)
	const FRAUD_POLL_INTERVAL_MS = 5 * 60 * 1000;
	import TopBar from './components/TopBar.svelte';
	import UserInfo from './components/UserInfo.svelte';
	import NotesSection from './components/NotesSection.svelte';
	import ReviewHistory from './components/ReviewHistory.svelte';
	import DemoIframe from './components/DemoIframe.svelte';
	import TabBar, { type Tab } from './components/TabBar.svelte';
	import ReadmePanel from './components/ReadmePanel.svelte';
	import ProjectCardPanel from './components/ProjectCardPanel.svelte';
	import VerdictPanel from './components/VerdictPanel.svelte';
	import GitHubPanel from './components/GitHubPanel.svelte';
	import ReviewChecklist from './components/ReviewChecklist.svelte';
	import ProjectGallery from './components/ProjectGallery.svelte';
	import { api, type components } from '#lib/api/index.ts';
	import { ensureUser } from '#lib/auth.ts';
	import { hasRole } from '#lib/roles.ts';
	import { getQueue } from '#lib/reviewCache.ts';

	type QueueItem = components['schemas']['QueueItemResponse'];
	type SubmissionDetail = components['schemas']['SubmissionDetailResponse'];
	type GitHubRepo = components['schemas']['GitHubRepoResponse'];

	// Current user role — gates the admin-only Joe deep link in UserInfo.
	let me = $state<{ roles: string[] } | null>(null);
	let isAdmin = $derived(hasRole(me?.roles, 'admin'));

	// Queue state
	let queue = $state<QueueItem[]>([]);
	let queueLoading = $state(true);
	let queueError = $state<string | null>(null);
	let queueRefreshing = $state(false);

	let pollTimer: ReturnType<typeof setInterval> | null = null;

	// Navigation
	let galleryMode = $state(true);
	let currentIndex = $state(0);
	let queueLength = $derived(queue.length);

	// Current submission detail + loading
	let currentSubmission = $state<SubmissionDetail | null>(null);
	let submissionLoading = $state(false);

	// GitHub data
	let githubRepo = $state<GitHubRepo | null>(null);
	let githubLoading = $state(false);
	let githubError = $state<string | null>(null);

	// Sidebar data
	let readmeMarkdown = $state('');
	let projectNote = $state('');
	let userNote = $state('');
	let checkedItems = $state<number[]>([]);

	// Tab bar
	const centerTabs: Tab[] = [
		{ id: 'readme', label: 'Readme' },
		{ id: 'demo', label: 'Demo' },
		{ id: 'card', label: 'Project Card' },
		{ id: 'verdict', label: 'Verdict' },
	];
	let activeTab = $state('readme');

	onMount(async () => {
		// Role comes from the shared store (populated by the layout gate) —
		// no reason to serialize it in front of the queue fetch.
		void ensureUser().then((meData) => {
			if (meData) me = { roles: meData.roles };
		});

		await loadQueue();
		lastQueueRefreshAt = Date.now();

		// Periodically poll fraud review statuses and refresh the queue — but
		// only while the tab is actually visible. Reviewers keep this page open
		// all day; polling hidden tabs just hammers the backend for nothing.
		pollTimer = setInterval(() => {
			if (!document.hidden) refreshQueue();
		}, FRAUD_POLL_INTERVAL_MS);
		document.addEventListener('visibilitychange', handleVisibilityChange);
	});

	onDestroy(() => {
		if (pollTimer) clearInterval(pollTimer);
		if (typeof document !== 'undefined') {
			document.removeEventListener('visibilitychange', handleVisibilityChange);
		}
	});

	let lastQueueRefreshAt = 0;

	function handleVisibilityChange() {
		// Coming back to a tab that slept through one or more poll ticks —
		// catch up once instead of waiting up to a full interval.
		if (document.hidden) return;
		if (Date.now() - lastQueueRefreshAt >= FRAUD_POLL_INTERVAL_MS) refreshQueue();
	}

	async function refreshQueue() {
		if (queueRefreshing) return;
		queueRefreshing = true;
		try {
			// Ask the backend to poll the fraud review platform for pending projects
			await api.POST('/api/reviewer/fraud-review/refresh', {});
			// Reload the queue so newly-passed projects appear. Silent: keep the
			// current gallery on screen instead of flashing its loading state.
			await loadQueue({ fresh: true, silent: true });
		} catch {
			// Refresh failures are non-fatal — the queue stays as-is
		} finally {
			lastQueueRefreshAt = Date.now();
			queueRefreshing = false;
		}
	}

	async function loadQueue(opts: { fresh?: boolean; silent?: boolean } = {}) {
		if (!opts.silent) {
			queueLoading = true;
			galleryMode = true;
		}
		queueError = null;
		try {
			// Cached (60s) — returning from a project renders the gallery
			// instantly; verdicts invalidate the cache so it never lags actions.
			queue = await getQueue({ fresh: opts.fresh });
			if (!opts.silent) currentIndex = 0;
		} catch (error) {
			queueError = error instanceof Error ? error.message : 'Failed to load review queue';
		} finally {
			queueLoading = false;
		}
	}

	async function loadSubmissionDetail(submissionId: number) {
		submissionLoading = true;
		currentSubmission = null;
		githubRepo = null;
		readmeMarkdown = '';

		try {
			const { data, error } = await api.GET('/api/reviewer/submissions/{id}', {
				params: { path: { id: submissionId } },
			});
			if (error || !data) throw new Error(`Failed to fetch submission ${submissionId}`);
			currentSubmission = data;

			const repoUrl = data.project.repoUrl || data.repoUrl;
			const promises: Promise<void>[] = [];

			if (repoUrl) {
				promises.push(loadGitHubData(repoUrl));
				promises.push(loadReadme(repoUrl));
			}

			promises.push(loadNotes(data.project.projectId, data.project.user.userId));
			promises.push(loadChecklist(submissionId));

			await Promise.all(promises);
		} catch (error) {
			console.error('Failed to load submission detail:', error);
		} finally {
			submissionLoading = false;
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
		} catch (error) {
			console.error('GitHub data fetch failed:', error);
			githubError = 'Failed to load GitHub data';
		} finally {
			githubLoading = false;
		}
	}

	async function loadReadme(repoUrl: string) {
		try {
			const { data } = await api.GET('/api/github/readme', {
				params: { query: { url: repoUrl } },
			});
			readmeMarkdown = data?.content ?? '';
		} catch {
			readmeMarkdown = '';
		}
	}

	async function loadNotes(projectId: number, userId: number) {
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
		}
	}

	async function loadChecklist(submissionId: number) {
		try {
			const { data } = await api.GET('/api/reviewer/submissions/{id}/checklist', {
				params: { path: { id: submissionId } },
			});
			checkedItems = data?.checkedItems ?? [];
		} catch {
			checkedItems = [];
		}
	}

	function returnToGallery() {
		galleryMode = true;
		currentSubmission = null;
	}

	async function navigateTo(index: number) {
		if (index < 0 || index >= queue.length) return;
		currentIndex = index;
		await loadSubmissionDetail(queue[index].submissionId);
	}

	async function navigateNext() {
		if (currentIndex < queueLength - 1) {
			await navigateTo(currentIndex + 1);
		}
	}

	async function navigatePrev() {
		if (currentIndex > 0) {
			await navigateTo(currentIndex - 1);
		}
	}

	function handleReviewComplete() {
		// Bypass the cache — it still contains the queue from before this verdict.
		loadQueue({ fresh: true });
	}
</script>

<svelte:head>
	<link
		href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700&display=swap"
		rel="stylesheet"
	/>
	<title>Horizons — Project Review</title>
</svelte:head>

<div class="font-[Inter,sans-serif] bg-rv-bg text-rv-text h-screen flex flex-col overflow-hidden">
	{#if queueError}
		<div class="flex flex-col items-center justify-center h-screen gap-2 font-[Inter,sans-serif] text-rv-red bg-rv-bg">
			<p>Failed to load review queue</p>
			<p class="text-xs text-rv-dim max-w-[400px] text-center">{queueError}</p>
			<button class="mt-3 bg-rv-surface2 border border-rv-border text-rv-text px-5 py-2 rounded-md cursor-pointer font-inherit" onclick={() => loadQueue()}>Retry</button>
		</div>
	{:else if !queueLoading && queueLength === 0}
		<div class="flex flex-col items-center justify-center h-screen gap-2 font-[Inter,sans-serif] text-rv-dim bg-rv-bg">
			<p>No pending submissions to review.</p>
		</div>
	{:else if galleryMode}
		<ProjectGallery items={queue} onRefresh={refreshQueue} refreshing={queueRefreshing} loading={queueLoading} />
	{:else}
		<TopBar
			{currentIndex}
			totalCount={queueLength}
			onNext={navigateNext}
			onPrev={navigatePrev}
			onBackToGallery={returnToGallery}
		/>

		<div class="grid grid-cols-[300px_1fr_320px] flex-1 overflow-hidden">
			<!-- LEFT PANEL -->
			<div class="bg-rv-surface border-r border-rv-border overflow-y-auto">
				{#if currentSubmission}
					<UserInfo
						user={currentSubmission.project.user}
						projectId={currentSubmission.project.projectId}
						repoUrl={currentSubmission.project.repoUrl ?? currentSubmission.repoUrl}
						playableUrl={currentSubmission.project.playableUrl ?? currentSubmission.playableUrl}
						readmeUrl={currentSubmission.project.readmeUrl}
						hackatimeHours={currentSubmission.hackatimeHours}
						userBalance={currentSubmission.userBalance ?? null}
						joeProjectId={currentSubmission.project.joeProjectId ?? null}
						joeFraudPassed={currentSubmission.project.joeFraudPassed ?? null}
						joeTrustScore={currentSubmission.project.joeTrustScore ?? null}
						joeJustification={currentSubmission.project.joeJustification ?? null}
						submissionDate={currentSubmission.createdAt}
						hackatimeProjects={currentSubmission.project.nowHackatimeProjects ?? []}
						{isAdmin}
					/>

					<hr class="border-none border-t border-rv-border m-0" />

					<NotesSection
						title="Notes — Project"
						targetType="project"
						targetId={currentSubmission.project.projectId}
						bind:content={projectNote}
					/>

					<hr class="border-none border-t border-rv-border m-0" />

					<NotesSection
						title="Notes — User"
						targetType="user"
						targetId={currentSubmission.project.user.userId}
						bind:content={userNote}
					/>

					<hr class="border-none border-t border-rv-border m-0" />

					<ReviewHistory timeline={currentSubmission.timeline} />
				{:else if submissionLoading}
					<div class="flex items-center justify-center p-10 text-rv-dim text-[13px]">Loading...</div>
				{/if}
			</div>

			<!-- CENTER PANEL -->
			<div class="flex flex-col overflow-hidden">
				{#if currentSubmission}
					<TabBar tabs={centerTabs} {activeTab} onTabChange={(id) => { activeTab = id; }} />

					<!-- All tabs stay mounted; only the active one is visible -->
					<div class="flex-1 overflow-hidden relative">
						<div class="absolute inset-0" class:hidden={activeTab !== 'readme'}>
							<ReadmePanel markdown={readmeMarkdown} />
						</div>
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
						<div class="absolute inset-0" class:hidden={activeTab !== 'verdict'}>
							<VerdictPanel
								submissionId={currentSubmission.submissionId}
								{isAdmin}
								sentToAdmin={currentSubmission.sentToAdmin ?? null}
								onSentToAdminChange={(info) => {
									if (currentSubmission) {
										currentSubmission = { ...currentSubmission, sentToAdmin: info };
									}
									handleReviewComplete();
								}}
								hackatimeHours={currentSubmission.hackatimeHours}
								isResubmission={(currentSubmission.submissions ?? []).some(
									(s) => s.submissionId !== currentSubmission!.submissionId
										&& new Date(s.createdAt) < new Date(currentSubmission!.createdAt),
								)}
								onReviewComplete={handleReviewComplete}
							/>
						</div>
					</div>
				{:else if submissionLoading}
					<div class="flex items-center justify-center p-10 text-rv-dim text-[13px]">Loading submission...</div>
				{/if}
			</div>

			<!-- RIGHT PANEL -->
			<div class="bg-rv-surface border-l border-rv-border flex flex-col overflow-hidden">
				<GitHubPanel
					repo={githubRepo}
					loading={githubLoading}
					error={githubError}
					repoUrl={currentSubmission?.project.repoUrl ?? currentSubmission?.repoUrl ?? null}
				/>

				{#if currentSubmission}
					<ReviewChecklist
						submissionId={currentSubmission.submissionId}
						bind:checkedItems
					/>
				{/if}
			</div>
		</div>
	{/if}
</div>
