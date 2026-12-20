<script lang="ts">
	import { page } from '$app/state';
	import { goto } from '$app/navigation';
	import heroPlaceholder from '#lib/assets/projects/hero-placeholder.png';
	import { api } from '#lib/api/index.ts';
	import TurbulentImage from '#lib/components/TurbulentImage.svelte';
	import { FormSubmitButton } from '#lib/components/form/index.ts';
	import BackButton from '#lib/components/BackButton.svelte';

	const projectId = $derived(page.params.id);

	let loading = $state(true);
	let screenshotUrl = $state<string | null>(null);
	let title = $state('');

	const checklistItems = [
		{ text: 'You have an experienceable link (a URL where anyone can try your project now)' },
		{ text: 'Your project has a screenshot uploaded (if it\'s difficult to experience, add a video to your README)' },
		{ text: 'Your project description clearly explains what it does' },
		{ text: 'AI use is declared in your project\'s README' },
		{
			text: 'My README is not AI generated.',
			subtext: '~50% of projects are rejected due to having an AI generated README.',
			warning: true
		}
	];

	let checked = $state<boolean[]>(checklistItems.map(() => false));
	let allChecked = $derived(checked.every(Boolean));

	async function fetchProject(id: string) {
		loading = true;
		const { data } = await api.GET('/api/projects/auth/{id}', {
			params: { path: { id: parseInt(id) } }
		});
		if (data) {
			const p = data as any;
			screenshotUrl = p.screenshotUrl ?? null;
			title = p.projectTitle ?? '';
		}
		loading = false;
	}

	$effect(() => {
		if (projectId) fetchProject(projectId);
	});

	function handleKeydown(e: KeyboardEvent) {
		if (e.key === 'Escape') {
			goto(`/app/projects/${projectId}`);
		}
	}

	function handleNext() {
		if (!allChecked) return;
		goto(`/app/projects/${projectId}/ship/project`);
	}
</script>

<svelte:window onkeydown={handleKeydown}></svelte:window>

<div class="relative size-full">
	{#if loading}
		<div class="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 text-center">
			<p class="font-cook text-[36px] font-semibold text-black m-0">LOADING...</p>
		</div>
	{:else}
		<div class="hidden sm:block absolute top-1/4 left-1/2 -translate-x-1/2 -translate-y-[calc(50%+73px)] w-214 h-120.5 z-0 pointer-events-none">
			<TurbulentImage src={screenshotUrl || heroPlaceholder} alt={title} inset="0 0 0 0" filterId="hero-turbulence" />
		</div>

		<!-- Presubmit card -->
		<div class="relative w-[calc(100%-2rem)] max-w-150 mx-auto mt-20 mb-8 sm:absolute sm:left-1/2 sm:top-9/16 sm:-translate-x-[calc(50%+0.5px)] sm:-translate-y-[calc(50%+0.5px)] sm:w-auto sm:max-w-none sm:mx-0 sm:mt-0 sm:mb-0 bg-[#f3e8d8] border-4 border-black rounded-[20px] p-5 sm:p-7.5 shadow-[4px_4px_0px_0px_black] flex flex-col gap-4 overflow-clip z-1">
			<!-- Header -->
			<div class="flex flex-col text-black">
				<h1 class="font-cook text-[26px] sm:text-[36px] font-semibold m-0 leading-normal">READY TO SUBMIT?</h1>
				<div class="font-bricolage">
					<p class="text-[18px] sm:text-[20px] leading-[1.5] m-0">Shipped Project Requirements</p>
					<p class="text-[14px] leading-[1.5] tracking-[-0.22px] m-0">Every project submitted must be fully "shipped." Use the checklists below to confirm your project qualifies.</p>
				</div>
			</div>

			<!-- Checklist -->
			<div class="flex items-start justify-center w-full">
				<div class="flex flex-col gap-4 w-full max-w-[487px]">
					{#each checklistItems as item, i}
						{#if item.warning}
							<label class="checklist-item border-2 border-[#b91c1c] rounded-lg p-2 w-full flex gap-2.5 items-center justify-center cursor-pointer overflow-clip {checked[i] ? "bg-[#b91c1c]" : "bg-[#f3e8d8]"}">
								<div class="flex-1 flex flex-col">
									<p class="font-bricolage text-[14px] font-bold leading-[1.5] tracking-[-0.154px] m-0 {checked[i] ? 'text-[#f3e8d8]' : 'text-[#b91c1c]'}">{item.text}</p>
									{#if item.subtext}
										<p class="font-bricolage text-[12px] font-normal leading-[1.5] tracking-[-0.132px] m-0 {checked[i] ? 'text-[#f3e8d8]' : 'text-[#b91c1c]'}">{item.subtext}</p>
									{/if}
								</div>
								<input type="checkbox" class="hidden" bind:checked={checked[i]} />
								<div class="size-4 border rounded-[4px] shrink-0 flex items-center justify-center {checked[i] ? 'bg-[#b91c1c] border-[#f3e8d8]' : 'border-[#b91c1c]'}">
									{#if checked[i]}
										<svg
											width="10"
											height="8"
											viewBox="0 0 10 8"
											fill="none"
										>
											<path
												d="M1 4L3.5 6.5L9 1"
												stroke="#f3e8d8"
												stroke-width="1.5"
												stroke-linecap="round"
												stroke-linejoin="round"
											></path>
										</svg>
									{/if}
								</div>
							</label>
						{:else}
							<label class="checklist-item border-2 border-black rounded-lg p-2 w-full flex gap-2.5 items-center justify-center cursor-pointer overflow-clip {checked[i] ? "bg-[#ffa936]" : "bg-[#f3e8d8]"}">
								<p class="font-bricolage text-[14px] font-normal leading-[1.5] tracking-[-0.154px] text-black flex-1">{item.text}</p>
								<input type="checkbox" class="hidden" bind:checked={checked[i]} />
								<div class="size-4 border border-black rounded-[4px] shrink-0 flex items-center justify-center {checked[i] ? 'bg-[#ffa936]' : ''}">
									{#if checked[i]}
										<svg
											width="10"
											height="8"
											viewBox="0 0 10 8"
											fill="none"
										>
											<path
												d="M1 4L3.5 6.5L9 1"
												stroke="black"
												stroke-width="1.5"
												stroke-linecap="round"
												stroke-linejoin="round"
											></path>
										</svg>
									{/if}
								</div>
							</label>
						{/if}
					{/each}
				</div>
			</div>

			<FormSubmitButton onclick={handleNext} disabled={!allChecked} blink={allChecked} />
		</div>
	{/if}

	<BackButton onclick={() => goto(`/app/projects/${projectId}`)} />
</div>

<style>
	.checklist-item {
		transition:
			background-color var(--selected-duration) ease,
			transform var(--juice-duration) var(--juice-easing);
	}
	@media (hover: hover) {
		.checklist-item:hover {
			transform: scale(var(--juice-scale));
		}
	}
</style>
