<script lang="ts">
	import CircleIn from '#lib/components/anim/CircleIn.svelte';
	import TextWave from '#lib/components/TextWave.svelte';
	import CommunityEventsCard from '#lib/components/cards/CommunityEventsCard.svelte';
	import StreaksLeaderboardCard from '#lib/components/cards/StreaksLeaderboardCard.svelte';
	import LiveHuddleCard from '#lib/components/cards/LiveHuddleCard.svelte';
	import ProjectsCard from '#lib/components/cards/ProjectsCard.svelte';
	import GuidesCard from '#lib/components/cards/GuidesCard.svelte';
	import SlackCard from '#lib/components/cards/SlackCard.svelte';
	import EventColumnCard from '#lib/components/cards/EventColumnCard.svelte';
	import logoSvg from '#lib/assets/Logo.svg';
	import enterSvg from '#lib/assets/prompts/enter.svg';
	import clickSvg from '#lib/assets/prompts/click.svg';

	import { page } from '$app/state';
	import { goto } from '$app/navigation';
	import { createGridNav } from '#lib/nav/wasd.svelte.ts';
	import { EXIT_DURATION } from '#lib';
	import { api } from '#lib/api/index.ts';
	import { userStore } from '#lib/store/userCache.ts';
	import { highPerf, reduceAnimations, ultraPerf } from '#lib/store/settingsCache.ts';
	import { pollWhileVisible } from '#lib/perf.ts';
	import { get } from 'svelte/store';
	import { hasRole } from '#lib/roles.ts';
	import { getCachedPinnedEvent, setCachedPinnedEvent } from '#lib/store/pinnedEventCache.ts';
	import { homeExiting } from '#lib/store/homeExiting.ts';
	import { onMount } from 'svelte';
	import * as yaml from 'js-yaml';
	import type { EventConfig } from '#lib/events/types.ts';
	import eventsRaw from '#lib/events/events.yaml?raw';
	import type { PageData } from './$types';

	let { data }: { data: PageData } = $props();

	const phrases = [
		"IT'S! TIME! TO! COOK!",
	];
	const headerText = phrases[Math.floor(Math.random() * phrases.length)];

	// The header wave loops forever, so the performance modes stop it. "Reduce
	// Animations" slows it instead (html.reduce-anim rule in TextWave). The
	// CircleIn full-screen wipe stays skipped under Reduce Animations — big
	// wipes are the motion-sickness worst case.
	const disableAnimations = $derived($highPerf);
	let hideCirc = $state(
		page.url.searchParams.has('noanimate') || get(reduceAnimations) || get(ultraPerf),
	);

	// Post-onboarding popovers
	let postOnboarding = $state(page.url.searchParams.has('post-onboarding'));

	// Manual override to force-hide the community events column. Normally the
	// column auto-hides only when there are no upcoming events (see `hideCE`).
	const FORCE_HIDE_CE = false;

	// Events are prefetched by the load function so the column layout can be
	// decided once, at mount — this keeps all the column-index constants below
	// fixed for the component's lifetime (no runtime reflow) and avoids a
	// flash-then-collapse. `null` means the prefetch failed: treat that as
	// "has events" so the column stays and the card fetches for itself.
	const nowAtMount = new Date();
	const hasUpcomingCommunityEvents =
		data.communityEvents == null ||
		data.communityEvents.some((e) => new Date(e.end) >= nowAtMount);

	// Hide the whole community-events column when there are no upcoming events.
	const hideCE = FORCE_HIDE_CE || !hasUpcomingCommunityEvents;

	// CE and the streaks leaderboard alternate sides — deterministic, not
	// random: each /app mount flips the previous mount's choice via
	// localStorage, so a fresh load (or a return to /app via client-side
	// navigation) always shows the opposite layout from last time.
	const CARD_ORDER_KEY = 'home-card-order';
	function pickCardOrder(): 'left' | 'right' {
		if (typeof window === 'undefined') return 'left';
		try {
			const last = localStorage.getItem(CARD_ORDER_KEY);
			const next: 'left' | 'right' = last === 'left' ? 'right' : 'left';
			localStorage.setItem(CARD_ORDER_KEY, next);
			return next;
		} catch {
			return 'left';
		}
	}
	const leaderboardOnRight = !hideCE && pickCardOrder() === 'right';

	// Column index constants — when CE is hidden, all columns to its right shift
	// left by 1. When CE is shown, the leaderboard sits either to the left of CE
	// (col 0) or to the right (col 1) depending on the per-session pick.
	const COL_LEADERBOARD = hideCE ? 0 : leaderboardOnRight ? 1 : 0;
	// -1 when hidden: the CE column isn't rendered, so this sentinel keeps it from
	// colliding with COL_LEFT (also 1 when hidden) in the few script-side checks.
	const COL_CE = hideCE ? -1 : leaderboardOnRight ? 0 : 1;
	const COL_LEFT = hideCE ? 1 : 2;
	const COL_PINNED_EVENT = hideCE ? 2 : 3;
	const COL_MIDDLE = hideCE ? 3 : 4;
	const COL_FAQ = hideCE ? 4 : 5;
	const COL_ADMIN = hideCE ? 5 : 6;

	// Pre-compute the cards-row's resting horizontal offset for the default
	// selected column (col 1) so the very first paint is already shifted —
	// otherwise the row paints at translate(0) and visibly slides ~435 px
	// during the fly-in. Refined by the $effect below once layout is real.
	const COL_WIDTH = 471;
	const COL_GAP = 24;
	const PEEK_AMOUNT = 60;
	const initialCardsRowTx = hideCE
		? 0
		: -(COL_WIDTH + COL_GAP - PEEK_AMOUNT);

	const cardDescriptions: Record<string, string> = {
		[`${COL_LEFT}-0`]: 'Create projects, track your progress, and submit them for review!',
		[`${COL_LEFT}-1`]: 'Learn to build stuff with our guides!',
		[`${COL_PINNED_EVENT}-0`]: 'Track your progress for your pinned event!',
		[`${COL_MIDDLE}-0`]: 'Chat with other Horizons hackers in #horizons!',
		[`${COL_MIDDLE}-1`]: 'Spend your approved hours on rewards!',
		[`${COL_FAQ}-0`]: 'Got questions? Find answers here.',
	};
	if (!hideCE) {
		cardDescriptions[`${COL_CE}-0`] = 'See what\'s coming up in the community!';
	}

	let currentStreak = $derived($userStore.currentStreak);
	let longestStreak = $derived($userStore.longestStreak);
	let isAdmin = $derived(
		hasRole($userStore.roles, 'admin', 'reviewer', 'event_viewer'),
	);
	const eventsMap = yaml.load(eventsRaw) as Record<string, EventConfig>;
	let pinnedEventConfig = $state<EventConfig>(eventsMap['nexus']);
	let pinnedEventSlug = $state<string>('nexus');

	let approvedHours = $state(0);
	let completedHours = $state(0);
	let targetHours = $state(30);
	let pinnedEventImageUrl = $state<string | null>(null);
	let eventHourCosts = $state<Record<string, number>>({});

	// Ticket-status for the pinned event — drives the buy-ticket indicator in
	// EventColumnCard. Stays null until /ticket-status loads so the indicator
	// doesn't flash before we know the user's purchase state.
	let pinnedTicketThreshold = $state<number | null>(null);
	let pinnedTicketCost = $state<number | null>(null);
	let pinnedTicketEnabled = $state(false);
	let pinnedHasTicket = $state(false);
	let pinnedBalance = $state<number | null>(null);

	// #horizons huddle state — populated by polling /api/huddles/status. When `huddleActive`
	// is true, a LiveHuddleCard is rendered beneath the community-events card.
	const HORIZONS_SLACK_CHANNEL = 'C0AGKQ6K476';
	let huddleActive = $state(false);
	let huddleMembers = $state(0);
	let ceHasLiveEvent = $state(false);

	// --- DEBUG: ?debug enables overlay to preview each event + each progress state ---
	type DebugHuddleState = '' | 'off' | '1' | '4' | '12';
	type DebugCommunityState = '' | 'none' | 'live' | 'upcoming' | 'mixed';
	type DebugStreakState = '' | 'none' | 'building' | 'record' | 'behind';
	type DebugBoolState = '' | 'yes' | 'no';
	const debugMode = $derived(page.url.searchParams.has('debug'));
	let debugEventSlug = $state<string>('');
	let debugHuddleState = $state<DebugHuddleState>('');
	let debugCommunityState = $state<DebugCommunityState>('');
	let debugStreakState = $state<DebugStreakState>('');
	let debugTicketState = $state<DebugBoolState>('');
	// Sliders that override the live approved/completed/pending hour values for
	// the event column card. null = use the live value from the API. Toggling
	// "Custom hours" on hydrates the sliders from the current live values.
	let debugHoursOverride = $state(false);
	let debugApproved = $state<number>(0);
	let debugCompleted = $state<number>(0);
	let debugPending = $state<number>(0);
	const HOURS_SLIDER_MAX = 60;

	// Effective streak values — debug overrides take precedence over the user store.
	// Each preset locks both current + longest to exercise the title/style branches.
	const streakDebugPair = $derived.by<{ current: number; longest: number } | null>(() => {
		switch (debugStreakState) {
			case 'none':     return { current: 0,  longest: 0 };
			case 'building': return { current: 3,  longest: 3 };
			case 'record':   return { current: 12, longest: 5 };
			case 'behind':   return { current: 4,  longest: 21 };
			default:         return null;
		}
	});
	const effectiveCurrentStreak = $derived(streakDebugPair?.current ?? currentStreak);
	const effectiveLongestStreak = $derived(streakDebugPair?.longest ?? longestStreak);

	// Debug panel drag — persists across reloads via localStorage. Position is stored
	// as top/left in CSS pixels relative to the viewport. Default (null) keeps the
	// panel anchored bottom-right.
	const DEBUG_PANEL_POS_KEY = 'debug-panel-pos';
	let debugPanelPos = $state<{ x: number; y: number } | null>(null);
	let debugPanelEl = $state<HTMLElement | null>(null);
	let dragOffset = { x: 0, y: 0 };
	let dragging = $state(false);

	onMount(() => {
		try {
			const raw = localStorage.getItem(DEBUG_PANEL_POS_KEY);
			if (raw) debugPanelPos = JSON.parse(raw);
		} catch {}
	});

	function clampPos(x: number, y: number) {
		const w = debugPanelEl?.offsetWidth ?? 320;
		const h = debugPanelEl?.offsetHeight ?? 200;
		return {
			x: Math.max(0, Math.min(window.innerWidth - w, x)),
			y: Math.max(0, Math.min(window.innerHeight - h, y)),
		};
	}

	function startDrag(e: PointerEvent) {
		if (!debugPanelEl) return;
		const rect = debugPanelEl.getBoundingClientRect();
		dragOffset = { x: e.clientX - rect.left, y: e.clientY - rect.top };
		dragging = true;
		(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
		e.preventDefault();
	}

	function onDrag(e: PointerEvent) {
		if (!dragging) return;
		debugPanelPos = clampPos(e.clientX - dragOffset.x, e.clientY - dragOffset.y);
	}

	function endDrag(e: PointerEvent) {
		if (!dragging) return;
		dragging = false;
		(e.currentTarget as HTMLElement).releasePointerCapture(e.pointerId);
		if (debugPanelPos) {
			try { localStorage.setItem(DEBUG_PANEL_POS_KEY, JSON.stringify(debugPanelPos)); } catch {}
		}
	}

	function resetDebugPanelPos() {
		debugPanelPos = null;
		try { localStorage.removeItem(DEBUG_PANEL_POS_KEY); } catch {}
	}

	// Effective huddle values — debug overrides take precedence over live API values.
	const effectiveHuddleActive = $derived(
		debugHuddleState === '' ? huddleActive : debugHuddleState !== 'off',
	);
	const effectiveHuddleMembers = $derived(
		debugHuddleState === '' || debugHuddleState === 'off'
			? huddleMembers
			: parseInt(debugHuddleState, 10),
	);

	// Live community events take precedence over huddles, and the huddle card stays
	// hidden during the post-onboarding tour to avoid drowning out the highlight popovers.
	const showHuddleCard = $derived(effectiveHuddleActive && !ceHasLiveEvent && !postOnboarding);

	// When the community-events column is hidden (no upcoming events) the in-column
	// huddle card has nowhere to live, so surface an active huddle as a compact
	// tag in the page header instead — styled to match the announcement tag.
	let huddleTagDismissed = $state(false);
	const showHuddleTag = $derived(
		hideCE && effectiveHuddleActive && !postOnboarding && !huddleTagDismissed,
	);
	const HUDDLE_HREF = `https://hackclub.enterprise.slack.com/archives/${HORIZONS_SLACK_CHANNEL}`;

	// Sample community events for debugging the card variants. Returns null when no
	// override is selected — the card falls back to live data.
	const debugCommunityEvents = $derived.by(() => {
		if (debugCommunityState === '') return null;
		const t = Date.now();
		const m = (mins: number) => mins * 60_000;
		const make = (
			id: string,
			name: string,
			tagline: string,
			startMs: number,
			endMs: number,
			actionLabel = 'Join',
		) => ({
			id,
			name,
			tagline,
			start: new Date(startMs),
			end: new Date(endMs),
			joinInfo: '',
			description: '',
			actionUrl: 'https://example.com',
			actionLabel,
		});
		switch (debugCommunityState) {
			case 'none':
				return [];
			case 'live':
				return [make('debug-live', 'Lock-In Lock In Call', "Hell yeah we're cooking", t - m(15), t + m(45))];
			case 'upcoming':
				return [
					make('debug-up-1', 'Kickoff Hangout', 'Meet the cohort', t + m(60 * 6), t + m(60 * 7)),
					make('debug-up-2', 'Demo Friday', 'Show what you built', t + m(60 * 24), t + m(60 * 26)),
				];
			case 'mixed':
				return [
					make('debug-live', 'Lock-In Lock In Call', "Hell yeah we're cooking", t - m(15), t + m(45)),
					make('debug-up-1', 'Demo Friday', 'Show what you built', t + m(60 * 24), t + m(60 * 26)),
				];
		}
	});

	const eventColumnSlug = $derived(debugEventSlug || pinnedEventSlug);
	const eventColumnConfig = $derived(eventsMap[eventColumnSlug] ?? pinnedEventConfig);
	const eventColumnImage = $derived(
		debugEventSlug ? (eventsMap[debugEventSlug]?.eventCard?.bgImage ?? null) : pinnedEventImageUrl
	);
	const eventColumnTarget = $derived(eventHourCosts[eventColumnSlug] ?? targetHours);
	// Ticket-status overrides — only the actual pinned event has a fetched status.
	// In debug mode (different event picked, or no cost data fetched yet) we fall
	// back to typical 15h threshold + 30h cost so the buy-ticket indicator stays
	// reachable from the debug panel.
	const eventColumnTicketThreshold = $derived(
		debugEventSlug ? 15 : (pinnedTicketThreshold ?? (debugMode ? 15 : null))
	);
	const eventColumnTicketCost = $derived(
		debugEventSlug
			? (eventHourCosts[eventColumnSlug] ?? 30)
			: (pinnedTicketCost ?? (debugMode ? 30 : null))
	);
	// In debug mode we assume the purchase window is open so the indicator
	// remains reachable — the toggle in the debug panel still lets you flip it.
	const eventColumnTicketEnabled = $derived(debugMode ? true : pinnedTicketEnabled);
	const eventColumnHasTicket = $derived(
		debugTicketState !== ''
			? debugTicketState === 'yes'
			: debugEventSlug
				? false
				: pinnedHasTicket
	);
	// Balance gates the buy-ticket indicator. Debug hour overrides treat the
	// approved slider as the balance so the indicator stays exercisable.
	const eventColumnBalance = $derived(
		debugHoursOverride ? debugApproved : pinnedBalance
	);
	const eventColumnValues = $derived.by(() => {
		if (debugHoursOverride) {
			return { completed: debugCompleted, approved: debugApproved, pending: debugPending };
		}
		// Live values: treat unapproved completed hours as pending until per-event ship lookup is wired.
		return {
			completed: completedHours,
			approved: approvedHours,
			pending: Math.max(0, completedHours - approvedHours),
		};
	});

	// Load cached pinned event instantly
	const cached = getCachedPinnedEvent();
	if (cached && eventsMap[cached.slug]) {
		pinnedEventSlug = cached.slug;
		pinnedEventConfig = eventsMap[cached.slug];
		targetHours = cached.hourCost;
	}

	async function fetchHours() {
		const [totalRes, approvedRes] = await Promise.all([
			api.GET('/api/hackatime/hours/total'),
			api.GET('/api/hackatime/hours/approved'),
		]);
		if (totalRes.data) {
			completedHours = Math.round(((totalRes.data as any).totalNowHackatimeHours ?? 0) * 10) / 10;
		}
		if (approvedRes.data) {
			approvedHours = Math.round(((approvedRes.data as any).totalApprovedHours ?? 0) * 10) / 10;
		}
	}

	async function fetchPinnedTicketStatus(slug: string) {
		const res = await api
			.GET('/api/events/auth/{slug}/ticket-status' as any, { params: { path: { slug } } })
			.catch(() => null);
		const data = res?.data as
			| {
					ticketThreshold: number | null;
					ticketCost: number | null;
					ticketEnabled: boolean;
					hasTicket: boolean;
					balance: number;
				}
			| undefined;
		if (!data) return;
		pinnedTicketThreshold = data.ticketThreshold;
		pinnedTicketCost = data.ticketCost;
		pinnedTicketEnabled = data.ticketEnabled;
		pinnedHasTicket = data.hasTicket;
		pinnedBalance = typeof data.balance === 'number' ? Math.round(data.balance * 10) / 10 : null;
	}

	async function fetchHuddleStatus() {
		try {
			const res = await api.GET('/api/huddles/status', {
				params: { query: { channel: HORIZONS_SLACK_CHANNEL } },
			});
			if (res.data) {
				huddleActive = !!res.data.active;
				huddleMembers = res.data.memberCount ?? 0;
			}
		} catch {
			// Slack edge API can flake; treat failures as "no huddle".
			huddleActive = false;
		}
	}

	onMount(() => {
		// Cleared once home is back so the tag can fly in again next visit.
		homeExiting.set(false);
		fetchHuddleStatus();
		// Visibility-aware and stretched by the performance modes (60s → 2m/4m).
		return pollWhileVisible(fetchHuddleStatus, 60_000);
	});

	onMount(async () => {
		await Promise.all([userStore.load(), fetchHours()]);

		// Fire-and-forget streak refresh — hits Hackatime for today's UTC
		// bucket so the badge reflects in-progress coding within ~1s of mount
		// instead of waiting for the next midnight-UTC snapshot cron.
		userStore.refreshStreak().catch(() => {});

		// Refresh from API and update cache
		const [pinnedRes, eventsRes] = await Promise.all([
			api.GET('/api/events/auth/pinned-event' as any, {}).catch(() => null),
			api.GET('/api/events' as any, {}).catch(() => null),
		]);
		if (pinnedRes?.data) {
			const event = (pinnedRes.data as any).event;
			const slug = event?.slug;
			if (slug && eventsMap[slug]) {
				pinnedEventSlug = slug;
				pinnedEventConfig = eventsMap[slug];
				const hourCost = event?.hourCost ?? 30;
				targetHours = hourCost;
				pinnedEventImageUrl = event?.imageUrl ?? null;
				setCachedPinnedEvent(slug, hourCost);
				// Fire-and-forget — drives the buy-ticket indicator on the
				// event column card. Failures are non-fatal; indicators just stay off.
				fetchPinnedTicketStatus(slug).catch(() => {});
			}
		}
		if (eventsRes?.data && Array.isArray(eventsRes.data)) {
			const map: Record<string, number> = {};
			for (const ev of eventsRes.data as any[]) {
				if (ev?.slug && typeof ev?.hourCost === 'number') {
					map[ev.slug] = ev.hourCost;
				}
			}
			eventHourCosts = map;
		}
	});

	const hrefs: string[][] = hideCE
		? [
			[''],
			['/app/projects?back', 'https://guides.horizons.hackclub.com'],
			['/app/events'],
			['https://hackclub.enterprise.slack.com/archives/C0AGKQ6K476', '/app/shop?back'],
			['/faq?from=app'],
			['/admin'],
		]
		: [
			leaderboardOnRight ? ['/app/community'] : [''],
			leaderboardOnRight ? [''] : ['/app/community'],
			['/app/projects?back', 'https://guides.horizons.hackclub.com'],
			['/app/events'],
			['https://hackclub.enterprise.slack.com/archives/C0AGKQ6K476', '/app/shop?back'],
			['/faq?from=app'],
			['/admin'],
		];

	function isDisabled(col: number, row: number) {
		return false;
	}

	let shakingKey = $state<string | null>(null);

	function triggerShake(col: number, row: number) {
		const key = `${col}-${row}`;
		if (shakingKey === key) {
			shakingKey = null;
			requestAnimationFrame(() => { shakingKey = key; });
		} else {
			shakingKey = key;
		}
	}

	function isShaking(col: number, row: number) {
		return shakingKey === `${col}-${row}`;
	}

	let navigating = $state(false);
	let exitRight = $state(false);

	// Hover-cascade guard: when a mouseenter-triggered nav.select shifts the cards row, the
	// shifting cards slide under the stationary cursor and fire more mouseenter events. A real
	// hover has a mousemove fire right before the mouseenter; a cascade has no mousemove because
	// the cursor didn't move. Only accept mouseenter if we've seen a mousemove very recently,
	// and only if the cursor has moved meaningfully since the last select (filters hand tremor).
	let mouseX = -Infinity;
	let mouseY = -Infinity;
	let lastMouseMoveTime = -Infinity;
	let lastSelectMouseX = -Infinity;
	let lastSelectMouseY = -Infinity;
	function handleCardHover(col: number, row: number) {
		if (nav.usingKeyboard) return;
		if (performance.now() - lastMouseMoveTime > 50) return;
		if (Math.hypot(mouseX - lastSelectMouseX, mouseY - lastSelectMouseY) < 10) return;
		lastSelectMouseX = mouseX;
		lastSelectMouseY = mouseY;
		nav.select(col, row);
	}

	async function navigateTo(href: string, opts: { exitRight?: boolean } = {}) {
		navigating = true;
		homeExiting.set(true);
		if (opts.exitRight) exitRight = true;
		await new Promise(resolve => setTimeout(resolve, EXIT_DURATION + 350));
		goto(href);
	}

	let ceFocusedEventId = $state<string | null>(null);
	// Tracks whether the live-huddle card "owns" keyboard focus inside col-0.
	// When true, the events card hands its `selected` styling over to the huddle
	// card and the wrapper below intercepts up/down/enter so the grid doesn't
	// also receive them.
	let huddleNavSelected = $state(false);

	// Reset huddle keyboard focus when the column changes or the card disappears
	// (e.g. a live event takes precedence and hides the huddle card).
	$effect(() => {
		if (!showHuddleCard) huddleNavSelected = false;
	});

	function handlePageKeydown(e: KeyboardEvent) {
		// Huddle row keyboard handling — runs BEFORE nav.handleKeydown so
		// up/down/enter while the huddle is selected don't fall through to the
		// grid (which would otherwise clamp at row 0 of column 0 and no-op).
		if (huddleNavSelected) {
			if (e.key === 'ArrowUp' || e.key === 'w' || e.key === 'W') {
				e.preventDefault();
				huddleNavSelected = false;
				return;
			}
			if (e.key === 'ArrowDown' || e.key === 's' || e.key === 'S') {
				e.preventDefault();
				return;
			}
			if (e.key === 'Enter') {
				e.preventDefault();
				window.open(
					`https://hackclub.enterprise.slack.com/archives/${HORIZONS_SLACK_CHANNEL}`,
					'_blank',
					'noopener,noreferrer',
				);
				return;
			}
			// Left/right falls through — the grid moves columns, and the
			// `nav.col !== COL_CE` $effect resets huddleNavSelected when we
			// actually leave the CE column.
		}

		const colBefore = nav.col;
		nav.handleKeydown(e);

		// Coming back to the CE column from a different column with a live huddle —
		// land on the huddle card first instead of the events card.
		if (colBefore !== COL_CE && nav.col === COL_CE && showHuddleCard) {
			huddleNavSelected = true;
		}
	}

	// If the user navigates away from the CE column (via grid), drop huddle focus.
	$effect(() => {
		if (nav.col !== COL_CE) huddleNavSelected = false;
	});

	const nav = createGridNav({
		columns: () => {
			// First slot is the streaks leaderboard (passive display column).
			const base = hideCE ? [1, 2, 1, 2, 1] : [1, 1, 2, 1, 2, 1];
			return isAdmin ? [...base, 1] : base;
		},
		onSelect: (col, row) => {
			if (isDisabled(col, row)) {
				triggerShake(col, row);
			} else if (col === COL_LEADERBOARD) {
				// Passive display — no action on Enter.
				return;
			} else if (!hideCE && col === COL_CE && ceFocusedEventId) {
				navigateTo(`/app/community?event=${encodeURIComponent(ceFocusedEventId)}`);
			} else {
				const href = hrefs[col][row];
				if (!href) return;
				if (/^https?:\/\//.test(href)) {
					window.open(href, '_blank', 'noopener,noreferrer');
				} else {
					navigateTo(href);
				}
			}
		},
	});

	// Default selection: whichever card occupies the second slot (col 1) — the
	// "CE spot". Depending on the per-session swap, this is either CE or the
	// leaderboard, with the col-0 card peeking from behind it on the left.
	// When CE is hidden entirely, fall back to the left column's first row.
	nav.col = hideCE ? COL_LEFT : 1;

	// Refs for scroll targets (index = nav column)
	let scrollContainer = $state<HTMLElement | null>(null);
	let cardsRow = $state<HTMLElement | null>(null);
	let cardRefs = $state<(HTMLElement | null)[]>([null, null, null, null, null, null, null]);

	// First time we position the row, skip the CSS transition so it doesn't
	// visibly slide horizontally during the fly-in animation.
	let cardsRowPositioned = false;

	// Ultra Performance Mode: the grid's geometry is static after mount, so
	// per-column measurements are cached and each nav move skips the forced
	// synchronous layout (offsetParent walk + width reads). Dropped on resize.
	let measureCache: {
		containerWidth: number;
		totalWidth: number;
		cols: Map<number, { left: number; width: number }>;
	} | null = null;

	onMount(() => {
		const onResize = () => (measureCache = null);
		window.addEventListener('resize', onResize);
		return () => window.removeEventListener('resize', onResize);
	});

	// Slide cards row so selected card is visible with a peek of the next card.
	// Use offsetLeft (layout position, unaffected by transform) to avoid mid-transition jitter.
	$effect(() => {
		const el = cardRefs[nav.col];
		if (el && scrollContainer && cardsRow) {
			let m = $ultraPerf ? measureCache : null;
			if (!m) {
				m = {
					containerWidth: scrollContainer.clientWidth,
					totalWidth: cardsRow.scrollWidth,
					cols: new Map(),
				};
				if ($ultraPerf) measureCache = m;
			}
			let colM = m.cols.get(nav.col);
			if (!colM) {
				// Walk up offsetParents to get position relative to cardsRow
				let elLeft = 0;
				let node: HTMLElement | null = el;
				while (node && node !== cardsRow) {
					elLeft += node.offsetLeft;
					node = node.offsetParent as HTMLElement | null;
				}
				colM = { left: elLeft, width: el.offsetWidth };
				m.cols.set(nav.col, colM);
			}

			const containerWidth = m.containerWidth;
			const elLeft = colM.left;
			const elWidth = colM.width;
			const totalWidth = m.totalWidth;
			const maxShift = totalWidth - containerWidth;

			// If everything fits, no shift needed
			if (maxShift <= 0) {
				cardsRow.style.transform = `translateX(0px)`;
				return;
			}

			// Show a peek of the next card (60px) by offsetting center to the left,
			// and a peek of the previous card by offsetting to the right.
			const peekAmount = 60;
			const isFirst = nav.col === 0;
			// Col 1 is the "CE spot" — sit it near the left edge with a sliver
			// of the col-0 card peeking from behind it. Used when CE is shown
			// (col 1 is either CE or the leaderboard, depending on the swap).
			const isCeSpot = !hideCE && nav.col === 1;
			const colCount = isAdmin ? COL_ADMIN + 1 : COL_FAQ + 1;
			const isLast = nav.col === colCount - 1;

			let target;
			if (isFirst) {
				// First card: align to left edge
				target = 0;
			} else if (isLast) {
				// Last card: align to right edge
				target = maxShift;
			} else if (isCeSpot) {
				target = elLeft - peekAmount;
			} else {
				// Middle cards: center but offset left to peek the next card
				target = elLeft - (containerWidth - elWidth) / 2 + peekAmount;
			}

			const clamped = Math.max(0, Math.min(target, maxShift));
			if (!cardsRowPositioned) {
				cardsRow.style.transition = 'none';
				cardsRow.style.transform = `translateX(${-clamped}px)`;
				// Force a reflow so the transition reset takes effect before
				// we re-enable transitions on the next paint.
				void cardsRow.offsetHeight;
				cardsRow.style.transition = '';
				cardsRowPositioned = true;
			} else {
				cardsRow.style.transform = `translateX(${-clamped}px)`;
			}
		}
	});
</script>

<svelte:window onkeydown={handlePageKeydown} onmousemove={(e) => { mouseX = e.clientX; mouseY = e.clientY; lastMouseMoveTime = performance.now(); }} />

{#snippet hintRow(text: string)}
	<img src={nav.usingKeyboard ? enterSvg : clickSvg} alt={nav.usingKeyboard ? 'Enter' : 'Click'} class="enter-hint-key" />
	<span class="font-bricolage text-[12px] text-black font-semibold">{text}</span>
{/snippet}

{#snippet hintPill(text: string)}
	<div class="enter-hint">
		{@render hintRow(text)}
	</div>
{/snippet}

{#snippet popoverWithHint(description: string, hintText: string)}
	<div class="card-popover">
		<p class="font-bricolage text-[16px] font-semibold text-black/70 m-0">{description}</p>
		<div class="popover-hint">
			{@render hintRow(hintText)}
		</div>
	</div>
{/snippet}

{#if !hideCirc}
	<CircleIn />
{/if}

<div class="page-wrap">
	<div class="page-content">
		<!-- Header -->
		<div class="flex items-end gap-2 w-full shrink-0 exit-up enter-up" class:exiting={navigating} class:exit-right={exitRight} style:--exit-right-delay="0ms">
			<div class="w-[347.58px] h-[75.13px] shrink-0">
				<img src={logoSvg} alt="Horizon" class="w-full h-full block" />
			</div>
			<p class="font-cook text-[18px] font-semibold text-black m-0 whitespace-nowrap">
				<TextWave text={headerText} disabled={disableAnimations} />
			</p>
			{#if showHuddleTag}
				<div class="ml-auto flex shrink-0 items-center gap-2.5 rounded-lg bg-[#88DE3C] p-2">
					<p class="m-0 whitespace-nowrap font-bricolage text-[14px] font-semibold text-black">
						Huddle is live.
						<a
							href={HUDDLE_HREF}
							target="_blank"
							rel="noopener noreferrer"
							class="cursor-pointer underline outline-none"
						>Join now.</a>
					</p>
					<button
						type="button"
						class="flex cursor-pointer items-center text-black outline-none"
						aria-label="Dismiss huddle notice"
						onclick={() => (huddleTagDismissed = true)}
					>
						<svg
							class="size-4"
							viewBox="0 0 24 24"
							fill="none"
							stroke="currentColor"
							stroke-width="2"
							stroke-linecap="round"
							stroke-linejoin="round"
							aria-hidden="true"
						>
							<path d="M18 6 6 18" />
							<path d="m6 6 12 12" />
						</svg>
					</button>
				</div>
			{/if}
		</div>

		<!-- Scrollable Content -->
		<div class="scroll-wrapper" bind:this={scrollContainer}>
			<div class="cards-row" bind:this={cardsRow} style:transform="translateX({initialCardsRowTx}px)">
				{#snippet leaderboardCol()}
					<div class="enter-up shrink-0 streaks-column" class:exiting={navigating} class:exit-right={exitRight} style:--exit-delay="0ms" style:--enter-delay={leaderboardOnRight ? "25ms" : "0ms"} style:--exit-right-delay="100ms">
						<StreaksLeaderboardCard
							bind:element={cardRefs[COL_LEADERBOARD]}
							selected={nav.isSelected(COL_LEADERBOARD, 0)}
							onmouseenter={() => handleCardHover(COL_LEADERBOARD, 0)}
						/>
					</div>
				{/snippet}

				{#snippet ceCol()}
					<div class="enter-up shrink-0 ce-column" class:exiting={navigating} class:exit-right={exitRight} style:--exit-delay="0ms" style:--enter-delay={leaderboardOnRight ? "0ms" : "25ms"} style:--exit-right-delay="150ms">
						<div class="ce-events-slot">
							<CommunityEventsCard
								bind:element={cardRefs[COL_CE]}
								bind:focusedEventId={ceFocusedEventId}
								bind:hasLiveEvent={ceHasLiveEvent}
								selected={nav.isSelected(COL_CE, 0) && !huddleNavSelected}
								usingKeyboard={nav.usingKeyboard}
								postOnboarding={postOnboarding}
								description={cardDescriptions[`${COL_CE}-0`]}
								initialEvents={data.communityEvents}
								debugEvents={debugCommunityEvents}
								onmouseenter={() => { handleCardHover(COL_CE, 0); huddleNavSelected = false; }}
								onclick={(e) => { e.preventDefault(); navigateTo('/app/community'); }}
								onEventClick={(id) => navigateTo(`/app/community?event=${encodeURIComponent(id)}`)}
								onReleaseDown={() => { if (showHuddleCard) huddleNavSelected = true; }}
							/>
						</div>
						{#if showHuddleCard}
							<LiveHuddleCard
								memberCount={effectiveHuddleMembers}
								selected={nav.isSelected(COL_CE, 0) && huddleNavSelected}
								usingKeyboard={nav.usingKeyboard}
								onmouseenter={() => { handleCardHover(COL_CE, 0); if (!nav.usingKeyboard) huddleNavSelected = true; }}
							/>
						{/if}
					</div>
				{/snippet}

				{#if hideCE}
					{@render leaderboardCol()}
				{:else if leaderboardOnRight}
					{@render ceCol()}
					{@render leaderboardCol()}
				{:else}
					{@render leaderboardCol()}
					{@render ceCol()}
				{/if}

				<!-- Projects (top) + Events (bottom) -->
				<div class="left-col shrink-0" bind:this={cardRefs[COL_LEFT]}>
					<!-- Projects -->
					<div class="enter-up flex-1 min-h-0" class:exiting={navigating} class:exit-right={exitRight} style:--exit-delay="0ms" style:--enter-delay="50ms" style:--exit-right-delay="150ms">
						<ProjectsCard
							selected={nav.isSelected(COL_LEFT, 0)}
							usingKeyboard={nav.usingKeyboard}
							postOnboarding={postOnboarding}
							description={cardDescriptions[`${COL_LEFT}-0`]}
							onmouseenter={() => handleCardHover(COL_LEFT, 0)}
							onclick={(e) => { e.preventDefault(); navigateTo('/app/projects?back'); }}
						/>
					</div>

					<!-- Guides -->
					<div class="enter-down flex-1 min-h-0" class:exiting={navigating} class:exit-right={exitRight} style:--exit-delay="30ms" style:--enter-delay="100ms" style:--exit-right-delay="150ms">
						<GuidesCard
							selected={nav.isSelected(COL_LEFT, 1)}
							usingKeyboard={nav.usingKeyboard}
							shaking={isShaking(COL_LEFT, 1)}
							postOnboarding={postOnboarding}
							description={cardDescriptions[`${COL_LEFT}-1`]}
							onmouseenter={() => handleCardHover(COL_LEFT, 1)}
							onanimationend={() => { shakingKey = null; }}
						/>
					</div>
				</div>

				<!-- Pinned Event Column Card -->
				<div bind:this={cardRefs[COL_PINNED_EVENT]} class="event-column-wrapper enter-up shrink-0" class:exiting={navigating} class:exit-right={exitRight} style:--exit-delay="20ms" style:--enter-delay="80ms" style:--exit-right-delay="150ms">
					<EventColumnCard
						slug={eventColumnSlug}
						config={eventColumnConfig}
						imageUrl={eventColumnImage}
						hourCost={eventColumnTarget}
						completedHours={eventColumnValues.completed}
						approvedHours={eventColumnValues.approved}
						pendingHours={eventColumnValues.pending}
						ticketThreshold={eventColumnTicketThreshold}
						balance={eventColumnBalance}
						ticketCost={eventColumnTicketCost}
						ticketEnabled={eventColumnTicketEnabled}
						hasTicket={eventColumnHasTicket}
						selected={nav.isSelected(COL_PINNED_EVENT, 0)}
						onmouseenter={() => handleCardHover(COL_PINNED_EVENT, 0)}
						onclick={(e) => { e.preventDefault(); navigateTo('/app/events'); }}
					>
						{#snippet progressHint()}
							{@render hintRow('TO VIEW EVENTS')}
						{/snippet}
					</EventColumnCard>
					{#if postOnboarding && nav.isSelected(COL_PINNED_EVENT, 0)}
						{@render popoverWithHint(cardDescriptions[`${COL_PINNED_EVENT}-0`], 'TO VIEW EVENTS')}
					{/if}
				</div>

				<!-- Middle Column: Slack on top, Shop below -->
				<div bind:this={cardRefs[COL_MIDDLE]} class="middle-col shrink-0">
					<!-- Slack -->
					<div class="enter-up flex-1 min-h-0" class:exiting={navigating} class:exit-right={exitRight} style:--exit-delay="60ms" style:--enter-delay="150ms" style:--exit-right-delay="150ms">
						<SlackCard
							selected={nav.isSelected(COL_MIDDLE, 0)}
							usingKeyboard={nav.usingKeyboard}
							postOnboarding={postOnboarding}
							description={cardDescriptions[`${COL_MIDDLE}-0`]}
							onmouseenter={() => handleCardHover(COL_MIDDLE, 0)}
						/>
					</div>

					<!-- Shop -->
					<div class="enter-down flex-1 min-h-0" class:exiting={navigating} class:exit-right={exitRight} style:--exit-delay="90ms" style:--enter-delay="200ms" style:--exit-right-delay="150ms">
						<a href="/app/shop" class="card nav-card shop-card"
							class:selected={nav.isSelected(COL_MIDDLE, 1)}
							onmouseenter={() => handleCardHover(COL_MIDDLE, 1)}
							onclick={(e) => { e.preventDefault(); navigateTo('/app/shop?back'); }}>
							<!-- Shop bag icon -->
							<div class="card-bg-icon" style="right: -10px; top: 50%; transform: translateY(-50%); width: 200px; height: 200px;">
								<svg class="w-full h-full" viewBox="0 0 300 300" fill="none" xmlns="http://www.w3.org/2000/svg">
									<path d="M150 0C199.706 0 240 40.2944 240 90H300V300H0V90H60C60 40.2944 100.294 0 150 0ZM150 36C120.177 36 96 60.1766 96 90H204C204 60.1766 179.823 36 150 36Z" fill="currentColor"/>
								</svg>
							</div>
							<div class="card-text z-10">
								<p class="font-cook text-[40px] font-semibold text-black m-0">SHOP</p>
								<p class="font-bricolage text-[24px] font-semibold text-black m-0 tracking-[0.24px]">
									BUY STUFF FOR YOURSELF!
								</p>
							</div>
							{#if nav.isSelected(COL_MIDDLE, 1) && !postOnboarding}
								{@render hintPill('TO VISIT SHOP')}
							{/if}
							{#if postOnboarding && nav.isSelected(COL_MIDDLE, 1)}
								{@render popoverWithHint(cardDescriptions[`${COL_MIDDLE}-1`], 'TO VISIT SHOP')}
							{/if}
						</a>
					</div>
				</div>

				<!-- FAQ (tall right card) -->
				<div class="enter-up shrink-0" class:exiting={navigating} class:exit-right={exitRight} style:--exit-delay="120ms" style:--enter-delay="250ms" style:--exit-right-delay="150ms">
					<a bind:this={cardRefs[COL_FAQ]} href="/faq?from=app" class="card nav-card faq-card"
						class:selected={nav.isSelected(COL_FAQ, 0)}
						class:shaking={isShaking(COL_FAQ, 0)}
						onmouseenter={() => handleCardHover(COL_FAQ, 0)}
						onanimationend={() => { shakingKey = null; }}>
						<!-- HUH icon -->
						<div class="card-bg-icon" style="right: 20px; top: 50%; transform: translateY(-50%); width: 145px; height: 145px;">
							<svg class="w-full h-full" viewBox="0 0 145 145" fill="none" xmlns="http://www.w3.org/2000/svg">
								<path fill-rule="evenodd" clip-rule="evenodd" d="M126.875 0C136.885 0 145 8.11484 145 18.125V126.875C145 136.885 136.885 145 126.875 145H18.125C8.11484 145 0 136.885 0 126.875V18.125C0 8.11484 8.11484 0 18.125 0H126.875ZM60.2625 94.1584V111.016H80.9253V94.1584H60.2625ZM73.531 33.8029C63.381 33.8029 55.0794 35.9418 48.6269 40.2193C42.1745 44.4968 39.167 51.4206 39.602 60.9904H58.1982C57.8358 57.6555 59.0679 55.0094 61.8954 53.0519C64.7953 51.0946 68.6738 50.1159 73.531 50.1159C77.736 50.1159 80.9993 50.659 83.3192 51.7465C85.7111 52.7614 86.9076 54.2478 86.908 56.2048C86.908 57.4368 86.6899 58.3799 86.2553 59.0324C85.8203 59.6849 84.9854 60.3739 83.7529 61.0989C82.593 61.7513 80.5274 62.7302 77.5556 64.0349C72.6985 66.1372 69.1095 68.2045 66.7895 70.2344C64.4695 72.1919 62.9815 74.2589 62.329 76.4339C61.6767 78.6088 61.3511 81.4731 61.3511 85.0251H79.9474C79.9474 83.7202 80.6366 82.4879 82.0139 81.328C83.3913 80.0955 86.0736 78.4638 90.0608 76.4339C93.8305 74.4765 96.7664 72.6629 98.8689 70.9955C101.044 69.2555 102.675 67.1885 103.763 64.796C104.85 62.4037 105.396 59.3956 105.396 55.7711C105.396 50.2612 103.728 45.8735 100.393 42.611C97.0586 39.3488 92.9979 37.0661 88.2133 35.761C83.4284 34.456 78.5335 33.803 73.531 33.8029Z" fill="currentColor"/>
							</svg>
						</div>
						<div class="card-text z-10">
							<p class="font-cook text-[40px] font-semibold text-black m-0">FAQ</p>
							<p class="font-bricolage text-[24px] font-semibold text-black m-0 tracking-[0.24px]">
								NEED HELP?
							</p>
						</div>
						{#if nav.isSelected(COL_FAQ, 0) && !postOnboarding}
							{@render hintPill('TO VIEW FAQ')}
						{/if}
						{#if postOnboarding && nav.isSelected(COL_FAQ, 0)}
							{@render popoverWithHint(cardDescriptions[`${COL_FAQ}-0`], 'TO VIEW FAQ')}
						{/if}
					</a>
				</div>

				<!-- Admin (only visible for admins) -->
				{#if isAdmin}
					<div class="enter-up shrink-0" class:exiting={navigating} class:exit-right={exitRight} style:--exit-delay="150ms" style:--enter-delay="300ms" style:--exit-right-delay="150ms">
						<a bind:this={cardRefs[COL_ADMIN]} href="/admin" class="card nav-card admin-card"
							class:selected={nav.isSelected(COL_ADMIN, 0)}
							onmouseenter={() => handleCardHover(COL_ADMIN, 0)}
							onclick={(e) => { e.preventDefault(); window.location.href = '/admin'; }}>
							<!-- Shield icon -->
							<div class="card-bg-icon" style="right: 20px; top: 50%; transform: translateY(-50%); width: 145px; height: 145px;">
								<svg class="w-full h-full" viewBox="0 0 24 24" fill="currentColor" xmlns="http://www.w3.org/2000/svg">
									<path d="M12 1L3 5v6c0 5.55 3.84 10.74 9 12 5.16-1.26 9-6.45 9-12V5l-9-4zm0 2.18l7 3.12v4.7c0 4.83-3.13 9.37-7 10.5-3.87-1.13-7-5.67-7-10.5V6.3l7-3.12zM10 12l-2-2-1.41 1.41L10 14.83l7-7L15.59 6.4 10 12z"/>
								</svg>
							</div>
							<div class="card-text z-10">
								<p class="font-cook text-[40px] font-semibold text-black m-0">ADMIN</p>
								<p class="font-bricolage text-[24px] font-semibold text-black m-0 tracking-[0.24px]">
									MANAGE HORIZONS
								</p>
							</div>
							{#if nav.isSelected(COL_ADMIN, 0)}
								{@render hintPill('TO ADMIN PANEL')}
							{/if}
						</a>
					</div>
				{/if}
				</div>
		</div>

	</div>
</div>

{#if debugMode}
	<div
		class="debug-panel"
		class:debug-panel-dragging={dragging}
		class:debug-panel-positioned={debugPanelPos !== null}
		bind:this={debugPanelEl}
		style:left={debugPanelPos ? `${debugPanelPos.x}px` : null}
		style:top={debugPanelPos ? `${debugPanelPos.y}px` : null}
	>
		<div
			class="debug-title"
			role="button"
			tabindex="0"
			aria-label="Drag debug panel"
			onpointerdown={startDrag}
			onpointermove={onDrag}
			onpointerup={endDrag}
			onpointercancel={endDrag}
			ondblclick={resetDebugPanelPos}
			title="Drag to move · double-click to reset position"
		>
			<span>DEBUG · /app?debug</span>
			<span class="debug-drag-hint">⠿</span>
		</div>

		<div class="debug-section">
			<label class="debug-label" for="debug-event">Event</label>
			<select id="debug-event" class="debug-select" bind:value={debugEventSlug}>
				<option value="">— actual pinned ({pinnedEventSlug}) —</option>
				{#each Object.entries(eventsMap) as [slug, cfg] (slug)}
					<option value={slug}>{cfg.name} ({slug})</option>
				{/each}
			</select>
		</div>

		<div class="debug-section">
			<div class="debug-row">
				<div class="debug-label">Hours</div>
				<button
					class="debug-toggle"
					class:active={debugHoursOverride}
					onclick={() => {
						if (!debugHoursOverride) {
							// Hydrate sliders from current live values when flipping on.
							debugApproved = Math.round(approvedHours);
							debugCompleted = Math.round(completedHours);
							debugPending = Math.max(0, Math.round(completedHours - approvedHours));
						}
						debugHoursOverride = !debugHoursOverride;
					}}
				>{debugHoursOverride ? 'custom' : 'actual'}</button>
			</div>
			<div class="debug-slider-row" class:debug-slider-disabled={!debugHoursOverride}>
				<label for="debug-approved" class="debug-slider-label">approved</label>
				<input
					id="debug-approved"
					type="range"
					min="0"
					max={HOURS_SLIDER_MAX}
					step="0.5"
					disabled={!debugHoursOverride}
					bind:value={debugApproved}
				/>
				<span class="debug-slider-value">{debugApproved}h</span>
			</div>
			<div class="debug-slider-row" class:debug-slider-disabled={!debugHoursOverride}>
				<label for="debug-completed" class="debug-slider-label">completed</label>
				<input
					id="debug-completed"
					type="range"
					min="0"
					max={HOURS_SLIDER_MAX}
					step="0.5"
					disabled={!debugHoursOverride}
					bind:value={debugCompleted}
				/>
				<span class="debug-slider-value">{debugCompleted}h</span>
			</div>
			<div class="debug-slider-row" class:debug-slider-disabled={!debugHoursOverride}>
				<label for="debug-pending" class="debug-slider-label">pending</label>
				<input
					id="debug-pending"
					type="range"
					min="0"
					max={HOURS_SLIDER_MAX}
					step="0.5"
					disabled={!debugHoursOverride}
					bind:value={debugPending}
				/>
				<span class="debug-slider-value">{debugPending}h</span>
			</div>
		</div>

		<div class="debug-section">
			<div class="debug-label">Huddle</div>
			<div class="debug-buttons">
				<button class:active={debugHuddleState === ''} onclick={() => (debugHuddleState = '')}>actual</button>
				<button class:active={debugHuddleState === 'off'} onclick={() => (debugHuddleState = 'off')}>off</button>
				<button class:active={debugHuddleState === '1'} onclick={() => (debugHuddleState = '1')}>1 person</button>
				<button class:active={debugHuddleState === '4'} onclick={() => (debugHuddleState = '4')}>4 people</button>
				<button class:active={debugHuddleState === '12'} onclick={() => (debugHuddleState = '12')}>12 people</button>
			</div>
		</div>

		<div class="debug-section">
			<div class="debug-label">Community events</div>
			<div class="debug-buttons">
				<button class:active={debugCommunityState === ''} onclick={() => (debugCommunityState = '')}>actual</button>
				<button class:active={debugCommunityState === 'none'} onclick={() => (debugCommunityState = 'none')}>none</button>
				<button class:active={debugCommunityState === 'live'} onclick={() => (debugCommunityState = 'live')}>live</button>
				<button class:active={debugCommunityState === 'upcoming'} onclick={() => (debugCommunityState = 'upcoming')}>upcoming</button>
				<button class:active={debugCommunityState === 'mixed'} onclick={() => (debugCommunityState = 'mixed')}>mixed</button>
			</div>
		</div>

		<div class="debug-section">
			<div class="debug-label">Ticket (event card)</div>
			<div class="debug-buttons">
				<button class:active={debugTicketState === ''} onclick={() => (debugTicketState = '')}>actual ({eventColumnHasTicket ? 'yes' : 'no'})</button>
				<button class:active={debugTicketState === 'no'} onclick={() => (debugTicketState = 'no')}>no</button>
				<button class:active={debugTicketState === 'yes'} onclick={() => (debugTicketState = 'yes')}>yes</button>
			</div>
		</div>

		<div class="debug-section">
			<div class="debug-label">Streak</div>
			<div class="debug-buttons">
				<button class:active={debugStreakState === ''} onclick={() => (debugStreakState = '')}>actual</button>
				<button class:active={debugStreakState === 'none'} onclick={() => (debugStreakState = 'none')}>0d (empty)</button>
				<button class:active={debugStreakState === 'building'} onclick={() => (debugStreakState = 'building')}>3d (new record)</button>
				<button class:active={debugStreakState === 'record'} onclick={() => (debugStreakState = 'record')}>12d (new record over 5)</button>
				<button class:active={debugStreakState === 'behind'} onclick={() => (debugStreakState = 'behind')}>4d (best 21d)</button>
			</div>
		</div>

		<div class="debug-section debug-readout">
			<div>target: {eventColumnTarget}h</div>
			<div>completed: {eventColumnValues.completed.toFixed(1)}h</div>
			<div>approved: {eventColumnValues.approved.toFixed(1)}h</div>
			<div>pending: {eventColumnValues.pending.toFixed(1)}h</div>
			<div>threshold: {eventColumnTicketThreshold ?? '—'}h · ticketCost: {eventColumnTicketCost ?? '—'}h</div>
			<div>hasTicket: {eventColumnHasTicket ? 'yes' : 'no'} {debugTicketState ? '(debug)' : ''}</div>
			<div>huddle: {effectiveHuddleActive ? `${effectiveHuddleMembers} member${effectiveHuddleMembers === 1 ? '' : 's'}` : 'inactive'} {debugHuddleState ? '(debug)' : ''}</div>
			<div>ce live event: {ceHasLiveEvent ? 'yes' : 'no'} · huddle card: {showHuddleCard ? 'shown' : 'hidden'}</div>
			<div>streak: {effectiveCurrentStreak}d (best {effectiveLongestStreak}d) {debugStreakState ? '(debug)' : ''}</div>
			<div class="debug-swatch-row">primary: <span class="swatch" style="background: {eventColumnConfig?.colors?.primary};"></span><span>{eventColumnConfig?.colors?.primary}</span></div>
			<div class="debug-swatch-row">card bg: <span class="swatch" style="background: {eventColumnConfig?.eventCard?.bgColor};"></span><span>{eventColumnConfig?.eventCard?.bgColor}</span></div>
		</div>
	</div>
{/if}

<style>
	/* Page layout — fill the absolute-positioned container exactly */
	.page-wrap {
		position: absolute;
		inset: 0;
		display: flex;
		flex-direction: column;
		align-items: center;
		justify-content: center;
		overflow: hidden;
	}

	.page-content {
		display: flex;
		flex-direction: column;
		gap: 32px;
		width: 100%;
		height: 100%;
		max-height: 100%;
		/* Extra bottom gap above the persistent AppNav (the bar's own space is
		   reserved by the layout's .page-transition). */
		padding: 32px 40px 48px;
	}

	/* Scrollable cards area — only horizontal scroll, fills remaining vertical space */
	.scroll-wrapper {
		flex: 1;
		min-height: 0;
		width: 100%;
		overflow: visible;
	}

	.cards-row {
		display: flex;
		gap: 24px;
		align-items: stretch;
		height: 100%;
		width: max-content;
		min-width: 100%;
		transition: transform 0.4s cubic-bezier(0.25, 1, 0.5, 1);
	}

	/* Reduce Animations: the row glides instead of whipping — this transform
	   moves the whole viewport's content, so it's the page's biggest single
	   motion. Key auto-repeat is paced to match (see wasd.svelte.ts). */
	:global(html.reduce-anim) .cards-row {
		transition: transform 0.65s ease-out;
	}

	/* Middle column layout — Shop + Community stacked */
	.middle-col {
		display: flex;
		flex-direction: column;
		gap: 24px;
		width: 471px;
		height: 100%;
	}

	/* Base card */
	.card {
		border: 4px solid black;
		border-radius: 20px;
		box-shadow: 4px 4px 0px 0px black;
		overflow: hidden;
		text-decoration: none;
		color: black;
	}

	/* Navigable cards get scale transition */
	.nav-card {
		display: block;
		position: relative;
		transition: transform var(--juice-duration) var(--juice-easing);
	}

	.nav-card.selected {
		transform: scale(var(--juice-scale));
		z-index: 10;
	}

	/* Card background icons */
	.card-bg-icon {
		position: absolute;
		color: white;
		opacity: 0.2;
		pointer-events: none;
	}

	/* Card text block — vertically centered */
	.card-text {
		position: relative;
		display: flex;
		flex-direction: column;
		gap: 8px;
		padding: 20px;
		justify-content: center;
		height: 100%;
	}

	/* Card-specific styles */
	/* Streaks leaderboard — passive display column to the left of CE */
	.streaks-column {
		display: flex;
		flex-direction: column;
		width: 471px;
		height: 100%;
	}

	/* Community-events column with optional LiveHuddleCard underneath */
	.ce-column {
		display: flex;
		flex-direction: column;
		gap: 16px;
		width: 471px;
		height: 100%;
	}
	.ce-events-slot {
		flex: 1;
		min-height: 0;
		display: flex;
	}

	/* Left stacked column */
	.left-col {
		display: flex;
		flex-direction: column;
		gap: 24px;
		width: 471px;
		height: 100%;
	}

	.event-column-wrapper {
		position: relative;
		width: 462px;
		height: 100%;
		display: flex;
	}

	.shop-card {
		width: 100%;
		height: 100%;
		background-color: #6d9bf8;
	}

	.faq-card {
		width: 372px;
		height: 100%;
		background-color: #ff8b6f;
	}

	.admin-card {
		width: 372px;
		height: 100%;
		background-color: #5cb85c;
	}

	/* Entry / exit animations */
	@keyframes fly-in-top {
		from { transform: translateY(-120vh); }
		to   { transform: translateY(0); }
	}
	@keyframes fly-out-top {
		from { transform: translateY(0); }
		to   { transform: translateY(-120vh); }
	}
	@keyframes fly-in-left {
		from { transform: translateX(-120vw); }
		to   { transform: translateX(0); }
	}
	@keyframes fly-out-left {
		from { transform: translateX(0); }
		to   { transform: translateX(-120vw); }
	}
	@keyframes fly-in-right {
		from { transform: translateX(120vw); }
		to   { transform: translateX(0); }
	}
	@keyframes fly-out-right {
		from { transform: translateX(0); }
		to   { transform: translateX(120vw); }
	}

	.enter-up {
		animation: fly-in-top var(--enter-duration) var(--enter-easing) var(--enter-delay, 0ms) both;
	}
	.enter-up.exiting {
		animation: fly-out-top var(--exit-duration) var(--exit-easing) var(--exit-delay, 0ms) both;
	}


	@keyframes fly-in-bottom {
		from { transform: translateY(120vh); }
		to   { transform: translateY(0); }
	}
	@keyframes fly-out-bottom {
		from { transform: translateY(0); }
		to   { transform: translateY(120vh); }
	}

	.enter-down {
		animation: fly-in-bottom var(--enter-duration) var(--enter-easing) var(--enter-delay, 0ms) both;
	}
	.enter-down.exiting {
		animation: fly-out-bottom var(--exit-duration) var(--exit-easing) var(--exit-delay, 0ms) both;
	}

	/* Override: all cards fly out to the right with stagger */
	.exit-right.exiting {
		animation: fly-out-right var(--exit-duration) var(--exit-easing) var(--exit-right-delay, 0ms) both;
	}

	@keyframes shake {
		0%, 100% { translate: 0 0; }
		20%       { translate: -8px 0; }
		40%       { translate: 8px 0; }
		60%       { translate: -6px 0; }
		80%       { translate: 6px 0; }
	}

	/* Reduce Animations: same "nope" feedback at a third of the amplitude and
	   slightly slower, so it reads as a nudge rather than a rattle. */
	@keyframes -global-shake-gentle {
		0%, 100% { translate: 0 0; }
		20%       { translate: -3px 0; }
		40%       { translate: 3px 0; }
		60%       { translate: -2px 0; }
		80%       { translate: 2px 0; }
	}
	:global(html.reduce-anim) .card.shaking {
		animation-name: shake-gentle;
		animation-duration: 0.55s;
	}

	.card.shaking {
		animation: shake 0.4s cubic-bezier(0.36, 0.07, 0.19, 0.97) both;
	}

	/* Post-onboarding popover */
	.card-popover {
		position: absolute;
		bottom: 12px;
		left: 12px;
		right: 12px;
		z-index: 40;
		background: #f3e8d8;
		border: 3px solid black;
		border-radius: 12px;
		box-shadow: 3px 3px 0px 0px black;
		padding: 12px 16px;
		display: flex;
		flex-direction: column;
		gap: 8px;
	}

	.popover-hint {
		display: inline-flex;
		align-items: center;
		gap: 8px;
		align-self: flex-end;
	}

	.enter-hint {
		position: absolute;
		bottom: 12px;
		right: 12px;
		z-index: 30;
		display: inline-flex;
		align-items: center;
		gap: 8px;
		padding: 5px 12px;
		background: #f3e8d8;
		border: 2px solid black;
		border-radius: 8px;
	}

	.enter-hint-key {
		height: 22px;
		width: auto;
	}

	/* Debug overlay (?debug) */
	.debug-panel {
		position: fixed;
		bottom: 16px;
		right: 16px;
		z-index: 9999;
		min-width: 320px;
		max-width: 380px;
		display: flex;
		flex-direction: column;
		gap: 12px;
		padding: 14px 16px;
		background: rgba(20, 20, 20, 0.92);
		color: #f5f5f5;
		border: 2px solid #ffa936;
		border-radius: 12px;
		font-family: ui-monospace, 'SF Mono', Menlo, Consolas, monospace;
		font-size: 12px;
		line-height: 1.4;
		box-shadow: 0 6px 20px rgba(0, 0, 0, 0.4);
	}

	/* When dragged, top/left take over — clear bottom/right so the inline styles win. */
	.debug-panel-positioned {
		top: auto;
		bottom: auto;
		left: auto;
		right: auto;
	}

	.debug-panel-dragging {
		user-select: none;
		cursor: grabbing;
		box-shadow: 0 12px 30px rgba(0, 0, 0, 0.6);
	}

	.debug-title {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 8px;
		font-weight: 700;
		letter-spacing: 0.06em;
		color: #ffa936;
		cursor: grab;
		touch-action: none;
		user-select: none;
	}

	.debug-title:active {
		cursor: grabbing;
	}

	.debug-drag-hint {
		font-size: 14px;
		opacity: 0.55;
		letter-spacing: -2px;
	}

	.debug-section {
		display: flex;
		flex-direction: column;
		gap: 6px;
	}

	.debug-label {
		font-size: 11px;
		text-transform: uppercase;
		letter-spacing: 0.08em;
		color: #aaa;
	}

	.debug-select {
		background: #2a2a2a;
		color: #f5f5f5;
		border: 1px solid #444;
		border-radius: 6px;
		padding: 6px 8px;
		font: inherit;
	}

	.debug-row {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 8px;
	}

	.debug-toggle {
		background: #2a2a2a;
		color: #f5f5f5;
		border: 1px solid #444;
		border-radius: 6px;
		padding: 4px 8px;
		font: inherit;
		cursor: pointer;
	}

	.debug-toggle:hover {
		border-color: #ffa936;
	}

	.debug-toggle.active {
		background: #ffa936;
		color: #1a1a1a;
		border-color: #ffa936;
		font-weight: 600;
	}

	.debug-slider-row {
		display: grid;
		grid-template-columns: 70px 1fr 44px;
		align-items: center;
		gap: 8px;
		font-size: 11px;
		color: #ddd;
	}

	.debug-slider-row input[type="range"] {
		width: 100%;
		accent-color: #ffa936;
	}

	.debug-slider-label {
		text-transform: lowercase;
		color: #aaa;
	}

	.debug-slider-value {
		text-align: right;
		font-variant-numeric: tabular-nums;
		color: #f5f5f5;
	}

	.debug-slider-disabled {
		opacity: 0.45;
	}

	.debug-buttons {
		display: flex;
		flex-wrap: wrap;
		gap: 4px;
	}

	.debug-buttons button {
		background: #2a2a2a;
		color: #f5f5f5;
		border: 1px solid #444;
		border-radius: 6px;
		padding: 4px 8px;
		font: inherit;
		cursor: pointer;
	}

	.debug-buttons button:hover {
		border-color: #ffa936;
	}

	.debug-buttons button.active {
		background: #ffa936;
		color: #1a1a1a;
		border-color: #ffa936;
		font-weight: 600;
	}

	.debug-readout {
		gap: 2px;
		font-size: 11px;
		color: #ddd;
		padding-top: 6px;
		border-top: 1px dashed #444;
	}

	.debug-swatch-row {
		display: flex;
		align-items: center;
		gap: 6px;
	}

	.swatch {
		display: inline-block;
		width: 14px;
		height: 14px;
		border: 1px solid #555;
		border-radius: 3px;
	}
</style>
