<script lang="ts">
	import { resolve } from '$app/paths';
	import { onMount, onDestroy, tick } from 'svelte';
	import { api, type components } from '#lib/api/index.ts';
	import { ensureUser } from '#lib/auth.ts';
	import { hasRole } from '#lib/roles.ts';
	import { Button } from '#lib/components/index.ts';
	import { theme } from '#lib/themeStore.ts';
	import type * as EChartsModule from 'echarts';
	import StatCard from '../review/stats/StatCard.svelte';

	// echarts is a ~1MB chunk; loading it dynamically after mount lets the page
	// shell paint immediately instead of blocking navigation on the chart bundle.
	let echarts: typeof EChartsModule;
	let echartsReady: Promise<unknown> | undefined;

	let worldMapRegistered = false;

	// ECharts tooltip `formatter` return values are injected as raw HTML. Any
	// user-controlled string (e.g. utm_source, taken verbatim from a query param
	// at signup) must be escaped before interpolation or it becomes stored XSS.
	function escapeHtml(value: string): string {
		return String(value)
			.replaceAll('&', '&amp;')
			.replaceAll('<', '&lt;')
			.replaceAll('>', '&gt;')
			.replaceAll('"', '&quot;')
			.replaceAll("'", '&#39;');
	}

	type Stats = components['schemas']['AdminStatsResponse'];
	type ReviewStats = components['schemas']['ReviewStatsResponse'];
	type UserHoursDistribution = components['schemas']['UserHoursDistributionResponse'];
	type DataPoint = { date: string; value: number };
	type EChart = EChartsModule.ECharts;

	let stats = $state<Stats | null>(null);
	let reviewStats = $state<ReviewStats | null>(null);
	let loading = $state(true);
	let error = $state<string | null>(null);
	let userRoles = $state<string[]>([]);
	let selectedEventFilter = $state<string>('all');
	let selectedFunnelEvent = $state<string>('all');
	let selectedUserHoursEvent = $state<string>('all');
	let selectedParticipationEvent = $state<string>('all');
	let userHoursDist = $state<UserHoursDistribution | null>(null);
	let userHoursLoading = $state(false);
	let unmatchedOriginCountries = $state<string[]>([]);
	let unmatchedEventCountries = $state<string[]>([]);
	let hoursDistMode = $state<'unshipped' | 'shipped' | 'approved'>('approved');
	let userHoursDistMode = $state<
		'tracked' |
		'submitted' |
		'submittedExcludingRejected' |
		'approved'>('approved');

	let canBuyTicketMode = $state<'approved' | 'approvedPlusPending'>('approved');
	const validCountryNames = new Set<string>();

	// Chart instances for cleanup
	let charts: EChart[] = [];

	// Container refs
	let funnelEl = $state<HTMLDivElement | null>(null);
	let userGrowthEl = $state<HTMLDivElement | null>(null);
	let dauEl = $state<HTMLDivElement | null>(null);
	let dailyHoursEl = $state<HTMLDivElement | null>(null);
	let dailySubmissionsEl = $state<HTMLDivElement | null>(null);
	let signupsEl = $state<HTMLDivElement | null>(null);
	let signupMapEl = $state<HTMLDivElement | null>(null);
	let signupQualificationEl = $state<HTMLDivElement | null>(null);
	let participationCountryPieEl = $state<HTMLDivElement | null>(null);

	type ParticipationField = 'signedUp' | 'couldBuyTicket' | 'canBuyTicket' | 'boughtTicket';
	const participationFieldOrder: ParticipationField[] = [
		'signedUp',
		'couldBuyTicket',
		'canBuyTicket',
		'boughtTicket',
	];
	const participationFieldMeta: Record<
		ParticipationField,
		{ label: string; color: string }
	> = {
		signedUp: { label: 'Signups', color: '#22c55e' },
		couldBuyTicket: { label: 'Could Buy Tickets', color: '#7c3aed' },
		canBuyTicket: { label: 'Can Buy Tickets', color: '#3b82f6' },
		boughtTicket: { label: 'Bought Tickets', color: '#16a34a' },
	};
	let participationFieldsVisible = $state<Record<ParticipationField, boolean>>({
		signedUp: true,
		couldBuyTicket: true,
		canBuyTicket: true,
		boughtTicket: true,
	});
	type ParticipationPieMetric = Extract<ParticipationField, 'signedUp' | 'boughtTicket'>;
	let participationPieMetric = $state<ParticipationPieMetric>('signedUp');
	let utmEl = $state<HTMLDivElement | null>(null);
	let hoursDistributionEl = $state<HTMLDivElement | null>(null);
	let userHoursDistributionEl = $state<HTMLDivElement | null>(null);

	let homeTab = $state<'users' | 'dau' | 'signups' | 'projects' | 'hours'>('users');

	type SortMode = 'count' | 'date';
	let dauSortMode = $state<SortMode>('count');
	let signupsSortMode = $state<SortMode>('count');

	function sortEventEntries<T extends { count: number; startDate?: string | null }>(
		entries: T[],
		mode: SortMode,
	): T[] {
		const copy = [...entries];
		if (mode === 'count') return copy.sort((a, b) => b.count - a.count);
		// Date mode: ascending by start date. Events without a start date sink
		// to the bottom.
		return copy.sort((a, b) => {
			const aT = a.startDate ? new Date(a.startDate).getTime() : null;
			const bT = b.startDate ? new Date(b.startDate).getTime() : null;
			if (aT === null && bT === null) return 0;
			if (aT === null) return 1;
			if (bT === null) return -1;
			return aT - bT;
		});
	}

	onMount(async () => {
		echartsReady = import('echarts').then((mod) => echarts = mod);
		const me = await ensureUser();
		userRoles = me?.roles ?? [];
		loadStats();
		window.addEventListener('resize', handleResize);
	});

	$effect(() => {
		// Re-render charts when the tab changes so newly-mounted DOM nodes get bound.
		homeTab;
		if (stats) tick().then(() => renderAll());
	});

	onDestroy(() => {
		charts.forEach((c) => c.dispose());
		charts = [];
		if (typeof window !== 'undefined') window.removeEventListener('resize', handleResize);
	});

	function handleResize() {
		charts.forEach((c) => c.resize());
	}

	function formatHours(value: number) {
		return value.toLocaleString(undefined, { maximumFractionDigits: 1 });
	}

	function formatCount(value: number) {
		return value.toLocaleString();
	}

	function formatPercent(value: number) {
		const sign = value >= 0 ? '+' : '';
		return `${sign}${value.toFixed(1)}%`;
	}

	function formatEventDateRange(startIso: string | null | undefined, endIso: string | null | undefined): string {
		if (!startIso && !endIso) return '';
		// Backend stores event dates as DATE columns (no timezone). Format in UTC
		// so a 2026-05-15 stored date doesn't render as May 14 in negative-offset
		// timezones.
		const fmt = (iso: string, includeYear: boolean) =>
			new Date(iso).toLocaleDateString(undefined, {
				month: 'short',
				day: 'numeric',
				year: includeYear ? 'numeric' : undefined,
				timeZone: 'UTC',
			});
		if (startIso && endIso) {
			const start = new Date(startIso);
			const end = new Date(endIso);
			const sameDay =
				start.getUTCFullYear() === end.getUTCFullYear() &&
				start.getUTCMonth() === end.getUTCMonth() &&
				start.getUTCDate() === end.getUTCDate();
			if (sameDay) return fmt(startIso, true);
			const sameYear = start.getUTCFullYear() === end.getUTCFullYear();
			return `${fmt(startIso, !sameYear)} – ${fmt(endIso, true)}`;
		}
		return fmt((startIso ?? endIso) as string, true);
	}

	function isDark() {
		return $theme === 'dark';
	}

	function textColor() {
		return isDark() ? '#e2e8f0' : '#334155';
	}

	function dimColor() {
		return isDark() ? '#94a3b8' : '#64748b';
	}

	function gridColor() {
		return isDark() ? '#334155' : '#e2e8f0';
	}

	function bgColor() {
		return 'transparent';
	}

	async function loadStats(force = false) {
		loading = true;
		error = null;
		try {
			const [statsRes, reviewRes] = await Promise.all([
				// Stats are served from a short-lived backend cache; force=true
				// (the Refresh button) recomputes them server-side.
				api.GET('/api/admin/stats', {
					params: { query: force ? { refresh: true } : {} },
				}),
				api.GET('/api/reviewer/stats'),
			]);
			if (statsRes.error) throw new Error('Failed to fetch stats');
			stats = statsRes.data ?? null;
			reviewStats = reviewRes.data ?? null;
			// Seed the user-hours distribution from the bundled (unscoped) stats.
			// When the user picks an event, we re-fetch the scoped version.
			if (selectedUserHoursEvent === 'all') {
				userHoursDist = reviewStats?.userHoursDistribution ?? null;
			}
			loading = false;
			await Promise.all([tick(), echartsReady]);
			renderAll();
		} catch (err) {
			error = err instanceof Error ? err.message : 'Failed to load stats';
		} finally {
			loading = false;
		}
	}

	function formatTotal(value: number): string {
		return value.toLocaleString(undefined, { maximumFractionDigits: 1 });
	}

	function renderHoursDistribution() {
		const chart = initChart(hoursDistributionEl);
		if (!chart || !reviewStats) return;

		const data = reviewStats.hoursDistribution[hoursDistMode];
		const axisName =
			hoursDistMode === 'approved' ? 'approved hours' : 'tracked hours';
		const barColor =
			hoursDistMode === 'approved'
			? '#16a34a'
				: hoursDistMode === 'shipped'
					? '#f97316'
					: '#3b82f6';

		chart.setOption({
			backgroundColor: bgColor(),
			grid: { left: 45, right: 12, top: 16, bottom: 32 },
			xAxis: {
				type: 'category',
				data: data.map((d) => d.bucket),
				axisLabel: { color: dimColor(), fontSize: 10 },
				axisLine: { lineStyle: { color: gridColor() } },
				axisTick: { show: false },
				name: axisName,
				nameLocation: 'middle',
				nameGap: 26,
				nameTextStyle: { color: dimColor(), fontSize: 10 },
			},
			yAxis: {
				type: 'value',
				axisLabel: { color: dimColor(), fontSize: 10 },
				splitLine: { lineStyle: { color: gridColor(), type: 'dashed' } },
				axisLine: { show: false },
				min: 0,
			},
			tooltip: {
				trigger: 'axis',
				formatter: (params: any) => {
					const p = params[0];
					return `${p.axisValue}h<br/><b>${p.value}</b> projects`;
				},
			},
			series: [
				{
					type: 'bar',
					data: data.map((d) => d.count),
					itemStyle: { color: barColor },
					barWidth: '70%',
				},
			],
		});
	}

	function renderUserHoursDistribution() {
		const chart = initChart(userHoursDistributionEl);
		if (!chart || !userHoursDist) return;

		// Drop the 0 bucket — it's dominated by users with no activity in that
		// mode and would otherwise flatten the rest of the distribution.
		const data = userHoursDist[userHoursDistMode].filter(
			(d) => d.bucket !== '0',
		);
		const axisLabel =
			userHoursDistMode === 'submittedExcludingRejected'
				? 'submitted (excl. rejected)'
				: userHoursDistMode;
		const axisName = `${axisLabel} hours`;
		const barColor =
			userHoursDistMode === 'approved'
			? '#16a34a'
				: userHoursDistMode === 'submitted' ||
				  userHoursDistMode === 'submittedExcludingRejected'
					? '#f97316'
					: '#3b82f6';

		chart.setOption({
			backgroundColor: bgColor(),
			grid: { left: 45, right: 12, top: 16, bottom: 32 },
			xAxis: {
				type: 'category',
				data: data.map((d) => d.bucket),
				axisLabel: { color: dimColor(), fontSize: 10 },
				axisLine: { lineStyle: { color: gridColor() } },
				axisTick: { show: false },
				name: axisName,
				nameLocation: 'middle',
				nameGap: 26,
				nameTextStyle: { color: dimColor(), fontSize: 10 },
			},
			yAxis: {
				type: 'value',
				axisLabel: { color: dimColor(), fontSize: 10 },
				splitLine: { lineStyle: { color: gridColor(), type: 'dashed' } },
				axisLine: { show: false },
				min: 0,
			},
			tooltip: {
				trigger: 'axis',
				formatter: (params: any) => {
					const p = params[0];
					return `${p.axisValue}h<br/><b>${p.value}</b> users`;
				},
			},
			series: [
				{
					type: 'bar',
					data: data.map((d) => d.count),
					itemStyle: { color: barColor },
					barWidth: '70%',
				},
			],
		});
	}

	function initChart(el: HTMLDivElement | null): EChart | null {
		if (!el || !echarts) return null;
		const existing = echarts.getInstanceByDom(el);
		if (existing) existing.dispose();
		const chart = echarts.init(el, undefined, { renderer: 'canvas' });
		charts.push(chart);
		return chart;
	}

	function renderAll() {
		if (!stats || !echarts) return;
		// Dispose old charts
		charts.forEach((c) => c.dispose());
		charts = [];

		renderFunnel();
		renderLineChart(userGrowthEl, stats.historical.newSignups, '#3b82f6', 'rgba(59,130,246,0.15)');
		renderLineChart(dauEl, stats.historical.dau, '#3b82f6', 'rgba(59,130,246,0.15)');
		renderLineChart(dailyHoursEl, stats.historical.dailyHoursLogged, '#22c55e', 'rgba(34,197,94,0.15)', 'h');
		renderLineChart(dailySubmissionsEl, stats.historical.dailySubmissionsLogged, '#f59e0b', 'rgba(245,158,11,0.15)');
		renderLineChart(signupsEl, stats.historical.newSignups, '#22c55e', 'rgba(34,197,94,0.15)');
		renderSignupQualificationChart();
		renderSignupMap();
		renderParticipationCountryPie();
		renderUtmChart();
		renderHoursDistribution();
		renderUserHoursDistribution();
	}

	function renderFunnel() {
		if (!funnelEl || !stats) return;
		funnelEl.innerHTML = '';

		// "all" uses the global aggregate; otherwise use the per-event slice (or
		// empty zeros if the event has no pinners yet).
		const perEvent = stats.funnel.perEvent ?? [];
		const eventEntry =
			selectedFunnelEvent !== 'all'
				? perEvent.find((e) => e.slug === selectedFunnelEvent)
				: undefined;
		const funnel = eventEntry ?? stats.funnel;
		const total = funnel.totalUsers || 1;

		const stages = [
			{ value: funnel.totalUsers, name: 'Total Users' },
			{ value: funnel.hasHackatime, name: 'Has Hackatime\nAccount' },
			{ value: funnel.createdProject, name: 'Created\nProject' },
			{ value: funnel.linkedHackatimeProject, name: 'Linked Hackatime\nProject' },
			{ value: funnel.project10PlusHours, name: '10+ Hackatime\nHours' },
			{ value: funnel.atLeast1Submission, name: 'At Least 1\nSubmission' },
			{ value: funnel.submitted10PlusHours, name: 'Submitted 10+\nHours' },
			{ value: funnel.atLeast1ApprovedHour, name: 'At Least 1\nApproved Hour' },
			{ value: funnel.approved10Plus, name: '10+ Approved\nHours' },
			{ value: funnel.canBuyTicket, name: 'Can Buy\nTicket' },
			{ value: funnel.boughtTicket, name: 'Bought\nTicket' },
			{ value: funnel.approved60Plus, name: '60+ Approved\nHours' },
		];

		const w = funnelEl.clientWidth;
		const h = funnelEl.clientHeight || 420;
		const dark = isDark();
		const fill = '#3b82f6';
		const labelColor = dark ? '#e2e8f0' : '#334155';
		const dimLabel = dark ? '#94a3b8' : '#64748b';

		const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
		svg.setAttribute('width', String(w));
		svg.setAttribute('height', String(h));
		svg.style.display = 'block';
		funnelEl.appendChild(svg);

		const n = stages.length;
		const headerH = 40;
		const footerH = 44;
		const bodyTop = headerH;
		const bodyBottom = h - footerH;
		const bodyH = bodyBottom - bodyTop;
		const midY = bodyTop + bodyH / 2;
		const maxHalfH = bodyH / 2;
		const colW = w / n;
		const minHalfH = 2;

		// Compute half-heights for each stage
		const halfHeights = stages.map((s) => {
			const ratio = total > 0 ? s.value / total : 0;
			return Math.max(minHalfH, ratio * maxHalfH);
		});

		// Draw filled polygon connecting all stages
		const topPoints: string[] = [];
		const bottomPoints: string[] = [];
		for (let i = 0; i < n; i++) {
			const cx = colW * i + colW / 2;
			topPoints.push(`${cx},${midY - halfHeights[i]}`);
			bottomPoints.push(`${cx},${midY + halfHeights[i]}`);
		}
		const polyPoints = [...topPoints, ...bottomPoints.reverse()].join(' ');
		const polygon = document.createElementNS('http://www.w3.org/2000/svg', 'polygon');
		polygon.setAttribute('points', polyPoints);
		polygon.setAttribute('fill', fill);
		polygon.setAttribute('opacity', '0.85');
		svg.appendChild(polygon);

		// Draw stage divider lines, header labels, footer labels
		for (let i = 0; i < n; i++) {
			const cx = colW * i + colW / 2;
			const leftX = colW * i;
			const pct = total > 0 ? (stages[i].value / total * 100).toFixed(2) : '0.00';

			// Vertical divider lines (except first)
			if (i > 0) {
				const line = document.createElementNS('http://www.w3.org/2000/svg', 'line');
				line.setAttribute('x1', String(leftX));
				line.setAttribute('y1', String(bodyTop));
				line.setAttribute('x2', String(leftX));
				line.setAttribute('y2', String(bodyBottom));
				line.setAttribute('stroke', dark ? '#475569' : '#cbd5e1');
				line.setAttribute('stroke-width', '1');
				line.setAttribute('stroke-dasharray', '3,3');
				line.setAttribute('opacity', '0.5');
				svg.appendChild(line);
			}

			// Header: stage name
			const headerLines = stages[i].name.split('\n');
			for (let li = 0; li < headerLines.length; li++) {
				const text = document.createElementNS('http://www.w3.org/2000/svg', 'text');
				text.setAttribute('x', String(cx));
				text.setAttribute('y', String(8 + li * 14));
				text.setAttribute('text-anchor', 'middle');
				text.setAttribute('dominant-baseline', 'hanging');
				text.setAttribute('fill', labelColor);
				text.setAttribute('font-size', '11');
				text.setAttribute('font-weight', '600');
				text.textContent = headerLines[li];
				svg.appendChild(text);
			}

			// Footer: percentage
			const pctText = document.createElementNS('http://www.w3.org/2000/svg', 'text');
			pctText.setAttribute('x', String(cx));
			pctText.setAttribute('y', String(bodyBottom + 14));
			pctText.setAttribute('text-anchor', 'middle');
			pctText.setAttribute('fill', dimLabel);
			pctText.setAttribute('font-size', '11');
			pctText.textContent = `${pct} %`;
			svg.appendChild(pctText);

			// Footer: count
			const countText = document.createElementNS('http://www.w3.org/2000/svg', 'text');
			countText.setAttribute('x', String(cx));
			countText.setAttribute('y', String(bodyBottom + 30));
			countText.setAttribute('text-anchor', 'middle');
			countText.setAttribute('fill', labelColor);
			countText.setAttribute('font-size', '12');
			countText.setAttribute('font-weight', '700');
			countText.textContent = stages[i].value.toLocaleString();
			svg.appendChild(countText);
		}

		// Y-axis label (left side)
		const yLabel = document.createElementNS('http://www.w3.org/2000/svg', 'text');
		yLabel.setAttribute('x', String(4));
		yLabel.setAttribute('y', String(midY));
		yLabel.setAttribute('text-anchor', 'start');
		yLabel.setAttribute('dominant-baseline', 'middle');
		yLabel.setAttribute('fill', dimLabel);
		yLabel.setAttribute('font-size', '11');
		yLabel.textContent = String(total);
		svg.appendChild(yLabel);

		const ySubLabel = document.createElementNS('http://www.w3.org/2000/svg', 'text');
		ySubLabel.setAttribute('x', String(4));
		ySubLabel.setAttribute('y', String(midY + 14));
		ySubLabel.setAttribute('text-anchor', 'start');
		ySubLabel.setAttribute('dominant-baseline', 'middle');
		ySubLabel.setAttribute('fill', dimLabel);
		ySubLabel.setAttribute('font-size', '10');
		ySubLabel.textContent = 'user_count';
		svg.appendChild(ySubLabel);
	}

	function renderLineChart(
		el: HTMLDivElement | null,
		data: DataPoint[],
		color: string,
		areaColor: string,
		suffix = '',
	) {
		const chart = initChart(el);
		if (!chart) return;

		const hasData = data && data.length > 0;
		const emptyLabels = Array.from({ length: 30 }, (_, i) => {
			const d = new Date();
			d.setDate(d.getDate() - 29 + i);
			return `${String(d.getMonth() + 1).padStart(2, '0')}/${String(d.getDate()).padStart(2, '0')}`;
		});

		chart.setOption({
			backgroundColor: bgColor(),
			grid: { left: 45, right: 12, top: 10, bottom: 24 },
			xAxis: {
				type: 'category',
				data: hasData ? data.map((d) => d.date.slice(5)) : emptyLabels,
				axisLabel: { color: dimColor(), fontSize: 10 },
				axisLine: { lineStyle: { color: gridColor() } },
				axisTick: { show: false },
			},
			yAxis: {
				type: 'value',
				axisLabel: { color: dimColor(), fontSize: 10, formatter: `{value}${suffix}` },
				splitLine: { lineStyle: { color: gridColor(), type: 'dashed' } },
				axisLine: { show: false },
				min: 0,
				max: hasData ? undefined : 100,
			},
			tooltip: hasData ? {
				trigger: 'axis',
				formatter: (params: any) => {
					const p = params[0];
					return `${p.axisValue}<br/>${p.value}${suffix}`;
				},
			} : { show: false },
			series: [{
				type: 'line',
				data: hasData ? data.map((d) => d.value) : [],
				smooth: true,
				symbol: 'circle',
				symbolSize: 5,
				lineStyle: { color, width: 2 },
				itemStyle: { color },
				areaStyle: { color: areaColor },
			}],
		});
	}

	// ISO 3166-1 alpha-2 → Natural Earth country name (matches world-atlas
	// `properties.name`). Covers the codes most likely to appear in user data;
	// unknown codes pass through unchanged so the GeoJSON's own name still
	// works for full names like "United States".
	const COUNTRY_NAME_BY_CODE: Record<string, string> = {
		AE: 'United Arab Emirates', AF: 'Afghanistan', AL: 'Albania', AM: 'Armenia',
		AO: 'Angola', AR: 'Argentina', AT: 'Austria', AU: 'Australia',
		AZ: 'Azerbaijan', BA: 'Bosnia and Herz.', BD: 'Bangladesh', BE: 'Belgium',
		BG: 'Bulgaria', BH: 'Bahrain', BJ: 'Benin', BO: 'Bolivia',
		BR: 'Brazil', BW: 'Botswana', BY: 'Belarus', CA: 'Canada',
		CD: 'Dem. Rep. Congo', CF: 'Central African Rep.', CG: 'Congo', CH: 'Switzerland',
		CI: "Côte d'Ivoire", CL: 'Chile', CM: 'Cameroon', CN: 'China',
		CO: 'Colombia', CR: 'Costa Rica', CU: 'Cuba', CY: 'Cyprus',
		CZ: 'Czechia', DE: 'Germany', DK: 'Denmark', DO: 'Dominican Rep.',
		DZ: 'Algeria', EC: 'Ecuador', EE: 'Estonia', EG: 'Egypt',
		ER: 'Eritrea', ES: 'Spain', ET: 'Ethiopia', FI: 'Finland',
		FR: 'France', GA: 'Gabon', GB: 'United Kingdom', GE: 'Georgia',
		GH: 'Ghana', GN: 'Guinea', GR: 'Greece', GT: 'Guatemala',
		HK: 'Hong Kong', HN: 'Honduras', HR: 'Croatia', HT: 'Haiti',
		HU: 'Hungary', ID: 'Indonesia', IE: 'Ireland', IL: 'Israel',
		IN: 'India', IQ: 'Iraq', IR: 'Iran', IS: 'Iceland',
		IT: 'Italy', JM: 'Jamaica', JO: 'Jordan', JP: 'Japan',
		KE: 'Kenya', KG: 'Kyrgyzstan', KH: 'Cambodia', KP: 'North Korea',
		KR: 'South Korea', KW: 'Kuwait', KZ: 'Kazakhstan', LA: 'Laos',
		LB: 'Lebanon', LK: 'Sri Lanka', LT: 'Lithuania', LU: 'Luxembourg',
		LV: 'Latvia', LY: 'Libya', MA: 'Morocco', MD: 'Moldova',
		ME: 'Montenegro', MG: 'Madagascar', MK: 'North Macedonia', ML: 'Mali',
		MM: 'Myanmar', MN: 'Mongolia', MR: 'Mauritania', MT: 'Malta',
		MU: 'Mauritius', MW: 'Malawi', MX: 'Mexico', MY: 'Malaysia',
		MZ: 'Mozambique', NA: 'Namibia', NE: 'Niger', NG: 'Nigeria',
		NI: 'Nicaragua', NL: 'Netherlands', NO: 'Norway', NP: 'Nepal',
		NZ: 'New Zealand', OM: 'Oman', PA: 'Panama', PE: 'Peru',
		PG: 'Papua New Guinea', PH: 'Philippines', PK: 'Pakistan', PL: 'Poland',
		PR: 'Puerto Rico', PT: 'Portugal', PY: 'Paraguay', QA: 'Qatar',
		RO: 'Romania', RS: 'Serbia', RU: 'Russia', RW: 'Rwanda',
		SA: 'Saudi Arabia', SD: 'Sudan', SE: 'Sweden', SG: 'Singapore',
		SI: 'Slovenia', SK: 'Slovakia', SL: 'Sierra Leone', SN: 'Senegal',
		SO: 'Somalia', SR: 'Suriname', SS: 'S. Sudan', SV: 'El Salvador',
		SY: 'Syria', SZ: 'eSwatini', TD: 'Chad', TG: 'Togo',
		TH: 'Thailand', TJ: 'Tajikistan', TM: 'Turkmenistan', TN: 'Tunisia',
		TR: 'Turkey', TT: 'Trinidad and Tobago', TW: 'Taiwan', TZ: 'Tanzania',
		UA: 'Ukraine', UG: 'Uganda', US: 'United States of America', UY: 'Uruguay',
		UZ: 'Uzbekistan', VE: 'Venezuela', VN: 'Vietnam', YE: 'Yemen',
		ZA: 'South Africa', ZM: 'Zambia', ZW: 'Zimbabwe',
	};

	function normalizeCountry(value: string): string {
		const trimmed = value.trim();
		const upper = trimmed.toUpperCase();
		return COUNTRY_NAME_BY_CODE[upper] ?? trimmed;
	}

	async function ensureWorldMap() {
		if (worldMapRegistered) return;
		const [topojson, worldData, antimeridianCutMod] = await Promise.all([
			import('topojson-client'),
			import('world-atlas/countries-110m.json'),
			// @ts-expect-error — package ships no type declarations.
			import('geojson-antimeridian-cut'),
		]);
		const data = (worldData as any).default ?? worldData;
		const geo = topojson.feature(data, data.objects.countries) as any;
		const antimeridianCut = (antimeridianCutMod as any).default ?? antimeridianCutMod as any;

		for (const feature of geo.features) {
			try {
				feature.geometry = antimeridianCut(feature.geometry);
			} catch {
				/* leave as-is if the cut fails */
			}
			if (feature.properties?.name) validCountryNames.add(feature.properties.name);
		}
		echarts.registerMap('world', geo);
		worldMapRegistered = true;
	}

	async function renderSignupMap() {
		if (!signupMapEl || !stats) return;
		await ensureWorldMap();

		const chart = initChart(signupMapEl);
		if (!chart) return;

		const dark = isDark();
		const routes = selectedEventFilter === 'all'
			? stats.signups.routes
			: stats.signups.routes.filter((r) => r.eventTitle === selectedEventFilter);

		const originCounts = new Map<string, number>();
		const eventCountries = new Map<string, { titles: Set<string>; total: number }>();
		const unmatchedOrigin = new Set<string>();
		const unmatchedEvent = new Set<string>();
		for (const route of routes) {
			const origin = normalizeCountry(route.originCountry);
			if (!validCountryNames.has(origin)) unmatchedOrigin.add(route.originCountry);
			originCounts.set(origin, (originCounts.get(origin) ?? 0) + route.count);

			if (route.eventCountry) {
				const eventName = normalizeCountry(route.eventCountry);
				if (!validCountryNames.has(eventName)) unmatchedEvent.add(route.eventCountry);
				const ev = eventCountries.get(eventName) ?? { titles: new Set<string>(), total: 0 };
				ev.titles.add(route.eventTitle);
				ev.total += route.count;
				eventCountries.set(eventName, ev);
			}
		}
		unmatchedOriginCountries = [...unmatchedOrigin].sort();
		unmatchedEventCountries = [...unmatchedEvent].sort();

		const choroplethData = [...originCounts].map(([name, value]) => ({ name, value }));
		const maxCount = choroplethData.reduce((m, d) => Math.max(m, d.value), 1);

		// Highlight event-host countries with a regions override (orange).
		const eventRegionStyle = dark
			? { areaColor: '#ea580c', borderColor: '#fb923c' }
			: { areaColor: '#fb923c', borderColor: '#ea580c' };
		const regions = [...eventCountries].map(([name]) => ({
			name,
			itemStyle: eventRegionStyle,
			emphasis: { itemStyle: eventRegionStyle },
		}));

		chart.setOption({
			backgroundColor: bgColor(),
			tooltip: {
				trigger: 'item',
				formatter: (p: any) => {
					const ev = eventCountries.get(p.name);
					const origin = originCounts.get(p.name) ?? 0;
					const lines = [`<b>${p.name}</b>`];
					if (origin > 0) {
						lines.push(`Signups originating: ${origin}`);
					}
					if (ev) {
						lines.push(
							`Hosts ${ev.titles.size} event${ev.titles.size === 1 ? '' : 's'} (${ev.total} attendee${ev.total === 1 ? '' : 's'})`,
						);
					}
					return origin > 0 || ev ? lines.join('<br/>') : `<b>${p.name}</b><br/>No signups`;
				},
			},
			visualMap: {
				left: 12,
				bottom: 12,
				min: 0,
				max: maxCount,
				calculable: false,
				orient: 'horizontal',
				// Neutral gray → green so the choropleth doesn't fight with the
				// blue accents used elsewhere on the dashboard.
				inRange: {
					color: dark
						? ['#1e293b', '#16a34a', '#86efac']
						: ['#f1f5f9', '#22c55e', '#15803d'],
				},
				textStyle: { color: dimColor(), fontSize: 10 },
				text: ['Many', 'Few'],
				itemWidth: 10,
				itemHeight: 80,
			},
			series: [
				{
					type: 'map',
					map: 'world',
					roam: true,
					data: choroplethData,
					regions,
					itemStyle: {
						areaColor: dark ? '#0f172a' : '#f8fafc',
						borderColor: dark ? '#334155' : '#cbd5e1',
						borderWidth: 0.5,
					},
					emphasis: {
						label: { show: false },
						itemStyle: { areaColor: dark ? '#475569' : '#cbd5e1' },
					},
					select: { disabled: true },
					label: { show: false },
				},
			],
		});
	}

	function renderSignupQualificationChart() {
		if (!stats || !stats.signups.qualification?.length) return;
		const chart = initChart(signupQualificationEl);
		if (!chart) return;

		const data = stats.signups.qualification;
		const dark = isDark();
		const includePending = canBuyTicketMode === 'approvedPlusPending';
		const canBuyOf = (d: (typeof data)[number]) =>
			includePending ? d.canBuyTicketWithPending : d.canBuyTicket;
		// Pick the engaged definition that keeps the funnel nested:
		//   - approved-only mode: ≥1 approved hour (legacy)
		//   - approved+pending mode: tracked any hour (umbrella over CouldBuy,
		//     which can include users with zero approved hours)
		const engagedOf = (d: (typeof data)[number]) =>
			includePending ? d.engagedTracked : d.engaged;
		const engagedLabel = includePending
			? 'Engaged (tracked any hour)'
			: 'Engaged (≥1h approved)';
		const canBuyLabel = includePending
			? 'Can Buy Ticket (approved + pending)'
			: 'Can Buy Ticket';
		const couldBuyLabel = 'Could Buy Ticket (tracked − rejected)';

		// Funnel per event, stacked outward from the smallest. When the
		// approved+pending toggle is on we also surface a "Could Buy" envelope
		// (most permissive: tracked + approved + pending − rejected). The
		// segments are clamped to ≥0 so non-nested filters degrade gracefully —
		// e.g. couldBuy > engaged just zeroes the engagedOnly slice instead of
		// going negative.
		const boughtColor = dark ? '#15803d' : '#166534';
		const canBuyColor = dark ? '#3b82f6' : '#2563eb';
		const couldBuyColor = dark ? '#7c3aed' : '#6d28d9';
		const engagedColor = dark ? '#22c55e' : '#16a34a';

		const boughtData = data.map((d) => d.boughtTicket);
		const canBuyOnlyData = data.map((d) => Math.max(0, canBuyOf(d) - d.boughtTicket));
		const couldBuyOnlyData = data.map((d) =>
			includePending ? Math.max(0, d.couldBuyTicket - canBuyOf(d)) : 0,
		);
		const engagedOnlyData = data.map((d) => {
			const outerCanBuy = includePending
				? Math.max(canBuyOf(d), d.couldBuyTicket)
				: canBuyOf(d);
			return Math.max(0, engagedOf(d) - outerCanBuy);
		});

		const segmentLabel = (value: number, total: number) => {
			if (!value || !total) return '';
			const pct = value / total * 100;
			return pct >= 8 ? `${value} (${pct.toFixed(0)}%)` : '';
		};

		chart.setOption({
			backgroundColor: bgColor(),
			grid: { left: 140, right: 80, top: 32, bottom: 8 },
			legend: {
				top: 0,
				textStyle: { color: dimColor(), fontSize: 10 },
				itemWidth: 14,
				itemHeight: 8,
				data: includePending
					? ['Bought Ticket', canBuyLabel, couldBuyLabel, engagedLabel]
					: ['Bought Ticket', canBuyLabel, engagedLabel],
			},
			xAxis: {
				type: 'value',
				axisLabel: { color: dimColor(), fontSize: 10 },
				splitLine: { lineStyle: { color: gridColor(), type: 'dashed' } },
				axisLine: { show: false },
			},
			yAxis: {
				type: 'category',
				data: data.map((d) => d.title),
				axisLabel: { color: textColor(), fontSize: 11 },
				axisLine: { lineStyle: { color: gridColor() } },
				axisTick: { show: false },
				inverse: true,
			},
			tooltip: {
				trigger: 'axis',
				axisPointer: { type: 'shadow' },
				formatter: (params: any) => {
					const idx = params[0].dataIndex;
					const d = data[idx];
					const pct = (n: number) => d.signedUp ? (n / d.signedUp * 100).toFixed(1) : '0.0';
					// Report each drawn segment's own (subtracted) value so the
					// numbers match the stacked bar widths, not the cumulative
					// nested totals. Outermost segment first, reading top-down
					// like the funnel.
					let out = `<b>${d.title}</b><br/>`
						+ `Signed up: ${d.signedUp} (100%)<br/>`;
					for (const p of [...params].reverse()) {
						const v = p.value ?? 0;
						out += `${p.marker}${p.seriesName}: ${v} (${pct(v)}%)<br/>`;
					}
					return out;
				},
			},
			series: [
				{
					name: 'Bought Ticket',
					type: 'bar',
					stack: 'qualification',
					data: boughtData,
					barWidth: 22,
					itemStyle: { color: boughtColor },
					label: {
						show: true,
						position: 'inside',
						color: '#fff',
						fontSize: 10,
						fontWeight: 600,
						formatter: (p: any) => segmentLabel(p.value, data[p.dataIndex].signedUp),
					},
				},
				{
					name: canBuyLabel,
					type: 'bar',
					stack: 'qualification',
					data: canBuyOnlyData,
					barWidth: 22,
					itemStyle: { color: canBuyColor },
					label: {
						show: true,
						position: 'inside',
						color: '#fff',
						fontSize: 10,
						fontWeight: 600,
						formatter: (p: any) => segmentLabel(p.value, data[p.dataIndex].signedUp),
					},
				},
				...includePending
					? [
						{
							name: couldBuyLabel,
							type: 'bar' as const,
							stack: 'qualification',
							data: couldBuyOnlyData,
							barWidth: 22,
							itemStyle: { color: couldBuyColor },
							label: {
								show: true,
								position: 'inside' as const,
								color: '#fff',
								fontSize: 10,
								fontWeight: 600,
									formatter: (p: any) =>
										segmentLabel(p.value, data[p.dataIndex].signedUp),
								},
							},
					]
					: [],
				{
					name: engagedLabel,
					type: 'bar',
					stack: 'qualification',
					data: engagedOnlyData,
					barWidth: 22,
					itemStyle: {
						color: engagedColor,
						borderRadius: [0, 3, 3, 0],
					},
					label: {
						show: true,
						position: 'inside',
						color: '#fff',
						fontSize: 10,
						fontWeight: 600,
						formatter: (p: any) => segmentLabel(p.value, data[p.dataIndex].signedUp),
					},
				},
			],
		});
	}

	// Backend returns one row per (country, event). When "all events" is
	// selected we sum across events per country; otherwise we keep only rows
	// for the selected event slug.
	const participationByCountrySorted = $derived.by(() => {
		if (!stats) return [];
		const rows = (stats.signups as any).participationByCountry as Array<{
			country: string;
			eventSlug: string;
			signedUp: number;
			couldBuyTicket: number;
			canBuyTicket: number;
			boughtTicket: number;
		}>;
		const filtered =
			selectedParticipationEvent === 'all'
				? rows
				: rows.filter((r) => r.eventSlug === selectedParticipationEvent);
		const byCountry = new Map<
			string,
			{
				country: string;
				signedUp: number;
				couldBuyTicket: number;
				canBuyTicket: number;
				boughtTicket: number;
			}
		>();
		for (const r of filtered) {
			const agg = byCountry.get(r.country) ?? {
				country: r.country,
				signedUp: 0,
				couldBuyTicket: 0,
				canBuyTicket: 0,
				boughtTicket: 0,
			};
			agg.signedUp += r.signedUp;
			agg.couldBuyTicket += r.couldBuyTicket;
			agg.canBuyTicket += r.canBuyTicket;
			agg.boughtTicket += r.boughtTicket;
			byCountry.set(r.country, agg);
		}
		return [...byCountry.values()].sort(
			(a, b) => b[participationPieMetric] - a[participationPieMetric],
		);
	});

	function renderParticipationCountryPie() {
		if (!participationCountryPieEl) return;
		const field = participationPieMetric;
		const chart = initChart(participationCountryPieEl);
		if (!chart) return;
		const dark = isDark();

		const rows = participationByCountrySorted as Array<{
			country: string;
			signedUp: number;
			couldBuyTicket: number;
			canBuyTicket: number;
			boughtTicket: number;
		}>;
		// Collapse the long tail so the legend stays readable on small dashboards.
		const TOP_N = 8;
		const top = rows.slice(0, TOP_N).filter((r) => r[field] > 0);
		const rest = rows.slice(TOP_N).reduce((sum, r) => sum + r[field], 0);
		const data = [
			...top.map((r) => ({ name: r.country, value: r[field] })),
			...rest > 0 ? [{ name: 'Other', value: rest }] : []
		];
		const total = rows.reduce((sum, r) => sum + r[field], 0);

		chart.setOption({
			backgroundColor: bgColor(),
			tooltip: {
				trigger: 'item',
				formatter: (p: any) => {
					const pct = total ? (p.value / total * 100).toFixed(1) : '0.0';
					return `<b>${p.name}</b><br/>${participationFieldMeta[field].label}: ${p.value} (${pct}%)`;
				},
			},
			legend: {
				type: 'scroll',
				orient: 'vertical',
				right: 0,
				top: 'middle',
				textStyle: { color: dimColor(), fontSize: 10 },
				itemWidth: 10,
				itemHeight: 8,
			},
			series: [
				{
					type: 'pie',
					radius: ['38%', '68%'],
					center: ['35%', '50%'],
					avoidLabelOverlap: true,
					itemStyle: {
						borderColor: dark ? '#0f172a' : '#ffffff',
						borderWidth: 1,
					},
					label: { show: false },
					labelLine: { show: false },
					data,
				},
			],
		});
	}

	function renderUtmChart() {
		if (!stats || stats.utm.sources.length === 0) return;
		const chart = initChart(utmEl);
		if (!chart) return;

		const data = stats.utm.sources;
		const dark = isDark();

		const shippedColor = dark ? '#6d28d9' : '#6d28d9';
		const onboardedColor = dark ? '#a78bfa' : '#a78bfa';
		const remainderColor = dark ? '#475569' : '#e2e8f0';

		const shippedData = data.map((d) => d.shipped10HoursCount);
		const onboardedOnlyData = data.map((d) =>
			Math.max(0, d.onboardedCount - d.shipped10HoursCount),
		);
		const notOnboardedData = data.map((d) => Math.max(0, d.count - d.onboardedCount));

		const segmentLabel = (value: number, total: number) => {
			if (!value || !total) return '';
			const pct = value / total * 100;
			return pct >= 8 ? `${value} (${pct.toFixed(0)}%)` : '';
		};

		chart.setOption({
			backgroundColor: bgColor(),
			grid: { left: 120, right: 60, top: 32, bottom: 8 },
			legend: {
				top: 0,
				textStyle: { color: dimColor(), fontSize: 10 },
				itemWidth: 14,
				itemHeight: 8,
				data: ['Shipped 10+ hrs', 'Onboarded', 'Not onboarded'],
			},
			xAxis: {
				type: 'value',
				axisLabel: { color: dimColor(), fontSize: 10 },
				splitLine: { lineStyle: { color: gridColor(), type: 'dashed' } },
				axisLine: { show: false },
			},
			yAxis: {
				type: 'category',
				data: data.map((d) => d.source),
				axisLabel: { color: textColor(), fontSize: 11 },
				axisLine: { lineStyle: { color: gridColor() } },
				axisTick: { show: false },
				inverse: true,
			},
			tooltip: {
				trigger: 'axis',
				axisPointer: { type: 'shadow' },
				formatter: (params: any) => {
					const idx = params[0].dataIndex;
					const d = data[idx];
					const onboardedPct = d.count ? (d.onboardedCount / d.count * 100).toFixed(1) : '0.0';
					const shippedPct = d.count
						? (d.shipped10HoursCount / d.count * 100).toFixed(1)
						: '0.0';
					return `<b>${escapeHtml(d.source)}</b><br/>` + `Total: ${d.count}<br/>` + `Onboarded: ${d.onboardedCount} (${onboardedPct}%)<br/>` + `Shipped 10+ hrs: ${d.shipped10HoursCount} (${shippedPct}%)`;
				}
			},
			series: [
				{
					name: 'Shipped 10+ hrs',
					type: 'bar',
					stack: 'utm',
					data: shippedData,
					barWidth: 22,
					itemStyle: { color: shippedColor },
					label: {
						show: true,
						position: 'inside',
						color: '#fff',
						fontSize: 10,
						fontWeight: 600,
						formatter: (p: any) => segmentLabel(p.value, data[p.dataIndex].count),
					},
				},
				{
					name: 'Onboarded',
					type: 'bar',
					stack: 'utm',
					data: onboardedOnlyData,
					barWidth: 22,
					itemStyle: { color: onboardedColor },
					label: {
						show: true,
						position: 'inside',
						color: '#fff',
						fontSize: 10,
						fontWeight: 600,
						formatter: (p: any) => segmentLabel(p.value, data[p.dataIndex].count),
					},
				},
				{
					name: 'Not onboarded',
					type: 'bar',
					stack: 'utm',
					data: notOnboardedData,
					barWidth: 22,
					itemStyle: {
						color: remainderColor,
						borderRadius: [0, 3, 3, 0],
					},
					label: {
						show: true,
						position: 'right',
						color: dimColor(),
						fontSize: 11,
						formatter: (p: any) => String(data[p.dataIndex].count),
					},
				},
			],
		});
	}

	// Re-render on theme change
	$effect(() => {
		$theme;
		if (stats) tick().then(() => renderAll());
	});

	// Re-render only the hours distribution chart when its mode changes.
	$effect(() => {
		hoursDistMode;
		if (reviewStats) tick().then(() => renderHoursDistribution());
	});

	// Re-render only the user hours distribution chart when its mode changes
	// or when the per-event-scoped data finishes loading.
	$effect(() => {
		userHoursDistMode;
		userHoursDist;
		if (userHoursDist) tick().then(() => renderUserHoursDistribution());
	});

	// Re-render only the qualification funnel chart when its mode toggles.
	$effect(() => {
		canBuyTicketMode;
		if (stats) tick().then(() => renderSignupQualificationChart());
	});

	// Fetch the event-scoped user-hours distribution when the selector changes.
	// 'all' uses the unscoped bundle from reviewStats — no extra call needed.
	$effect(() => {
		const slug = selectedUserHoursEvent;
		if (!reviewStats) return;
		if (slug === 'all') {
			userHoursDist = reviewStats.userHoursDistribution;
			return;
		}
		userHoursLoading = true;
		api
			.GET('/api/reviewer/stats/user-hours-distribution', {
				params: { query: { event: slug } },
			})
			.then(({ data }) => {
				// Guard against stale responses if the user has already changed
				// the selection again before this resolves.
				if (selectedUserHoursEvent === slug) {
					userHoursDist = data ?? null;
				}
			})
			.finally(() => {
				if (selectedUserHoursEvent === slug) userHoursLoading = false;
			});
	});

	// Re-render the map when the event filter changes (cheap — only the map).
	$effect(() => {
		selectedEventFilter;
		if (stats) tick().then(() => renderSignupMap());
	});

	// Re-render the participation pie when its metric or event filter changes.
	$effect(() => {
		participationPieMetric;
		selectedParticipationEvent;
		if (stats) tick().then(() => renderParticipationCountryPie());
	});

	// Re-render only the funnel when its event filter changes.
	$effect(() => {
		selectedFunnelEvent;
		if (stats) tick().then(() => renderFunnel());
	});

	const eventFilterOptions = $derived(
		stats ? stats.signups.perEvent.map((e) => e.title) : [],
	);

	const participationEventOptions = $derived(
		stats ? stats.signups.perEvent.map((e) => ({ slug: e.slug, title: e.title })) : [],
	);

	// Backend exposes a fresh `stats.projects` field with hackatime-link counts.
	// Cast via `any` so this still typechecks before `bun --filter admin generate:api`
	// regenerates the schema.
	const projectCounts = $derived<
		{ 
			total: number;
			withHackatime: number;
			withoutHackatime: number
		 } |
		null>(stats ? (stats as any).projects ?? null : null);

	const funnelEventOptions = $derived(
		stats ? (stats.funnel.perEvent ?? []).map((e) => ({ slug: e.slug, title: e.title })) : [],
	);
</script>

<!-- Program Header -->
<div class="relative h-[160px] w-full overflow-hidden bg-ds-banner">
	<div
		class="pointer-events-none absolute -inset-x-full -inset-y-[200%] -rotate-[19.5deg] opacity-15"
		class:invert={$theme === 'dark'}
		style="background-image: url('{resolve('')}/content/bg-pattern.svg'); background-size: 1000px 1000px; background-repeat: repeat;"
	></div>
	<img
		src="{resolve('')}/logos/horizons.svg"
		alt="Horizons"
		class="absolute bottom-[25px] left-[24px] h-[45px] w-auto"
		class:invert={$theme === 'dark'}
	/>
</div>

<div class="p-6">
	<div class="mx-auto max-w-6xl space-y-8">
		{#if hasRole(userRoles, 'admin', 'reviewer')}
			<div class="flex justify-end">
				<a
					href="{resolve('')}/review/stats"
					class="inline-flex items-center gap-2 rounded-md border border-ds-border bg-ds-surface px-4 py-2 text-sm font-medium text-ds-text no-underline shadow-[var(--color-ds-shadow)] transition-colors hover:border-ds-accent hover:text-ds-accent"
				>
					Review Stats
				</a>
			</div>
		{/if}
		{#if loading}
			<div class="flex items-center justify-center h-64 text-ds-text-secondary">
				<p>Loading stats...</p>
			</div>
		{:else if error}
			<div class="flex flex-col items-center justify-center h-64 gap-2">
				<p class="text-ds-red">{error}</p>
				<Button onclick={() => loadStats()}>Retry</Button>
			</div>
		{:else if stats}
			<div class="flex gap-1.5 border-b border-ds-border">
				<button
					class="px-4 py-2 text-[12px] font-medium cursor-pointer transition-all duration-150 border-b-2 {homeTab === 'users'
						? 'border-ds-accent text-ds-accent'
						: 'border-transparent text-ds-text-secondary hover:text-ds-text'}"
					onclick={() => homeTab = 'users'}
				>Users</button>
				<button
					class="px-4 py-2 text-[12px] font-medium cursor-pointer transition-all duration-150 border-b-2 {homeTab === 'dau'
						? 'border-ds-accent text-ds-accent'
						: 'border-transparent text-ds-text-secondary hover:text-ds-text'}"
					onclick={() => homeTab = 'dau'}
				>DAU</button>
				<button
					class="px-4 py-2 text-[12px] font-medium cursor-pointer transition-all duration-150 border-b-2 {homeTab === 'signups'
						? 'border-ds-accent text-ds-accent'
						: 'border-transparent text-ds-text-secondary hover:text-ds-text'}"
					onclick={() => homeTab = 'signups'}
				>Signups</button>
				<button
					class="px-4 py-2 text-[12px] font-medium cursor-pointer transition-all duration-150 border-b-2 {homeTab === 'projects'
						? 'border-ds-accent text-ds-accent'
						: 'border-transparent text-ds-text-secondary hover:text-ds-text'}"
					onclick={() => homeTab = 'projects'}
				>Projects</button>
				<button
					class="px-4 py-2 text-[12px] font-medium cursor-pointer transition-all duration-150 border-b-2 {homeTab === 'hours'
						? 'border-ds-accent text-ds-accent'
						: 'border-transparent text-ds-text-secondary hover:text-ds-text'}"
					onclick={() => homeTab = 'hours'}
				>Hours</button>
			</div>

			{#if homeTab === 'users'}
				<!-- 1. User Funnel -->
				<section>
				<div class="mb-3 flex items-center justify-between gap-2">
					<h2 class="text-xs font-semibold uppercase tracking-wide text-ds-text-secondary">User Funnel</h2>
						{#if funnelEventOptions.length > 0}
							<select
								bind:value={selectedFunnelEvent}
								class="rounded-md border border-ds-border bg-ds-surface px-2 py-1 text-xs text-ds-text"
							>
								<option value="all">All events</option>
								{#each funnelEventOptions as event}
									<option value={event.slug}>{event.title}</option>
								{/each}
							</select>
						{/if}
					</div>
				<div class="rounded-lg border border-ds-border bg-ds-surface p-4 shadow-[var(--color-ds-shadow)]">
						<div bind:this={funnelEl} style="height: 420px;"></div>
					</div>
				</section>

				<!-- 2. User Growth -->
				<section>
				<h2 class="text-xs font-semibold uppercase tracking-wide text-ds-text-secondary mb-3">User Growth</h2>
				<div class="grid gap-3 sm:grid-cols-2 lg:grid-cols-4 mb-3">
					<div class="space-y-1 rounded-lg border border-ds-border bg-ds-surface p-4 shadow-[var(--color-ds-shadow)]">
						<p class="text-[11px] font-semibold uppercase tracking-wide text-ds-text-secondary">Total Users</p>
							<p class="text-2xl font-bold text-ds-text">{formatCount(stats.userGrowth.totalUsers)}</p>
						</div>
					<div class="space-y-1 rounded-lg border border-ds-border bg-ds-surface p-4 shadow-[var(--color-ds-shadow)]">
						<p class="text-[11px] font-semibold uppercase tracking-wide text-ds-text-secondary">New users in the past 7 days</p>
							<p class="text-2xl font-bold text-ds-text">{formatCount(stats.userGrowth.newLast7Days)}</p>
						</div>
					<div class="space-y-1 rounded-lg border border-ds-border bg-ds-surface p-4 shadow-[var(--color-ds-shadow)]">
						<p class="text-[11px] font-semibold uppercase tracking-wide text-ds-text-secondary">New users in the past 30 days</p>
							<p class="text-2xl font-bold text-ds-text">{formatCount(stats.userGrowth.newLast30Days)}</p>
						</div>
					<div class="space-y-1 rounded-lg border border-ds-border bg-ds-surface p-4 shadow-[var(--color-ds-shadow)]">
						<p class="text-[11px] font-semibold uppercase tracking-wide text-ds-text-secondary">% User growth in the past 7 days</p>
						<p class="text-2xl font-bold" class:text-green-600={stats.userGrowth.growthPercent >= 0} class:text-red-500={stats.userGrowth.growthPercent < 0}>
							{formatPercent(stats.userGrowth.growthPercent)}
						</p>
						</div>
					</div>
				<div class="rounded-lg border border-ds-border bg-ds-surface p-4 shadow-[var(--color-ds-shadow)]">
					<p class="text-[11px] font-semibold uppercase tracking-wide text-ds-text-secondary mb-2">New Users (30d)</p>
						<div bind:this={userGrowthEl} style="height: 200px;"></div>
						{#if stats.historical.newSignups.length === 0}
						<p class="text-[10px] text-ds-text-secondary text-center mt-1">No historical data yet</p>
						{/if}
					</div>
				</section>

			{/if}

			{#if homeTab === 'dau'}
				<!-- 3. Daily Active Users -->
				<section>
				<h2 class="text-xs font-semibold uppercase tracking-wide text-ds-text-secondary mb-3">Daily Active Users</h2>
				<div class="grid gap-3 sm:grid-cols-2 lg:grid-cols-4 mb-3">
					<div class="space-y-1 rounded-lg border border-ds-border bg-ds-surface p-4 shadow-[var(--color-ds-shadow)]">
						<p class="text-[11px] font-semibold uppercase tracking-wide text-ds-text-secondary">DAUs yesterday</p>
							<p class="text-2xl font-bold text-ds-text">{formatCount(stats.dau.yesterday)}</p>
						</div>
					<div class="space-y-1 rounded-lg border border-ds-border bg-ds-surface p-4 shadow-[var(--color-ds-shadow)]">
						<p class="text-[11px] font-semibold uppercase tracking-wide text-ds-text-secondary">Avg. DAU in the past 7 days</p>
							<p class="text-2xl font-bold text-ds-text">{formatHours(stats.dau.avg7)}</p>
						</div>
					<div class="space-y-1 rounded-lg border border-ds-border bg-ds-surface p-4 shadow-[var(--color-ds-shadow)]">
						<p class="text-[11px] font-semibold uppercase tracking-wide text-ds-text-secondary">Avg. DAU in the past 30 days</p>
							<p class="text-2xl font-bold text-ds-text">{formatHours(stats.dau.avg30)}</p>
						</div>
					<div class="space-y-1 rounded-lg border border-ds-border bg-ds-surface p-4 shadow-[var(--color-ds-shadow)]">
						<p class="text-[11px] font-semibold uppercase tracking-wide text-ds-text-secondary">Avg. DAU % growth in the past 7 days</p>
						<p class="text-2xl font-bold" class:text-green-600={stats.dau.growthPercent7 >= 0} class:text-red-500={stats.dau.growthPercent7 < 0}>
							{formatPercent(stats.dau.growthPercent7)}
						</p>
						</div>
					</div>
				<div class="rounded-lg border border-ds-border bg-ds-surface p-4 shadow-[var(--color-ds-shadow)] mb-3">
					<p class="text-[11px] font-semibold uppercase tracking-wide text-ds-text-secondary mb-2">DAU over time (30d)</p>
						<div bind:this={dauEl} style="height: 200px;"></div>
						{#if stats.historical.dau.length === 0}
						<p class="text-[10px] text-ds-text-secondary text-center mt-1">No historical data yet</p>
						{/if}
					</div>
				<div class="rounded-lg border border-ds-border bg-ds-surface p-4 shadow-[var(--color-ds-shadow)] mb-3">
					<p class="text-[11px] font-semibold uppercase tracking-wide text-ds-text-secondary mb-2">Daily Hours Logged (30d)</p>
						<div bind:this={dailyHoursEl} style="height: 200px;"></div>
						{#if stats.historical.dailyHoursLogged.length === 0}
						<p class="text-[10px] text-ds-text-secondary text-center mt-1">No historical data yet</p>
						{/if}
					</div>
				<div class="rounded-lg border border-ds-border bg-ds-surface p-4 shadow-[var(--color-ds-shadow)] mb-3">
					<p class="text-[11px] font-semibold uppercase tracking-wide text-ds-text-secondary mb-2">Daily Submissions Logged (30d)</p>
					<div bind:this={dailySubmissionsEl} style="height: 200px;"></div>
						{#if stats.historical.dailySubmissionsLogged.length === 0}
						<p class="text-[10px] text-ds-text-secondary text-center mt-1">No historical data yet</p>
						{/if}
					</div>
					{#if stats.dau.perEvent.length > 0}
					<div class="mb-2 flex items-center justify-between gap-2">
						<p class="text-[11px] font-semibold uppercase tracking-wide text-ds-text-secondary">DAU by Event</p>
						<div class="inline-flex rounded-md border border-ds-border bg-ds-surface p-0.5 text-[11px]">
								<button
									class="rounded px-2 py-1 cursor-pointer transition-colors {dauSortMode === 'count'
										? 'bg-ds-accent text-white'
										: 'text-ds-text-secondary hover:text-ds-text'}"
									onclick={() => dauSortMode = 'count'}
								>Highest</button>
								<button
									class="rounded px-2 py-1 cursor-pointer transition-colors {dauSortMode === 'date'
										? 'bg-ds-accent text-white'
										: 'text-ds-text-secondary hover:text-ds-text'}"
									onclick={() => dauSortMode = 'date'}
								>Date</button>
							</div>
						</div>
					<div class="rounded-lg border border-ds-border bg-ds-surface shadow-[var(--color-ds-shadow)] overflow-hidden">
							<table class="w-full text-sm">
								<thead>
								<tr class="border-b border-ds-border text-ds-text-secondary text-[11px] uppercase tracking-wide">
										<th class="text-left px-4 py-2.5">Event</th>
										<th class="text-right px-4 py-2.5 w-24">DAUs yesterday</th>
									</tr>
								</thead>
								<tbody>
									{#each sortEventEntries(stats.dau.perEvent, dauSortMode) as event}
										<tr class="border-b border-ds-border last:border-b-0">
											<td class="px-4 py-2.5 text-ds-text">
												<div>{event.title}</div>
												{#if event.startDate || event.endDate}
													<div class="text-[11px] text-ds-text-secondary">
														{formatEventDateRange(event.startDate, event.endDate)}
													</div>
												{/if}
											</td>
											<td class="px-4 py-2.5 text-right font-mono font-bold text-ds-text align-top">{formatCount(event.count)}</td>
										</tr>
									{/each}
								</tbody>
							</table>
						</div>
					{/if}
				</section>

			{/if}

			{#if homeTab === 'signups'}
				<!-- 6. Signups -->
				<section>
				<h2 class="text-xs font-semibold uppercase tracking-wide text-ds-text-secondary mb-3">Signups</h2>
					<div class="grid gap-3 lg:grid-cols-2">
						<div>
						<div class="space-y-1 rounded-lg border border-ds-border bg-ds-surface p-4 shadow-[var(--color-ds-shadow)] mb-3">
							<p class="text-[11px] font-semibold uppercase tracking-wide text-ds-text-secondary">Total Signups</p>
								<p class="text-2xl font-bold text-ds-text">{formatCount(stats.signups.total)}</p>
							</div>
						<div class="rounded-lg border border-ds-border bg-ds-surface p-4 shadow-[var(--color-ds-shadow)]">
							<p class="text-[11px] font-semibold uppercase tracking-wide text-ds-text-secondary mb-2">Signups (30d)</p>
								<div bind:this={signupsEl} style="height: 180px;"></div>
								{#if stats.historical.newSignups.length === 0}
								<p class="text-[10px] text-ds-text-secondary text-center mt-1">No historical data yet</p>
								{/if}
							</div>
						</div>
						{#if stats.signups.perEvent.length > 0}
							<div>
							<div class="mb-2 flex items-center justify-between gap-2">
								<p class="text-[11px] font-semibold uppercase tracking-wide text-ds-text-secondary">Signups by Event</p>
								<div class="inline-flex rounded-md border border-ds-border bg-ds-surface p-0.5 text-[11px]">
										<button
											class="rounded px-2 py-1 cursor-pointer transition-colors {signupsSortMode === 'count'
												? 'bg-ds-accent text-white'
												: 'text-ds-text-secondary hover:text-ds-text'}"
											onclick={() => signupsSortMode = 'count'}
										>Highest</button>
										<button
											class="rounded px-2 py-1 cursor-pointer transition-colors {signupsSortMode === 'date'
												? 'bg-ds-accent text-white'
												: 'text-ds-text-secondary hover:text-ds-text'}"
											onclick={() => signupsSortMode = 'date'}
										>Date</button>
									</div>
								</div>
							<div class="rounded-lg border border-ds-border bg-ds-surface shadow-[var(--color-ds-shadow)] overflow-hidden">
									<table class="w-full text-sm">
										<thead>
										<tr class="border-b border-ds-border text-ds-text-secondary text-[11px] uppercase tracking-wide">
												<th class="text-left px-4 py-2.5">Event</th>
												<th class="text-right px-4 py-2.5 w-24">Signups</th>
											</tr>
										</thead>
										<tbody>
											{#each sortEventEntries(stats.signups.perEvent, signupsSortMode) as event}
												<tr class="border-b border-ds-border last:border-b-0">
													<td class="px-4 py-2.5 text-ds-text">
														<div>{event.title}</div>
														{#if event.startDate || event.endDate}
															<div class="text-[11px] text-ds-text-secondary">
																{formatEventDateRange(event.startDate, event.endDate)}
															</div>
														{/if}
													</td>
											<td class="px-4 py-2.5 text-right font-mono font-bold text-ds-text align-top">{formatCount(event.count)}</td>
												</tr>
											{/each}
										</tbody>
									</table>
								</div>
							</div>
						{/if}
					</div>
					{#if stats.signups.qualification.length > 0}
					<div class="rounded-lg border border-ds-border bg-ds-surface p-4 shadow-[var(--color-ds-shadow)] mt-3">
						<div class="mb-2 flex items-center justify-between gap-2">
							<p class="text-[11px] font-semibold uppercase tracking-wide text-ds-text-secondary">Qualification Funnel by Event</p>
								<select
									bind:value={canBuyTicketMode}
									title="Hour basis for the 'Can Buy Ticket' gate"
									class="rounded-md border border-ds-border bg-ds-surface px-2 py-1 text-xs text-ds-text"
								>
									<option value="approved">Approved hours only</option>
									<option value="approvedPlusPending">Approved + pending hours</option>
								</select>
							</div>
							<div
								bind:this={signupQualificationEl}
								style="height: {Math.max(180, stats.signups.qualification.length * 38 + 48)}px;"
							></div>
						</div>
					{/if}
				<div class="rounded-lg border border-ds-border bg-ds-surface p-4 shadow-[var(--color-ds-shadow)] mt-3">
					<div class="mb-2 flex items-center justify-between gap-2">
						<p class="text-[11px] font-semibold uppercase tracking-wide text-ds-text-secondary">Signup Origins → Event Destinations</p>
							{#if eventFilterOptions.length > 0}
								<select
									bind:value={selectedEventFilter}
									class="rounded-md border border-ds-border bg-ds-surface px-2 py-1 text-xs text-ds-text"
								>
									<option value="all">All events</option>
									{#each eventFilterOptions as title}
										<option value={title}>{title}</option>
									{/each}
								</select>
							{/if}
						</div>
					<div bind:this={signupMapEl} style="width: 100%; height: 400px;"></div>
						{#if stats.signups.signupsMissingOrigin > 0 || stats.signups.eventsMissingCountry.length > 0 || unmatchedOriginCountries.length > 0 || unmatchedEventCountries.length > 0}
						<div class="mt-3 rounded-md border border-yellow-500/40 bg-yellow-500/10 px-3 py-2 text-[11px] text-yellow-800 dark:text-yellow-200">
								<p class="font-semibold uppercase tracking-wide mb-1">Map data warnings</p>
								<ul class="list-disc pl-4 space-y-0.5">
									{#if stats.signups.signupsMissingOrigin > 0}
									<li>{stats.signups.signupsMissingOrigin} signup{stats.signups.signupsMissingOrigin === 1 ? '' : 's'} not shown — origin country missing on the user.</li>
									{/if}
									{#if stats.signups.eventsMissingCountry.length > 0}
									<li>Events with no host country set: {stats.signups.eventsMissingCountry.join(', ')}.</li>
									{/if}
									{#if unmatchedOriginCountries.length > 0}
									<li>Origin country values that don't match a world country: {unmatchedOriginCountries.join(', ')}.</li>
									{/if}
									{#if unmatchedEventCountries.length > 0}
									<li>Event country values that don't match a world country: {unmatchedEventCountries.join(', ')}.</li>
									{/if}
								</ul>
							</div>
						{/if}
					</div>
				<div class="rounded-lg border border-ds-border bg-ds-surface p-4 shadow-[var(--color-ds-shadow)] mt-3">
					<div class="mb-3 flex flex-wrap items-center justify-between gap-2">
						<p class="text-[11px] font-semibold uppercase tracking-wide text-ds-text-secondary">Participation by Country Breakdown</p>
							<div class="flex flex-wrap items-center gap-3">
								{#if participationEventOptions.length > 0}
									<select
										bind:value={selectedParticipationEvent}
										class="rounded-md border border-ds-border bg-ds-surface px-2 py-1 text-xs text-ds-text"
									>
										<option value="all">All events</option>
										{#each participationEventOptions as event}
											<option value={event.slug}>{event.title}</option>
										{/each}
									</select>
								{/if}
								<div class="flex items-center gap-1">
								<span class="text-[10px] uppercase tracking-wide text-ds-text-secondary mr-1">Columns:</span>
									{#each participationFieldOrder as field}
										{@const meta = participationFieldMeta[field]}
										{@const active = participationFieldsVisible[field]}
										<button
											type="button"
											onclick={() => participationFieldsVisible[field] = !active}
											title={active ? `Hide ${meta.label}` : `Show ${meta.label}`}
											class="rounded-md border px-2 py-0.5 text-[11px] font-medium cursor-pointer transition-colors"
											style={active
												? `background-color: ${meta.color}; border-color: ${meta.color}; color: #fff;`
												: `border-color: ${meta.color}; color: ${meta.color};`}
									>
										{meta.label}
									</button>
									{/each}
								</div>
								<div class="flex items-center gap-1">
								<span class="text-[10px] uppercase tracking-wide text-ds-text-secondary mr-1">Pie:</span>
								<div class="inline-flex overflow-hidden rounded-md border border-ds-border">
										<button
											type="button"
											onclick={() => participationPieMetric = 'signedUp'}
											class="px-2 py-0.5 text-[11px] font-medium cursor-pointer transition-colors {participationPieMetric === 'signedUp'
												? 'bg-ds-accent text-white'
												: 'text-ds-text-secondary hover:text-ds-text'}"
										>Signups</button>
										<button
											type="button"
											onclick={() => participationPieMetric = 'boughtTicket'}
											class="px-2 py-0.5 text-[11px] font-medium cursor-pointer transition-colors border-l border-ds-border {participationPieMetric === 'boughtTicket'
												? 'bg-ds-accent text-white'
												: 'text-ds-text-secondary hover:text-ds-text'}"
										>Bought Tickets</button>
									</div>
								</div>
							</div>
						</div>
						{#if participationByCountrySorted.length > 0}
							<div class="grid gap-4 lg:grid-cols-[320px_1fr]">
							<div bind:this={participationCountryPieEl} style="height: 280px;"></div>
								<div class="max-h-[280px] overflow-y-auto">
									<table class="w-full text-xs">
										<thead class="sticky top-0 bg-ds-surface">
											<tr class="text-left text-ds-text-secondary">
												<th class="py-1.5 pr-2 font-medium">Country</th>
												{#each participationFieldOrder as field}
													{#if participationFieldsVisible[field]}
														<th class="py-1.5 px-2 text-right font-medium">
														<span style="color: {participationFieldMeta[field].color}">{participationFieldMeta[field].label}</span>
														</th>
													{/if}
												{/each}
											</tr>
										</thead>
										<tbody>
											{#each participationByCountrySorted as row}
												<tr class="border-t border-ds-border text-ds-text">
													<td class="py-1.5 pr-2">{row.country}</td>
													{#each participationFieldOrder as field}
														{#if participationFieldsVisible[field]}
															<td class="py-1.5 px-2 text-right tabular-nums">{formatCount(row[field])}</td>
														{/if}
													{/each}
												</tr>
											{/each}
										</tbody>
									</table>
								</div>
							</div>
						{:else}
							<p class="text-[11px] text-ds-text-secondary">No country data yet.</p>
						{/if}
					</div>
				</section>

			<!-- Projects tab -->
			{/if}

			{#if homeTab === 'projects'}
				<section>
				<h2 class="text-xs font-semibold uppercase tracking-wide text-ds-text-secondary mb-3">Hackatime Linkage</h2>
					{#if projectCounts}
						<div class="grid gap-3 sm:grid-cols-3">
					<div class="space-y-1 rounded-lg border border-ds-border bg-ds-surface p-4 shadow-[var(--color-ds-shadow)]">
						<p class="text-[11px] font-semibold uppercase tracking-wide text-ds-text-secondary">Total projects</p>
								<p class="text-2xl font-bold text-ds-text">{formatCount(projectCounts!.total)}</p>
							</div>
					<div class="space-y-1 rounded-lg border border-ds-border bg-ds-surface p-4 shadow-[var(--color-ds-shadow)]">
						<p class="text-[11px] font-semibold uppercase tracking-wide text-ds-text-secondary">With Hackatime linked</p>
								<p class="text-2xl font-bold text-green-600">{formatCount(projectCounts!.withHackatime)}</p>
								<p class="text-[10px] text-ds-text-secondary">
									{projectCounts!.total > 0
										? `${(projectCounts!.withHackatime / projectCounts!.total * 100).toFixed(1)}% of all projects`
										: '—'}
								</p>
							</div>
					<div class="space-y-1 rounded-lg border border-ds-border bg-ds-surface p-4 shadow-[var(--color-ds-shadow)]">
						<p class="text-[11px] font-semibold uppercase tracking-wide text-ds-text-secondary">Without Hackatime</p>
								<p class="text-2xl font-bold text-red-500">{formatCount(projectCounts!.withoutHackatime)}</p>
								<p class="text-[10px] text-ds-text-secondary">
									{projectCounts!.total > 0
										? `${(projectCounts!.withoutHackatime / projectCounts!.total * 100).toFixed(1)}% of all projects`
										: '—'}
								</p>
							</div>
						</div>
					{:else}
					<div class="rounded-lg border border-ds-border bg-ds-surface p-6 text-center text-ds-text-secondary text-sm">
							Project counts unavailable. Regenerate the API schema after the backend deploy (<code>bun --filter admin generate:api</code>).
						</div>
					{/if}
				</section>
			{/if}

			{#if homeTab === 'hours'}
				<section>
				<h2 class="text-xs font-semibold uppercase tracking-wide text-ds-text-secondary mb-3">Hours</h2>
					{#if reviewStats}
						<div class="grid grid-cols-2 md:grid-cols-3 gap-3">
							<StatCard
								label="Tracked Hours"
								value={formatTotal(reviewStats.hours.trackedHours)}
								loading={loading}
							/>

							<StatCard
								label="Un-submitted Hours"
								value={formatTotal(reviewStats.hours.unshippedHours)}
								loading={loading}
							/>

							<StatCard
								label="Submitted Hours"
								value={formatTotal(reviewStats.hours.shippedHours)}
								loading={loading}
							/>

							<StatCard
								label="Hours in Review"
								value={formatTotal(reviewStats.hours.hoursInReview)}
								loading={loading}
							/>

							<StatCard
								label="Approved Hours"
								value={formatTotal(reviewStats.hours.approvedHours)}
								sublabel={`${formatTotal(reviewStats.hours.weightedGrants)} weighted grants`}
								loading={loading}
							/>

							<StatCard
								label="Rejected Hours"
								value={formatTotal(reviewStats.hours.rejectedHours)}
								loading={loading}
							/>
						</div>

					<div class="rounded-lg border border-ds-border bg-ds-surface p-4 shadow-[var(--color-ds-shadow)] mt-3">
						<div class="mb-2 flex items-center justify-between gap-2">
							<p class="text-[11px] font-semibold uppercase tracking-wide text-ds-text-secondary">Project distribution by hours</p>
								<select
									bind:value={hoursDistMode}
									class="rounded-md border border-ds-border bg-ds-surface px-2 py-1 text-xs text-ds-text"
								>
									<option value="unshipped">Unshipped (incl. pending/approved)</option>
									<option value="shipped">Shipped but pending (incl. approved)</option>
									<option value="approved">Approved hours</option>
								</select>
							</div>
						<div bind:this={hoursDistributionEl} style="height: 220px;"></div>
						</div>

					<div class="rounded-lg border border-ds-border bg-ds-surface p-4 shadow-[var(--color-ds-shadow)] mt-3">
						<div class="mb-2 flex items-center justify-between gap-2">
							<p class="text-[11px] font-semibold uppercase tracking-wide text-ds-text-secondary">
									User distribution by hours
									{#if userHoursLoading}
										<span class="ml-1 text-ds-text-secondary">(loading…)</span>
									{/if}
								</p>
								<div class="flex items-center gap-2">
									{#if funnelEventOptions.length > 0}
										<select
											bind:value={selectedUserHoursEvent}
											class="rounded-md border border-ds-border bg-ds-surface px-2 py-1 text-xs text-ds-text"
										>
											<option value="all">All events</option>
											{#each funnelEventOptions as event}
												<option value={event.slug}>{event.title}</option>
											{/each}
										</select>
									{/if}
									<select
										bind:value={userHoursDistMode}
										class="rounded-md border border-ds-border bg-ds-surface px-2 py-1 text-xs text-ds-text"
									>
										<option value="tracked">Tracked hours</option>
										<option value="submitted">Submitted hours</option>
										<option value="submittedExcludingRejected">Submitted (excl. rejected)</option>
										<option value="approved">Approved hours</option>
									</select>
								</div>
							</div>
						<div bind:this={userHoursDistributionEl} style="height: 220px;"></div>
						</div>
					{:else}
					<div class="rounded-lg border border-ds-border bg-ds-surface p-6 text-center text-ds-text-secondary text-sm">
						No review-stats data available.
					</div>
					{/if}
				</section>
			{/if}

			{#if homeTab === 'signups'}
				<!-- 7. UTM Sources -->
				<section>
				<h2 class="text-xs font-semibold uppercase tracking-wide text-ds-text-secondary mb-3">Referral Sources (UTM)</h2>
					{#if stats.utm.sources.length > 0}
					<div class="rounded-lg border border-ds-border bg-ds-surface p-4 shadow-[var(--color-ds-shadow)]">
						<div bind:this={utmEl} style="height: {Math.max(180, stats.utm.sources.length * 38 + 48)}px;"></div>
						</div>
					{:else}
					<div class="rounded-lg border border-ds-border bg-ds-surface p-6 text-center text-ds-text-secondary text-sm">
						No UTM data recorded yet.
					</div>
					{/if}
				</section>

				<!-- 8. Tickets Bought per Event -->
				{#if stats.signups.qualification.length > 0}
					<section>
				<div class="mb-2 flex items-center justify-between gap-2">
					<h2 class="text-xs font-semibold uppercase tracking-wide text-ds-text-secondary">Tickets Bought by Event</h2>
							<button
								onclick={() => {
									const rows = [...stats?.signups.qualification ?? []].sort((a, b) => a.title.localeCompare(b.title)).map((e) => `${e.title}\t${e.boughtTicket}`).join('\n');

									navigator.clipboard.writeText(`Event\tTickets Bought\n${rows}`);
								}}
								class="rounded-md border border-ds-border bg-ds-surface px-2.5 py-1 text-[11px] text-ds-text-secondary hover:text-ds-text hover:bg-ds-surface-raised transition-colors cursor-pointer"
							>Copy</button>
						</div>
				<div class="rounded-lg border border-ds-border bg-ds-surface shadow-[var(--color-ds-shadow)] overflow-hidden">
							<table class="w-full text-sm">
								<thead>
							<tr class="border-b border-ds-border text-ds-text-secondary text-[11px] uppercase tracking-wide">
										<th class="text-left px-4 py-2.5">Event</th>
										<th class="text-right px-4 py-2.5 w-32">Tickets Bought</th>
									</tr>
								</thead>
								<tbody>
									{#each [...stats.signups.qualification].sort((a, b) => a.title.localeCompare(b.title)) as event}
										<tr class="border-b border-ds-border last:border-b-0">
											<td class="px-4 py-2.5 text-ds-text">{event.title}</td>
								<td class="px-4 py-2.5 text-right font-mono font-bold text-ds-text">{formatCount(event.boughtTicket)}</td>
										</tr>
									{/each}
								</tbody>
							</table>
						</div>
					</section>
				{/if}

			{/if}

			<!-- Action bar -->
			<div class="flex items-center gap-3 pt-2">
				<Button onclick={() => loadStats(true)} disabled={loading}>
					{loading ? 'Refreshing...' : 'Refresh stats'}
				</Button>
				{#if stats.generatedAt}
					<span class="text-xs text-ds-text-secondary">
						Data as of {new Date(stats.generatedAt).toLocaleTimeString()}
					</span>
				{/if}
			</div>
		{/if}
	</div>
</div>
