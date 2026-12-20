<script lang="ts">
	import texture from '#lib/assets/texture.png'
	import './layout.css';
	import { onMount } from 'svelte';
	import { bordersHidden, onlyBorder } from '#lib/store/settingsCache.ts';

	let { children } = $props();

	let windowWidth = $state<number | undefined>(undefined);
	let windowHeight = $state<number | undefined>(undefined);
	let isSmallViewport = $derived(windowWidth === undefined ? undefined : windowWidth < 1280 || windowHeight! < 800);

	onMount(() => {
		const w = window as Record<string, any>;
		if (w._lt) clearTimeout(w._lt);
		const wrap = document.getElementById('global-loading-wrap');
		const el = document.getElementById('global-loading');
		if (wrap && wrap.style.opacity === '1') {
			wrap.style.opacity = '0';
			wrap.addEventListener('transitionend', () => el?.remove(), { once: true });
		} else {
			el?.remove();
		}
	});
</script>

<style>
	:global(:root) {
		--juice-easing: cubic-bezier(0.34, 1.56, 0.64, 1);
		--juice-duration: 0.35s;

		--juice-scale: 1.04;

		--selected-color: #ffa936;
		--selected-duration: 0.25s;

		--enter-duration: 750ms;
		--enter-easing: cubic-bezier(0, 0.55, 0.45, 1);

		--exit-duration: 750ms;
		--exit-easing: cubic-bezier(0.55, -0.2, 1, 0.45);

}

	/* Reduce Animations: gentler motion. Page enters/exits become fades (see
	   layout.css `reduce-fade-*`), so these durations are tuned for opacity,
	   not flight distance; the springy/anticipating easings (overshoot and
	   wind-up are the big motion-sickness triggers) become plain ease curves.
	   The exit stays comfortably under navigateTo()'s fixed 1100ms wait. */
	:global(html.reduce-anim) {
		--juice-easing: ease-out;
		--juice-duration: 0.5s;
		--juice-scale: 1.02;

		--enter-duration: 500ms;
		--enter-easing: ease-out;

		--exit-duration: 650ms;
		--exit-easing: ease-out;
	}
</style>

<svelte:head>
	<link rel="icon" href="/favicon.ico" sizes="any" />
	<link rel="icon" href="/favicon.png" type="image/png" />
	<title>Horizons | Hack Club</title>
	<meta name="description" content="High school flagship hackathons across the world, brought to you by Hack Club." />

	<meta property="og:type" content="website" />
	<meta property="og:url" content="https://horizons.hackclub.com/" />
	<meta property="og:title" content="Horizons | Hack Club" />
	<meta property="og:description" content="High school flagship hackathons across the world, brought to you by Hack Club." />
	<meta property="og:image" content="https://cdn.hackclub.com/019cc6d0-c592-7ddd-afb1-5685cc0e8aa0/splash.jpg" />

	<meta name="twitter:card" content="summary_large_image" />
	<meta name="twitter:url" content="https://horizons.hackclub.com/" />
	<meta name="twitter:title" content="Horizons | Hack Club" />
	<meta name="twitter:description" content="High school flagship hackathons across the world, brought to you by Hack Club." />
	<meta name="twitter:image" content="https://cdn.hackclub.com/019cc6d0-c592-7ddd-afb1-5685cc0e8aa0/splash.jpg" />
</svelte:head>

<svelte:window bind:innerWidth={windowWidth} bind:innerHeight={windowHeight} />

{#if isSmallViewport === undefined}
	<!-- Wait for window dimensions -->
{:else if isSmallViewport}
	<div class="content-area absolute inset-0 overflow-hidden" style="background-color: var(--layout-bg, #f3e8d8)">
		{@render children()}
	</div>
{:else}
	<div class="layout-wrapper relative min-h-screen w-full overflow-hidden overscroll-none" style="background-color: var(--layout-dark, #271c0c)">
		<div class="absolute inset-0 pointer-events-none">
			<div class="w-full h-full bg-cover bg-center -rotate-90 scale-150" style="background-image: url({texture});"></div>
		</div>

		<!-- background-color switches instantly (not transitioned): the beige is
		     provided by BG's clippable `.decor` layer, so the content-area itself
		     must be transparent the moment "I only want border" is on, letting the
		     brown texture show at the edges as .decor closes in. -->
		<div
			class="content-area absolute overflow-hidden {$bordersHidden ? 'inset-0' : 'inset-10'}"
			style="transition: inset 0.3s ease; background-color: {$onlyBorder
				? 'transparent'
				: 'var(--layout-bg, #f3e8d8)'};"
		>
			{@render children()}
		</div>
	</div>
{/if}
