<script lang="ts">
    import { onMount } from 'svelte';
    import { page } from '$app/state';
    import { resolve } from '$app/paths';
    import { Sidebar, CommandPalette } from '#lib/components/index.ts';
    import { ensureUser } from '#lib/auth.ts';
    import { isPrivileged } from '#lib/roles.ts';

    let { children } = $props();

    let user = $state<{ email: string; roles: string[]; name?: string } | null>(null);
    let loading = $state(true);
    let sidebarCollapsed = $state(false);
    let wasOnReview = $state(false);

    onMount(async () => {
        // Single blocking auth fetch for the whole app. Pages under (app)
        // render only after this resolves, so they can read $currentUser
        // synchronously instead of refetching /me.
        const userData = await ensureUser();
        if (!userData) {
            // Preserve the intended destination so login lands back here.
            const next = encodeURIComponent(window.location.pathname + window.location.search);

            window.location.href = resolve(`login?next=${next}`);

            return;
        }
        if (!isPrivileged(userData.roles)) {
            window.location.href = resolve(`login`);
            return;
        }
        user = userData as any;
        loading = false;
    });

    $effect(() => {
        const isOnReview = page.url.pathname.startsWith(resolve(`review`));
        if (isOnReview && !wasOnReview) {
            sidebarCollapsed = true;
        }
        wasOnReview = isOnReview;
    });
</script>

{#if loading}
    <div class="flex min-h-screen items-center justify-center bg-ds-bg">
        <p class="font-dm text-lg text-ds-text-secondary">Loading...</p>
    </div>
{:else}
    <div class="flex min-h-screen bg-ds-bg font-dm">
        <Sidebar user={user} bind:collapsed={sidebarCollapsed} />
        <main class="flex-1 overflow-x-hidden">{@render children()}</main>
        <CommandPalette />
    </div>
{/if}
