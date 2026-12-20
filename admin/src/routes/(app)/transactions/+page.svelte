<script lang="ts">
	import { onMount } from 'svelte';
	import { afterNavigate } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { page } from '$app/state';
	import { User, Package } from '@lucide/svelte';
	import { Button, TextField, Tab, Card, Select } from '#lib/components/index.ts';
	import { api } from '#lib/api/index.ts';

	type Kind = 'ShopItem' | 'EventTicket' | 'AdminAdjustment';

	interface LedgerEntry {
		transactionId: number;
		kind: Kind;
		itemDescription: string;
		cost: number;
		isFulfilled: boolean;
		fulfilledAt: string | null;
		refundedAt: string | null;
		createdAt: string;
		orderNotes: string | null;
		user: {
			userId: number;
			email: string;
			firstName: string;
			lastName: string;
			addressFirstName: string | null;
			addressLastName: string | null;
			slackUserId: string | null;
			balance: number;
		};
		item: { itemId: number; name: string } | null;
		event: { eventId: number; slug: string; title: string } | null;
	}

	interface LedgerSummary {
		totalCount: number;
		totalSpent: number;
		shopCount: number;
		ticketCount: number;
		adminAdjustmentCount: number;
	}

	interface UserGroup {
		user: LedgerEntry['user'];
		entries: LedgerEntry[];
		totalCost: number;
		fulfilledCount: number;
		pendingCount: number;
		refundedCount: number;
	}

	let entries = $state<LedgerEntry[]>([]);
	let summary = $state<LedgerSummary | null>(null);
	let loading = $state(true);
	let error = $state<string | null>(null);
	let refundingId = $state<number | null>(null);
	let fulfillingId = $state<number | null>(null);
	let unfulfillingId = $state<number | null>(null);
	let actionError = $state<string | null>(null);
	// Per-user bulk action in progress (by-user view). Holds the user being acted
	// on plus which bulk action, so we can disable that user's buttons and show a
	// busy label while the per-transaction calls run.
	let bulkBusy = $state<{ userId: number; action: 'fulfill' | 'unfulfill' | 'refund' } | null>(
		null,
	);

	let kindFilter = $state<'all' | Kind>('all');
	let fulfilledFilter = $state<'all' | 'fulfilled' | 'unfulfilled'>('all');
	let refundedFilter = $state<'all' | 'hide' | 'only'>('all');
	let search = $state('');
	// CSV export in progress — disables the button and shows a busy label.
	let exporting = $state(false);
	// Flat-view search scope: match user identity (email/name/Slack ID) or
	// item side (description/item/event). By-user view always matches both.
	let flatSearchScope = $state<'user' | 'item'>('user');
	// Defaults to the flat chronological ledger; switch to By User to fulfill
	// purchases (e.g. travel grants) grouped per user.
	let viewMode = $state<'flat' | 'by-user'>('flat');
	// Item-level filter (shop items only, not variants). Only applied in the
	// by-user view so you can isolate which users purchased a given item.
	let itemFilter = $state<number | 'all'>('all');

	// On first load we auto-select the travel grant item (matched by name) so the
	// page lands directly on travel grant purchases. Tracked so we only apply the
	// default once — after that the admin's item choice is respected.
	const TRAVEL_GRANT_MATCH = 'travel grant';
	let appliedTravelGrantDefault = $state(false);

	const kindTabs = [
		{ label: 'All', value: 'all' },
		{ label: 'Shop', value: 'ShopItem' },
		{ label: 'Tickets', value: 'EventTicket' },
		{ label: 'Admin Adj', value: 'AdminAdjustment' },
	];

	const fulfilledTabs = [
		{ label: 'All', value: 'all' },
		{ label: 'Fulfilled', value: 'fulfilled' },
		{ label: 'Unfulfilled', value: 'unfulfilled' },
	];

	const refundedTabs = [
		{ label: 'All', value: 'all' },
		{ label: 'Hide refunded', value: 'hide' },
		{ label: 'Only refunded', value: 'only' },
	];

	const viewTabs = [
		{ label: 'Flat', value: 'flat' },
		{ label: 'By User', value: 'by-user' },
	];

	// Refunding removes the row from the user's spend, so their balance moves
	// by +cost. Applied to every loaded row for that user so the negative-
	// balance flag stays in sync without a reload.
	function applyRefundLocally(t: LedgerEntry, refundedAt: string) {
		entries = entries.map((row) => {
			const updated =
				row.user.userId === t.user.userId
					? {
							...row,
							user: {
								...row.user,
								balance: Math.round((row.user.balance + t.cost) * 10) / 10,
							},
						}
					: row;
			return updated.transactionId === t.transactionId ? { ...updated, refundedAt } : updated;
		});
	}

	async function loadLedger() {
		loading = true;
		error = null;
		try {
			// No limit — request the full ledger so every transaction shows.
			const query: {
				kind?: Kind;
				fulfilled?: boolean;
				refunded?: boolean;
			} = {};
			if (kindFilter !== 'all') query.kind = kindFilter;
			if (fulfilledFilter === 'fulfilled') query.fulfilled = true;
			else if (fulfilledFilter === 'unfulfilled') query.fulfilled = false;
			if (refundedFilter === 'hide') query.refunded = false;
			else if (refundedFilter === 'only') query.refunded = true;

			const { data, error: err } = await api.GET('/api/admin/transactions', {
				params: { query },
			});
			if (err || !data) throw new Error('Failed to load transactions');
			entries = data.entries as unknown as LedgerEntry[];
			summary = data.summary;
		} catch (err) {
			error = err instanceof Error ? err.message : 'Failed to load';
		} finally {
			loading = false;
		}
	}

	onMount(() => {
		// Deep-link support: ?q= seeds the search box (e.g. the users page
		// links here with a user's email to show just their transactions).
		const q = page.url.searchParams.get('q');
		if (q) search = q;
		loadLedger();
	});

	// Navigating here with a new ?q= while already on this page (e.g. the
	// command palette) reuses the component, so onMount never re-seeds the
	// box. The ledger is filtered client-side, so updating `search` is enough.
	afterNavigate(({ shallow, type }) => {
		if (shallow && type === 'goto') return;

		const q = page.url.searchParams.get('q');
		if (q !== null && q !== search) search = q;
	});

	$effect(() => {
		kindFilter;
		fulfilledFilter;
		refundedFilter;
		loadLedger();
	});

	// Distinct shop items present in the loaded ledger, for the item filter
	// dropdown. Variants are intentionally not surfaced — item-level only.
	const itemOptions = $derived.by(() => {
		const byId = new Map<number, string>();
		for (const e of entries) {
			if (e.item) byId.set(e.item.itemId, e.item.name);
		}
		return Array.from(byId, ([itemId, name]) => ({ itemId, name })).sort((a, b) =>
			a.name.localeCompare(b.name),
		);
	});

	// Apply the travel grant default once, as soon as items are loaded. If no
	// travel grant item is present in the loaded set we still mark it applied so
	// we don't keep re-selecting it as the admin navigates.
	$effect(() => {
		if (appliedTravelGrantDefault || itemOptions.length === 0) return;
		const tg = itemOptions.find((o) => o.name.toLowerCase().includes(TRAVEL_GRANT_MATCH));
		if (tg) itemFilter = tg.itemId;
		appliedTravelGrantDefault = true;
	});

	// Reset the item filter if the selected item is no longer in the loaded set
	// (e.g. after changing the kind filter away from shop purchases).
	$effect(() => {
		if (itemFilter !== 'all' && !itemOptions.some((o) => o.itemId === itemFilter)) {
			itemFilter = 'all';
		}
	});

	const filteredEntries = $derived.by(() => {
		let result = entries;
		// The item filter only applies in the by-user view.
		if (viewMode === 'by-user' && itemFilter !== 'all') {
			result = result.filter((e) => e.item?.itemId === itemFilter);
		}
		const q = search.trim().toLowerCase();
		if (q !== '') {
			const matchesUser = (e: LedgerEntry) =>
				e.user.email.toLowerCase().includes(q) ||
				`${e.user.firstName} ${e.user.lastName}`.toLowerCase().includes(q) ||
				(e.user.slackUserId ?? '').toLowerCase().includes(q);
			const matchesItem = (e: LedgerEntry) =>
				e.itemDescription.toLowerCase().includes(q) ||
				e.event?.slug.toLowerCase().includes(q) ||
				e.event?.title.toLowerCase().includes(q) ||
				e.item?.name.toLowerCase().includes(q);
			result = result.filter((e) => {
				if (String(e.transactionId).includes(q)) return true;
				// Flat view scopes the search via the user/item toggle; by-user
				// view keeps matching everything.
				if (viewMode === 'flat') {
					return flatSearchScope === 'user' ? matchesUser(e) : matchesItem(e);
				}
				return matchesUser(e) || matchesItem(e);
			});
		}
		return result;
	});

	const filteredSpent = $derived(
		Math.round(filteredEntries.reduce((s, e) => s + e.cost, 0) * 10) / 10,
	);

	const entriesByUser = $derived.by(() => {
		const grouped = new Map<number, UserGroup>();
		for (const e of filteredEntries) {
			let group = grouped.get(e.user.userId);
			if (!group) {
				group = {
					user: e.user,
					entries: [],
					totalCost: 0,
					fulfilledCount: 0,
					pendingCount: 0,
					refundedCount: 0,
				};
				grouped.set(e.user.userId, group);
			}
			group.entries.push(e);
			group.totalCost += e.cost;
			if (e.refundedAt) group.refundedCount++;
			else if (e.isFulfilled) group.fulfilledCount++;
			else if (e.kind === 'ShopItem') group.pendingCount++;
		}
		return Array.from(grouped.values()).sort((a, b) => b.totalCost - a.totalCost);
	});

	// Event tickets each user currently holds, derived from the full loaded set
	// (not filteredEntries) so the ticket pill shows in the by-user header even
	// when the rows are filtered to a shop item like the travel grant. Refunded
	// tickets are excluded — the user no longer holds them.
	const ticketsByUser = $derived.by(() => {
		const byUser = new Map<number, { eventId: number; title: string }[]>();
		for (const e of entries) {
			if (e.kind !== 'EventTicket' || !e.event || e.refundedAt) continue;
			let list = byUser.get(e.user.userId);
			if (!list) {
				list = [];
				byUser.set(e.user.userId, list);
			}
			if (!list.some((t) => t.eventId === e.event!.eventId)) {
				list.push({ eventId: e.event.eventId, title: e.event.title });
			}
		}
		return byUser;
	});

	// Export the current result set as CSV. The backend applies the same kind/
	// fulfillment/refund filters plus the search box text, and enriches each
	// row with address + phone info that isn't part of the ledger response.
	async function exportCsv() {
		exporting = true;
		actionError = null;
		try {
			const query: {
				kind?: Kind;
				fulfilled?: boolean;
				refunded?: boolean;
				q?: string;
			} = {};
			if (kindFilter !== 'all') query.kind = kindFilter;
			if (fulfilledFilter === 'fulfilled') query.fulfilled = true;
			else if (fulfilledFilter === 'unfulfilled') query.fulfilled = false;
			if (refundedFilter === 'hide') query.refunded = false;
			else if (refundedFilter === 'only') query.refunded = true;
			if (search.trim()) query.q = search.trim();

			const { data, error: err } = await api.GET('/api/admin/transactions/export', {
				params: { query },
				parseAs: 'text',
			});
			if (err || !data) {
				actionError = 'Export failed';
				return;
			}
			const blob = new Blob([data as unknown as string], { type: 'text/csv' });
			const url = URL.createObjectURL(blob);
			const a = document.createElement('a');
			const stamp = new Date().toISOString().replace(/[:T]/g, '-').slice(0, 19);
			a.href = url;
			a.download = `transactions-${stamp}.csv`;
			a.click();
			URL.revokeObjectURL(url);
		} catch {
			actionError = 'Export failed';
		} finally {
			exporting = false;
		}
	}

	function formatDateTime(d: string): string {
		const date = new Date(d);
		return date.toLocaleString(undefined, {
			year: 'numeric',
			month: 'short',
			day: 'numeric',
			hour: '2-digit',
			minute: '2-digit',
		});
	}

	function kindLabel(k: Kind): string {
		if (k === 'ShopItem') return 'Shop';
		if (k === 'AdminAdjustment') return 'Admin Adj';
		return 'Ticket';
	}

	function kindColor(k: Kind): string {
		if (k === 'ShopItem')
			return 'bg-blue-100 text-blue-800 dark:bg-blue-900/40 dark:text-blue-200 border-blue-300/50 dark:border-blue-700/50';
		if (k === 'AdminAdjustment')
			return 'bg-purple-100 text-purple-800 dark:bg-purple-900/40 dark:text-purple-200 border-purple-300/50 dark:border-purple-700/50';
		return 'bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-200 border-emerald-300/50 dark:border-emerald-700/50';
	}

	function targetLabel(e: LedgerEntry): string {
		if (e.event) return `${e.event.title}`;
		if (e.item) return e.item.name;
		if (e.kind === 'AdminAdjustment') return e.cost < 0 ? 'Hours awarded' : 'Hours deducted';
		return e.itemDescription;
	}

	// Set only when the recipient name on the user's primary HCA address
	// differs from their account name.
	function shipNameOverride(u: LedgerEntry['user']): string | null {
		if (u.addressFirstName === null) return null;
		const name = [u.addressFirstName, u.addressLastName].filter(Boolean).join(' ');
		return name === `${u.firstName} ${u.lastName}` ? null : name;
	}

	async function handleRefund(e: LedgerEntry) {
		const target = targetLabel(e);
		const balanceEffect =
			e.cost > 0
				? `Reversing this returns ${e.cost}h to the user (their balance increases).`
				: `Reversing this removes the ${-e.cost}h that was awarded (their balance decreases).`;
		const ok =
			typeof window !== 'undefined'
				? window.confirm(
						`${e.kind === 'AdminAdjustment' ? 'Reverse' : 'Refund'} this transaction?\n\n` +
							`User: ${e.user.firstName} ${e.user.lastName} (${e.user.email})\n` +
							`${kindLabel(e.kind)}: ${target}\n` +
							`Cost: ${e.cost}h\n\n` +
							balanceEffect,
					)
				: true;
		if (!ok) return;

		refundingId = e.transactionId;
		actionError = null;
		try {
			const { error: err } = await api.DELETE('/api/shop/admin/transactions/{id}', {
				params: { path: { id: e.transactionId } },
			});
			if (err) {
				actionError =
					err && typeof err === 'object' && 'message' in err
						? String((err as { message: unknown }).message)
						: 'Refund failed';
				return;
			}
			applyRefundLocally(e, new Date().toISOString());
		} catch (err) {
			actionError = err instanceof Error ? err.message : 'Refund failed';
		} finally {
			refundingId = null;
		}
	}

	async function handleFulfill(e: LedgerEntry) {
		fulfillingId = e.transactionId;
		actionError = null;
		try {
			const { error: err } = await api.PUT('/api/shop/admin/transactions/{id}/fulfill', {
				params: { path: { id: e.transactionId } },
			});
			if (err) {
				actionError =
					err && typeof err === 'object' && 'message' in err
						? String((err as { message: unknown }).message)
						: 'Fulfill failed';
				return;
			}
			const fulfilledAt = new Date().toISOString();
			entries = entries.map((row) =>
				row.transactionId === e.transactionId
					? { ...row, isFulfilled: true, fulfilledAt }
					: row,
			);
		} catch (err) {
			actionError = err instanceof Error ? err.message : 'Fulfill failed';
		} finally {
			fulfillingId = null;
		}
	}

	async function handleUnfulfill(e: LedgerEntry) {
		unfulfillingId = e.transactionId;
		actionError = null;
		try {
			const { error: err } = await api.DELETE('/api/shop/admin/transactions/{id}/fulfill', {
				params: { path: { id: e.transactionId } },
			});
			if (err) {
				actionError =
					err && typeof err === 'object' && 'message' in err
						? String((err as { message: unknown }).message)
						: 'Unfulfill failed';
				return;
			}
			entries = entries.map((row) =>
				row.transactionId === e.transactionId
					? { ...row, isFulfilled: false, fulfilledAt: null }
					: row,
			);
		} catch (err) {
			actionError = err instanceof Error ? err.message : 'Unfulfill failed';
		} finally {
			unfulfillingId = null;
		}
	}

	// --- Per-user bulk actions (by-user view) ---------------------------------
	// Each operates on the entries currently shown in the group, so it respects
	// the active filters (e.g. the travel grant item filter). Buttons are only
	// rendered when their target list is non-empty.
	const fulfillableEntries = (g: UserGroup) =>
		g.entries.filter((e) => e.kind === 'ShopItem' && !e.isFulfilled && !e.refundedAt);
	const unfulfillableEntries = (g: UserGroup) =>
		g.entries.filter((e) => e.kind === 'ShopItem' && e.isFulfilled && !e.refundedAt);
	const refundableEntries = (g: UserGroup) => g.entries.filter((e) => !e.refundedAt);

	function errMessage(err: unknown, fallback: string): string {
		return err && typeof err === 'object' && 'message' in err
			? String((err as { message: unknown }).message)
			: fallback;
	}

	async function runBulk(
		group: UserGroup,
		action: 'fulfill' | 'unfulfill' | 'refund',
		targets: LedgerEntry[],
		confirmMsg: string,
	) {
		if (targets.length === 0) return;
		const ok = typeof window !== 'undefined' ? window.confirm(confirmMsg) : true;
		if (!ok) return;

		bulkBusy = { userId: group.user.userId, action };
		actionError = null;
		let failures = 0;
		try {
			for (const e of targets) {
				let err: unknown;
				if (action === 'refund') {
					({ error: err } = await api.DELETE('/api/shop/admin/transactions/{id}', {
						params: { path: { id: e.transactionId } },
					}));
				} else if (action === 'fulfill') {
					({ error: err } = await api.PUT('/api/shop/admin/transactions/{id}/fulfill', {
						params: { path: { id: e.transactionId } },
					}));
				} else {
					({ error: err } = await api.DELETE('/api/shop/admin/transactions/{id}/fulfill', {
						params: { path: { id: e.transactionId } },
					}));
				}
				if (err) {
					failures++;
					continue;
				}
				const now = new Date().toISOString();
				if (action === 'refund') {
					applyRefundLocally(e, now);
					continue;
				}
				entries = entries.map((row) => {
					if (row.transactionId !== e.transactionId) return row;
					if (action === 'fulfill') return { ...row, isFulfilled: true, fulfilledAt: now };
					return { ...row, isFulfilled: false, fulfilledAt: null };
				});
			}
			if (failures > 0) {
				actionError = `${failures} of ${targets.length} ${action} action(s) failed.`;
			}
		} catch (err) {
			actionError = err instanceof Error ? err.message : `Bulk ${action} failed`;
		} finally {
			bulkBusy = null;
		}
	}

	function handleFulfillAll(group: UserGroup) {
		const targets = fulfillableEntries(group);
		const name = `${group.user.firstName} ${group.user.lastName}`;
		return runBulk(
			group,
			'fulfill',
			targets,
			`Fulfill all ${targets.length} pending shop item(s) for ${name}?`,
		);
	}

	function handleUnfulfillAll(group: UserGroup) {
		const targets = unfulfillableEntries(group);
		const name = `${group.user.firstName} ${group.user.lastName}`;
		return runBulk(
			group,
			'unfulfill',
			targets,
			`Mark all ${targets.length} fulfilled shop item(s) as unfulfilled for ${name}?`,
		);
	}

	function handleRefundAll(group: UserGroup) {
		const targets = refundableEntries(group);
		const name = `${group.user.firstName} ${group.user.lastName}`;
		const total = Math.round(targets.reduce((s, e) => s + e.cost, 0) * 10) / 10;
		return runBulk(
			group,
			'refund',
			targets,
			`Refund / reverse all ${targets.length} transaction(s) for ${name}?\n\n` +
				`Net ${total}h will be reversed (spent hours returned, awarded hours removed).\n` +
				`This acts on every non-refunded row shown for this user and cannot be undone.`,
		);
	}
</script>

<div class="p-6">
	<div class="mx-auto max-w-7xl space-y-6">
		<div class="flex flex-wrap items-center justify-between gap-4">
			<div>
				<h1 class="text-2xl font-semibold text-ds-text">Transactions</h1>
				<p class="text-xs text-ds-text-secondary">
					Unified ledger of shop purchases and event tickets
				</p>
			</div>
			<div class="space-y-1">
				<p class="text-[11px] font-semibold uppercase tracking-wide text-ds-text-secondary">View</p>
				<Tab items={viewTabs} bind:value={viewMode} />
			</div>
		</div>

		{#if summary}
			<div class="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
				<div class="space-y-1 rounded-lg border border-ds-border bg-ds-surface p-4 shadow-[var(--color-ds-shadow)]">
					<p class="text-[11px] font-semibold uppercase tracking-wide text-ds-text-secondary">All Transactions</p>
					<p class="text-2xl font-bold text-ds-text">{summary.totalCount}</p>
					<p class="text-[11px] text-ds-text-secondary">{summary.totalSpent}h net total</p>
				</div>
				<div class="space-y-1 rounded-lg border border-ds-border bg-ds-surface p-4 shadow-[var(--color-ds-shadow)]">
					<p class="text-[11px] font-semibold uppercase tracking-wide text-ds-text-secondary">Shop Purchases</p>
					<p class="text-2xl font-bold text-ds-text">{summary.shopCount}</p>
				</div>
				<div class="space-y-1 rounded-lg border border-ds-border bg-ds-surface p-4 shadow-[var(--color-ds-shadow)]">
					<p class="text-[11px] font-semibold uppercase tracking-wide text-ds-text-secondary">Event Tickets</p>
					<p class="text-2xl font-bold text-ds-text">{summary.ticketCount}</p>
				</div>
				<div class="space-y-1 rounded-lg border border-ds-border bg-ds-surface p-4 shadow-[var(--color-ds-shadow)]">
					<p class="text-[11px] font-semibold uppercase tracking-wide text-ds-text-secondary">Admin Adjustments</p>
					<p class="text-2xl font-bold text-ds-text">{summary.adminAdjustmentCount}</p>
				</div>
			</div>
		{/if}

		{#if actionError}
			<div class="flex items-center justify-between gap-3 rounded-lg border border-red-300 bg-red-50 p-3 text-sm text-red-800 dark:border-red-700 dark:bg-red-900/20 dark:text-red-200">
				<span>{actionError}</span>

				<button
					class="text-xs underline"
					onclick={() => actionError = null}
				>Dismiss</button>
			</div>
		{/if}

		<div class="space-y-3 rounded-lg border border-ds-border bg-ds-surface p-4 shadow-[var(--color-ds-shadow)]">
			<div class="grid gap-3 md:grid-cols-2 lg:grid-cols-4">
				{#if viewMode === 'by-user'}
					<div class="space-y-1">
						<label
							class="text-[11px] font-semibold uppercase tracking-wide text-ds-text-secondary"
							for="ledger-item"
						>Item</label>

						<Select
							id="ledger-item"
							bind:value={itemFilter}
							class="w-full"
						>
							<option value="all">All items</option>
							{#each itemOptions as opt (opt.itemId)}
								<option value={opt.itemId}>{opt.name}</option>
							{/each}
						</Select>
					</div>
				{/if}
				<div class="space-y-1">
					<p class="text-[11px] font-semibold uppercase tracking-wide text-ds-text-secondary">Kind</p>
					<Tab items={kindTabs} bind:value={kindFilter} />
				</div>
				<div class="space-y-1">
					<p class="text-[11px] font-semibold uppercase tracking-wide text-ds-text-secondary">Fulfillment</p>
					<Tab items={fulfilledTabs} bind:value={fulfilledFilter} />
				</div>
				<div class="space-y-1">
					<p class="text-[11px] font-semibold uppercase tracking-wide text-ds-text-secondary">Refunded</p>
					<Tab items={refundedTabs} bind:value={refundedFilter} />
				</div>
				<div class="space-y-1">
					<label class="text-[11px] font-semibold uppercase tracking-wide text-ds-text-secondary" for="ledger-search">Search</label>
					<div class="flex items-center gap-1.5">
						<TextField
							id="ledger-search"
							placeholder={viewMode === 'flat'
								? flatSearchScope === 'user'
									? 'email, name, Slack ID, txn id'
									: 'description, item, event slug, txn id'
								: 'email, name, Slack ID, description, slug, txn id'}
							bind:value={search}
						/>
						{#if viewMode === 'flat'}
							<div class="flex items-center rounded-md border border-ds-border bg-ds-surface2 p-0.5 shrink-0 select-none">
								<button
									type="button"
									class="p-1 rounded transition-colors cursor-pointer {flatSearchScope === 'user'
										? 'bg-ds-surface border border-ds-border/40 text-ds-text'
										: 'border border-transparent text-ds-text-placeholder hover:text-ds-text'}"
									onclick={() => flatSearchScope = 'user'}
									title="Search by user (email, name, Slack ID)"
									aria-label="Search by user"
									aria-pressed={flatSearchScope === 'user'}
								>
									<User class="w-3.5 h-3.5" />
								</button>
								<button
									type="button"
									class="p-1 rounded transition-colors cursor-pointer {flatSearchScope === 'item'
										? 'bg-ds-surface border border-ds-border/40 text-ds-text'
										: 'border border-transparent text-ds-text-placeholder hover:text-ds-text'}"
									onclick={() => flatSearchScope = 'item'}
									title="Search by item (description, item name, event)"
									aria-label="Search by item"
									aria-pressed={flatSearchScope === 'item'}
								>
									<Package class="w-3.5 h-3.5" />
								</button>
							</div>
						{/if}
					</div>
				</div>
			</div>
			<div class="flex items-center justify-between">
				<p class="text-xs text-ds-text-secondary">
					Showing {filteredEntries.length} of {entries.length} (filtered total: {filteredSpent}h)
				</p>
				<div class="flex items-center gap-2">
					<Button onclick={exportCsv} disabled={exporting || loading} title="Download the current result set as CSV (includes address and phone info)">
						{exporting ? 'Exporting…' : 'Export CSV'}
					</Button>
					<Button onclick={loadLedger} disabled={loading}>
						{loading ? 'Loading…' : 'Refresh'}
					</Button>
				</div>
			</div>
		</div>

		{#if error}
			<div class="rounded-lg border border-red-300 bg-red-50 p-4 text-sm text-red-800 dark:border-red-700 dark:bg-red-900/20 dark:text-red-200">
				{error}
			</div>
		{/if}

		{#snippet negativeBalanceBadge(balance: number)}
			<span
				class="inline-flex items-center gap-1 rounded-full border border-red-400 bg-red-50 px-2 py-0.5 text-[10px] font-medium text-red-700 dark:border-red-700/60 dark:bg-red-900/30 dark:text-red-300"
				title="Negative balance — this user spent more hours than they currently have approved (e.g. hours were revoked after spending)"
			>
				⚠ {balance}h balance
			</span>
		{/snippet}

		{#snippet ledgerRow(e: LedgerEntry, showUser: boolean)}
			<tr class="border-b border-ds-border/60 hover:bg-ds-surface2/30">
				<td class="px-3 py-2 font-mono text-xs text-ds-text-secondary">
					<a
						href="{resolve('')}/transactions/{e.transactionId}"
						class="hover:text-ds-text hover:underline"
						title="Open transaction detail"
					>#{e.transactionId}</a>
				</td>
				<td class="px-3 py-2">
					<span class="inline-flex items-center rounded border px-2 py-0.5 text-[11px] font-medium {kindColor(e.kind)}">
						{kindLabel(e.kind)}
					</span>
				</td>
				{#if showUser}
					<td class="px-3 py-2 text-ds-text">
						<div class="flex items-center gap-1.5">
							<span class="font-medium">{e.user.firstName} {e.user.lastName}</span>
							{#if e.user.balance < 0}
								{@render negativeBalanceBadge(e.user.balance)}
							{/if}
						</div>
						<div class="text-xs text-ds-text-secondary">{e.user.email}</div>
						{#if e.kind === 'ShopItem' && shipNameOverride(e.user)}
							<div class="text-xs text-ds-text-secondary">Ships to: {shipNameOverride(e.user)}</div>
						{/if}
					</td>
				{/if}
				<td class="px-3 py-2 text-ds-text">{targetLabel(e)}</td>
				<td class="px-3 py-2 text-ds-text-secondary">
					{e.itemDescription}
					{#if e.orderNotes}
						<div class="mt-1 whitespace-pre-wrap text-xs text-ds-text"><span class="font-semibold">Note:</span> {e.orderNotes}</div>
					{/if}
				</td>
				<td class="px-3 py-2 text-right font-mono text-ds-text">{e.cost}h</td>
				<td class="px-3 py-2">
					{#if e.refundedAt}
						<span class="text-xs text-red-700 dark:text-red-300">Refunded</span>
						<div class="text-[10px] text-ds-text-secondary">{formatDateTime(e.refundedAt)}</div>
					{:else if e.isFulfilled}
						<span class="text-xs text-green-700 dark:text-green-300">Fulfilled</span>
						{#if e.fulfilledAt}
							<div class="text-[10px] text-ds-text-secondary">{formatDateTime(e.fulfilledAt)}</div>
						{/if}
					{:else if e.kind === 'ShopItem'}
						<span class="text-xs text-amber-700 dark:text-amber-300">Pending</span>
					{:else}
						<span class="text-xs text-ds-text-secondary">—</span>
					{/if}
				</td>
				<td class="px-3 py-2 text-xs text-ds-text-secondary">{formatDateTime(e.createdAt)}</td>
				<td class="px-3 py-2 text-right">
					{#if e.refundedAt}
						<span class="text-[11px] text-ds-text-placeholder">—</span>
					{:else}
						<div class="flex items-center justify-end gap-1.5">
							{#if e.kind === 'ShopItem' && !e.isFulfilled}
								<button
									class="rounded border border-green-300 bg-green-50 px-2 py-0.5 text-[11px] font-medium text-green-700 hover:bg-green-100 disabled:cursor-not-allowed disabled:opacity-50 dark:border-green-700/50 dark:bg-green-900/30 dark:text-green-200 dark:hover:bg-green-900/50"
									onclick={() => handleFulfill(e)}
									disabled={fulfillingId === e.transactionId}
								>
									{fulfillingId === e.transactionId ? 'Fulfilling…' : 'Fulfill'}
								</button>
							{:else if e.kind === 'ShopItem' && e.isFulfilled}
								<button
									class="rounded border border-amber-300 bg-amber-50 px-2 py-0.5 text-[11px] font-medium text-amber-700 hover:bg-amber-100 disabled:cursor-not-allowed disabled:opacity-50 dark:border-amber-700/50 dark:bg-amber-900/30 dark:text-amber-200 dark:hover:bg-amber-900/50"
									onclick={() => handleUnfulfill(e)}
									disabled={unfulfillingId === e.transactionId}
								>
									{unfulfillingId === e.transactionId ? 'Unfulfilling…' : 'Unfulfill'}
								</button>
							{/if}
							<button
								class="rounded border border-red-300 bg-red-50 px-2 py-0.5 text-[11px] font-medium text-red-700 hover:bg-red-100 disabled:cursor-not-allowed disabled:opacity-50 dark:border-red-700/50 dark:bg-red-900/30 dark:text-red-200 dark:hover:bg-red-900/50"
								onclick={() => handleRefund(e)}
								disabled={refundingId === e.transactionId}
							>
								{refundingId === e.transactionId ? 'Refunding…' : 'Refund'}
							</button>
						</div>
					{/if}
				</td>
			</tr>
		{/snippet}

		{#if viewMode === 'flat'}
			<div class="overflow-x-auto rounded-lg border border-ds-border bg-ds-surface shadow-[var(--color-ds-shadow)]">
				<table class="w-full text-sm">
					<thead>
						<tr class="border-b border-ds-border bg-ds-surface2/50 text-left text-[11px] uppercase tracking-wide text-ds-text-secondary">
							<th class="px-3 py-2 font-semibold">ID</th>
							<th class="px-3 py-2 font-semibold">Kind</th>
							<th class="px-3 py-2 font-semibold">User</th>
							<th class="px-3 py-2 font-semibold">Target</th>
							<th class="px-3 py-2 font-semibold">Description</th>
							<th class="px-3 py-2 text-right font-semibold">Cost</th>
							<th class="px-3 py-2 font-semibold">Status</th>
							<th class="px-3 py-2 font-semibold">Date</th>
							<th class="px-3 py-2 font-semibold text-right">Actions</th>
						</tr>
					</thead>
					<tbody>
						{#if loading && entries.length === 0}
							<tr>
								<td colspan="9" class="px-3 py-8 text-center text-sm text-ds-text-secondary">Loading transactions…</td>
							</tr>
						{:else if filteredEntries.length === 0}
							<tr>
								<td colspan="9" class="px-3 py-8 text-center text-sm text-ds-text-secondary">No transactions match the current filters.</td>
							</tr>
						{:else}
							{#each filteredEntries as e (e.transactionId)}
								{@render ledgerRow(e, true)}
							{/each}
						{/if}
					</tbody>
				</table>
			</div>
		{:else if loading && entries.length === 0}
			<div class="rounded-lg border border-ds-border bg-ds-surface p-8 text-center text-sm text-ds-text-secondary shadow-[var(--color-ds-shadow)]">
				Loading transactions…
			</div>
		{:else if entriesByUser.length === 0}
			<div class="rounded-lg border border-ds-border bg-ds-surface p-8 text-center text-sm text-ds-text-secondary shadow-[var(--color-ds-shadow)]">
				No transactions match the current filters.
			</div>
		{:else}
			<div class="space-y-4">
				{#each entriesByUser as group (group.user.userId)}
					<Card class="overflow-hidden">
						<div class="flex flex-wrap items-center justify-between gap-3 border-b border-ds-border bg-ds-surface2/50 px-4 py-3">
							<div>
								<div class="flex flex-wrap items-center gap-2">
									<span class="font-semibold text-ds-text">{group.user.firstName} {group.user.lastName}</span>
									{#if group.user.balance < 0}
										{@render negativeBalanceBadge(group.user.balance)}
									{/if}
									{#each ticketsByUser.get(group.user.userId) ?? [] as ticket (ticket.eventId)}
										<span
											class="inline-flex items-center gap-1 rounded-full border border-emerald-300/50 bg-emerald-100 px-2 py-0.5 text-[10px] font-medium text-emerald-800 dark:border-emerald-700/50 dark:bg-emerald-900/40 dark:text-emerald-200"
											title="Holds an event ticket"
										>
											🎟 {ticket.title}
										</span>
									{/each}
								</div>
								<div class="text-xs text-ds-text-secondary">{group.user.email}</div>
								{#if shipNameOverride(group.user)}
									<div class="text-xs text-ds-text-secondary">Ships to: {shipNameOverride(group.user)}</div>
								{/if}
							</div>
							<div class="flex gap-5 text-right text-xs">
								<div>
									<p class="text-ds-text-secondary">Balance</p>
									<p class="text-base font-semibold {group.user.balance < 0 ? 'text-red-700 dark:text-red-300' : 'text-ds-text'}">
										{group.user.balance}h
									</p>
								</div>
								<div>
									<p class="text-ds-text-secondary">Transactions</p>
									<p class="text-base font-semibold text-ds-text">{group.entries.length}</p>
								</div>
								<div>
									<p class="text-ds-text-secondary">Net Cost</p>
									<p class="text-base font-semibold text-ds-text">{Math.round(group.totalCost * 10) / 10}h</p>
								</div>
								<div>
									<p class="text-ds-text-secondary">Status</p>
									<p class="text-sm font-medium">
										<span class="text-green-700 dark:text-green-300">{group.fulfilledCount} fulfilled</span>
										{#if group.pendingCount > 0}
											<span class="text-ds-text-placeholder"> / </span>
											<span class="text-amber-700 dark:text-amber-300">{group.pendingCount} pending</span>
										{/if}
										{#if group.refundedCount > 0}
											<span class="text-ds-text-placeholder"> / </span>
											<span class="text-red-700 dark:text-red-300">{group.refundedCount} refunded</span>
										{/if}
									</p>
								</div>
							</div>
						</div>
						{#if fulfillableEntries(group).length > 0 || unfulfillableEntries(group).length > 0 || refundableEntries(group).length > 0}
							<div class="flex flex-wrap items-center gap-2 border-b border-ds-border bg-ds-surface2/30 px-4 py-2">
								{#if fulfillableEntries(group).length > 0}
									<button
										class="rounded border border-green-300 bg-green-50 px-2.5 py-1 text-[11px] font-medium text-green-700 hover:bg-green-100 disabled:cursor-not-allowed disabled:opacity-50 dark:border-green-700/50 dark:bg-green-900/30 dark:text-green-200 dark:hover:bg-green-900/50"
										onclick={() => handleFulfillAll(group)}
										disabled={bulkBusy?.userId === group.user.userId}
									>
										{bulkBusy?.userId === group.user.userId && bulkBusy.action === 'fulfill'
											? 'Fulfilling…'
											: `Fulfill all (${fulfillableEntries(group).length})`}
									</button>
								{/if}
								{#if unfulfillableEntries(group).length > 0}
									<button
										class="rounded border border-amber-300 bg-amber-50 px-2.5 py-1 text-[11px] font-medium text-amber-700 hover:bg-amber-100 disabled:cursor-not-allowed disabled:opacity-50 dark:border-amber-700/50 dark:bg-amber-900/30 dark:text-amber-200 dark:hover:bg-amber-900/50"
										onclick={() => handleUnfulfillAll(group)}
										disabled={bulkBusy?.userId === group.user.userId}
									>
										{bulkBusy?.userId === group.user.userId && bulkBusy.action === 'unfulfill'
											? 'Unfulfilling…'
											: `Unfulfill all (${unfulfillableEntries(group).length})`}
									</button>
								{/if}
								{#if refundableEntries(group).length > 0}
									<button
										class="rounded border border-red-300 bg-red-50 px-2.5 py-1 text-[11px] font-medium text-red-700 hover:bg-red-100 disabled:cursor-not-allowed disabled:opacity-50 dark:border-red-700/50 dark:bg-red-900/30 dark:text-red-200 dark:hover:bg-red-900/50"
										onclick={() => handleRefundAll(group)}
										disabled={bulkBusy?.userId === group.user.userId}
									>
										{bulkBusy?.userId === group.user.userId && bulkBusy.action === 'refund'
											? 'Refunding…'
											: `Refund all (${refundableEntries(group).length})`}
									</button>
								{/if}
							</div>
						{/if}
						<div class="overflow-x-auto">
							<table class="w-full text-sm">
								<thead>
									<tr class="border-b border-ds-border bg-ds-surface2/30 text-left text-[11px] uppercase tracking-wide text-ds-text-secondary">
										<th class="px-3 py-2 font-semibold">ID</th>
										<th class="px-3 py-2 font-semibold">Kind</th>
										<th class="px-3 py-2 font-semibold">Target</th>
										<th class="px-3 py-2 font-semibold">Description</th>
										<th class="px-3 py-2 text-right font-semibold">Cost</th>
										<th class="px-3 py-2 font-semibold">Status</th>
										<th class="px-3 py-2 font-semibold">Date</th>
										<th class="px-3 py-2 font-semibold text-right">Actions</th>
									</tr>
								</thead>
								<tbody>
									{#each group.entries as e (e.transactionId)}
										{@render ledgerRow(e, false)}
									{/each}
								</tbody>
							</table>
						</div>
					</Card>
				{/each}
			</div>
		{/if}
	</div>
</div>
